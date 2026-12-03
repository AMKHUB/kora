import crypto from 'node:crypto'
import {
  assertCsrf,
  createAnonClient,
  enforceRateLimit,
  getOrigin,
  getPlatformSettings,
  getQuery,
  getSessionContext,
  readJsonBody,
  safeError,
  sendJson
} from '../server/supabaseServer.js'
import ligdicashService, {
  formatLigdicashAmount,
  formatLigdicashPhone,
  generateTransactionId,
  LIGDICASH_BFF_GATE,
  LIGDICASH_CATALOG,
  mapLigdicashStatusToUi,
  normalizeLigdicashStatus,
  splitCustomerName
} from '../server/ligdicash.js'

const PLAN_PRICES_XOF = {
  pass_24h: { '24h': 200, month: 200, label: 'Pass 24h' },
  pass_weekend: { weekend: 500, month: 500, label: 'Pass Week-end (72h)' },
  premium: { month: 2500, year: 25000, label: 'Premium' },
  family: { month: 4500, year: 45000, label: 'Famille & Cinéma' }
}

const GIFT_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

export function generateGiftCode() {
  const bytes = crypto.randomBytes(8)
  let part1 = ''
  let part2 = ''
  for (let i = 0; i < 4; i++) part1 += GIFT_ALPHABET[bytes[i] % GIFT_ALPHABET.length]
  for (let i = 4; i < 8; i++) part2 += GIFT_ALPHABET[bytes[i] % GIFT_ALPHABET.length]
  return `KORA-${part1}-${part2}`
}

function getCallbackUrl(req) {
  const cfg = ligdicashService.getConfig()
  const base = (cfg.appUrl || getOrigin(req) || 'https://kora-five-xi.vercel.app').replace(/\/$/, '')
  return `${base}/api/webhooks/ligdicash`
}

function getPublicOrigin(req) {
  const cfg = ligdicashService.getConfig()
  return (cfg.appUrl || getOrigin(req) || 'https://kora-five-xi.vercel.app').replace(/\/$/, '')
}

async function resolvePurchaseSpec(db, body) {
  const rawKind = String(body?.purchaseKind || '').trim()
  const planId = String(body?.planId || '').trim()
  const billing = String(body?.billing || (planId === 'pass_24h' ? '24h' : planId === 'pass_weekend' ? 'weekend' : 'month')).trim()
  const targetTitleId = body?.targetTitleId ? Number(body.targetTitleId) : null

  if (rawKind === 'rental' && targetTitleId && Number.isInteger(targetTitleId) && targetTitleId > 0) {
    const { data: t } = await db
      .from('titles')
      .select('id,title,rental_price_xof')
      .eq('id', targetTitleId)
      .eq('status', 'published')
      .maybeSingle()
    if (!t) return { ok: false, error: 'Ce titre est introuvable.' }
    const price = t.rental_price_xof && Number(t.rental_price_xof) > 0 ? Number(t.rental_price_xof) : 500
    return {
      ok: true,
      purchaseKind: 'rental',
      planId: null,
      billing: '48h',
      targetTitleId: t.id,
      giftCode: null,
      recipientNote: null,
      amountXof: price,
      itemName: `Location 48h · ${t.title}`,
      description: `Location Kora 48 heures — ${t.title}`,
      returnHash: `/#/titre/${t.id}`
    }
  }

  if (rawKind === 'gift') {
    const giftPlan = PLAN_PRICES_XOF[planId] ? planId : 'premium'
    const giftBilling = PLAN_PRICES_XOF[giftPlan][billing] ? billing : (giftPlan === 'pass_weekend' ? 'weekend' : 'month')
    const amountXof = PLAN_PRICES_XOF[giftPlan][giftBilling]
    const code = generateGiftCode()
    const note = String(body?.recipientNote || '').trim().slice(0, 140)
    return {
      ok: true,
      purchaseKind: 'gift',
      planId: giftPlan,
      billing: giftBilling,
      targetTitleId: null,
      giftCode: code,
      recipientNote: note || null,
      amountXof,
      itemName: `Carte cadeau Kora ${PLAN_PRICES_XOF[giftPlan].label}`,
      description: `Code cadeau Kora ${PLAN_PRICES_XOF[giftPlan].label}`,
      returnHash: '/#/abonnement'
    }
  }

  const spec = PLAN_PRICES_XOF[planId]
  const amountXof = spec?.[billing] ?? spec?.month
  if (!spec || !amountXof) {
    return { ok: false, error: 'Formule ou périodicité invalide.' }
  }

  const isPass = planId === 'pass_24h' || planId === 'pass_weekend'
  return {
    ok: true,
    purchaseKind: isPass ? 'pass' : 'subscription',
    planId,
    billing,
    targetTitleId: null,
    giftCode: null,
    recipientNote: null,
    amountXof,
    itemName: `Kora ${spec.label}`,
    description: isPass
      ? `Accès immédiat Kora ${spec.label}`
      : `Abonnement Kora ${spec.label} (${billing === 'year' ? 'Annuel' : 'Mensuel'})`,
    returnHash: '/#/abonnement'
  }
}

async function resolveAndConfirmPayment(sbClient, txId, expectedAccountId = null, isAdmin = false) {
  const { data: rec, error: findErr } = await sbClient.rpc('ligdicash_find_transaction_by_tx_id', {
    p_gate_secret: LIGDICASH_BFF_GATE,
    p_tx_id: txId
  })
  if (findErr || !rec || !rec.found || rec.kind !== 'payment') {
    return { found: false, status: 'pending', uiStatus: 'PENDING', delivered: false }
  }
  if (expectedAccountId && !isAdmin && rec.account_id !== expectedAccountId) {
    return { forbidden: true }
  }

  if (rec.already_completed) {
    return {
      found: true,
      txId: rec.tx_id,
      status: 'completed',
      uiStatus: 'SUCCESS',
      delivered: true,
      purchaseKind: rec.purchase_kind || 'subscription',
      targetTitleId: rec.target_title_id || null,
      giftCode: rec.gift_code || null,
      planId: rec.plan_id || null,
      billingCycle: rec.billing_cycle || null,
      amount: rec.amount_xof ? String(rec.amount_xof) : null,
      currency: rec.currency || 'XOF',
      operatorName: rec.operator_name || null
    }
  }

  const storedToken = String(rec.token || '').trim()
  if (!storedToken) {
    return {
      found: true,
      txId: rec.tx_id,
      status: normalizeLigdicashStatus(rec.status),
      uiStatus: mapLigdicashStatusToUi(rec.status),
      delivered: false,
      purchaseKind: rec.purchase_kind || 'subscription',
      targetTitleId: rec.target_title_id || null,
      giftCode: rec.gift_code || null,
      currency: rec.currency || 'XOF'
    }
  }

  const confirm = await ligdicashService.confirmInvoice(storedToken)
  if (!confirm.ok) {
    return {
      found: true,
      txId: rec.tx_id,
      status: 'pending',
      uiStatus: 'PENDING',
      delivered: false,
      error: confirm.error
    }
  }

  const data = confirm.data || {}
  const { data: applied } = await sbClient.rpc('ligdicash_apply_confirmed_payment', {
    p_gate_secret: LIGDICASH_BFF_GATE,
    p_tx_id: txId,
    p_response_code: String(data.response_code || ''),
    p_status: confirm.txStatus,
    p_amount: data.montant ? String(data.montant) : (data.amount ? String(data.amount) : null),
    p_operator_name: data.operator_name ? String(data.operator_name) : null,
    p_external_reference: data.external_id ? String(data.external_id) : null,
    p_confirm_response: confirm.raw || {}
  })

  const finalStatus = applied?.status || confirm.txStatus
  return {
    found: true,
    txId: rec.tx_id,
    status: finalStatus,
    uiStatus: mapLigdicashStatusToUi(finalStatus),
    delivered: Boolean(applied?.delivered),
    purchaseKind: applied?.purchase_kind || rec.purchase_kind || 'subscription',
    targetTitleId: applied?.target_title_id || rec.target_title_id || null,
    giftCode: applied?.gift_code || rec.gift_code || null,
    planId: applied?.plan_id || rec.plan_id || null,
    billingCycle: applied?.billing_cycle || rec.billing_cycle || null,
    amount: data.montant ? String(data.montant) : (rec.amount_xof ? String(rec.amount_xof) : null),
    currency: rec.currency || 'XOF',
    operatorName: data.operator_name || rec.operator_name || null
  }
}

export default async function handler(req, res) {
  await ligdicashService.ensureConfig()
  const q = getQuery(req)
  const action = q.get('action') || ''
  const isCallbackRoute = action === 'callback' || action === 'webhook' || (req.url || '').includes('/webhooks/ligdicash')

  if (isCallbackRoute) {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST')
      return sendJson(res, 405, { error: 'Méthode non autorisée.' })
    }

    let payload = {}
    try { payload = await readJsonBody(req) } catch { payload = {} }

    try {
      const anon = createAnonClient()
      if (anon) {
        await ligdicashService.handleCallback(payload, {
          storeRaw: async (txId, rawPayload) => {
            await anon.rpc('ligdicash_store_callback_raw', {
              p_gate_secret: LIGDICASH_BFF_GATE,
              p_tx_id: txId || null,
              p_raw_payload: rawPayload || {}
            })
          },
          findByTxId: async (txId) => {
            const { data } = await anon.rpc('ligdicash_find_transaction_by_tx_id', {
              p_gate_secret: LIGDICASH_BFF_GATE,
              p_tx_id: txId
            })
            return data || { found: false }
          },
          onPaymentConfirmed: async (txId, confirm) => {
            const d = confirm.data || {}
            await anon.rpc('ligdicash_apply_confirmed_payment', {
              p_gate_secret: LIGDICASH_BFF_GATE,
              p_tx_id: txId,
              p_response_code: String(d.response_code || ''),
              p_status: confirm.txStatus,
              p_amount: d.montant ? String(d.montant) : (d.amount ? String(d.amount) : null),
              p_operator_name: d.operator_name ? String(d.operator_name) : null,
              p_external_reference: d.external_id ? String(d.external_id) : null,
              p_confirm_response: confirm.raw || {}
            })
          },
          onPayoutConfirmed: async (txId, confirm) => {
            const d = confirm.data || {}
            await anon.rpc('ligdicash_apply_confirmed_payout', {
              p_gate_secret: LIGDICASH_BFF_GATE,
              p_tx_id: txId,
              p_response_code: String(d.response_code || ''),
              p_status: confirm.txStatus,
              p_operator_name: d.operator_name ? String(d.operator_name) : null,
              p_confirm_response: confirm.raw || {}
            })
          }
        })
      }
    } catch (e) {
      console.error('[LigdiCash callback error]', e?.message || e)
    }

    return sendJson(res, 200, { ok: true })
  }

  if (req.method === 'GET') {
    if (action === 'config') {
      const cfg = ligdicashService.getConfig()
      return sendJson(res, 200, {
        configured: cfg.configured,
        mode: cfg.mode,
        catalog: LIGDICASH_CATALOG
      })
    }

    const ctx = await getSessionContext(req, res)
    if (!ctx.user || !ctx.sb) return sendJson(res, 401, { error: 'Connexion requise.' })

    if (action === 'payment-status') {
      const txId = String(q.get('txId') || '').trim()
      if (!txId) return sendJson(res, 400, { error: 'Identifiant de transaction requis.' })
      if (!enforceRateLimit(req, res, 'ligdicash_status', 40, 60_000, ctx.user.id)) return

      const result = await resolveAndConfirmPayment(ctx.sb, txId, ctx.user.id, ctx.role === 'admin')
      if (result.forbidden) return sendJson(res, 403, { error: 'Accès non autorisé.' })
      if (!result.found) return sendJson(res, 404, { error: 'Transaction introuvable.' })

      return sendJson(res, 200, {
        txId: result.txId,
        status: result.uiStatus,
        ligdicashStatus: result.status,
        delivered: result.delivered,
        purchaseKind: result.purchaseKind,
        targetTitleId: result.targetTitleId,
        giftCode: result.giftCode,
        planId: result.planId,
        billingCycle: result.billingCycle,
        charged: result.amount || null,
        currency: result.currency || 'XOF',
        operatorName: result.operatorName || null
      })
    }

    if (action === 'payouts') {
      const { data, error } = await ctx.sb
        .from('ligdicash_payouts')
        .select('id,tx_id,payout_mode,top_up_wallet,amount,currency,country,recipient_phone,operator_name,description,status,created_at,updated_at')
        .eq('account_id', ctx.user.id)
        .order('created_at', { ascending: false })
        .limit(30)
      if (error) return safeError(res, 400, 'Impossible de charger les retraits.', error)
      return sendJson(res, 200, { payouts: data || [] })
    }

    return sendJson(res, 400, { error: 'Action GET inconnue.' })
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST')
    return sendJson(res, 405, { error: 'Méthode non autorisée.' })
  }
  if (!assertCsrf(req, res)) return

  const ctx = await getSessionContext(req, res)
  if (!ctx.user || !ctx.sb) return sendJson(res, 401, { error: 'Connexion requise pour effectuer un paiement.' })
  if (!enforceRateLimit(req, res, 'checkout', 30, 10 * 60_000, ctx.user.id)) return

  let body
  try { body = await readJsonBody(req) } catch (e) { return safeError(res, e.status || 400, 'Requête invalide.', e) }

  // Simulation vérifiée côté serveur (Pass 24h, Pass Week-end, Location 48h, Carte cadeau)
  if (action === 'simulate-purchase') {
    const ps = await getPlatformSettings()
    if (!ps?.billingSimulation) {
      return sendJson(res, 402, { error: 'Le mode découverte est désactivé. Un paiement réel est requis.' })
    }
    const kind = ['rental', 'gift', 'pass', 'subscription'].includes(body.purchaseKind) ? body.purchaseKind : 'subscription'
    const giftCode = kind === 'gift' ? generateGiftCode() : null
    const { data, error } = await ctx.sb.rpc('kora_simulate_purchase', {
      p_kind: kind === 'pass' ? 'subscription' : kind,
      p_plan_id: body.planId || 'premium',
      p_billing: body.billing || 'month',
      p_title_id: body.targetTitleId ? Number(body.targetTitleId) : null,
      p_gift_code: giftCode,
      p_recipient_note: body.recipientNote ? String(body.recipientNote).slice(0, 140) : null
    })
    if (error) return safeError(res, 400, 'Impossible d’activer cette offre en mode découverte.', error)
    return sendJson(res, 200, { ok: true, ...(data || {}) })
  }

  if (action === 'verify') {
    const txId = String(body.txId || '').trim()
    if (!txId) return sendJson(res, 400, { error: 'Identifiant de transaction requis.' })

    const result = await resolveAndConfirmPayment(ctx.sb, txId, ctx.user.id, ctx.role === 'admin')
    if (result.forbidden) return sendJson(res, 403, { error: 'Accès non autorisé.' })
    if (!result.found) return sendJson(res, 404, { error: 'Transaction introuvable.' })

    return sendJson(res, 200, {
      txId: result.txId,
      reference: result.txId,
      status: result.uiStatus,
      ligdicashStatus: result.status,
      delivered: result.delivered,
      purchaseKind: result.purchaseKind,
      targetTitleId: result.targetTitleId,
      giftCode: result.giftCode,
      planId: result.planId,
      billingCycle: result.billingCycle,
      charged: result.amount || null,
      currency: result.currency || 'XOF',
      operatorName: result.operatorName || null
    })
  }

  if (action === 'wallet-otp') {
    const spec = await resolvePurchaseSpec(ctx.sb, body)
    if (!spec.ok) return sendJson(res, 400, { error: spec.error })

    const otpRes = await ligdicashService.requestWalletOtp({
      phone: body.customerRef,
      amount: spec.amountXof,
      countryIso: body.countryIso || 'ML'
    })
    if (!otpRes.ok) {
      return sendJson(res, otpRes.status || 400, { error: otpRes.error, code: otpRes.errorCode })
    }
    return sendJson(res, 200, {
      ok: true,
      message: otpRes.data?.message || 'Code de validation envoyé dans votre application LigdiCash.'
    })
  }

  if (action === 'payout-init') {
    const country = String(body.country || 'ML').trim().toUpperCase()
    const currency = String(body.currency || LIGDICASH_CATALOG[country]?.currency || 'XOF').trim().toUpperCase()
    const payoutMode = body.payoutMode === 'wallet' ? 'wallet' : 'direct'
    const topUpWallet = payoutMode === 'wallet' ? (body.topUpWallet === 0 ? 0 : 1) : null
    const cleanPhone = formatLigdicashPhone(body.msisdn || body.phone, country)

    let amountInt
    try {
      amountInt = formatLigdicashAmount(body.amount)
    } catch (e) {
      return sendJson(res, 400, { error: e.message || 'Montant de retrait invalide.' })
    }
    if (amountInt < 500) {
      return sendJson(res, 400, { error: 'Le montant minimum de reversement est de 500 FCFA.' })
    }
    if (!cleanPhone) {
      return sendJson(res, 400, { error: 'Saisissez le numéro Mobile Money du bénéficiaire.' })
    }

    const ps = await getPlatformSettings()
    if (ctx.role !== 'admin') {
      const { data: dash } = await ctx.sb.rpc('studio_creator_dashboard')
      const avail = Number(dash?.available_balance_xof || 0)
      if (!ps?.billingSimulation && amountInt > avail) {
        return sendJson(res, 400, { error: `Solde disponible insuffisant (${avail.toLocaleString('fr-FR')} FCFA).` })
      }
    }

    const description = String(body.description || 'Reversement revenus créateur Kora Studio').trim().slice(0, 180)
    const txId = generateTransactionId('KORAW')
    const callbackUrl = getCallbackUrl(req)

    const { error: preErr } = await ctx.sb.rpc('ligdicash_create_pending_payout', {
      p_tx_id: txId,
      p_payout_mode: payoutMode,
      p_top_up_wallet: topUpWallet,
      p_amount: amountInt,
      p_currency: currency,
      p_country: country,
      p_recipient_phone: cleanPhone,
      p_description: description,
      p_request_payload: null
    })
    if (preErr) {
      return safeError(res, 500, 'Impossible d’enregistrer la demande de retrait.', preErr)
    }

    // En mode découverte (sans clés marchandes), valider la simulation de reversement proprement
    if (!ligdicashService.getConfig().configured && ps?.billingSimulation) {
      const { data: simSaved } = await ctx.sb.rpc('ligdicash_apply_confirmed_payout', {
        p_gate_secret: LIGDICASH_BFF_GATE,
        p_tx_id: txId,
        p_response_code: '00',
        p_status: 'completed',
        p_operator_name: 'Mobile Money (découverte)',
        p_confirm_response: { simulated: true }
      })
      return sendJson(res, 201, {
        txId,
        payoutMode,
        status: 'SUCCESS',
        simulated: true,
        payout: simSaved
      })
    }

    const pRes = payoutMode === 'wallet'
      ? await ligdicashService.createPayout({
          transactionId: txId,
          amount: amountInt,
          description,
          phone: cleanPhone,
          countryIso: country,
          callbackUrl,
          topUpWallet
        })
      : await ligdicashService.createDirectPayout({
          transactionId: txId,
          amount: amountInt,
          description,
          phone: cleanPhone,
          countryIso: country,
          callbackUrl
        })

    const { data: saved } = await ctx.sb.rpc('ligdicash_update_payout_creation', {
      p_gate_secret: LIGDICASH_BFF_GATE,
      p_tx_id: txId,
      p_withdrawal_token: pRes.token || null,
      p_request_payload: pRes.requestPayload || null,
      p_create_response: pRes.raw || null,
      p_error_detail: pRes.ok ? null : (pRes.wikiDetail || { error: pRes.error }),
      p_status: pRes.ok ? 'pending' : 'nocompleted'
    })

    if (!pRes.ok) {
      return sendJson(res, pRes.status || 422, { error: pRes.error, code: pRes.errorCode, txId })
    }

    return sendJson(res, 201, {
      txId,
      payoutMode,
      status: 'PENDING',
      payout: saved
    })
  }

  if (action === 'payout-verify') {
    const txId = String(body.txId || '').trim()
    if (!txId) return sendJson(res, 400, { error: 'Identifiant de retrait requis.' })

    const { data: rec } = await ctx.sb.rpc('ligdicash_find_transaction_by_tx_id', {
      p_gate_secret: LIGDICASH_BFF_GATE,
      p_tx_id: txId
    })
    if (!rec || !rec.found || rec.kind !== 'payout') {
      return sendJson(res, 404, { error: 'Retrait introuvable.' })
    }
    if (ctx.role !== 'admin' && rec.account_id !== ctx.user.id) {
      return sendJson(res, 403, { error: 'Accès non autorisé.' })
    }

    if (rec.already_completed) {
      return sendJson(res, 200, {
        txId,
        status: 'SUCCESS',
        ligdicashStatus: 'completed',
        operatorName: rec.operator_name || null
      })
    }

    if (!rec.token) {
      return sendJson(res, 200, {
        txId,
        status: mapLigdicashStatusToUi(rec.status),
        ligdicashStatus: normalizeLigdicashStatus(rec.status)
      })
    }

    const confirm = await ligdicashService.confirmWithdrawal(rec.token)
    if (!confirm.ok) {
      return sendJson(res, confirm.status || 422, { error: confirm.error, code: confirm.errorCode })
    }

    const d = confirm.data || {}
    const { data: updated } = await ctx.sb.rpc('ligdicash_apply_confirmed_payout', {
      p_gate_secret: LIGDICASH_BFF_GATE,
      p_tx_id: txId,
      p_response_code: String(d.response_code || ''),
      p_status: confirm.txStatus,
      p_operator_name: d.operator_name ? String(d.operator_name) : null,
      p_confirm_response: confirm.raw || {}
    })

    const finalStatus = updated?.status || confirm.txStatus
    return sendJson(res, 200, {
      txId,
      status: mapLigdicashStatusToUi(finalStatus),
      ligdicashStatus: finalStatus,
      operatorName: d.operator_name || rec.operator_name || null
    })
  }

  /* ==========================================================================
     INITIALISATION D'UN PAIEMENT (Abonnement, Pass 24h/Week-end, Location 48h, Carte cadeau)
     ========================================================================== */
  const spec = await resolvePurchaseSpec(ctx.sb, body)
  if (!spec.ok) {
    return sendJson(res, 400, { error: spec.error })
  }

  const { provider, customerRef, countryIso, networkCode, otp, flow } = body || {}
  const iso = String(countryIso || 'ML').trim().toUpperCase()
  const chosenFlow = flow === 'straight' ? 'straight' : flow === 'wallet' ? 'wallet' : 'redirect'
  const prefix = spec.purchaseKind === 'rental' ? 'KORARENT' : spec.purchaseKind === 'gift' ? 'KORAGIFT' : 'KORASUB'
  const txId = generateTransactionId(prefix)
  const origin = getPublicOrigin(req)
  const callbackUrl = getCallbackUrl(req)
  const names = splitCustomerName(ctx.user.user_metadata?.full_name || ctx.user.user_metadata?.name, ctx.user.email)
  const email = ctx.user.email || ''
  const providerLabel = chosenFlow === 'redirect'
    ? 'Paiement Mobile Money'
    : (String(provider || networkCode || 'Mobile Money').trim())

  const { error: createDbErr } = await ctx.sb.rpc('ligdicash_create_pending_payment_v2', {
    p_tx_id: txId,
    p_purchase_kind: spec.purchaseKind,
    p_plan_id: spec.planId,
    p_billing_cycle: spec.billing,
    p_amount_xof: spec.amountXof,
    p_currency: 'XOF',
    p_country_iso: iso,
    p_network_code: chosenFlow === 'redirect' ? 'redirect' : String(networkCode || chosenFlow),
    p_provider_label: providerLabel,
    p_target_title_id: spec.targetTitleId,
    p_gift_code: spec.giftCode,
    p_recipient_note: spec.recipientNote
  })
  if (createDbErr) {
    return safeError(res, 500, 'Impossible de préparer la transaction.', createDbErr)
  }

  const sep = spec.returnHash.includes('?') ? '&' : '?'
  let apiRes
  if (chosenFlow === 'redirect') {
    apiRes = await ligdicashService.createPayinInvoice({
      transactionId: txId,
      itemName: spec.itemName,
      itemDescription: spec.description,
      amount: spec.amountXof,
      currency: 'XOF',
      description: spec.description,
      customerFirstname: names.firstname,
      customerLastname: names.lastname,
      customerEmail: email,
      websiteUrl: origin,
      cancelUrl: `${origin}${spec.returnHash}${sep}ligdicash_cancel=1&txId=${encodeURIComponent(txId)}`,
      returnUrl: `${origin}${spec.returnHash}${sep}ligdicash_return=1&txId=${encodeURIComponent(txId)}`,
      callbackUrl
    })
  } else if (chosenFlow === 'wallet') {
    apiRes = await ligdicashService.debitWalletWithOtp({
      transactionId: txId,
      itemName: spec.itemName,
      itemDescription: spec.description,
      amount: spec.amountXof,
      currency: 'XOF',
      description: spec.description,
      phone: customerRef,
      countryIso: iso,
      otp,
      customerFirstname: names.firstname,
      customerLastname: names.lastname,
      customerEmail: email,
      websiteUrl: origin,
      callbackUrl
    })
  } else {
    apiRes = await ligdicashService.createStraightPayin({
      transactionId: txId,
      itemName: spec.itemName,
      itemDescription: spec.description,
      amount: spec.amountXof,
      currency: 'XOF',
      description: spec.description,
      phone: customerRef,
      countryIso: iso,
      otp: otp || '',
      customerFirstname: names.firstname,
      customerLastname: names.lastname,
      customerEmail: email,
      websiteUrl: origin,
      callbackUrl
    })
  }

  await ctx.sb.rpc('ligdicash_update_payment_creation', {
    p_gate_secret: LIGDICASH_BFF_GATE,
    p_tx_id: txId,
    p_invoice_token: apiRes.token || null,
    p_checkout_url: apiRes.paymentUrl || null,
    p_request_payload: apiRes.requestPayload || null,
    p_create_response: apiRes.raw || null,
    p_error_detail: apiRes.ok ? null : (apiRes.wikiDetail || { error: apiRes.error }),
    p_status: apiRes.ok ? 'pending' : 'failed'
  })

  if (!apiRes.ok) {
    return sendJson(res, apiRes.status || 422, {
      error: apiRes.error,
      code: apiRes.errorCode,
      txId
    })
  }

  return sendJson(res, 201, {
    flow: chosenFlow,
    txId,
    purchaseKind: spec.purchaseKind,
    targetTitleId: spec.targetTitleId,
    giftCode: spec.giftCode,
    status: 'PENDING',
    paymentUrl: apiRes.paymentUrl || '',
    requiresRedirect: Boolean(apiRes.paymentUrl),
    amount: spec.amountXof,
    currency: 'XOF'
  })
}
