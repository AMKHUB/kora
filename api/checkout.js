import {
  assertCsrf,
  createAnonClient,
  enforceRateLimit,
  getOrigin,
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
  premium: { month: 2500, year: 25000, label: 'Premium' },
  family: { month: 4500, year: 45000, label: 'Famille & Cinéma' }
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

  // Source de vérité DB en priorité : déjà complété via callback
  if (rec.already_completed) {
    return {
      found: true,
      txId: rec.tx_id,
      status: 'completed',
      uiStatus: 'SUCCESS',
      delivered: true,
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
      currency: rec.currency || 'XOF'
    }
  }

  // Fallback polling via le token stocké à la création (JAMAIS un token fourni par le client)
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

  /* ==========================================================================
     1. CALLBACK LIGDICASH (POST — stockage brut + re-vérification via token stocké)
     Toujours répondre 200 { ok: true } pour éviter les doublons de retry LigdiCash.
     ========================================================================== */
  if (isCallbackRoute) {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST')
      return sendJson(res, 405, { error: 'Méthode non autorisée.' })
    }

    let payload = {}
    try {
      payload = await readJsonBody(req)
    } catch {
      payload = {}
    }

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

  /* ==========================================================================
     2. REQUÊTES GET (Configuration, statut de paiement par txId, liste retraits)
     ========================================================================== */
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
        charged: result.amount || null,
        currency: result.currency || 'XOF',
        operatorName: result.operatorName || null
      })
    }

    if (action === 'payouts') {
      const { data, error } = await ctx.sb
        .from('ligdicash_payouts')
        .select('id,tx_id,payout_mode,top_up_wallet,amount,currency,country,recipient_phone,operator_name,description,status,created_at,updated_at')
        .order('created_at', { ascending: false })
        .limit(30)
      if (error) return safeError(res, 400, 'Impossible de charger les retraits.', error)
      return sendJson(res, 200, { payouts: data || [] })
    }

    return sendJson(res, 400, { error: 'Action GET inconnue.' })
  }

  /* ==========================================================================
     3. REQUÊTES POST AUTHENTIFIÉES
     ========================================================================== */
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST')
    return sendJson(res, 405, { error: 'Méthode non autorisée.' })
  }
  if (!assertCsrf(req, res)) return

  const ctx = await getSessionContext(req, res)
  if (!ctx.user || !ctx.sb) return sendJson(res, 401, { error: 'Connexion requise pour effectuer un paiement.' })
  if (!enforceRateLimit(req, res, 'checkout', 25, 10 * 60_000, ctx.user.id)) return

  let body
  try { body = await readJsonBody(req) } catch (e) { return safeError(res, e.status || 400, 'Requête invalide.', e) }

  // 3A. Vérification d'un paiement par txId (lit DB d'abord, puis fallback confirmInvoice via token stocké)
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
      charged: result.amount || null,
      currency: result.currency || 'XOF',
      operatorName: result.operatorName || null
    })
  }

  // 3B. Demande d'OTP pour le Portefeuille LigdiCash (Step 1 : GET /pay/v02/debitotp/{phone}/{amount})
  if (action === 'wallet-otp') {
    const { planId, billing, customerRef, countryIso } = body || {}
    const amountXof = PLAN_PRICES_XOF[planId]?.[billing]
    if (!amountXof) return sendJson(res, 400, { error: 'Formule ou périodicité invalide.' })

    const otpRes = await ligdicashService.requestWalletOtp({
      phone: customerRef,
      amount: amountXof,
      countryIso: countryIso || 'ML'
    })
    if (!otpRes.ok) {
      return sendJson(res, otpRes.status || 400, { error: otpRes.error, code: otpRes.errorCode })
    }
    return sendJson(res, 200, {
      ok: true,
      message: otpRes.data?.message || 'Code de validation envoyé dans votre application LigdiCash.'
    })
  }

  // 3C. Initialisation d'un retrait créateur (Payout : Mobile Money direct OU Wallet LigdiCash)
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
    if (!cleanPhone) {
      return sendJson(res, 400, { error: 'Saisissez le numéro Mobile Money du bénéficiaire.' })
    }

    const description = String(body.description || 'Reversement revenus créateur Kora Studio').trim().slice(0, 180)
    const txId = generateTransactionId('KORAW')
    const callbackUrl = getCallbackUrl(req)

    // Étape 1 : Stocker la transaction en DB AVANT l'appel API LigdiCash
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

    // Étape 2 : Appeler le service LigdiCash (direct = /straight/payout, wallet = /withdrawal/create)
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

    // Étape 3 : Persister token, requestPayload, createResponse & erreur éventuelle en DB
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

  // 3D. Vérification d'un retrait via le withdrawal_token stocké en DB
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
     4. INITIALISATION D'UN PAIEMENT D'ABONNEMENT (Payin redirect, straight, wallet)
     Pattern fondamental : générer txId → stocker en DB → appeler LigdiCash → stocker token
     ========================================================================== */
  const { planId, billing, provider, customerRef, countryIso, networkCode, otp, flow } = body || {}
  const planSpec = PLAN_PRICES_XOF[planId]
  const amountXof = planSpec?.[billing]
  if (!amountXof) {
    return sendJson(res, 400, { error: 'Formule ou périodicité invalide.' })
  }

  const iso = String(countryIso || 'ML').trim().toUpperCase()
  const chosenFlow = flow === 'straight' ? 'straight' : flow === 'wallet' ? 'wallet' : 'redirect'
  const txId = generateTransactionId('KORASUB')
  const origin = getPublicOrigin(req)
  const callbackUrl = getCallbackUrl(req)
  const itemName = `Kora ${planSpec.label}`
  const description = `Abonnement Kora ${planSpec.label} (${billing === 'year' ? 'Annuel' : 'Mensuel'})`
  const names = splitCustomerName(ctx.user.user_metadata?.full_name || ctx.user.user_metadata?.name, ctx.user.email)
  const email = ctx.user.email || ''
  const providerLabel = chosenFlow === 'redirect'
    ? 'Paiement Mobile Money'
    : (String(provider || networkCode || 'Mobile Money').trim())

  // Étape 1 : Stocker la transaction en DB AVANT tout appel API LigdiCash
  const { error: createDbErr } = await ctx.sb.rpc('ligdicash_create_pending_payment', {
    p_tx_id: txId,
    p_plan_id: planId,
    p_billing_cycle: billing,
    p_amount_xof: amountXof,
    p_currency: 'XOF',
    p_country_iso: iso,
    p_network_code: chosenFlow === 'redirect' ? 'redirect' : String(networkCode || chosenFlow),
    p_provider_label: providerLabel,
    p_request_payload: null
  })
  if (createDbErr) {
    return safeError(res, 500, 'Impossible de préparer la transaction.', createDbErr)
  }

  // Étape 2 : Appeler LigdiCashService selon le flux choisi
  let apiRes
  if (chosenFlow === 'redirect') {
    apiRes = await ligdicashService.createPayinInvoice({
      transactionId: txId,
      itemName,
      itemDescription: description,
      amount: amountXof,
      currency: 'XOF',
      description,
      customerFirstname: names.firstname,
      customerLastname: names.lastname,
      customerEmail: email,
      websiteUrl: origin,
      cancelUrl: `${origin}/#/abonnement?ligdicash_cancel=1&txId=${encodeURIComponent(txId)}`,
      returnUrl: `${origin}/#/abonnement?ligdicash_return=1&txId=${encodeURIComponent(txId)}`,
      callbackUrl
    })
  } else if (chosenFlow === 'wallet') {
    apiRes = await ligdicashService.debitWalletWithOtp({
      transactionId: txId,
      itemName,
      itemDescription: description,
      amount: amountXof,
      currency: 'XOF',
      description,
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
      itemName,
      itemDescription: description,
      amount: amountXof,
      currency: 'XOF',
      description,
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

  // Étape 3 : Enregistrer le token de création + payloads en DB (jamais de livraison ici !)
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
    status: 'PENDING',
    paymentUrl: apiRes.paymentUrl || '',
    requiresRedirect: Boolean(apiRes.paymentUrl),
    amount: amountXof,
    currency: 'XOF'
  })
}
