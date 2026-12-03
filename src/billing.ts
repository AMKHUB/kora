// Client interne pour la facturation LigdiCash (piloté exclusivement côté serveur par /api/checkout).
// Aucune clé API ni jeton LigdiCash dans le front-end.

import { apiGet, apiPost } from './api'

export type BillingMode = 'simulation' | 'live'

export type PaymentValidationMode = 'otp_ussd' | 'ussd_push' | 'ussd_guided' | 'wallet_otp'

export type PaymentNetworkOption = {
  code: string
  label: string
  provider: string
  validationMode: PaymentValidationMode
  otpPreRequired?: boolean
  otpInstructions?: string
  isWallet?: boolean
  hint?: string
}

export type PaymentCountryOption = {
  iso: string
  name: string
  currency: string
  dialCode: string
  networks: PaymentNetworkOption[]
}

export const LIGDICASH_COUNTRIES: PaymentCountryOption[] = [
  {
    iso: 'ML',
    name: 'Mali',
    currency: 'XOF',
    dialCode: '+223',
    networks: [
      { code: 'orange_ml', label: 'Orange Money Mali', provider: 'Orange Money', validationMode: 'ussd_push', hint: 'Validez la transaction sur votre téléphone après envoi.' },
      { code: 'moov_ml', label: 'Moov Africa Mali', provider: 'Moov Money', validationMode: 'ussd_push', hint: 'Validez la transaction sur votre téléphone après envoi.' },
      { code: 'ligdicash_wallet', label: 'Portefeuille LigdiCash', provider: 'LigdiCash Wallet', validationMode: 'wallet_otp', isWallet: true, hint: 'Un code de confirmation sera envoyé dans votre application.' }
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
        validationMode: 'otp_ussd',
        otpPreRequired: true,
        otpInstructions: 'Composez *144*4*6# sur votre téléphone pour obtenir votre code OTP avant de valider.'
      },
      {
        code: 'moov_bf',
        label: 'Moov Africa Burkina',
        provider: 'Moov Money',
        validationMode: 'ussd_push',
        hint: 'Vous recevrez un écran USSD Push (ou un SMS guidé) pour valider avec votre code PIN.'
      },
      { code: 'ligdicash_wallet', label: 'Portefeuille LigdiCash', provider: 'LigdiCash Wallet', validationMode: 'wallet_otp', isWallet: true }
    ]
  },
  {
    iso: 'CI',
    name: 'Côte d’Ivoire',
    currency: 'XOF',
    dialCode: '+225',
    networks: [
      {
        code: 'orange_ci',
        label: 'Orange Money CI',
        provider: 'Orange Money',
        validationMode: 'otp_ussd',
        otpPreRequired: true,
        otpInstructions: 'Composez #144*82# sur votre téléphone pour obtenir votre code OTP avant de valider.'
      },
      { code: 'moov_ci', label: 'Moov Africa CI', provider: 'Moov Money', validationMode: 'ussd_push' },
      { code: 'mtn_ci', label: 'MTN MoMo CI', provider: 'MTN MoMo', validationMode: 'ussd_push' },
      { code: 'ligdicash_wallet', label: 'Portefeuille LigdiCash', provider: 'LigdiCash Wallet', validationMode: 'wallet_otp', isWallet: true }
    ]
  },
  {
    iso: 'SN',
    name: 'Sénégal',
    currency: 'XOF',
    dialCode: '+221',
    networks: [
      { code: 'orange_sn', label: 'Orange Money Sénégal', provider: 'Orange Money', validationMode: 'ussd_push' },
      { code: 'free_sn', label: 'Yas / Free Money Sénégal', provider: 'Free Money', validationMode: 'ussd_push' },
      { code: 'ligdicash_wallet', label: 'Portefeuille LigdiCash', provider: 'LigdiCash Wallet', validationMode: 'wallet_otp', isWallet: true }
    ]
  },
  {
    iso: 'NE',
    name: 'Niger',
    currency: 'XOF',
    dialCode: '+227',
    networks: [
      { code: 'airtel_ne', label: 'Airtel Money Niger', provider: 'Airtel Money', validationMode: 'ussd_push' },
      { code: 'moov_ne', label: 'Moov Africa Niger', provider: 'Moov Money', validationMode: 'ussd_push' },
      { code: 'ligdicash_wallet', label: 'Portefeuille LigdiCash', provider: 'LigdiCash Wallet', validationMode: 'wallet_otp', isWallet: true }
    ]
  },
  {
    iso: 'BJ',
    name: 'Bénin',
    currency: 'XOF',
    dialCode: '+229',
    networks: [
      { code: 'mtn_bj', label: 'MTN MoMo Bénin', provider: 'MTN MoMo', validationMode: 'ussd_push' },
      { code: 'moov_bj', label: 'Moov Africa Bénin', provider: 'Moov Money', validationMode: 'ussd_push' },
      { code: 'ligdicash_wallet', label: 'Portefeuille LigdiCash', provider: 'LigdiCash Wallet', validationMode: 'wallet_otp', isWallet: true }
    ]
  },
  {
    iso: 'TG',
    name: 'Togo',
    currency: 'XOF',
    dialCode: '+228',
    networks: [
      { code: 'moov_tg', label: 'Moov Africa Togo', provider: 'Moov Money', validationMode: 'ussd_push' },
      { code: 'togocel_tg', label: 'Mixx by Yas / TMoney', provider: 'TMoney', validationMode: 'ussd_push' },
      { code: 'ligdicash_wallet', label: 'Portefeuille LigdiCash', provider: 'LigdiCash Wallet', validationMode: 'wallet_otp', isWallet: true }
    ]
  },
  {
    iso: 'GN',
    name: 'Guinée Conakry',
    currency: 'GNF',
    dialCode: '+224',
    networks: [
      { code: 'orange_gn', label: 'Orange Money Guinée', provider: 'Orange Money', validationMode: 'ussd_push' },
      { code: 'mtn_gn', label: 'MTN MoMo Guinée', provider: 'MTN MoMo', validationMode: 'ussd_push' },
      { code: 'ligdicash_wallet', label: 'Portefeuille LigdiCash', provider: 'LigdiCash Wallet', validationMode: 'wallet_otp', isWallet: true }
    ]
  },
  {
    iso: 'CD',
    name: 'RD Congo',
    currency: 'CDF',
    dialCode: '+243',
    networks: [
      { code: 'orange_cd', label: 'Orange Money RDC', provider: 'Orange Money', validationMode: 'ussd_push' },
      { code: 'airtel_cd', label: 'Airtel Money RDC', provider: 'Airtel Money', validationMode: 'ussd_push' },
      { code: 'mpesa_cd', label: 'Vodacom M-Pesa RDC', provider: 'M-Pesa', validationMode: 'ussd_push' },
      { code: 'ligdicash_wallet', label: 'Portefeuille LigdiCash', provider: 'LigdiCash Wallet', validationMode: 'wallet_otp', isWallet: true }
    ]
  }
]

export type CheckoutFlow = 'redirect' | 'straight' | 'wallet'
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
  flow: CheckoutFlow
}

export type CheckoutInitResult =
  | {
      ok: true
      simulated?: boolean
      flow: CheckoutFlow
      txId: string
      purchaseKind?: PurchaseKind
      targetTitleId?: number | null
      giftCode?: string | null
      expiresAt?: string
      status: 'PENDING' | 'SUCCESS'
      paymentUrl?: string
      requiresRedirect?: boolean
      reference: string
    }
  | {
      ok: false
      error: string
      code?: string
      txId?: string
    }

export type VerifyPaymentResult = {
  ok: boolean
  txId?: string
  status: 'PENDING' | 'SUCCESS' | 'FAILED'
  ligdicashStatus?: 'pending' | 'completed' | 'nocompleted'
  delivered: boolean
  purchaseKind?: PurchaseKind
  targetTitleId?: number | null
  giftCode?: string | null
  planId?: string | null
  billingCycle?: string | null
  reference?: string
  charged?: string | null
  currency?: string
  operatorName?: string | null
  error?: string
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
      flow: 'redirect',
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
      error: res.data.error || 'Le paiement n’a pas pu être initialisé. Veuillez réessayer.',
      code: res.data.code,
      txId: res.data.txId
    }
  }

  return {
    ok: true,
    flow: (res.data.flow || req.flow) as CheckoutFlow,
    txId: res.data.txId,
    purchaseKind: res.data.purchaseKind || req.purchaseKind,
    targetTitleId: res.data.targetTitleId || req.targetTitleId || null,
    giftCode: res.data.giftCode || null,
    status: 'PENDING',
    paymentUrl: res.data.paymentUrl || '',
    requiresRedirect: Boolean(res.data.requiresRedirect && res.data.paymentUrl),
    reference: res.data.txId
  }
}

export async function requestLigdicashWalletOtp(params: {
  purchaseKind?: PurchaseKind
  planId?: 'pass_24h' | 'pass_weekend' | 'premium' | 'family'
  billing?: '24h' | 'weekend' | 'month' | 'year'
  targetTitleId?: number
  customerRef: string
  countryIso: string
}): Promise<{ ok: boolean; message?: string; error?: string }> {
  const res = await apiPost<any>('/api/checkout?action=wallet-otp', params)
  if (!res.ok) {
    return { ok: false, error: res.data.error || 'Impossible d’envoyer le code de validation.' }
  }
  return { ok: true, message: res.data.message || 'Code de validation envoyé.' }
}

export async function checkPaymentStatus(txId: string): Promise<VerifyPaymentResult> {
  const res = await apiGet<any>(`/api/checkout?action=payment-status&txId=${encodeURIComponent(txId)}`)
  if (!res.ok) {
    return {
      ok: false,
      status: 'PENDING',
      delivered: false,
      error: res.data.error || 'Impossible de vérifier le paiement pour le moment.'
    }
  }
  return {
    ok: true,
    txId: res.data.txId || txId,
    status: (res.data.status || 'PENDING') as VerifyPaymentResult['status'],
    ligdicashStatus: res.data.ligdicashStatus,
    delivered: Boolean(res.data.delivered),
    purchaseKind: res.data.purchaseKind,
    targetTitleId: res.data.targetTitleId ?? null,
    giftCode: res.data.giftCode ?? null,
    planId: res.data.planId ?? null,
    billingCycle: res.data.billingCycle ?? null,
    reference: res.data.txId || txId,
    charged: res.data.charged,
    currency: res.data.currency || 'XOF',
    operatorName: res.data.operatorName || null
  }
}

export async function verifyPaymentTransaction(txId: string): Promise<VerifyPaymentResult> {
  const res = await apiPost<any>('/api/checkout?action=verify', { txId })
  if (!res.ok) {
    return {
      ok: false,
      status: 'PENDING',
      delivered: false,
      error: res.data.error || 'Impossible de vérifier le paiement pour le moment.'
    }
  }
  return {
    ok: true,
    txId: res.data.txId || txId,
    status: (res.data.status || 'PENDING') as VerifyPaymentResult['status'],
    ligdicashStatus: res.data.ligdicashStatus,
    delivered: Boolean(res.data.delivered),
    purchaseKind: res.data.purchaseKind,
    targetTitleId: res.data.targetTitleId ?? null,
    giftCode: res.data.giftCode ?? null,
    planId: res.data.planId ?? null,
    billingCycle: res.data.billingCycle ?? null,
    reference: res.data.reference || res.data.txId || txId,
    charged: res.data.charged,
    currency: res.data.currency || 'XOF',
    operatorName: res.data.operatorName || null
  }
}

export async function fetchPaymentConfig() {
  return apiGet<{
    configured: boolean
    mode: 'live' | 'unconfigured'
    catalog: Record<string, any>
  }>('/api/checkout?action=config')
}
