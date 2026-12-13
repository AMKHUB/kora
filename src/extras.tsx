import { useEffect, useRef, useState } from 'react'
import { apiGet, apiPost } from './api'
import {
  confirmSaspayPaymentOtp,
  createIntentIdempotencyKey,
  processPaymentCheckout,
  SASPAY_COUNTRIES,
  verifySaspayPayment
} from './billing'
import { Item, useApp } from './store'
import { BrandLogo, Card, Icon, Modal, Poster, ProfileAvatar, Select } from './ui'

export function buildShareLink(itemId: number): string {
  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://kora-five-xi.vercel.app'
  return `${origin}/s/${itemId}`
}

export function openWhatsAppShare(text: string): void {
  const url = `https://wa.me/?text=${encodeURIComponent(text)}`
  window.open(url, '_blank', 'noopener,noreferrer')
}

export function shareTitleOnWhatsApp(item: Item): void {
  const link = buildShareLink(item.id)
  const msg = `🎬 Regarde « ${item.title} » (${item.country}, ${item.year}) sur Kora :\n${link}`
  openWhatsAppShare(msg)
}

/* ============================================================================
   FEATURE 1 : LOCATION À LA SÉANCE (48 HEURES — TVOD & AVANT-PREMIÈRE)
   ============================================================================ */
const PENDING_RENTAL_KEY = 'kora-pending-saspay-rental'

type PendingRentalState = {
  titleId: number
  txId: string
  paymentId?: string
  sessionId?: string
  checkoutUrl?: string
  postOtpConfirm?: boolean
}

export function RentalCheckoutModal({
  item,
  open,
  onClose
}: {
  item: Item
  open: boolean
  onClose: () => void
}) {
  const { billingSimulation, addRentalLocal, toast, requireAuth } = useApp()
  const price = item.rentalPriceXof && item.rentalPriceXof > 0 ? item.rentalPriceXof : 500
  const [flowMode, setFlowMode] = useState<'softpay' | 'hosted'>('softpay')
  const [countryIso, setCountryIso] = useState('ML')
  const [networkCode, setNetworkCode] = useState('orange_ml')
  const [payInput, setPayInput] = useState('')
  const [otpCode, setOtpCode] = useState('')
  const [postOtpCode, setPostOtpCode] = useState('')
  const [forcePreOtp, setForcePreOtp] = useState(false)
  const [serverOtpHint, setServerOtpHint] = useState('')
  const intentKeyRef = useRef<string>(createIntentIdempotencyKey('rent'))
  const [pendingRental, setPendingRental] = useState<PendingRentalState | null>(() => {
    try {
      const raw = sessionStorage.getItem(PENDING_RENTAL_KEY)
      const parsed = raw ? JSON.parse(raw) : null
      return parsed && parsed.titleId === item.id ? parsed : null
    } catch {
      return null
    }
  })
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [info, setInfo] = useState('')

  const activeCountry = SASPAY_COUNTRIES.find(c => c.iso === countryIso) || SASPAY_COUNTRIES[0]
  const isCardNet = networkCode === 'card'
  const activeNet = isCardNet
    ? { code: 'card', label: 'Carte bancaire (Visa / Mastercard)', provider: 'Carte bancaire' }
    : (activeCountry.networks.find(n => n.code === networkCode) || activeCountry.networks[0])
  const needsPreOtp = flowMode === 'softpay' && !isCardNet && (Boolean(activeNet && 'otpPreRequired' in activeNet && activeNet.otpPreRequired) || forcePreOtp)

  const savePendingRental = (next: PendingRentalState | null) => {
    setPendingRental(next)
    try {
      if (next) sessionStorage.setItem(PENDING_RENTAL_KEY, JSON.stringify(next))
      else sessionStorage.removeItem(PENDING_RENTAL_KEY)
    } catch { /* ignoré */ }
  }

  useEffect(() => {
    if (!pendingRental || pendingRental.titleId !== item.id) return
    let active = true
    ;(async () => {
      const ver = await verifySaspayPayment({
        paymentId: pendingRental.paymentId,
        sessionId: pendingRental.sessionId,
        txId: pendingRental.txId
      })
      if (!active) return
      if (ver.ok && ver.status === 'SUCCESS' && ver.delivered) {
        addRentalLocal(item.id)
        savePendingRental(null)
        toast(`« ${item.title} » est débloqué pendant 48 heures !`, 'ok')
      }
    })()
    return () => { active = false }
  }, [item.id])

  const submitRental = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!requireAuth('louer ce titre')) return
    setBusy(true); setErr(''); setInfo('')
    const res = await processPaymentCheckout({
      purchaseKind: 'rental',
      targetTitleId: item.id,
      provider: activeNet?.provider || 'Mobile Money',
      customerRef: flowMode === 'hosted' ? '' : payInput.trim(),
      countryIso,
      networkCode: flowMode === 'hosted' ? 'hosted' : networkCode,
      otp: needsPreOtp ? otpCode.trim() : undefined,
      flow: flowMode,
      idempotencyKey: intentKeyRef.current
    }, billingSimulation)
    setBusy(false)

    if (!res.ok) {
      if (res.otpRequired) {
        setForcePreOtp(true)
        if (res.otpInstructions) setServerOtpHint(res.otpInstructions)
      }
      setErr(res.error)
      return
    }

    intentKeyRef.current = createIntentIdempotencyKey('rent')

    if (res.simulated || res.status === 'SUCCESS') {
      addRentalLocal(item.id, res.expiresAt)
      toast(`Location 48h activée pour « ${item.title} » !`, 'ok')
      onClose()
      return
    }

    const url = res.checkoutUrl || res.paymentUrl || ''
    const nextState: PendingRentalState = {
      titleId: item.id,
      txId: res.txId,
      paymentId: res.paymentId,
      sessionId: res.sessionId,
      checkoutUrl: url,
      postOtpConfirm: Boolean(res.postOtpConfirm)
    }
    savePendingRental(nextState)

    if (res.requiresRedirect && url) {
      window.location.assign(url)
      return
    }
    if (res.postOtpConfirm) {
      setInfo('Saisissez le code reçu par SMS pour valider votre location.')
      return
    }
    setInfo('Confirmez sur votre téléphone puis cliquez sur « Vérifier ma location ».')
  }

  const confirmRentalPostOtp = async () => {
    if (!pendingRental?.paymentId || !postOtpCode.trim()) return
    setBusy(true); setErr(''); setInfo('Validation du code…')
    const ver = await confirmSaspayPaymentOtp(pendingRental.paymentId, postOtpCode.trim())
    setBusy(false)
    if (!ver.ok) {
      setInfo('')
      setErr(ver.error || 'Code invalide.')
      return
    }
    if (ver.status === 'SUCCESS' && ver.delivered) {
      addRentalLocal(item.id)
      savePendingRental(null)
      setPostOtpCode('')
      toast(`« ${item.title} » est débloqué pendant 48 heures !`, 'ok')
      onClose()
      return
    }
    setInfo('Code transmis. Cliquez sur « Vérifier ma location ».')
  }

  const verifyRentalNow = async () => {
    if (!pendingRental) return
    setBusy(true); setErr(''); setInfo('Vérification en cours…')
    const ver = await verifySaspayPayment({
      paymentId: pendingRental.paymentId,
      sessionId: pendingRental.sessionId,
      txId: pendingRental.txId
    })
    setBusy(false)
    if (ver.ok && ver.status === 'SUCCESS' && ver.delivered) {
      addRentalLocal(item.id)
      toast(`« ${item.title} » est débloqué pendant 48 heures !`, 'ok')
      savePendingRental(null)
      onClose()
      return
    }
    if (ver.status === 'FAILED' || ver.status === 'CANCELLED' || ver.status === 'EXPIRED') {
      setInfo('')
      setErr('Le paiement n’a pas abouti. Vous pouvez choisir un autre moyen.')
      return
    }
    setInfo('Toujours en attente de validation sur votre téléphone.')
  }

  return (
    <Modal open={open} onClose={onClose} title={`Louer « ${item.title} » (48 h)`} maxWidth={520}>
      {pendingRental ? (
        <div className="form">
          <p className="mu">Référence : <strong>{pendingRental.txId}</strong></p>
          {pendingRental.postOtpConfirm && pendingRental.paymentId && (
            <div className="gift-redeem-row">
              <input
                className="field"
                inputMode="numeric"
                placeholder="Code OTP reçu"
                value={postOtpCode}
                onChange={e => setPostOtpCode(e.target.value)}
              />
              <button type="button" className="btn p" disabled={busy || !postOtpCode.trim()} onClick={confirmRentalPostOtp}>
                Valider
              </button>
            </div>
          )}
          {info && <p className="status-box">{info}</p>}
          {err && <p className="err-msg">{err}</p>}
          <div className="btns">
            <button type="button" className="btn p" disabled={busy} onClick={verifyRentalNow}>
              <Icon n="check" s={18} />
              {busy ? 'Vérification…' : 'Vérifier ma location'}
            </button>
            {pendingRental.checkoutUrl && <a className="btn" href={pendingRental.checkoutUrl}>Page de paiement</a>}
            <button type="button" className="btn" onClick={() => { savePendingRental(null); setErr(''); setInfo('') }}>Autre moyen</button>
          </div>
        </div>
      ) : (
        <form className="form" onSubmit={submitRental}>
          <div className="checkout-summary">
            <div>
              <strong>Accès illimité pendant 48 heures</strong>
              <small className="mu">Sans publicité · Full HD · Aucun abonnement requis</small>
            </div>
            <strong className="checkout-price">{price.toLocaleString('fr-FR')} FCFA</strong>
          </div>

          {!billingSimulation && (
            <>
              <div className="chips" role="radiogroup">
                <button type="button" className={'chip' + (flowMode === 'softpay' ? ' on' : '')} onClick={() => setFlowMode('softpay')}>
                  Mobile Money / Carte direct
                </button>
                <button type="button" className={'chip' + (flowMode === 'hosted' ? ' on' : '')} onClick={() => setFlowMode('hosted')}>
                  Page de paiement SasPay
                </button>
              </div>

              {flowMode === 'softpay' && (
                <>
                  <div className="inline">
                    <label>Pays
                      <Select value={countryIso} onChange={e => {
                        const iso = e.target.value
                        setCountryIso(iso)
                        intentKeyRef.current = createIntentIdempotencyKey('rent')
                        const c = SASPAY_COUNTRIES.find(x => x.iso === iso)
                        if (c?.networks[0] && networkCode !== 'card') setNetworkCode(c.networks[0].code)
                      }}>
                        {SASPAY_COUNTRIES.map(c => <option key={c.iso} value={c.iso}>{c.name} ({c.dialCode})</option>)}
                      </Select>
                    </label>
                    <label>Moyen de paiement
                      <Select value={networkCode} onChange={e => {
                        setNetworkCode(e.target.value)
                        intentKeyRef.current = createIntentIdempotencyKey('rent')
                        setForcePreOtp(false)
                        setServerOtpHint('')
                      }}>
                        {activeCountry.networks.map(n => <option key={n.code} value={n.code}>{n.label}</option>)}
                        <option value="card">Carte bancaire (Visa / Mastercard)</option>
                      </Select>
                    </label>
                  </div>
                  {!isCardNet && (
                    <>
                      <label>Numéro Mobile Money
                        <input className="field" required inputMode="tel" placeholder={`${activeCountry.dialCode} 76 00 00 00`} value={payInput} onChange={e => setPayInput(e.target.value)} />
                      </label>
                      {needsPreOtp && (
                        <label>
                          Code de validation
                          {(serverOtpHint || ('otpInstructions' in activeNet && activeNet.otpInstructions)) && (
                            <small className="mu">{serverOtpHint || ('otpInstructions' in activeNet ? activeNet.otpInstructions : '')}</small>
                          )}
                          <input className="field" required inputMode="numeric" value={otpCode} onChange={e => setOtpCode(e.target.value)} placeholder="123456" />
                        </label>
                      )}
                    </>
                  )}
                </>
              )}
            </>
          )}

          {info && <p className="status-box">{info}</p>}
          {err && <p className="err-msg">{err}</p>}

          <div className="btns">
            <button type="button" className="btn" onClick={onClose}>Annuler</button>
            <button type="submit" className="btn p" disabled={busy}>
              <Icon n="play" s={18} />
              {busy
                ? 'Activation…'
                : billingSimulation
                  ? 'Débloquer gratuitement (découverte)'
                  : `Payer ${price.toLocaleString('fr-FR')} FCFA`}
            </button>
          </div>
        </form>
      )}
    </Modal>
  )
}

/* ============================================================================
   FEATURE 3 : CARTES CADEAUX DIASPORA & PARRAINAGE WHATSAPP
   ============================================================================ */
const GIFT_OFFERS = [
  { id: 'pass_weekend', billing: 'weekend' as const, label: 'Pass Week-end (72h)', days: 3, priceXof: 500 },
  { id: 'premium', billing: 'month' as const, label: '1 mois Kora Premium', days: 30, priceXof: 2500 },
  { id: 'family', billing: 'month' as const, label: '1 mois Famille & Cinéma (4 écrans)', days: 30, priceXof: 4500 }
]

const PENDING_GIFT_KEY = 'kora-pending-saspay-gift'

type PendingGiftState = {
  txId: string
  sessionId?: string
  paymentId?: string
  giftCode: string
  planId: string
  days: number
  priceXof: number
  recipientNote?: string
  checkoutUrl?: string
}

export function GiftAndReferralSection() {
  const {
    st,
    session,
    billingSimulation,
    redeemGiftCode,
    applyReferralCode,
    addGiftCodeLocal,
    toast,
    requireAuth
  } = useApp()

  const [codeInput, setCodeInput] = useState('')
  const [redeemBusy, setRedeemBusy] = useState(false)
  const [redeemErr, setRedeemErr] = useState('')

  const [giftOfferIdx, setGiftOfferIdx] = useState(1)
  const [recipientNote, setRecipientNote] = useState('')
  const [giftBusy, setGiftBusy] = useState(false)
  const [createdCode, setCreatedCode] = useState('')
  const [pendingGift, setPendingGift] = useState<PendingGiftState | null>(() => {
    try {
      const raw = sessionStorage.getItem(PENDING_GIFT_KEY)
      return raw ? JSON.parse(raw) : null
    } catch {
      return null
    }
  })

  const [friendCode, setFriendCode] = useState('')
  const [refBusy, setRefBusy] = useState(false)
  const [refMsg, setRefMsg] = useState('')
  const [refErr, setRefErr] = useState('')

  const selectedGift = GIFT_OFFERS[giftOfferIdx] || GIFT_OFFERS[1]
  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://kora-five-xi.vercel.app'

  const savePendingGift = (next: PendingGiftState | null) => {
    setPendingGift(next)
    try {
      if (next) sessionStorage.setItem(PENDING_GIFT_KEY, JSON.stringify(next))
      else sessionStorage.removeItem(PENDING_GIFT_KEY)
    } catch { /* ignoré */ }
  }

  const verifyPendingGift = async (g: PendingGiftState) => {
    setGiftBusy(true)
    const ver = await verifySaspayPayment({
      paymentId: g.paymentId,
      sessionId: g.sessionId,
      txId: g.txId
    })
    setGiftBusy(false)
    if (ver.ok && ver.status === 'SUCCESS' && ver.delivered) {
      const finalCode = ver.giftCode || g.giftCode
      setCreatedCode(finalCode)
      if (g.recipientNote) setRecipientNote(g.recipientNote)
      addGiftCodeLocal({
        code: finalCode,
        planId: g.planId,
        durationDays: g.days,
        amountXof: g.priceXof,
        recipientNote: g.recipientNote || undefined,
        status: 'active',
        createdAt: new Date().toISOString()
      })
      savePendingGift(null)
      toast(`Carte cadeau ${finalCode} prête à partager !`, 'ok')
    } else if (ver.status === 'FAILED' || ver.status === 'CANCELLED' || ver.status === 'EXPIRED') {
      savePendingGift(null)
      toast('Le paiement de la carte cadeau n’a pas abouti.', 'err')
    }
  }

  useEffect(() => {
    if (!pendingGift) return
    verifyPendingGift(pendingGift)
  }, [])

  const onRedeem = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!codeInput.trim()) return
    setRedeemBusy(true); setRedeemErr('')
    const r = await redeemGiftCode(codeInput.trim())
    setRedeemBusy(false)
    if (!r.ok) setRedeemErr(r.error || 'Code invalide.')
    else setCodeInput('')
  }

  const buyGift = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!requireAuth('offrir une carte cadeau Kora')) return
    setGiftBusy(true)
    const res = await processPaymentCheckout({
      purchaseKind: 'gift',
      planId: selectedGift.id as any,
      billing: selectedGift.billing,
      recipientNote: recipientNote.trim(),
      flow: 'hosted'
    }, billingSimulation)
    setGiftBusy(false)

    if (!res.ok) {
      toast(res.error, 'err')
      return
    }
    const targetUrl = res.checkoutUrl || res.paymentUrl || ''
    if (targetUrl && !res.simulated) {
      savePendingGift({
        txId: res.txId,
        sessionId: res.sessionId,
        paymentId: res.paymentId,
        giftCode: res.giftCode || '',
        planId: selectedGift.id,
        days: selectedGift.days,
        priceXof: selectedGift.priceXof,
        recipientNote: recipientNote.trim() || undefined,
        checkoutUrl: targetUrl
      })
      window.location.assign(targetUrl)
      return
    }
    if (res.giftCode) {
      setCreatedCode(res.giftCode)
      addGiftCodeLocal({
        code: res.giftCode,
        planId: selectedGift.id,
        durationDays: selectedGift.days,
        amountXof: billingSimulation ? 0 : selectedGift.priceXof,
        recipientNote: recipientNote.trim() || undefined,
        status: 'active',
        createdAt: new Date().toISOString()
      })
      toast(`Code cadeau ${res.giftCode} généré !`, 'ok')
    }
  }

  const sendGiftWhatsApp = (code: string, note?: string) => {
    const header = note ? `🎁 ${note}\n\n` : '🎁 Je t’offre un accès cinéma sur Kora !\n\n'
    const text = `${header}Active ton code cadeau *${code}* sur ${origin}/#/abonnement pour regarder films et séries africains sans publicité.`
    openWhatsAppShare(text)
  }

  const shareReferralWhatsApp = () => {
    if (!st.referralCode) return
    const text = `🎬 Rejoins-moi sur Kora (films & séries d’Afrique) ! Entre mon code d’invitation *${st.referralCode}* sur ${origin}/#/abonnement pour recevoir *3 jours Kora Premium offerts* !`
    openWhatsAppShare(text)
  }

  const onApplyReferral = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!friendCode.trim()) return
    setRefBusy(true); setRefErr(''); setRefMsg('')
    const r = await applyReferralCode(friendCode.trim())
    setRefBusy(false)
    if (!r.ok) setRefErr(r.error || 'Code invalide.')
    else {
      setRefMsg(r.message || 'Bonus activé !')
      setFriendCode('')
    }
  }

  return (
    <div className="gift-ref-grid">
      {/* 1. Utiliser ou Offrir une Carte Cadeau (Diaspora & Kiosques) */}
      <section className="panel">
        <div className="panel-head">
          <div>
            <h2><Icon n="gift" s={20} /> Cartes prépayées & Cadeaux Diaspora</h2>
            <p className="mu">Activez un code reçu sur WhatsApp ou offrez Kora à votre famille au pays.</p>
          </div>
        </div>

        <form className="gift-redeem-row" onSubmit={onRedeem}>
          <input
            className="field"
            placeholder="Code reçu (ex. KORA-ABCD-2345)"
            value={codeInput}
            onChange={e => setCodeInput(e.target.value.toUpperCase())}
            aria-label="Saisir un code cadeau Kora"
          />
          <button type="submit" className="btn p" disabled={redeemBusy || !codeInput.trim()}>
            {redeemBusy ? 'Activation…' : 'Activer le code'}
          </button>
        </form>
        {redeemErr && <p className="err-msg">{redeemErr}</p>}

        <hr className="soft-sep" />

        <form className="form" onSubmit={buyGift}>
          <strong>Offrir un code Kora sur WhatsApp</strong>
          <div className="chips">
            {GIFT_OFFERS.map((g, idx) => (
              <button
                key={g.id}
                type="button"
                className={'chip' + (giftOfferIdx === idx ? ' on' : '')}
                onClick={() => setGiftOfferIdx(idx)}
              >
                {g.label} · {g.priceXof.toLocaleString('fr-FR')} FCFA
              </button>
            ))}
          </div>
          <input
            className="field"
            placeholder="Petit mot pour le bénéficiaire (ex. Bon film la famille !)"
            value={recipientNote}
            onChange={e => setRecipientNote(e.target.value)}
            maxLength={120}
          />
          <div className="btns flush">
            <button type="submit" className="btn p" disabled={giftBusy}>
              <Icon n="gift" s={17} />
              {giftBusy
                ? 'Création du code…'
                : billingSimulation
                  ? `Générer un code cadeau gratuit (${selectedGift.label})`
                  : `Acheter et offrir · ${selectedGift.priceXof.toLocaleString('fr-FR')} FCFA`}
            </button>
          </div>
        </form>

        {pendingGift && !createdCode && (
          <div className="gift-ready-box">
            <div>
              <small className="mu">Carte cadeau en attente de confirmation</small>
              <strong>Réf. {pendingGift.txId}</strong>
            </div>
            <div className="btns flush">
              <button type="button" className="btn p" disabled={giftBusy} onClick={() => verifyPendingGift(pendingGift)}>
                {giftBusy ? 'Vérification…' : 'Vérifier ma carte cadeau'}
              </button>
              <button type="button" className="btn" disabled={giftBusy} onClick={() => savePendingGift(null)}>
                Fermer
              </button>
            </div>
          </div>
        )}

        {createdCode && (
          <div className="gift-ready-box">
            <div>
              <small className="mu">Code prêt à envoyer</small>
              <strong className="gift-code-pill">{createdCode}</strong>
            </div>
            <button type="button" className="btn wa-btn" onClick={() => sendGiftWhatsApp(createdCode, recipientNote)}>
              <Icon n="whatsapp" s={17} />
              Envoyer sur WhatsApp
            </button>
          </div>
        )}

        {session && st.giftCodes.length > 0 && (
          <div className="gift-history">
            <small className="mu">Vos codes cadeaux créés ({st.giftCodes.length})</small>
            {st.giftCodes.slice(0, 5).map(g => (
              <div key={g.code} className="gift-hist-row">
                <code>{g.code}</code>
                <span className={g.status === 'redeemed' || (g.status as string) === 'pending_payment' ? 'pill-spec' : 'pill-ok'}>
                  {g.status === 'redeemed' ? 'Utilisé' : (g.status as string) === 'pending_payment' ? 'En attente' : 'Prêt à offrir'}
                </span>
                {g.status === 'active' && (
                  <button type="button" className="lnk small-lnk" onClick={() => sendGiftWhatsApp(g.code, g.recipientNote)}>
                    Partager WhatsApp
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 2. Parrainage WhatsApp */}
      <section className="panel">
        <div className="panel-head">
          <div>
            <h2><Icon n="whatsapp" s={20} /> Parrainage WhatsApp</h2>
            <p className="mu">Invitez un proche : il reçoit <strong>3 jours Premium</strong> et vous gagnez <strong>7 jours offerts</strong>.</p>
          </div>
        </div>

        {session && st.referralCode ? (
          <div className="gift-ready-box">
            <div>
              <small className="mu">Votre code d’invitation personnel</small>
              <strong className="gift-code-pill">{st.referralCode}</strong>
            </div>
            <div className="btns flush">
              <button type="button" className="btn wa-btn" onClick={shareReferralWhatsApp}>
                <Icon n="whatsapp" s={17} />
                Inviter sur WhatsApp
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  navigator.clipboard?.writeText(st.referralCode).then(
                    () => toast('Code parrain copié !', 'ok'),
                    () => {}
                  )
                }}
              >
                Copier
              </button>
            </div>
          </div>
        ) : (
          <p className="mu">Connectez-vous pour obtenir votre lien de parrainage personnel.</p>
        )}

        <hr className="soft-sep" />

        <form className="gift-redeem-row" onSubmit={onApplyReferral}>
          <input
            className="field"
            placeholder="Code reçu d’un ami (ex. AMI-8F2C1A)"
            value={friendCode}
            onChange={e => setFriendCode(e.target.value.toUpperCase())}
            aria-label="Saisir un code parrain"
          />
          <button type="submit" className="btn" disabled={refBusy || !friendCode.trim()}>
            {refBusy ? 'Validation…' : 'Valider l’invitation'}
          </button>
        </form>
        {refMsg && <p className="status-box">{refMsg}</p>}
        {refErr && <p className="err-msg">{refErr}</p>}
      </section>
    </div>
  )
}

/* ============================================================================
   FEATURE 4 : FLUX VERTICAL « EXTRAITS » (FORMAT REELS / TIKTOK)
   ============================================================================ */
export function ShortsFeed() {
  const { items, profile, toggleList, session, toast } = useApp()
  const feedItems = items.slice(0, 20)
  const [activeIdx, setActiveIdx] = useState(0)
  const [muted, setMuted] = useState(true)
  const containerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const root = containerRef.current
    if (!root) return
    const slides = Array.from(root.querySelectorAll<HTMLElement>('[data-short-idx]'))
    if (!slides.length) return
    const obs = new IntersectionObserver(
      entries => {
        for (const entry of entries) {
          if (entry.isIntersecting && entry.intersectionRatio >= 0.6) {
            const idx = Number((entry.target as HTMLElement).dataset.shortIdx || 0)
            setActiveIdx(idx)
          }
        }
      },
      { root, threshold: [0.65] }
    )
    slides.forEach(s => obs.observe(s))
    return () => obs.disconnect()
  }, [feedItems.length])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const root = containerRef.current
      if (!root) return
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        const next = Math.min(feedItems.length - 1, activeIdx + 1)
        root.children[next]?.scrollIntoView({ behavior: 'smooth' })
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        const prev = Math.max(0, activeIdx - 1)
        root.children[prev]?.scrollIntoView({ behavior: 'smooth' })
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [activeIdx, feedItems.length])

  if (!feedItems.length) {
    return (
      <div className="page">
        <h1>Extraits</h1>
        <p className="mu">Chargement des extraits du catalogue Kora…</p>
      </div>
    )
  }

  return (
    <div className="shorts-shell" ref={containerRef} aria-label="Flux vertical d’extraits Kora">
      {feedItems.map((it, idx) => {
        const isCurrent = idx === activeIdx
        const inList = Boolean(session && profile.list.includes(it.id))
        const previewVideo = it.clipUrl || it.trailer || ''
        return (
          <section key={it.id} className="short-slide" data-short-idx={idx}>
            <div className="short-stage">
              <Poster item={it} />
              {isCurrent && previewVideo && (
                <video
                  className="short-video"
                  src={previewVideo}
                  autoPlay
                  loop
                  playsInline
                  muted={muted}
                />
              )}
              <div className="short-gradient" aria-hidden="true" />

              <div className="short-info">
                <div className="short-badges">
                  <span className="pill-accent">{it.badge || (it.type === 'serie' ? 'Série' : 'Cinéma')}</span>
                  <span className="pill-spec">{it.country} · {it.year}</span>
                </div>
                <h2>{it.title}</h2>
                <p className="short-syn">{it.synopsis}</p>
                <div className="btns flush">
                  <a className="btn p" href={session ? `#/lire/${it.id}` : `#/titre/${it.id}`}>
                    <Icon n="play" s={17} />
                    {it.type === 'serie' ? 'Voir l’épisode 1' : 'Voir le film complet'}
                  </a>
                  <a className="btn glass" href={`#/titre/${it.id}`}>
                    Fiche
                  </a>
                </div>
              </div>

              <aside className="short-rail" aria-label="Actions rapides">
                <button
                  type="button"
                  className="short-rail-btn"
                  onClick={() => setMuted(m => !m)}
                  aria-label={muted ? 'Activer le son' : 'Couper le son'}
                >
                  <Icon n={muted ? 'mute' : 'volume'} s={20} />
                  <span>{muted ? 'Son' : 'Actif'}</span>
                </button>

                <button
                  type="button"
                  className={'short-rail-btn' + (inList ? ' on' : '')}
                  onClick={() => toggleList(it.id)}
                >
                  <Icon n={inList ? 'check' : 'plus'} s={20} />
                  <span>{inList ? 'Listé' : 'Ma liste'}</span>
                </button>

                <button
                  type="button"
                  className="short-rail-btn wa"
                  onClick={() => shareTitleOnWhatsApp(it)}
                >
                  <Icon n="whatsapp" s={20} />
                  <span>WhatsApp</span>
                </button>

                <button
                  type="button"
                  className="short-rail-btn"
                  onClick={() => {
                    navigator.clipboard?.writeText(buildShareLink(it.id)).then(
                      () => toast('Lien avec aperçu copié !', 'ok'),
                      () => {}
                    )
                  }}
                >
                  <Icon n="share" s={20} />
                  <span>Lien</span>
                </button>
              </aside>
            </div>
          </section>
        )
      })}
    </div>
  )
}

/* ============================================================================
   FEATURE 5 : GUIDE D'INSTALLATION SUR ÉCRAN D'ACCUEIL (IPHONE / ANDROID)
   ============================================================================ */
export function InstallGuideModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Modal open={open} onClose={onClose} title="Installer l’application Kora" maxWidth={460}>
      <div className="form">
        <p className="mu">
          Installez Kora sur votre écran d’accueil pour l’ouvrir en plein écran et accéder immédiatement à vos films enregistrés hors connexion :
        </p>
        <ol className="install-steps">
          <li>Appuyez sur le bouton <strong>Partager</strong> en bas de Safari.</li>
          <li>Faites défiler puis choisissez <strong>« Sur l’écran d’accueil »</strong>.</li>
          <li>Appuyez sur <strong>Ajouter</strong> en haut à droite.</li>
        </ol>
        <div className="btns">
          <button type="button" className="btn p wide-btn" onClick={onClose}>J’ai compris</button>
        </div>
      </div>
    </Modal>
  )
}

/* ============================================================================
   FEATURE 6 : AVANT-PREMIÈRES ÉVÉNEMENTIELLES (COMPTE À REBOURS & SALLE EN DIRECT)
   ============================================================================ */
type PremiereReaction = {
  id: number
  author_name: string
  message: string
  emoji?: string | null
  created_at: string
}

const QUICK_EMOJIS = ['🔥', '👏', '❤️', '🎬', '🇲🇱']

export function PremiereEventBox({ item }: { item: Item }) {
  const { st, profile, session, isOnline, togglePremiereReminder, requireAuth, toast } = useApp()
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [reactions, setReactions] = useState<PremiereReaction[]>([])
  const [remindersCount, setRemindersCount] = useState(0)
  const [msg, setMsg] = useState('')
  const [sending, setSending] = useState(false)
  const [roomOpen, setRoomOpen] = useState(false)

  const premiereMs = item.premiereAt ? new Date(item.premiereAt).getTime() : 0
  const hasPremiere = premiereMs > 0
  const diffMs = Math.max(0, premiereMs - nowMs)
  const isUpcoming = hasPremiere && diffMs > 0
  const isLiveWindow = hasPremiere && diffMs === 0 && (nowMs - premiereMs < 6 * 3_600_000)
  const reminded = st.premiereReminders.includes(item.id)

  useEffect(() => {
    if (!isUpcoming) return
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [isUpcoming])

  const loadRoom = async () => {
    if (!isOnline) return
    const r = await apiGet<{ reactions?: PremiereReaction[]; remindersCount?: number }>(
      `/api/catalog?action=premiere-room&id=${item.id}`
    )
    if (r.ok && r.data) {
      setReactions(r.data.reactions || [])
      setRemindersCount(r.data.remindersCount || 0)
    }
  }

  useEffect(() => {
    if (!hasPremiere && !roomOpen) return
    loadRoom()
    if (!roomOpen && !isLiveWindow) return
    const poll = window.setInterval(loadRoom, 8000)
    return () => clearInterval(poll)
  }, [item.id, hasPremiere, roomOpen, isLiveWindow, isOnline])

  const sendReaction = async (text: string, emoji?: string) => {
    if (!requireAuth('participer à la salle virtuelle')) return
    setSending(true)
    const r = await apiPost<{ reaction?: PremiereReaction }>('/api/me?action=premiere-react', {
      titleId: item.id,
      authorName: profile.name || st.accountName || 'Spectateur',
      message: text || emoji || '👏',
      emoji
    })
    setSending(false)
    if (r.ok && r.data?.reaction) {
      setReactions(prev => [...prev.slice(-34), r.data.reaction!])
      setMsg('')
    } else {
      toast(r.data?.error || 'Envoi impossible.', 'err')
    }
  }

  if (!hasPremiere && !roomOpen) {
    return (
      <div className="premiere-inline-trigger">
        <button type="button" className="btn" onClick={() => setRoomOpen(true)}>
          <Icon n="sparkles" s={17} />
          Ouvrir la salle virtuelle des spectateurs
        </button>
      </div>
    )
  }

  const days = Math.floor(diffMs / 86_400_000)
  const hours = Math.floor((diffMs % 86_400_000) / 3_600_000)
  const mins = Math.floor((diffMs % 3_600_000) / 60_000)
  const secs = Math.floor((diffMs % 60_000) / 1000)

  return (
    <section className="premiere-box">
      <div className="premiere-head">
        <div>
          <span className={isUpcoming ? 'pill-accent' : 'pill-ok'}>
            {isUpcoming ? 'Avant-première programmée' : isLiveWindow ? 'Séance événementielle EN DIRECT' : 'Salle des spectateurs'}
          </span>
          <h2>
            {isUpcoming
              ? `Ouverture des portes le ${new Date(premiereMs).toLocaleString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}`
              : `Séance collective · ${item.title}`}
          </h2>
          {remindersCount > 0 && (
            <small className="mu">{remindersCount + (reminded ? 0 : 0)} spectateur{remindersCount > 1 ? 's' : ''} en attente</small>
          )}
        </div>

        {isUpcoming && (
          <div className="countdown-grid" aria-label="Compte à rebours avant la sortie">
            <div><strong>{String(days).padStart(2, '0')}</strong><small>Jours</small></div>
            <div><strong>{String(hours).padStart(2, '0')}</strong><small>Heures</small></div>
            <div><strong>{String(mins).padStart(2, '0')}</strong><small>Min</small></div>
            <div><strong>{String(secs).padStart(2, '0')}</strong><small>Sec</small></div>
          </div>
        )}
      </div>

      {isUpcoming && (
        <div className="btns flush">
          <button
            type="button"
            className={'btn ' + (reminded ? 'active-btn' : 'p')}
            onClick={() => togglePremiereReminder(item.id)}
          >
            <Icon n={reminded ? 'check' : 'bell'} s={17} />
            {reminded ? 'Rappel programmé' : 'Me rappeler la sortie'}
          </button>
          <button type="button" className="btn wa-btn" onClick={() => shareTitleOnWhatsApp(item)}>
            <Icon n="whatsapp" s={17} />
            Inviter des amis sur WhatsApp
          </button>
        </div>
      )}

      <div className="premiere-chat">
        <div className="premiere-reactions-list">
          {!reactions.length ? (
            <p className="mu">Soyez le premier à laisser un mot ou un applaudissement dans la salle !</p>
          ) : (
            reactions.map(rc => (
              <div key={rc.id} className="premiere-msg">
                <strong>{rc.author_name}</strong>
                <span>{rc.emoji && rc.emoji !== rc.message ? `${rc.emoji} ` : ''}{rc.message}</span>
              </div>
            ))
          )}
        </div>

        <div className="premiere-quick-emojis">
          {QUICK_EMOJIS.map(em => (
            <button key={em} type="button" className="chip" disabled={sending} onClick={() => sendReaction(em, em)}>
              {em}
            </button>
          ))}
        </div>

        <form
          className="gift-redeem-row"
          onSubmit={e => {
            e.preventDefault()
            if (msg.trim()) sendReaction(msg.trim())
          }}
        >
          <input
            className="field"
            placeholder={session ? 'Réagir en direct avec la salle…' : 'Connectez-vous pour écrire dans la salle'}
            value={msg}
            onChange={e => setMsg(e.target.value)}
            maxLength={200}
          />
          <button type="submit" className="btn p" disabled={sending || !msg.trim()}>
            Envoyer
          </button>
        </form>
      </div>
    </section>
  )
}

/* ============================================================================
   AXE 2 : PAGE PUBLIQUE DE CHAÎNE CRÉATEUR / RÉALISATEUR + BOUTON SUIVRE
   ============================================================================ */
type PublicChannelInfo = {
  account_id: string
  channel_name: string
  bio?: string
  country?: string
  verified?: boolean
}

export function CreatorChannelPage({ id }: { id: string }) {
  const { st, items, toggleFollowCreator, toast } = useApp()
  const [loading, setLoading] = useState(true)
  const [channel, setChannel] = useState<PublicChannelInfo | null>(null)
  const [followerCount, setFollowerCount] = useState(0)
  const [serverTitleIds, setServerTitleIds] = useState<number[]>([])

  const isFollowing = Boolean(id && st.followedCreators.includes(id))

  useEffect(() => {
    if (!id) {
      setLoading(false)
      return
    }
    let active = true
    setLoading(true)
    apiGet<{ channel?: PublicChannelInfo; followerCount?: number; titleIds?: number[] }>(
      `/api/catalog?action=channel&id=${encodeURIComponent(id)}`
    ).then(res => {
      if (!active) return
      if (res.ok && res.data?.channel) {
        setChannel(res.data.channel)
        setFollowerCount(Number(res.data.followerCount || 0))
        setServerTitleIds(Array.isArray(res.data.titleIds) ? res.data.titleIds.map(Number) : [])
      } else {
        const fallbackItem = items.find(i => i.creatorId === id)
        if (fallbackItem) {
          setChannel({
            account_id: id,
            channel_name: fallbackItem.creatorName || fallbackItem.director || 'Chaîne Kora',
            country: fallbackItem.country,
            verified: fallbackItem.creatorVerified
          })
        } else {
          setChannel(null)
        }
      }
      setLoading(false)
    })
    return () => { active = false }
  }, [id, items.length])

  const channelItems = items.filter(i => i.creatorId === id || serverTitleIds.includes(i.id))
  const seriesList = channelItems.filter(i => i.type === 'serie')
  const filmsList = channelItems.filter(i => i.type !== 'serie')

  const onToggleFollow = async () => {
    const wasFollowing = isFollowing
    await toggleFollowCreator(id, channel?.channel_name)
    setFollowerCount(c => Math.max(0, c + (wasFollowing ? -1 : 1)))
  }

  const shareChannel = () => {
    const origin = typeof window !== 'undefined' ? window.location.origin : 'https://kora-five-xi.vercel.app'
    const link = `${origin}/#/chaine/${encodeURIComponent(id)}`
    openWhatsAppShare(`🎬 Découvre la chaîne officielle « ${channel?.channel_name || 'Kora Studio'} » sur Kora :\n${link}`)
  }

  if (loading) {
    return (
      <div className="page">
        <p className="mu">Chargement de la chaîne…</p>
      </div>
    )
  }

  if (!channel) {
    return (
      <div className="page">
        <a className="btn back-pill" href="#/"><Icon n="back" s={18} /> Retour</a>
        <div className="empty-box" style={{ marginTop: 24 }}>
          <h2>Chaîne introuvable</h2>
          <p className="mu">Cette chaîne créateur n’existe pas ou n’a pas encore publié d’œuvres.</p>
        </div>
      </div>
    )
  }

  const initials = (channel.channel_name || 'K').trim().slice(0, 2).toUpperCase()

  return (
    <div className="page">
      <a className="btn back-pill" href="#/" style={{ marginBottom: 18 }}>
        <Icon n="back" s={18} /> Accueil
      </a>

      <section className="channel-hero">
        <div className="channel-avatar" aria-hidden="true">{initials}</div>
        <div className="channel-hero-body">
          <div className="channel-title-row">
            <h1>{channel.channel_name}</h1>
            {channel.verified && <span className="pill-accent">✓ Chaîne vérifiée</span>}
          </div>
          <p className="channel-meta">
            {channel.country || 'Afrique'} · {channelItems.length} œuvre{channelItems.length > 1 ? 's' : ''} au catalogue ·{' '}
            <strong>{followerCount.toLocaleString('fr-FR')}</strong> abonné{followerCount > 1 ? 's' : ''}
          </p>
          {channel.bio && <p className="channel-bio">{channel.bio}</p>}

          <div className="btns flush" style={{ marginTop: 14 }}>
            <button
              type="button"
              className={'btn ' + (isFollowing ? 'active-btn' : 'p')}
              onClick={onToggleFollow}
            >
              <Icon n={isFollowing ? 'check' : 'bell'} s={18} />
              {isFollowing ? 'Abonné · Alertes actives' : 'Suivre cette chaîne'}
            </button>
            <button type="button" className="btn wa-btn" onClick={shareChannel}>
              <Icon n="whatsapp" s={17} />
              Partager sur WhatsApp
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                const origin = typeof window !== 'undefined' ? window.location.origin : 'https://kora-five-xi.vercel.app'
                navigator.clipboard?.writeText(`${origin}/#/chaine/${encodeURIComponent(id)}`).then(
                  () => toast('Lien de la chaîne copié !', 'ok'),
                  () => {}
                )
              }}
            >
              <Icon n="share" s={17} />
              Copier le lien
            </button>
          </div>
        </div>
      </section>

      {seriesList.length > 0 && (
        <section style={{ marginTop: 28 }}>
          <h2>Séries produites ({seriesList.length})</h2>
          <div className="grid" style={{ marginTop: 14 }}>
            {seriesList.map(it => <Card key={it.id} item={it} />)}
          </div>
        </section>
      )}

      {filmsList.length > 0 && (
        <section style={{ marginTop: 28 }}>
          <h2>Films, documentaires & courts-métrages ({filmsList.length})</h2>
          <div className="grid" style={{ marginTop: 14 }}>
            {filmsList.map(it => <Card key={it.id} item={it} />)}
          </div>
        </section>
      )}

      {channelItems.length === 0 && (
        <div className="empty-box" style={{ marginTop: 28 }}>
          <p className="mu">Aucune œuvre publique disponible pour le moment. Suivez la chaîne pour être averti dès la première sortie !</p>
        </div>
      )}
    </div>
  )
}

/* ============================================================================
   AXE 5 : ÉCRAN « QUI REGARDE KORA ? » AU LANCEMENT DU FOYER
   ============================================================================ */
export function WhoIsWatchingModal() {
  const { st, session, whoIsWatchingOpen, confirmWhoIsWatching, verifyProfilePin } = useApp()
  const [pinTargetId, setPinTargetId] = useState<string | null>(null)
  const [pinValue, setPinValue] = useState('')
  const [pinErr, setPinErr] = useState('')
  const [verifying, setVerifying] = useState(false)

  if (!session || !whoIsWatchingOpen) return null

  const pinProfile = st.profiles.find(p => p.id === pinTargetId)

  const handleChoose = (p: typeof st.profiles[number]) => {
    if (p.hasPin) {
      setPinTargetId(p.id)
      setPinValue('')
      setPinErr('')
      return
    }
    confirmWhoIsWatching(p.id)
  }

  const submitPin = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!pinTargetId || pinValue.trim().length < 4) return
    setVerifying(true)
    setPinErr('')
    const ok = await verifyProfilePin(pinTargetId, pinValue.trim())
    setVerifying(false)
    if (!ok) {
      setPinErr('Code PIN incorrect.')
      return
    }
    const chosen = pinTargetId
    setPinTargetId(null)
    setPinValue('')
    confirmWhoIsWatching(chosen)
  }

  return (
    <div className="who-gate" role="dialog" aria-modal="true" aria-label="Qui regarde Kora ?">
      <div className="who-gate-inner">
        <BrandLogo height={40} forceDark />
        <h1>Qui regarde Kora ?</h1>
        <p className="mu">Choisissez votre profil pour retrouver votre reprise exacte et vos recommandations.</p>

        {pinProfile ? (
          <form className="who-pin-box" onSubmit={submitPin}>
            <ProfileAvatar profile={pinProfile} size={76} />
            <strong>{pinProfile.name}</strong>
            <p className="mu">Saisissez le code PIN à 4 chiffres de ce profil</p>
            <input
              className="field pin-field"
              type="password"
              inputMode="numeric"
              maxLength={4}
              autoFocus
              placeholder="••••"
              value={pinValue}
              onChange={e => setPinValue(e.target.value.replace(/\D/g, '').slice(0, 4))}
            />
            {pinErr && <p className="err-msg">{pinErr}</p>}
            <div className="btns" style={{ justifyContent: 'center' }}>
              <button type="button" className="btn" onClick={() => setPinTargetId(null)}>Retour</button>
              <button type="submit" className="btn p" disabled={verifying || pinValue.length < 4}>
                {verifying ? 'Vérification…' : 'Déverrouiller'}
              </button>
            </div>
          </form>
        ) : (
          <>
            <div className="who-avatars-row">
              {st.profiles.map(p => (
                <button
                  key={p.id}
                  type="button"
                  className="who-avatar-card"
                  onClick={() => handleChoose(p)}
                >
                  <div className="who-avatar-ring">
                    <ProfileAvatar profile={p} size={86} />
                    {p.kid && <span className="foyer-kid-tag">Enfant</span>}
                    {p.hasPin && <span className="foyer-pin-tag" title="Protégé par code PIN"><Icon n="lock" s={12} /></span>}
                  </div>
                  <span className="who-avatar-name">{p.name}</span>
                </button>
              ))}
            </div>

            <div style={{ marginTop: 28 }}>
              <a
                className="btn"
                href="#/profil"
                onClick={() => confirmWhoIsWatching(st.cur)}
              >
                <Icon n="gear" s={17} />
                Gérer les profils du foyer
              </a>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
