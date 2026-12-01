import ligdicashService, {
  extractCallbackTransactionId,
  formatLigdicashAmount,
  formatLigdicashPhone,
  generateTransactionId,
  LIGDICASH_CATALOG,
  mapLigdicashStatusToUi,
  normalizeLigdicashStatus
} from '../server/ligdicash.js'

function assert(cond, msg) {
  if (!cond) throw new Error(msg)
}

async function main() {
  console.log('=== Vérification de l’intégration LigdiCash (https://app.ligdicash.com) ===')

  // 1. Génération Transaction ID unique
  const tx1 = generateTransactionId('KORASUB')
  const tx2 = generateTransactionId('KORASUB')
  assert(tx1.startsWith('KORASUB-') && tx1 !== tx2, 'Transaction IDs non uniques')
  console.log(`[OK] Transaction IDs uniques : ${tx1} / ${tx2}`)

  // 2. Formatage montant & téléphone MSISDN
  assert(formatLigdicashAmount(2500) === 2500, 'Montant entier incorrect')
  assert(formatLigdicashAmount('45 000') === 45000, 'Montant texte incorrect')
  assert(formatLigdicashPhone('76 00 00 00', 'ML') === '22376000000', 'Téléphone Mali incorrect')
  assert(formatLigdicashPhone('+226 70 00 00 00', 'BF') === '22670000000', 'Téléphone Burkina incorrect')
  console.log('[OK] Formatage montants et numéros MSISDN (sans +) validé')

  // 3. Parsing des 3 formes de custom_data dans le callback LigdiCash
  const txFromArray = extractCallbackTransactionId({
    custom_data: [
      { keyof_customdata: 'logfile', valueof_customdata: '2026040718091669d5' },
      { keyof_customdata: 'transaction_id', valueof_customdata: 'KORASUB-1775585355191-ABCD' }
    ],
    transaction_id: '2026040718091669d5;KORASUB-1775585355191-ABCD'
  })
  assert(txFromArray === 'KORASUB-1775585355191-ABCD', `custom_data tableau mal parsé : ${txFromArray}`)

  const txFromEmptyArray = extractCallbackTransactionId({
    custom_data: [],
    transaction_id: 'KORAW-1775585355191-1234'
  })
  assert(txFromEmptyArray === 'KORAW-1775585355191-1234', `custom_data [] mal parsé : ${txFromEmptyArray}`)

  const txFromEmptyString = extractCallbackTransactionId({
    custom_data: '',
    external_id: 'KORAW-1775585355191-9999'
  })
  assert(txFromEmptyString === 'KORAW-1775585355191-9999', `custom_data "" mal parsé : ${txFromEmptyString}`)
  console.log('[OK] Extraction transaction_id sur les 3 formes de custom_data (tableau, [], "")')

  // 4. Normalisation des statuts LigdiCash
  assert(normalizeLigdicashStatus('completed') === 'completed' && mapLigdicashStatusToUi('completed') === 'SUCCESS', 'Statut completed incorrect')
  assert(normalizeLigdicashStatus('nocompleted') === 'nocompleted' && mapLigdicashStatusToUi('nocompleted') === 'FAILED', 'Statut nocompleted incorrect')
  assert(normalizeLigdicashStatus('pending') === 'pending' && mapLigdicashStatusToUi('pending') === 'PENDING', 'Statut pending incorrect')
  console.log('[OK] Statuts LigdiCash (completed / pending / nocompleted) validés')

  // 5. Simulation du flux callback sécurisé (ne fait jamais confiance au token du callback)
  let rawStored = false
  let confirmCalledWith = ''
  let deliveredTx = ''
  const originalConfirm = ligdicashService.confirmInvoice.bind(ligdicashService)
  ligdicashService.confirmInvoice = async (token) => {
    confirmCalledWith = token
    return { ok: true, txStatus: 'completed', completed: true, data: { response_code: '00', status: 'completed' }, raw: { response_code: '00', status: 'completed' } }
  }
  try {
    const cbRes = await ligdicashService.handleCallback(
      {
        token: 'CALLBACK_UNTRUSTED_TOKEN',
        status: 'completed',
        custom_data: [{ keyof_customdata: 'transaction_id', valueof_customdata: 'KORASUB-TEST-1' }]
      },
      {
        storeRaw: async () => { rawStored = true },
        findByTxId: async () => ({ found: true, kind: 'payment', token: 'STORED_CREATION_TOKEN', already_completed: false }),
        onPaymentConfirmed: async (txId, confirm) => { if (confirm.completed) deliveredTx = txId }
      }
    )
    assert(rawStored, 'Callback brut non stocké')
    assert(confirmCalledWith === 'STORED_CREATION_TOKEN', `Token falsifié utilisé : ${confirmCalledWith}`)
    assert(deliveredTx === 'KORASUB-TEST-1' && cbRes.ok && cbRes.completed, 'Livraison callback échouée')
    console.log('[OK] Sécurité callback : payload brut stocké + re-vérification exclusive avec le token de création')
  } finally {
    ligdicashService.confirmInvoice = originalConfirm
  }

  // 6. Catalogue pays & configuration
  const countries = Object.keys(LIGDICASH_CATALOG)
  assert(countries.length === 9, `9 pays attendus, trouvé ${countries.length}`)
  const cfg = await ligdicashService.ensureConfig()
  console.log(`[OK] Catalogue LigdiCash : ${countries.length} pays (${countries.join(', ')})`)
  console.log(
    cfg.configured
      ? '[OK] Clés serveur LIGDICASH_API_KEY + LIGDICASH_AUTH_TOKEN détectées'
      : '[INFO] LIGDICASH_API_KEY et LIGDICASH_AUTH_TOKEN non définies localement (à renseigner dans Vercel / .env pour le mode live).'
  )
}

main().catch(err => {
  console.error('[ERREUR LIGDICASH]', err.message || err)
  process.exit(1)
})
