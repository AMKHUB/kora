// Client interne pour la facturation SasPay (piloté exclusivement côté serveur par /api/checkout).
// Aucune clé API SasPay ni secret webhook dans le front-end.

import { apiGet, apiPost } from './api'

export type BillingMode = 'simulation' | 'live'

export type SaspayNetworkOption = {
  code: string
  label: string
  provider: string
  otpPreRequired?: boolean
  otpInstructions?: string
  postOtpConfirm?: boolean
  hint?: string
}

export type SaspayCountryOption = {
  iso: string
  name: string
  currency: string
  dialCode: string
  networks: SaspayNetworkOption[]
}

export const SASPAY_COUNTRIES: SaspayCountryOption[] = [
  {
    iso: 'ML',
    name: 'Mali',
    currency: 'XOF',
    dialCode: '+223',
    networks: [
      { code: 'orange_ml', label: 'Orange Money Mali', provider: 'Orange Money', hint: 'Confirmez la demande de paiement reçue sur votre téléphone.' },
      { code: 'moov_ml', label: 'Moov Money Mali', provider: 'Moov Money', hint: 'Confirmez la demande de paiement reçue sur votre téléphone.' },
      { code: 'mobi_cash_ml', label: 'Mobi Cash Mali', provider: 'Mobi Cash' }
    ]
  },
  {
    iso: 'SN',
    name: 'Sénégal',
    currency: 'XOF',
    dialCode: '+221',
    networks: [
      { code: 'wave_sn', label: 'Wave Sénégal', provider: 'Wave' },
      { code: 'orange_sn', label: 'Orange Money Sénégal', provider: 'Orange Money' },
      { code: 'freemoney_sn', label: 'Free Money Sénégal', provider: 'Free Money' },
      { code: 'wizall_sn', label: 'Wizall Sénégal', provider: 'Wizall', postOtpConfirm: true, hint: 'Un code de confirmation vous sera demandé juste après l’envoi.' }
    ]
  },
  {
    iso: 'CI',
    name: 'Côte d’Ivoire',
    currency: 'XOF',
    dialCode: '+225',
    networks: [
      { code: 'wave_ci', label: 'Wave Côte d’Ivoire', provider: 'Wave' },
      {
        code: 'orange_ci',
        label: 'Orange Money CI',
        provider: 'Orange Money',
        otpPreRequired: true,
        otpInstructions: 'Composez #144*82# sur votre téléphone pour obtenir votre code de validation avant de confirmer.'
      },
      { code: 'mtn_ci', label: 'MTN MoMo CI', provider: 'MTN MoMo' },
      { code: 'moov_ci', label: 'Moov Money CI', provider: 'Moov Money' }
    ]
  },
  {
    iso: 'BF',
    name: 'Burkina Faso',
    currency: 'XOF',
    dialCode: '+226',
    networks: [
      {
        code: 'orange_bf',
        label: 'Orange Money Burkina',
        provider: 'Orange Money',
        otpPreRequired: true,
        otpInstructions: 'Générez votre code de validation Orange Money par USSD sur votre téléphone avant de confirmer.'
      },
      { code: 'moov_bf', label: 'Moov Money Burkina', provider: 'Moov Money' }
    ]
  },
  {
    iso: 'BJ',
    name: 'Bénin',
    currency: 'XOF',
    dialCode: '+229',
    networks: [
      { code: 'mtn_bj', label: 'MTN MoMo Bénin', provider: 'MTN MoMo' },
      { code: 'moov_bj', label: 'Moov Money Bénin', provider: 'Moov Money' },
      { code: 'celtiis_bj', label: 'Celtiis Cash Bénin', provider: 'Celtiis' }
    ]
  },
  {
    iso: 'TG',
    name: 'Togo',
    currency: 'XOF',
    dialCode: '+228',
    networks: [
      { code: 'moov_tg', label: 'Moov Money Togo', provider: 'Moov Money' },
      { code: 'togocel', label: 'Togocel Money', provider: 'Togocel' }
    ]
  },
  {
    iso: 'NE',
    name: 'Niger',
    currency: 'XOF',
    dialCode: '+227',
    networks: [
      { code: 'airtel_ne', label: 'Airtel Money Niger', provider: 'Airtel Money' }
    ]
  },
  {
    iso: 'CM',
    name: 'Cameroun',
    currency: 'XAF',
    dialCode: '+237',
    networks: [
      { code: 'mtn_cm', label: 'MTN MoMo Cameroun', provider: 'MTN MoMo' },
      { code: 'orange_cm', label: 'Orange Money Cameroun', provider: 'Orange Money' }
    ]
  },
  {
    iso: 'GN',
    name: 'Guinée',
    currency: 'GNF',
    dialCode: '+224',
    networks: [
      { code: 'mtn_gn', label: 'MTN MoMo Guinée', provider: 'MTN MoMo' }
    ]
  }
]

export type CheckoutFlow = 'softpay' | 'hosted'
export type PurchaseKind = 'subscription' | 'pass' | 'rental' | 'gift'

export type CheckoutRequest = {
  purchaseKind?: PurchaseKind
  planId?: 'pass_24h' | 'pass_weekend' | 'premium' | 'family'
  billing?: '24h' | 'weekend' | 'month' | 'year'
  targetTitleId?: number
  recipientNote?: string
  provider?: string
  customerRef?: string
  countryIso?: string
  networkCode?: string
  otp?: string
  flow?: CheckoutFlow
  idempotencyKey?: string
}

export type CheckoutInitResult =
  | {
      ok: true
      simulated?: boolean
      flow: CheckoutFlow
      paymentId?: string
      sessionId?: string
      txId: string
      purchaseKind?: PurchaseKind
      targetTitleId?: number | null
      giftCode?: string | null
      expiresAt?: string
      status: 'PENDING' | 'SUCCESS'
      checkoutUrl?: string
      paymentUrl?: string
      requiresRedirect?: boolean
      postOtpConfirm?: boolean
      idempotencyKey?: string
      reference: string
    }
  | {
      ok: false
      error: string
      code?: string
      otpRequired?: boolean
      otpInstructions?: string
    }

export type VerifyPaymentResult = {
  ok: boolean
  paymentId?: string
  sessionId?: string
  txId?: string
  status: 'PENDING' | 'SUCCESS' | 'FAILED' | 'CANCELLED' | 'EXPIRED'
  delivered: boolean
  purchaseKind?: PurchaseKind
  targetTitleId?: number | null
  giftCode?: string | null
  planId?: string | null
  billingCycle?: string | null
  reference?: string
  charged?: string | null
  net_amount?: string | null
  currency?: string
  canRetry?: boolean
  error?: string
}

export function createIntentIdempotencyKey(prefix = 'kora'): string {
  const uid = typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  return `${prefix}-${uid}`
}

export async function processPaymentCheckout(req: CheckoutRequest, isSimulation: boolean): Promise<CheckoutInitResult> {
  if (isSimulation) {
    const sim = await apiPost<any>('/api/checkout?action=simulate-purchase', {
      purchaseKind: req.purchaseKind || 'subscription',
      planId: req.planId || 'premium',
      billing: req.billing || 'month',
      targetTitleId: req.targetTitleId,
      recipientNote: req.recipientNote
    })
    if (!sim.ok) {
      return {
        ok: false,
        error: sim.data?.error || 'Impossible d’activer cette offre en mode découverte.'
      }
    }
    const ref = `SIM-${Date.now().toString(36).toUpperCase()}`
    return {
      ok: true,
      simulated: true,
      flow: 'softpay',
      paymentId: ref,
      txId: ref,
      purchaseKind: req.purchaseKind || 'subscription',
      targetTitleId: sim.data?.title_id || req.targetTitleId || null,
      giftCode: sim.data?.gift_code || null,
      expiresAt: sim.data?.expires_at,
      status: 'SUCCESS',
      reference: ref
    }
  }

  const res = await apiPost<any>('/api/checkout', req)
  if (!res.ok) {
    return {
      ok: false,
      error: res.data?.error || 'Le paiement n’a pas pu être initialisé. Veuillez réessayer.',
      code: res.data?.code,
      otpRequired: Boolean(res.data?.otpRequired),
      otpInstructions: res.data?.otpInstructions
    }
  }

  const resolvedUrl = res.data.checkoutUrl || res.data.paymentUrl || ''
  const resolvedId = res.data.paymentId || res.data.sessionId || res.data.txId || `PAY-${Date.now().toString(36).toUpperCase()}`

  return {
    ok: true,
    flow: res.data.flow === 'hosted' ? 'hosted' : 'softpay',
    paymentId: res.data.paymentId,
    sessionId: res.data.sessionId,
    txId: resolvedId,
    purchaseKind: res.data.purchaseKind || req.purchaseKind,
    targetTitleId: res.data.targetTitleId || req.targetTitleId || null,
    giftCode: res.data.giftCode || null,
    status: 'PENDING',
    checkoutUrl: resolvedUrl,
    paymentUrl: resolvedUrl,
    requiresRedirect: Boolean(res.data.requiresRedirect && resolvedUrl),
    postOtpConfirm: Boolean(res.data.postOtpConfirm),
    idempotencyKey: res.data.idempotencyKey || req.idempotencyKey,
    reference: resolvedId
  }
}

export async function verifySaspayPayment(params: {
  paymentId?: string
  sessionId?: string
  txId?: string
}): Promise<VerifyPaymentResult> {
  const res = await apiPost<any>('/api/checkout?action=verify', params)
  if (!res.ok) {
    return {
      ok: false,
      status: 'PENDING',
      delivered: false,
      error: res.data?.error || 'Impossible de vérifier le paiement pour le moment.'
    }
  }
  return {
    ok: true,
    paymentId: res.data.paymentId,
    sessionId: res.data.sessionId,
    txId: res.data.txId || res.data.paymentId || params.txId,
    status: (res.data.status || 'PENDING') as VerifyPaymentResult['status'],
    delivered: Boolean(res.data.delivered),
    purchaseKind: res.data.purchaseKind,
    targetTitleId: res.data.targetTitleId ?? null,
    giftCode: res.data.giftCode ?? null,
    planId: res.data.planId ?? null,
    billingCycle: res.data.billingCycle ?? null,
    reference: res.data.reference || res.data.paymentId || params.txId,
    charged: res.data.charged,
    net_amount: res.data.net_amount,
    currency: res.data.currency || 'XOF',
    canRetry: Boolean(res.data.canRetry)
  }
}

export async function verifyPaymentTransaction(txId: string): Promise<VerifyPaymentResult> {
  return verifySaspayPayment({ txId })
}

export async function checkPaymentStatus(txId: string): Promise<VerifyPaymentResult> {
  const res = await apiGet<any>(`/api/checkout?action=payment-status&txId=${encodeURIComponent(txId)}`)
  if (!res.ok) {
    return {
      ok: false,
      status: 'PENDING',
      delivered: false,
      error: res.data?.error || 'Impossible de vérifier le paiement pour le moment.'
    }
  }
  return {
    ok: true,
    paymentId: res.data.paymentId,
    sessionId: res.data.sessionId,
    txId: res.data.txId || txId,
    status: (res.data.status || 'PENDING') as VerifyPaymentResult['status'],
    delivered: Boolean(res.data.delivered),
    purchaseKind: res.data.purchaseKind,
    targetTitleId: res.data.targetTitleId ?? null,
    giftCode: res.data.giftCode ?? null,
    planId: res.data.planId ?? null,
    billingCycle: res.data.billingCycle ?? null,
    reference: res.data.reference || res.data.txId || txId,
    charged: res.data.charged,
    net_amount: res.data.net_amount,
    currency: res.data.currency || 'XOF',
    canRetry: Boolean(res.data.canRetry)
  }
}

export async function confirmSaspayPaymentOtp(paymentId: string, otp: string): Promise<VerifyPaymentResult> {
  const res = await apiPost<any>('/api/checkout?action=confirm-otp', { paymentId, otp })
  if (!res.ok) {
    return {
      ok: false,
      status: 'PENDING',
      delivered: false,
      error: res.data?.error || 'Code de validation invalide.'
    }
  }
  return {
    ok: true,
    paymentId: res.data.paymentId || paymentId,
    txId: res.data.txId || res.data.paymentId || paymentId,
    status: (res.data.status || 'PENDING') as VerifyPaymentResult['status'],
    delivered: Boolean(res.data.delivered),
    purchaseKind: res.data.purchaseKind,
    targetTitleId: res.data.targetTitleId ?? null,
    giftCode: res.data.giftCode ?? null,
    planId: res.data.planId ?? null,
    billingCycle: res.data.billingCycle ?? null,
    reference: res.data.reference || paymentId
  }
}

export async function retrySaspayPayment(params: {
  paymentId: string
  idempotencyKey: string
  methods?: string[]
}): Promise<{ ok: boolean; checkoutUrl?: string; requiresRedirect?: boolean; error?: string }> {
  const res = await apiPost<any>('/api/checkout?action=retry', params)
  if (!res.ok) {
    return { ok: false, error: res.data?.error || 'Impossible de relancer ce paiement.' }
  }
  return {
    ok: true,
    checkoutUrl: res.data.checkoutUrl || res.data.paymentUrl || '',
    requiresRedirect: Boolean(res.data.requiresRedirect && (res.data.checkoutUrl || res.data.paymentUrl))
  }
}

export async function fetchSaspayConfig() {
  return apiGet<{
    configured: boolean
    webhookConfigured: boolean
    mode: 'test' | 'live' | 'unconfigured'
    catalog: Record<string, any>
  }>('/api/checkout?action=config')
}
