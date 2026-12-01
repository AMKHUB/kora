import crypto from 'node:crypto'
import { createAnonClient } from './supabaseServer.js'

// Service dédié LigdiCash (https://app.ligdicash.com).
// Tous les appels vers LigdiCash sont encapsulés ici côté serveur uniquement.
// Les clés (LIGDICASH_API_KEY, LIGDICASH_AUTH_TOKEN) ne sont jamais exposées au front-end.

export const LIGDICASH_BASE_URL = 'https://app.ligdicash.com'
export const LIGDICASH_BFF_GATE = 'kora_ligdicash_bff_gate_9f8e7d6c5b4a39281706f5e4d3c2b1a0'

// Pays & opérateurs officiellement couverts par LigdiCash
export const LIGDICASH_CATALOG = {
  BF: {
    name: 'Burkina Faso',
    currency: 'XOF',
    dialCode: '+226',
    dialDigits: '226',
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
        otpPreRequired: false,
        hint: 'Vous recevrez un écran USSD Push (ou un SMS guidé) sur votre téléphone pour valider avec votre code PIN.'
      },
      {
        code: 'ligdicash_wallet',
        label: 'Portefeuille LigdiCash',
        provider: 'LigdiCash Wallet',
        validationMode: 'wallet_otp',
        otpPreRequired: false,
        isWallet: true,
        hint: 'Un code OTP sera envoyé dans votre application LigdiCash.'
      }
    ]
  },
  ML: {
    name: 'Mali',
    currency: 'XOF',
    dialCode: '+223',
    dialDigits: '223',
    networks: [
      {
        code: 'orange_ml',
        label: 'Orange Money Mali',
        provider: 'Orange Money',
        validationMode: 'ussd_push',
        otpPreRequired: false,
        hint: 'Validez la demande sur votre téléphone ou via le code reçu par SMS.'
      },
      {
        code: 'moov_ml',
        label: 'Moov Africa Mali',
        provider: 'Moov Money',
        validationMode: 'ussd_push',
        otpPreRequired: false,
        hint: 'Validez la demande sur votre téléphone pour confirmer le paiement.'
      },
      {
        code: 'ligdicash_wallet',
        label: 'Portefeuille LigdiCash',
        provider: 'LigdiCash Wallet',
        validationMode: 'wallet_otp',
        otpPreRequired: false,
        isWallet: true,
        hint: 'Un code OTP sera envoyé dans votre application LigdiCash.'
      }
    ]
  },
  CI: {
    name: 'Côte d’Ivoire',
    currency: 'XOF',
    dialCode: '+225',
    dialDigits: '225',
    networks: [
      {
        code: 'orange_ci',
        label: 'Orange Money CI',
        provider: 'Orange Money',
        validationMode: 'otp_ussd',
        otpPreRequired: true,
        otpInstructions: 'Composez #144*82# sur votre téléphone pour obtenir votre code OTP avant de valider.'
      },
      {
        code: 'moov_ci',
        label: 'Moov Africa CI',
        provider: 'Moov Money',
        validationMode: 'ussd_push',
        otpPreRequired: false
      },
      {
        code: 'mtn_ci',
        label: 'MTN MoMo CI',
        provider: 'MTN MoMo',
        validationMode: 'ussd_push',
        otpPreRequired: false
      },
      {
        code: 'ligdicash_wallet',
        label: 'Portefeuille LigdiCash',
        provider: 'LigdiCash Wallet',
        validationMode: 'wallet_otp',
        otpPreRequired: false,
        isWallet: true
      }
    ]
  },
  SN: {
    name: 'Sénégal',
    currency: 'XOF',
    dialCode: '+221',
    dialDigits: '221',
    networks: [
      {
        code: 'orange_sn',
        label: 'Orange Money Sénégal',
        provider: 'Orange Money',
        validationMode: 'ussd_push',
        otpPreRequired: false
      },
      {
        code: 'free_sn',
        label: 'Yas / Free Money Sénégal',
        provider: 'Free Money',
        validationMode: 'ussd_push',
        otpPreRequired: false
      },
      {
        code: 'ligdicash_wallet',
        label: 'Portefeuille LigdiCash',
        provider: 'LigdiCash Wallet',
        validationMode: 'wallet_otp',
        otpPreRequired: false,
        isWallet: true
      }
    ]
  },
  NE: {
    name: 'Niger',
    currency: 'XOF',
    dialCode: '+227',
    dialDigits: '227',
    networks: [
      {
        code: 'airtel_ne',
        label: 'Airtel Money Niger',
        provider: 'Airtel Money',
        validationMode: 'ussd_push',
        otpPreRequired: false
      },
      {
        code: 'moov_ne',
        label: 'Moov Africa Niger',
        provider: 'Moov Money',
        validationMode: 'ussd_push',
        otpPreRequired: false
      },
      {
        code: 'ligdicash_wallet',
        label: 'Portefeuille LigdiCash',
        provider: 'LigdiCash Wallet',
        validationMode: 'wallet_otp',
        otpPreRequired: false,
        isWallet: true
      }
    ]
  },
  BJ: {
    name: 'Bénin',
    currency: 'XOF',
    dialCode: '+229',
    dialDigits: '229',
    networks: [
      {
        code: 'mtn_bj',
        label: 'MTN MoMo Bénin',
        provider: 'MTN MoMo',
        validationMode: 'ussd_push',
        otpPreRequired: false
      },
      {
        code: 'moov_bj',
        label: 'Moov Africa Bénin',
        provider: 'Moov Money',
        validationMode: 'ussd_push',
        otpPreRequired: false
      },
      {
        code: 'ligdicash_wallet',
        label: 'Portefeuille LigdiCash',
        provider: 'LigdiCash Wallet',
        validationMode: 'wallet_otp',
        otpPreRequired: false,
        isWallet: true
      }
    ]
  },
  TG: {
    name: 'Togo',
    currency: 'XOF',
    dialCode: '+228',
    dialDigits: '228',
    networks: [
      {
        code: 'moov_tg',
        label: 'Moov Africa Togo',
        provider: 'Moov Money',
        validationMode: 'ussd_push',
        otpPreRequired: false
      },
      {
        code: 'togocel_tg',
        label: 'Mixx by Yas / TMoney',
        provider: 'TMoney',
        validationMode: 'ussd_push',
        otpPreRequired: false
      },
      {
        code: 'ligdicash_wallet',
        label: 'Portefeuille LigdiCash',
        provider: 'LigdiCash Wallet',
        validationMode: 'wallet_otp',
        otpPreRequired: false,
        isWallet: true
      }
    ]
  },
  GN: {
    name: 'Guinée Conakry',
    currency: 'GNF',
    dialCode: '+224',
    dialDigits: '224',
    networks: [
      {
        code: 'orange_gn',
        label: 'Orange Money Guinée',
        provider: 'Orange Money',
        validationMode: 'ussd_push',
        otpPreRequired: false
      },
      {
        code: 'mtn_gn',
        label: 'MTN MoMo Guinée',
        provider: 'MTN MoMo',
        validationMode: 'ussd_push',
        otpPreRequired: false
      },
      {
        code: 'ligdicash_wallet',
        label: 'Portefeuille LigdiCash',
        provider: 'LigdiCash Wallet',
        validationMode: 'wallet_otp',
        otpPreRequired: false,
        isWallet: true
      }
    ]
  },
  CD: {
    name: 'RD Congo',
    currency: 'CDF',
    dialCode: '+243',
    dialDigits: '243',
    networks: [
      {
        code: 'orange_cd',
        label: 'Orange Money RDC',
        provider: 'Orange Money',
        validationMode: 'ussd_push',
        otpPreRequired: false
      },
      {
        code: 'airtel_cd',
        label: 'Airtel Money RDC',
        provider: 'Airtel Money',
        validationMode: 'ussd_push',
        otpPreRequired: false
      },
      {
        code: 'mpesa_cd',
        label: 'Vodacom M-Pesa RDC',
        provider: 'M-Pesa',
        validationMode: 'ussd_push',
        otpPreRequired: false
      },
      {
        code: 'ligdicash_wallet',
        label: 'Portefeuille LigdiCash',
        provider: 'LigdiCash Wallet',
        validationMode: 'wallet_otp',
        otpPreRequired: false,
        isWallet: true
      }
    ]
  }
}

export function generateTransactionId(prefix = 'KORA') {
  const cleanPrefix = String(prefix || 'KORA').replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 12) || 'KORA'
  const suffix = crypto.randomBytes(4).toString('hex').toUpperCase()
  return `${cleanPrefix}-${Date.now()}-${suffix}`
}

export function formatLigdicashAmount(value) {
  const num = Number(String(value ?? '').replace(/[^\d.]/g, ''))
  if (!Number.isFinite(num) || num <= 0) {
    throw new Error('Montant de paiement invalide.')
  }
  return Math.round(num)
}

export function formatLigdicashPhone(rawPhone, countryIso = 'ML') {
  const iso = String(countryIso || 'ML').trim().toUpperCase()
  const dialDigits = LIGDICASH_CATALOG[iso]?.dialDigits || '223'
  let digits = String(rawPhone || '').replace(/\D+/g, '')
  if (digits.startsWith('00')) digits = digits.slice(2)
  if (!digits) return ''
  if (digits.startsWith(dialDigits) && digits.length >= dialDigits.length + 7) {
    return digits
  }
  if (digits.length >= 10 && /^(221|223|224|225|226|227|228|229|243)/.test(digits)) {
    return digits
  }
  return `${dialDigits}${digits}`
}

export function splitCustomerName(fullName, email = '') {
  const clean = String(fullName || '').trim()
  if (clean) {
    const parts = clean.split(/\s+/)
    const firstname = parts[0].slice(0, 60) || 'Client'
    const lastname = (parts.slice(1).join(' ') || parts[0]).slice(0, 60) || 'Kora'
    return { firstname, lastname }
  }
  const local = String(email || 'client@kora.cinema').split('@')[0].replace(/[^a-zA-Z0-9]/g, ' ').trim()
  return { firstname: (local.split(/\s+/)[0] || 'Client').slice(0, 60), lastname: 'Kora' }
}

// Parsing robuste de custom_data dans le callback LigdiCash (tableau peuplé, [], ou "")
export function extractCallbackTransactionId(callbackData) {
  if (!callbackData || typeof callbackData !== 'object') return null

  // Priorité 1 : tableau custom_data (LigdiCash y ajoute parfois ses propres clés comme "logfile")
  if (Array.isArray(callbackData.custom_data)) {
    const entry = callbackData.custom_data.find(
      e => e && typeof e === 'object' && e.keyof_customdata === 'transaction_id' && e.valueof_customdata
    )
    if (entry?.valueof_customdata) {
      return String(entry.valueof_customdata).trim()
    }
  } else if (callbackData.custom_data && typeof callbackData.custom_data === 'object' && callbackData.custom_data.transaction_id) {
    return String(callbackData.custom_data.transaction_id).trim()
  }

  // Priorité 2 : champs racine (payouts où custom_data vaut "" ou [])
  const rootTx = String(callbackData.transaction_id || '').trim()
  if (rootTx) {
    // Si plusieurs custom fields sont concaténés par ";", récupérer le segment KORA-* ou le premier segment
    const parts = rootTx.split(';').map(s => s.trim()).filter(Boolean)
    const koraMatch = parts.find(p => p.startsWith('KORA'))
    return koraMatch || parts[0] || rootTx
  }

  const extId = String(callbackData.external_id || '').trim()
  return extId || null
}

export function normalizeLigdicashStatus(rawStatus) {
  const s = String(rawStatus || '').trim().toLowerCase()
  if (s === 'completed') return 'completed'
  if (s === 'nocompleted' || s === 'failed' || s === 'cancelled' || s === 'canceled') return 'nocompleted'
  return 'pending'
}

export function mapLigdicashStatusToUi(rawStatus) {
  const s = normalizeLigdicashStatus(rawStatus)
  if (s === 'completed') return 'SUCCESS'
  if (s === 'nocompleted') return 'FAILED'
  return 'PENDING'
}

class LigdiCashService {
  constructor() {
    this.vaultCache = null
    this.vaultCacheAt = 0
  }

  async ensureConfig() {
    const envApiKey = (process.env.LIGDICASH_API_KEY || '').trim()
    const envAuthToken = (process.env.LIGDICASH_AUTH_TOKEN || '').trim()
    if (envApiKey && envAuthToken) return this.getConfig()

    const now = Date.now()
    if (!this.vaultCache || now - this.vaultCacheAt > 60_000) {
      try {
        const anon = createAnonClient()
        if (anon) {
          const { data } = await anon.rpc('ligdicash_get_server_config', {
            p_gate_secret: LIGDICASH_BFF_GATE
          })
          if (data && typeof data === 'object') {
            this.vaultCache = data
            this.vaultCacheAt = now
          }
        }
      } catch { /* fallback env */ }
    }
    return this.getConfig()
  }

  getConfig() {
    const apiKey = (process.env.LIGDICASH_API_KEY || this.vaultCache?.api_key || '').trim()
    const authToken = (process.env.LIGDICASH_AUTH_TOKEN || this.vaultCache?.auth_token || '').trim()
    const baseUrl = (process.env.LIGDICASH_BASE_URL || this.vaultCache?.base_url || LIGDICASH_BASE_URL)
      .trim()
      .replace(/\/$/, '')
    const appUrl = (process.env.APP_URL || process.env.SITE_URL || this.vaultCache?.app_url || '')
      .trim()
      .replace(/\/$/, '')
    const storeName = (process.env.LIGDICASH_STORE_NAME || this.vaultCache?.store_name || 'Kora').trim()
    const configured = Boolean(apiKey && authToken)
    return {
      apiKey,
      authToken,
      baseUrl,
      appUrl,
      storeName,
      configured,
      mode: configured ? 'live' : 'unconfigured'
    }
  }

  _buildHeaders(cfg) {
    return {
      Apikey: cfg.apiKey,
      Authorization: `Bearer ${cfg.authToken}`,
      Accept: 'application/json',
      'Content-Type': 'application/json'
    }
  }

  async fetchWikiErrorDetail(wikiUrl, responseText) {
    if (!wikiUrl || typeof wikiUrl !== 'string' || !/^https:\/\/[a-z0-9.-]*ligdicash\.com\//i.test(wikiUrl)) {
      return null
    }
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 3500)
      const res = await fetch(wikiUrl, { signal: controller.signal })
      clearTimeout(timer)
      const rawText = await res.text()
      const needle = String(responseText || '').trim()
      let description = ''
      try {
        const parsed = JSON.parse(rawText)
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            if (Array.isArray(item?.subcodes)) {
              const found = item.subcodes.find(sc => sc?.code && needle && String(sc.code).toLowerCase() === needle.toLowerCase())
              if (found?.description) {
                description = String(found.description)
                break
              }
            }
          }
        }
      } catch {
        // Certains wikis LigdiCash renvoient un format texte/PHP var_dump : extraction douce du sous-code
        if (needle) {
          const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
          const rx = new RegExp(`${escaped}[^\\n]{0,200}`, 'i')
          const m = rawText.match(rx)
          if (m) description = m[0].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 220)
        }
      }
      return {
        wiki: wikiUrl,
        response_text: needle,
        description: description || null
      }
    } catch {
      return { wiki: wikiUrl, response_text: String(responseText || ''), description: null }
    }
  }

  async _request({ method = 'GET', path, body }) {
    const cfg = await this.ensureConfig()
    if (!cfg.configured) {
      return {
        ok: false,
        status: 503,
        errorCode: 'ligdicash_not_configured',
        error: 'Le service de paiement n’est pas encore activé. Contactez un administrateur.',
        raw: null
      }
    }

    const cleanPath = path.startsWith('/') ? path : `/${path}`
    const url = `${cfg.baseUrl}${cleanPath}`
    const headers = this._buildHeaders(cfg)

    let resp
    try {
      resp = await fetch(url, {
        method: method.toUpperCase(),
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined
      })
    } catch {
      return {
        ok: false,
        status: 502,
        errorCode: 'network_error',
        error: 'Impossible de joindre le service de paiement. Veuillez réessayer.',
        raw: null
      }
    }

    const raw = await resp.json().catch(() => ({}))

    if (!resp.ok) {
      return {
        ok: false,
        status: resp.status,
        errorCode: `http_${resp.status}`,
        error: raw?.message || raw?.response_text || `Erreur du service de paiement (${resp.status}).`,
        raw
      }
    }

    // Réponses v02 OTP : { error: false, message: "..." }
    if (typeof raw?.error === 'boolean') {
      if (raw.error) {
        return {
          ok: false,
          status: 400,
          errorCode: 'wallet_otp_error',
          error: raw.message || 'Impossible d’envoyer le code de validation.',
          raw
        }
      }
      return { ok: true, status: resp.status, data: raw, raw }
    }

    // Réponses standard v01/v02 : response_code "00" = succès, "01" = erreur
    const rc = String(raw?.response_code ?? '').trim()
    if (rc && rc !== '00') {
      const wikiDetail = await this.fetchWikiErrorDetail(raw?.wiki, raw?.response_text)
      const friendly = wikiDetail?.description
        ? `${raw.response_text || 'Échec'} — ${wikiDetail.description}`
        : (raw.response_text || raw.description || 'La transaction a été refusée par l’opérateur.')
      console.error('[LigdiCash error]', {
        path: cleanPath,
        response_code: rc,
        response_text: raw?.response_text,
        wiki: raw?.wiki,
        wikiDetail
      })
      return {
        ok: false,
        status: 422,
        errorCode: `ligdicash_${rc}`,
        error: friendly,
        wikiDetail,
        raw
      }
    }

    return { ok: true, status: resp.status, data: raw, raw }
  }

  // 1. Payin AVEC redirection : POST /pay/v01/redirect/checkout-invoice/create
  // Règle impérative LigdiCash : customer MUST être "" pour afficher tous les opérateurs !
  async createPayinInvoice({
    transactionId,
    itemName,
    itemDescription,
    amount,
    currency = 'XOF',
    description,
    customerFirstname,
    customerLastname,
    customerEmail = '',
    storeName,
    websiteUrl,
    cancelUrl,
    returnUrl,
    callbackUrl
  }) {
    const totalAmount = formatLigdicashAmount(amount)
    const cfg = await this.ensureConfig()
    const requestPayload = {
      commande: {
        invoice: {
          items: [
            {
              name: String(itemName || 'Abonnement Kora').slice(0, 100),
              description: String(itemDescription || description || 'Abonnement Kora').slice(0, 200),
              quantity: 1,
              unit_price: totalAmount,
              total_price: totalAmount
            }
          ],
          total_amount: totalAmount,
          devise: String(currency || 'XOF').trim().toUpperCase(),
          description: String(description || 'Abonnement Kora').slice(0, 200),
          customer: '',
          customer_firstname: String(customerFirstname || 'Client').slice(0, 60),
          customer_lastname: String(customerLastname || 'Kora').slice(0, 60),
          customer_email: String(customerEmail || '').trim(),
          external_id: '',
          otp: ''
        },
        store: {
          name: String(storeName || cfg.storeName || 'Kora'),
          website_url: String(websiteUrl || cfg.appUrl || 'https://kora-five-xi.vercel.app')
        },
        actions: {
          cancel_url: String(cancelUrl || ''),
          return_url: String(returnUrl || ''),
          callback_url: String(callbackUrl || '')
        },
        custom_data: {
          transaction_id: String(transactionId)
        }
      }
    }

    const res = await this._request({
      method: 'POST',
      path: '/pay/v01/redirect/checkout-invoice/create',
      body: requestPayload
    })
    return {
      ...res,
      requestPayload,
      paymentUrl: res.ok ? String(res.data?.response_text || '').trim() : '',
      token: res.ok ? String(res.data?.token || '').trim() : ''
    }
  }

  // 2a. Payin SANS redirection (LigdiCash Wallet Step 1) : GET /pay/v02/debitotp/{phone}/{amount}
  async requestWalletOtp({ phone, amount, countryIso = 'ML' }) {
    const cleanPhone = formatLigdicashPhone(phone, countryIso)
    const cleanAmount = formatLigdicashAmount(amount)
    if (!cleanPhone) {
      return { ok: false, status: 400, errorCode: 'missing_phone', error: 'Numéro de téléphone requis.' }
    }
    return this._request({
      method: 'GET',
      path: `/pay/v02/debitotp/${encodeURIComponent(cleanPhone)}/${cleanAmount}`
    })
  }

  // 2b. Payin SANS redirection (LigdiCash Wallet Step 2) : POST /pay/v02/debitwallet/withotp
  async debitWalletWithOtp({
    transactionId,
    itemName,
    itemDescription,
    amount,
    currency = 'XOF',
    description,
    phone,
    countryIso = 'ML',
    otp,
    customerFirstname,
    customerLastname,
    customerEmail = '',
    storeName,
    websiteUrl,
    callbackUrl
  }) {
    const totalAmount = formatLigdicashAmount(amount)
    const cleanPhone = formatLigdicashPhone(phone, countryIso)
    const cleanOtp = String(otp || '').trim()
    if (!cleanPhone || !cleanOtp) {
      return { ok: false, status: 400, errorCode: 'missing_otp', error: 'Numéro de téléphone et code OTP requis.' }
    }
    const cfg = await this.ensureConfig()
    const requestPayload = {
      commande: {
        invoice: {
          items: [
            {
              name: String(itemName || 'Abonnement Kora').slice(0, 100),
              description: String(itemDescription || description || 'Abonnement Kora').slice(0, 200),
              quantity: 1,
              unit_price: totalAmount,
              total_price: totalAmount
            }
          ],
          total_amount: totalAmount,
          devise: String(currency || 'XOF').trim().toUpperCase(),
          description: String(description || 'Abonnement Kora').slice(0, 200),
          customer: cleanPhone,
          customer_firstname: String(customerFirstname || 'Client').slice(0, 60),
          customer_lastname: String(customerLastname || 'Kora').slice(0, 60),
          customer_email: String(customerEmail || '').trim(),
          external_id: '',
          otp: cleanOtp
        },
        store: {
          name: String(storeName || cfg.storeName || 'Kora'),
          website_url: String(websiteUrl || cfg.appUrl || 'https://kora-five-xi.vercel.app')
        },
        actions: {
          cancel_url: '',
          return_url: '',
          callback_url: String(callbackUrl || '')
        },
        custom_data: {
          transaction_id: String(transactionId)
        }
      }
    }

    const res = await this._request({
      method: 'POST',
      path: '/pay/v02/debitwallet/withotp',
      body: requestPayload
    })
    return {
      ...res,
      requestPayload,
      token: res.ok ? String(res.data?.token || '').trim() : ''
    }
  }

  // 3. Payin SANS redirection (Orange, Moov, etc.) : POST /pay/v01/straight/checkout-invoice/create
  async createStraightPayin({
    transactionId,
    itemName,
    itemDescription,
    amount,
    currency = 'XOF',
    description,
    phone,
    countryIso = 'ML',
    otp = '',
    customerFirstname,
    customerLastname,
    customerEmail = '',
    storeName,
    websiteUrl,
    callbackUrl
  }) {
    const totalAmount = formatLigdicashAmount(amount)
    const cleanPhone = formatLigdicashPhone(phone, countryIso)
    if (!cleanPhone) {
      return { ok: false, status: 400, errorCode: 'missing_phone', error: 'Saisissez votre numéro Mobile Money.' }
    }
    const cfg = await this.ensureConfig()
    const requestPayload = {
      commande: {
        invoice: {
          items: [
            {
              name: String(itemName || 'Abonnement Kora').slice(0, 100),
              description: String(itemDescription || description || 'Abonnement Kora').slice(0, 200),
              quantity: 1,
              unit_price: totalAmount,
              total_price: totalAmount
            }
          ],
          total_amount: totalAmount,
          devise: String(currency || 'XOF').trim().toUpperCase(),
          description: String(description || 'Abonnement Kora').slice(0, 200),
          customer: cleanPhone,
          customer_firstname: String(customerFirstname || 'Client').slice(0, 60),
          customer_lastname: String(customerLastname || 'Kora').slice(0, 60),
          customer_email: String(customerEmail || '').trim(),
          external_id: '',
          otp: String(otp || '').trim()
        },
        store: {
          name: String(storeName || cfg.storeName || 'Kora'),
          website_url: String(websiteUrl || cfg.appUrl || 'https://kora-five-xi.vercel.app')
        },
        actions: {
          cancel_url: '',
          return_url: '',
          callback_url: String(callbackUrl || '')
        },
        custom_data: {
          transaction_id: String(transactionId)
        }
      }
    }

    const res = await this._request({
      method: 'POST',
      path: '/pay/v01/straight/checkout-invoice/create',
      body: requestPayload
    })
    return {
      ...res,
      requestPayload,
      token: res.ok ? String(res.data?.token || '').trim() : ''
    }
  }

  // 4. Payout vers Wallet LigdiCash : POST /pay/v01/withdrawal/create
  // topUpWallet: 1 = crédit wallet LigdiCash, 0 = crédit wallet + transfert auto vers Mobile Money lié
  async createPayout({
    transactionId,
    amount,
    description,
    phone,
    countryIso = 'ML',
    callbackUrl,
    topUpWallet = 1
  }) {
    const cleanAmount = formatLigdicashAmount(amount)
    const cleanPhone = formatLigdicashPhone(phone, countryIso)
    if (!cleanPhone) {
      return { ok: false, status: 400, errorCode: 'missing_phone', error: 'Numéro du bénéficiaire requis.' }
    }
    const requestPayload = {
      commande: {
        amount: cleanAmount,
        description: String(description || 'Reversement revenus créateur Kora Studio').slice(0, 200),
        customer: cleanPhone,
        custom_data: { transaction_id: String(transactionId) },
        callback_url: String(callbackUrl || ''),
        top_up_wallet: topUpWallet === 0 ? 0 : 1
      }
    }

    const res = await this._request({
      method: 'POST',
      path: '/pay/v01/withdrawal/create',
      body: requestPayload
    })
    return {
      ...res,
      requestPayload,
      token: res.ok ? String(res.data?.token || '').trim() : ''
    }
  }

  // 5. Payout Mobile Money direct (marchand) : POST /pay/v01/straight/payout (sans top_up_wallet)
  async createDirectPayout({
    transactionId,
    amount,
    description,
    phone,
    countryIso = 'ML',
    callbackUrl
  }) {
    const cleanAmount = formatLigdicashAmount(amount)
    const cleanPhone = formatLigdicashPhone(phone, countryIso)
    if (!cleanPhone) {
      return { ok: false, status: 400, errorCode: 'missing_phone', error: 'Numéro du bénéficiaire requis.' }
    }
    const requestPayload = {
      commande: {
        amount: cleanAmount,
        description: String(description || 'Reversement revenus créateur Kora Studio').slice(0, 200),
        customer: cleanPhone,
        custom_data: { transaction_id: String(transactionId) },
        callback_url: String(callbackUrl || '')
      }
    }

    const res = await this._request({
      method: 'POST',
      path: '/pay/v01/straight/payout',
      body: requestPayload
    })
    return {
      ...res,
      requestPayload,
      token: res.ok ? String(res.data?.token || '').trim() : ''
    }
  }

  // 6. Vérification statut Payin : GET /pay/v01/redirect/checkout-invoice/confirm/?invoiceToken={token}
  async confirmInvoice(token) {
    const cleanToken = String(token || '').trim()
    if (!cleanToken) {
      return { ok: false, status: 400, errorCode: 'missing_token', error: 'Token de transaction manquant.' }
    }
    const res = await this._request({
      method: 'GET',
      path: `/pay/v01/redirect/checkout-invoice/confirm/?invoiceToken=${encodeURIComponent(cleanToken)}`
    })
    const status = res.ok ? normalizeLigdicashStatus(res.data?.status) : 'pending'
    return {
      ...res,
      txStatus: status,
      completed: Boolean(res.ok && String(res.data?.response_code) === '00' && status === 'completed')
    }
  }

  // 7. Vérification statut Payout : GET /pay/v01/withdrawal/confirm/?withdrawalToken={token}
  async confirmWithdrawal(token) {
    const cleanToken = String(token || '').trim()
    if (!cleanToken) {
      return { ok: false, status: 400, errorCode: 'missing_token', error: 'Token de retrait manquant.' }
    }
    const res = await this._request({
      method: 'GET',
      path: `/pay/v01/withdrawal/confirm/?withdrawalToken=${encodeURIComponent(cleanToken)}`
    })
    const status = res.ok ? normalizeLigdicashStatus(res.data?.status) : 'pending'
    return {
      ...res,
      txStatus: status,
      completed: Boolean(res.ok && String(res.data?.response_code) === '00' && status === 'completed')
    }
  }

  // 8. Traitement sécurisé du Callback LigdiCash :
  // - Stocke le payload brut en base immédiatement
  // - Extrait transaction_id de custom_data / racine
  // - Récupère le token stocké à la création en DB (JAMAIS le token du callback)
  // - Re-vérifie via confirmInvoice / confirmWithdrawal
  // - Déduplique si déjà complété
  async handleCallback(payload, { storeRaw, findByTxId, onPaymentConfirmed, onPayoutConfirmed }) {
    const txId = extractCallbackTransactionId(payload)
    if (storeRaw) {
      await storeRaw(txId, payload)
    }
    if (!txId) {
      return { ok: true, ignored: true, reason: 'missing_tx_id' }
    }

    const record = await findByTxId(txId)
    if (!record || !record.found) {
      return { ok: true, ignored: true, txId, reason: 'unknown_tx_id' }
    }

    // Déduplication : ne jamais traiter deux fois une transaction déjà complétée
    if (record.already_completed) {
      return { ok: true, txId, duplicate: true }
    }

    const storedToken = String(record.token || '').trim()
    if (!storedToken) {
      return { ok: true, txId, reason: 'missing_stored_token' }
    }

    if (record.kind === 'payout') {
      const confirm = await this.confirmWithdrawal(storedToken)
      if (onPayoutConfirmed && confirm.raw) {
        await onPayoutConfirmed(txId, confirm)
      }
      return { ok: true, kind: 'payout', txId, status: confirm.txStatus, completed: confirm.completed }
    }

    const confirm = await this.confirmInvoice(storedToken)
    if (onPaymentConfirmed && confirm.raw) {
      await onPaymentConfirmed(txId, confirm)
    }
    return { ok: true, kind: 'payment', txId, status: confirm.txStatus, completed: confirm.completed }
  }
}

export const ligdicashService = new LigdiCashService()
export default ligdicashService
