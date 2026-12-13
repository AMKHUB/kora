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
  readRawBody,
  safeError,
  sendJson
} from '../server/supabaseServer.js'
import {
  cancelCheckoutSession,
  confirmPaymentOtp,
  createCheckoutSession,
  createWalletTransfer,
  ensureSaspayConfig,
  formatSaspayAmount,
  getCheckoutSessionStatus,
  getMyRates,
  getSaspayConfig,
  initializePayout,
  initiateSoftpay,
  listCountries,
  listNetworks,
  listWalletTransfers,
  normalizeIdempotencyKey,
  resolveSaspayNetwork,
  retryPayment,
  SASPAY_BFF_GATE,
  SASPAY_CATALOG,
  SASPAY_WEBHOOK_EVENTS,
  splitCustomerName,
  verifyPayment,
  verifyPayout,
  verifySaspayWebhook
} from '../server/saspay.js'

// Désactive le bodyParser automatique de Vercel pour préserver les octets bruts du corps sur les webhooks signés SasPay
export const config = {
  api: {
    bodyParser: false
  }
}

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

function getPublicOrigin(req) {
  const cfg = getSaspayConfig()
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

async function verifyAndApplySaspayPayment(sbClient, { paymentId: rawPaymentId, sessionId: rawSessionId, txId: rawTxId }) {
  let paymentId = String(rawPaymentId || '').trim()
  let sessionId = String(rawSessionId || '').trim()
  const lookupId = paymentId || sessionId || String(rawTxId || '').trim()

  if (!lookupId) {
    return { ok: false, httpStatus: 400, error: 'Identifiant de paiement requis pour la vérification.' }
  }

  let existingRow = null
  if (/^[A-Za-z0-9._:-]{4,128}$/.test(lookupId)) {
    const { data: rows } = await sbClient
      .from('payments')
      .select('id,account_id,provider_ref,tx_id,network_code,status,fulfilled_at,purchase_kind,target_title_id,gift_code,plan_id,billing_cycle,amount_xof,charged_amount,net_amount,currency,external_reference')
      .or(`provider_ref.eq.${lookupId},tx_id.eq.${lookupId}`)
      .order('id', { ascending: false })
      .limit(1)
    existingRow = rows?.[0] || null
  }

  if (existingRow && (existingRow.status === 'paid' || existingRow.fulfilled_at)) {
    const resolvedId = existingRow.provider_ref || existingRow.tx_id || lookupId
    return {
      ok: true,
      httpStatus: 200,
      body: {
        paymentId: resolvedId,
        sessionId: sessionId || undefined,
        txId: resolvedId,
        reference: existingRow.external_reference || resolvedId,
        status: 'SUCCESS',
        delivered: true,
        purchaseKind: existingRow.purchase_kind || 'subscription',
        targetTitleId: existingRow.target_title_id || null,
        giftCode: existingRow.gift_code || null,
        planId: existingRow.plan_id || null,
        billingCycle: existingRow.billing_cycle || null,
        charged: existingRow.charged_amount || (existingRow.amount_xof ? String(existingRow.amount_xof) : null),
        net_amount: existingRow.net_amount || null,
        currency: existingRow.currency || 'XOF',
        canRetry: false
      }
    }
  }

  if (!paymentId && !sessionId) {
    if (existingRow?.network_code === 'hosted_checkout') {
      sessionId = lookupId
    } else {
      paymentId = lookupId
    }
  }

  if (!paymentId && sessionId) {
    const sessRes = await getCheckoutSessionStatus(sessionId)
    if (!sessRes.ok) {
      return { ok: false, httpStatus: sessRes.status, error: sessRes.error, code: sessRes.errorCode }
    }
    const sessData = sessRes.data || {}
    if (sessData.transaction_id) {
      paymentId = String(sessData.transaction_id).trim()
    } else {
      const rawSessStatus = String(sessData.status || 'PENDING').toUpperCase()
      const mappedSessStatus = rawSessStatus === 'PAID' ? 'PENDING' : rawSessStatus
      return {
        ok: true,
        httpStatus: 200,
        body: {
          sessionId,
          txId: sessionId,
          status: mappedSessStatus,
          delivered: false,
          purchaseKind: existingRow?.purchase_kind || 'subscription',
          targetTitleId: existingRow?.target_title_id || null,
          giftCode: existingRow?.gift_code || null,
          planId: existingRow?.plan_id || null,
          billingCycle: existingRow?.billing_cycle || null,
          message: 'En attente de validation du paiement.'
        }
      }
    }
  }

  const verRes = await verifyPayment(paymentId)
  if (!verRes.ok) {
    return { ok: false, httpStatus: verRes.status, error: verRes.error, code: verRes.errorCode }
  }

  const tx = verRes.data || {}
  const status = String(tx.status || 'PENDING').toUpperCase()
  const charged = tx.debited_amount ? String(tx.debited_amount) : (tx.requested_amount ? String(tx.requested_amount) : null)
  const netAmount = tx.net_amount ? String(tx.net_amount) : null
  const feeAmount = tx.client_fee ? String(tx.client_fee) : null
  const feeMode = tx.fee_charge_mode ? String(tx.fee_charge_mode) : null

  const { data: applied, error: rpcErr } = await sbClient.rpc('saspay_apply_verified_transaction_v2', {
    p_gate_secret: SASPAY_BFF_GATE,
    p_payment_id: paymentId,
    p_saspay_status: status,
    p_charged_amount: charged,
    p_net_amount: netAmount,
    p_fee_amount: feeAmount,
    p_fee_charge_mode: feeMode,
    p_currency: tx.currency || 'XOF',
    p_external_reference: tx.external_reference || tx.reference || null,
    p_event_key: null,
    p_raw_payload: null,
    p_session_id: sessionId || null
  })

  if (rpcErr) {
    return { ok: false, httpStatus: 500, error: 'Erreur lors de la validation de votre achat.', rpcErr }
  }

  return {
    ok: true,
    httpStatus: 200,
    body: {
      paymentId,
      sessionId: sessionId || undefined,
      txId: paymentId,
      reference: tx.reference || paymentId,
      status,
      delivered: status === 'SUCCESS' && Boolean(applied?.delivered),
      purchaseKind: applied?.purchase_kind || existingRow?.purchase_kind || 'subscription',
      targetTitleId: applied?.target_title_id || existingRow?.target_title_id || null,
      giftCode: applied?.gift_code || existingRow?.gift_code || null,
      planId: applied?.plan_id || existingRow?.plan_id || null,
      billingCycle: applied?.billing_cycle || existingRow?.billing_cycle || null,
      charged,
      net_amount: netAmount,
      currency: tx.currency || 'XOF',
      fee_charge_mode: feeMode,
      canRetry: status === 'FAILED'
    }
  }
}

export default async function handler(req, res) {
  await ensureSaspayConfig()
  const q = getQuery(req)
  const action = q.get('action') || ''
  const hasWebhookSig = Boolean(req.headers?.['x-webhook-signature'] || req.headers?.['x-webhook-timestamp'])
  const isWebhookRoute = action === 'webhook' || hasWebhookSig || (req.url || '').includes('/webhooks/saspay')

  /* ==========================================================================
     1. WEBHOOK SASPAY (Corps brut + X-Webhook-Signature + X-Webhook-Timestamp)
     ========================================================================== */
  if (isWebhookRoute) {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST')
      return sendJson(res, 405, { error: 'Méthode non autorisée.' })
    }

    let rawBody = ''
    try {
      rawBody = await readRawBody(req)
    } catch (e) {
      return safeError(res, e.status || 400, 'Impossible de lire le corps brut du webhook.', e)
    }

    const ver = verifySaspayWebhook({
      rawBody,
      signatureHeader: req.headers?.['x-webhook-signature'],
      timestampHeader: req.headers?.['x-webhook-timestamp']
    })

    if (!ver.valid) {
      return sendJson(res, 403, { error: ver.reason || 'Signature webhook invalide.' })
    }

    let payload
    try {
      payload = JSON.parse(rawBody)
    } catch {
      return sendJson(res, 400, { error: 'Corps JSON du webhook invalide.' })
    }

    const eventType = String(req.headers?.['x-webhook-event'] || payload?.event || '').trim()
    if (!SASPAY_WEBHOOK_EVENTS.has(eventType)) {
      return sendJson(res, 400, { error: `Événement webhook inconnu : ${eventType}` })
    }

    if (eventType === 'webhook.test') {
      return sendJson(res, 200, { received: true, event: 'webhook.test' })
    }

    const data = payload?.data && typeof payload.data === 'object' ? payload.data : {}
    const txId = String(data.id || '').trim()
    const eventKey = `${eventType}:${txId || 'noid'}:${String(data.status || '')}`
    const anon = createAnonClient()

    if (eventType.startsWith('transaction.') && txId && anon) {
      // Règle officielle SasPay : on ne livre que lorsque GET /payments/{payment_id}/verify/ renvoie SUCCESS
      let verifiedStatus = String(data.status || '').toUpperCase()
      let chargedAmount = data.charged ? String(data.charged) : null
      let netAmount = data.net_amount ? String(data.net_amount) : null
      let feeAmount = data.fee ? String(data.fee) : null
      let feeChargeMode = data.fee_charge_mode ? String(data.fee_charge_mode) : null
      let currency = data.currency ? String(data.currency) : 'XOF'
      let externalRef = data.reference ? String(data.reference) : null
      const sessionId = data.checkout_session_id ? String(data.checkout_session_id) : null

      if (eventType === 'transaction.success' && getSaspayConfig().configured) {
        const check = await verifyPayment(txId)
        if (check.ok && check.data) {
          verifiedStatus = String(check.data.status || '').toUpperCase()
          chargedAmount = check.data.debited_amount ? String(check.data.debited_amount) : chargedAmount
          netAmount = check.data.net_amount ? String(check.data.net_amount) : netAmount
          feeAmount = check.data.client_fee ? String(check.data.client_fee) : feeAmount
          feeChargeMode = check.data.fee_charge_mode ? String(check.data.fee_charge_mode) : feeChargeMode
          currency = check.data.currency ? String(check.data.currency) : currency
          externalRef = check.data.external_reference || check.data.reference || externalRef
        }
      } else if (eventType === 'transaction.failed') {
        verifiedStatus = 'FAILED'
      } else if (eventType === 'transaction.cancelled') {
        verifiedStatus = 'CANCELLED'
      }

      await anon.rpc('saspay_apply_verified_transaction_v2', {
        p_gate_secret: SASPAY_BFF_GATE,
        p_payment_id: txId,
        p_saspay_status: verifiedStatus,
        p_charged_amount: chargedAmount,
        p_net_amount: netAmount,
        p_fee_amount: feeAmount,
        p_fee_charge_mode: feeChargeMode,
        p_currency: currency,
        p_external_reference: externalRef,
        p_event_key: eventKey,
        p_raw_payload: payload,
        p_session_id: sessionId
      })
    } else if (eventType.startsWith('settlement.') && txId && anon) {
      const mappedStatus = eventType === 'settlement.success'
        ? 'SUCCESS'
        : eventType === 'settlement.approved'
          ? 'APPROVED'
          : eventType === 'settlement.failed'
            ? 'FAILED'
            : eventType === 'settlement.cancelled'
              ? 'CANCELLED'
              : 'PENDING'
      await anon.rpc('saspay_apply_payout_webhook', {
        p_gate_secret: SASPAY_BFF_GATE,
        p_payout_id: txId,
        p_status: mappedStatus,
        p_debited_amount: data.debited_amount ? String(data.debited_amount) : null,
        p_net_amount: data.net_amount ? String(data.net_amount) : null,
        p_reference: data.reference ? String(data.reference) : null,
        p_external_reference: data.external_reference ? String(data.external_reference) : null
      })
    }

    return sendJson(res, 200, { received: true, event: eventType })
  }

  /* ==========================================================================
     2. REQUÊTES GET (Configuration, Pays, Réseaux, Statut paiement, Retraits)
     ========================================================================== */
  if (req.method === 'GET') {
    if (action === 'config') {
      const cfg = getSaspayConfig()
      return sendJson(res, 200, {
        configured: cfg.configured,
        webhookConfigured: cfg.webhookConfigured,
        mode: cfg.mode,
        catalog: SASPAY_CATALOG
      })
    }

    if (action === 'countries') {
      if (!enforceRateLimit(req, res, 'saspay_countries', 30, 60_000)) return
      const r = await listCountries()
      return sendJson(res, r.ok ? 200 : r.status, r.ok ? { countries: r.data } : { error: r.error, code: r.errorCode })
    }

    const ctx = await getSessionContext(req, res)
    if (!ctx.user || !ctx.sb) return sendJson(res, 401, { error: 'Connexion requise.' })

    if (action === 'payment-status') {
      if (!enforceRateLimit(req, res, 'saspay_status', 40, 60_000, ctx.user.id)) return
      const ver = await verifyAndApplySaspayPayment(ctx.sb, {
        paymentId: q.get('paymentId'),
        sessionId: q.get('sessionId'),
        txId: q.get('txId')
      })
      if (!ver.ok) {
        if (ver.rpcErr) return safeError(res, ver.httpStatus, ver.error, ver.rpcErr)
        return sendJson(res, ver.httpStatus, { error: ver.error, code: ver.code })
      }
      return sendJson(res, 200, ver.body)
    }

    if (action === 'my-rates') {
      if (!enforceRateLimit(req, res, 'saspay_rates', 20, 60_000, ctx.user.id)) return
      const r = await getMyRates()
      return sendJson(res, r.ok ? 200 : r.status, r.ok ? { rates: r.data } : { error: r.error, code: r.errorCode })
    }

    if (action === 'networks') {
      if (!enforceRateLimit(req, res, 'saspay_networks', 20, 60_000, ctx.user.id)) return
      const r = await listNetworks({ page: q.get('page') || 1, pageSize: q.get('page_size') || 100 })
      return sendJson(res, r.ok ? 200 : r.status, r.ok ? r.data : { error: r.error, code: r.errorCode })
    }

    if (action === 'payouts') {
      let query = ctx.sb
        .from('saspay_payouts')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(30)
      if (!(ctx.role === 'admin' && q.get('scope') === 'all')) {
        query = query.eq('account_id', ctx.user.id)
      }
      const { data, error } = await query
      if (error) return safeError(res, 400, 'Impossible de charger les retraits.', error)
      return sendJson(res, 200, { payouts: data || [] })
    }

    if (action === 'wallet-transfers') {
      if (ctx.role !== 'admin') return sendJson(res, 403, { error: 'Réservé aux administrateurs.' })
      const r = await listWalletTransfers({
        page: q.get('page') || 1,
        status: q.get('status') || undefined,
        fromCountry: q.get('from_country') || undefined,
        toCountry: q.get('to_country') || undefined
      })
      return sendJson(res, r.ok ? 200 : r.status, r.ok ? r.data : { error: r.error, code: r.errorCode })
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
  if (!enforceRateLimit(req, res, 'checkout', 30, 10 * 60_000, ctx.user.id)) return

  let body
  try { body = await readJsonBody(req) } catch (e) { return safeError(res, e.status || 400, 'Requête invalide.', e) }

  // 3A. Simulation vérifiée côté serveur (mode découverte : Pass 24h, Pass Week-end, Location 48h, Carte cadeau)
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

  // 3B. Vérification officielle GET /payments/{payment_id}/verify/
  if (action === 'verify') {
    const ver = await verifyAndApplySaspayPayment(ctx.sb, {
      paymentId: body.paymentId,
      sessionId: body.sessionId,
      txId: body.txId
    })
    if (!ver.ok) {
      if (ver.rpcErr) return safeError(res, ver.httpStatus, ver.error, ver.rpcErr)
      return sendJson(res, ver.httpStatus, { error: ver.error, code: ver.code })
    }
    return sendJson(res, 200, ver.body)
  }

  // 3C. Confirmation OTP post-push : POST /payments/{payment_id}/confirm-otp/ puis vérification officielle
  if (action === 'confirm-otp') {
    const paymentId = String(body.paymentId || body.txId || '').trim()
    const otp = String(body.otp || '').trim()
    const otpRes = await confirmPaymentOtp(paymentId, otp)
    if (!otpRes.ok) {
      return sendJson(res, otpRes.status, { error: otpRes.error, code: otpRes.errorCode })
    }

    const ver = await verifyAndApplySaspayPayment(ctx.sb, { paymentId })
    if (!ver.ok) {
      return sendJson(res, 200, {
        paymentId,
        txId: paymentId,
        status: String(otpRes.data?.status || 'PENDING').toUpperCase(),
        delivered: false
      })
    }
    return sendJson(res, 200, ver.body)
  }

  // 3D. Relance d'un paiement échoué : POST /payments/{payment_id}/retry/
  if (action === 'retry') {
    const paymentId = String(body.paymentId || body.txId || '').trim()
    const idempotencyKey = normalizeIdempotencyKey(body.idempotencyKey, `retry-${paymentId}`)
    const retryRes = await retryPayment(paymentId, {
      idempotencyKey,
      methods: Array.isArray(body.methods) ? body.methods : undefined,
      customer: body.customer,
      preferredGateway: body.preferredGateway
    })
    if (!retryRes.ok) {
      return sendJson(res, retryRes.status, { error: retryRes.error, code: retryRes.errorCode })
    }
    const checkoutUrl = String(retryRes.data?.checkout_url || '').trim()
    return sendJson(res, 200, {
      paymentId: retryRes.data?.id || paymentId,
      txId: retryRes.data?.id || paymentId,
      status: 'PENDING',
      checkoutUrl,
      paymentUrl: checkoutUrl,
      requiresRedirect: Boolean(checkoutUrl),
      idempotencyKey
    })
  }

  // 3E. Annulation d'une session de checkout hébergée : POST /checkout-sessions/{id}/cancel/
  if (action === 'cancel-session') {
    const sessionId = String(body.sessionId || body.txId || '').trim()
    const cancelRes = await cancelCheckoutSession(sessionId)
    if (!cancelRes.ok) {
      return sendJson(res, cancelRes.status, { error: cancelRes.error, code: cancelRes.errorCode })
    }
    return sendJson(res, 200, { ok: true, sessionId })
  }

  // 3F. Initialisation d'un retrait créateur (Payout) : POST /payouts/initialize/
  if (action === 'payout-init') {
    const idempotencyKey = normalizeIdempotencyKey(body.idempotencyKey, `payout-${ctx.user.id.slice(0, 8)}`)
    const country = String(body.country || 'ML').trim().toUpperCase()
    const currency = String(body.currency || SASPAY_CATALOG[country]?.currency || 'XOF').trim().toUpperCase()
    const defaultMethod = SASPAY_CATALOG[country]?.networks?.[0]?.code || 'orange_ml'
    const method = String(body.method || defaultMethod).trim().toLowerCase()
    const recipientMsisdn = String(body.msisdn || body.recipientMsisdn || body.phone || '').replace(/\s+/g, '').trim()

    let amountDecimal
    try {
      amountDecimal = formatSaspayAmount(body.amount)
    } catch (e) {
      return sendJson(res, 400, { error: e.message || 'Montant de retrait invalide.' })
    }

    const amountNum = Number(amountDecimal)
    if ((currency === 'XOF' || currency === 'XAF') && amountNum < 500) {
      return sendJson(res, 400, { error: 'Le montant minimum de reversement est de 500 FCFA.' })
    }
    if (!recipientMsisdn) {
      return sendJson(res, 400, { error: 'Saisissez le numéro Mobile Money du bénéficiaire.' })
    }

    const ps = await getPlatformSettings()
    if (ctx.role !== 'admin') {
      const { data: dash } = await ctx.sb.rpc('studio_creator_dashboard')
      const avail = Number(dash?.available_balance_xof || 0)
      if (!ps?.billingSimulation && amountNum > avail) {
        return sendJson(res, 400, { error: `Solde disponible insuffisant (${avail.toLocaleString('fr-FR')} FCFA).` })
      }
    }

    const description = String(body.description || 'Reversement revenus créateur Kora Studio').trim().slice(0, 180)

    if (!getSaspayConfig().configured && ps?.billingSimulation) {
      const simId = `SIM-PAYOUT-${Date.now().toString(36).toUpperCase()}`
      const { data: simSaved } = await ctx.sb.rpc('saspay_upsert_payout', {
        p_gate_secret: SASPAY_BFF_GATE,
        p_account_id: ctx.user.id,
        p_saspay_payout_id: simId,
        p_idempotency_key: idempotencyKey,
        p_amount: amountDecimal,
        p_currency: currency,
        p_country: country,
        p_method: method,
        p_recipient_msisdn: recipientMsisdn,
        p_description: description,
        p_status: 'SUCCESS'
      })
      return sendJson(res, 201, {
        payoutId: simId,
        txId: simId,
        status: 'SUCCESS',
        simulated: true,
        idempotencyKey,
        payout: simSaved
      })
    }

    const names = splitCustomerName(ctx.user.user_metadata?.full_name || ctx.user.user_metadata?.name, ctx.user.email)
    const pRes = await initializePayout({
      idempotencyKey,
      amount: amountDecimal,
      currency,
      country,
      customer: {
        email: ctx.user.email || 'createur@kora.cinema',
        first_name: names.first_name,
        last_name: names.last_name,
        phone: recipientMsisdn
      },
      method,
      recipientMsisdn,
      description,
      feeChargeMode: body.feeChargeMode,
      metadata: { account_id: ctx.user.id, source: 'kora_studio' }
    })

    if (!pRes.ok) {
      return sendJson(res, pRes.status, {
        error: pRes.error,
        code: pRes.errorCode
      })
    }

    const payoutId = String(pRes.data?.id || '').trim()
    const initStatus = String(pRes.data?.status || 'PENDING').toUpperCase()
    const { data: saved } = await ctx.sb.rpc('saspay_upsert_payout', {
      p_gate_secret: SASPAY_BFF_GATE,
      p_account_id: ctx.user.id,
      p_saspay_payout_id: payoutId,
      p_idempotency_key: idempotencyKey,
      p_amount: amountDecimal,
      p_currency: currency,
      p_country: country,
      p_method: method,
      p_recipient_msisdn: recipientMsisdn,
      p_description: description,
      p_status: initStatus
    })

    return sendJson(res, 201, {
      payoutId,
      txId: payoutId,
      status: initStatus,
      idempotencyKey,
      payout: saved
    })
  }

  // 3G. Vérification d'un retrait : GET /payouts/{payout_id}/verify/
  if (action === 'payout-verify') {
    const payoutId = String(body.payoutId || body.txId || '').trim()
    if (!payoutId) return sendJson(res, 400, { error: 'Identifiant de retrait requis.' })

    const { data: existing } = await ctx.sb
      .from('saspay_payouts')
      .select('account_id,idempotency_key,amount,currency,country,method,recipient_msisdn,description,status')
      .eq('saspay_payout_id', payoutId)
      .maybeSingle()

    if (existing && ctx.role !== 'admin' && existing.account_id !== ctx.user.id) {
      return sendJson(res, 403, { error: 'Accès non autorisé.' })
    }

    if (payoutId.startsWith('SIM-')) {
      return sendJson(res, 200, {
        payoutId,
        txId: payoutId,
        status: existing?.status || 'SUCCESS',
        reference: payoutId,
        currency: existing?.currency || 'XOF'
      })
    }

    const vRes = await verifyPayout(payoutId)
    if (!vRes.ok) {
      return sendJson(res, vRes.status, { error: vRes.error, code: vRes.errorCode })
    }
    const tx = vRes.data || {}
    const status = String(tx.status || 'PENDING').toUpperCase()

    if (existing) {
      await ctx.sb.rpc('saspay_upsert_payout', {
        p_gate_secret: SASPAY_BFF_GATE,
        p_account_id: existing.account_id || ctx.user.id,
        p_saspay_payout_id: payoutId,
        p_idempotency_key: existing.idempotency_key,
        p_amount: tx.requested_amount ? String(tx.requested_amount) : existing.amount,
        p_currency: tx.currency || existing.currency,
        p_country: existing.country,
        p_method: existing.method,
        p_recipient_msisdn: existing.recipient_msisdn,
        p_description: existing.description,
        p_status: status,
        p_debited_amount: tx.debited_amount ? String(tx.debited_amount) : null,
        p_net_amount: tx.net_amount ? String(tx.net_amount) : null,
        p_fee_charge_mode: tx.fee_charge_mode ? String(tx.fee_charge_mode) : null,
        p_reference: tx.reference || null,
        p_external_reference: tx.external_reference || null
      })
    }

    return sendJson(res, 200, {
      payoutId,
      txId: payoutId,
      status,
      reference: tx.reference || payoutId,
      debited_amount: tx.debited_amount || null,
      net_amount: tx.net_amount || null,
      currency: tx.currency || existing?.currency || 'XOF'
    })
  }

  // 3H. Transfert inter-wallet : POST /wallet-transfers/ (Admin uniquement)
  if (action === 'wallet-transfer') {
    if (ctx.role !== 'admin') return sendJson(res, 403, { error: 'Action réservée aux administrateurs.' })
    const idempotencyKey = normalizeIdempotencyKey(body.idempotencyKey, 'wtransfer')
    const wRes = await createWalletTransfer({
      idempotencyKey,
      fromCountry: body.fromCountry,
      toCountry: body.toCountry,
      fromAmount: body.fromAmount
    })
    if (!wRes.ok) {
      return sendJson(res, wRes.status, { error: wRes.error, code: wRes.errorCode })
    }
    return sendJson(res, 201, { transfer: wRes.data, idempotencyKey })
  }

  /* ==========================================================================
     4. INITIALISATION D'UN PAIEMENT (Abonnement, Pass 24h/Week-end, Location 48h, Carte cadeau)
     ========================================================================== */
  const spec = await resolvePurchaseSpec(ctx.sb, body)
  if (!spec.ok) {
    return sendJson(res, 400, { error: spec.error })
  }

  const { provider, customerRef, countryIso, networkCode, otp, flow } = body || {}
  const iso = String(countryIso || 'ML').trim().toUpperCase()
  const amountDecimal = formatSaspayAmount(spec.amountXof)
  const origin = getPublicOrigin(req)
  const sep = spec.returnHash.includes('?') ? '&' : '?'
  const returnUrl = `${origin}${spec.returnHash}${sep}saspay_return=1`
  const names = splitCustomerName(ctx.user.user_metadata?.full_name || ctx.user.user_metadata?.name, ctx.user.email)
  const email = ctx.user.email || 'client@kora.cinema'
  const cleanPhone = String(customerRef || ctx.user.phone || '').replace(/\s+/g, '').trim()

  const metadata = {
    account_id: ctx.user.id,
    purchase_kind: spec.purchaseKind,
    ...(spec.planId ? { plan_id: spec.planId } : {}),
    ...(spec.billing ? { billing: spec.billing } : {}),
    ...(spec.targetTitleId ? { target_title_id: String(spec.targetTitleId) } : {}),
    ...(spec.giftCode ? { gift_code: spec.giftCode } : {})
  }

  // Cas 1 : Session de checkout hébergée par SasPay (POST /checkout-sessions/)
  if (flow === 'hosted' || flow === 'redirect' || action === 'checkout-session') {
    const sessRes = await createCheckoutSession({
      amount: amountDecimal,
      currency: 'XOF',
      description: spec.description,
      country: iso,
      customerEmail: email,
      customerName: `${names.first_name} ${names.last_name}`.trim(),
      customerPhone: cleanPhone || undefined,
      returnUrl,
      metadata
    })

    if (!sessRes.ok) {
      return sendJson(res, sessRes.status, { error: sessRes.error, code: sessRes.errorCode })
    }

    const sessId = String(sessRes.data?.id || '').trim()
    const checkoutUrl = String(sessRes.data?.checkout_url || '').trim()

    const { error: regErr } = await ctx.sb.rpc('saspay_register_pending_payment_v2', {
      p_payment_id: sessId,
      p_idempotency_key: null,
      p_purchase_kind: spec.purchaseKind,
      p_plan_id: spec.planId,
      p_billing_cycle: spec.billing,
      p_amount_xof: spec.amountXof,
      p_amount_decimal: amountDecimal,
      p_currency: 'XOF',
      p_country_iso: iso,
      p_network_code: 'hosted_checkout',
      p_provider_label: 'SasPay Checkout',
      p_checkout_url: checkoutUrl,
      p_target_title_id: spec.targetTitleId,
      p_gift_code: spec.giftCode,
      p_recipient_note: spec.recipientNote
    })
    if (regErr) {
      return safeError(res, 500, 'Impossible d’enregistrer la session de paiement.', regErr)
    }

    return sendJson(res, 201, {
      flow: 'hosted',
      sessionId: sessId,
      txId: sessId,
      slug: sessRes.data?.slug || '',
      purchaseKind: spec.purchaseKind,
      targetTitleId: spec.targetTitleId,
      giftCode: spec.giftCode,
      status: 'PENDING',
      checkoutUrl,
      paymentUrl: checkoutUrl,
      requiresRedirect: Boolean(checkoutUrl),
      amount: amountDecimal,
      amountXof: spec.amountXof,
      currency: 'XOF'
    })
  }

  // Cas 2 : Paiement direct Softpay (POST /payments/softpay/ avec Idempotency-Key)
  const route = resolveSaspayNetwork({ countryIso: iso, networkCode, provider })
  if (!route.isGlobal && !cleanPhone) {
    return sendJson(res, 400, { error: 'Saisissez votre numéro de téléphone Mobile Money.' })
  }

  const idemPrefix = `${spec.purchaseKind}-${ctx.user.id.slice(0, 8)}-${spec.planId || spec.targetTitleId || 'kora'}`
  const idempotencyKey = normalizeIdempotencyKey(body.idempotencyKey, idemPrefix)
  const softRes = await initiateSoftpay({
    idempotencyKey,
    amount: amountDecimal,
    currency: 'XOF',
    country: route.country,
    network: route.network,
    description: spec.description,
    customer: {
      email,
      first_name: names.first_name,
      last_name: names.last_name,
      phone: cleanPhone || '+22370000000'
    },
    otp: otp ? String(otp).trim() : undefined,
    returnUrl: route.isGlobal ? returnUrl : undefined,
    metadata
  })

  if (!softRes.ok) {
    return sendJson(res, softRes.status, {
      error: softRes.error,
      code: softRes.errorCode,
      otpRequired: softRes.errorCode === 'prepayment_otp_missing',
      otpInstructions: route.otpInstructions || ''
    })
  }

  const paymentId = String(softRes.data?.id || '').trim()
  const checkoutUrl = String(softRes.data?.checkout_url || '').trim()

  const { error: regErr } = await ctx.sb.rpc('saspay_register_pending_payment_v2', {
    p_payment_id: paymentId,
    p_idempotency_key: idempotencyKey,
    p_purchase_kind: spec.purchaseKind,
    p_plan_id: spec.planId,
    p_billing_cycle: spec.billing,
    p_amount_xof: spec.amountXof,
    p_amount_decimal: amountDecimal,
    p_currency: 'XOF',
    p_country_iso: route.country,
    p_network_code: route.network,
    p_provider_label: route.label,
    p_checkout_url: checkoutUrl,
    p_target_title_id: spec.targetTitleId,
    p_gift_code: spec.giftCode,
    p_recipient_note: spec.recipientNote
  })
  if (regErr) {
    return safeError(res, 500, 'Impossible d’enregistrer la transaction.', regErr)
  }

  return sendJson(res, 201, {
    flow: 'softpay',
    paymentId,
    txId: paymentId,
    purchaseKind: spec.purchaseKind,
    targetTitleId: spec.targetTitleId,
    giftCode: spec.giftCode,
    status: String(softRes.data?.status || 'PENDING').toUpperCase(),
    checkoutUrl,
    paymentUrl: checkoutUrl,
    requiresRedirect: Boolean(checkoutUrl),
    postOtpConfirm: Boolean(route.postOtpConfirm),
    idempotencyKey,
    network: route.network,
    country: route.country,
    amount: amountDecimal,
    amountXof: spec.amountXof,
    currency: 'XOF'
  })
}
