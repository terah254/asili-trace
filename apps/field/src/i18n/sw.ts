import type { MessageKey } from './en';

/**
 * Swahili text. TODO(confirm-with-partner): this is a draft and must be checked by a native
 * speaker who knows the cooperative's words for its work before clerks use it.
 */
export const sw: Record<MessageKey, string> = {
  appName: 'Asili Shambani',
  loading: 'Inapakia…',
  save: 'Hifadhi',
  cancel: 'Ghairi',
  back: 'Rudi',
  yes: 'Ndiyo',
  no: 'Hapana',

  setupTitle: 'Andaa simu hii',
  setupHelp:
    'Meneja wako husajili simu hii na kukupa thamani tatu zilizo hapa chini. Unafanya hivi mara moja tu.',
  apiUrl: 'Anwani ya seva',
  deviceId: 'Kitambulisho cha simu',
  deviceSecret: 'Siri ya simu',
  setupSave: 'Hifadhi na uendelee',

  signInTitle: 'Weka PIN yako',
  pin: 'PIN ya tarakimu 6',
  signIn: 'Ingia',
  signInFailed:
    'PIN si sahihi, au akaunti imefungwa. Jaribu tena baada ya dakika 15 kama itaendelea kukataa.',
  signOut: 'Toka',

  online: 'Mtandaoni',
  offline: 'Hakuna mtandao. Kazi yako imehifadhiwa kwenye simu hii.',
  syncNow: 'Tuma sasa',
  syncing: 'Inatuma…',
  waitingToSend: '{count} zinasubiri kutumwa',
  needAttention: '{count} zinahitaji kuangaliwa',
  allSent: 'Kila kitu kimetumwa',
  lastSync: 'Ilitumwa mwisho: {time}',
  neverSynced: 'Bado haijatumwa',
  serverBusy: 'Seva ina shughuli nyingi. Itajaribu tena hivi karibuni.',
  signInAgain: 'Weka PIN yako tena ili kuendelea kutuma.',

  today: 'Leo',
  todayDeliveries: 'Mavuno {count}, kilo {kg}',
  todayFarmers: 'Wakulima {count} wamesajiliwa',
  todayPlots: 'Mashamba {count} yamepimwa',

  farmers: 'Wakulima',
  search: 'Tafuta kwa jina au namba ya uanachama',
  noFarmers: 'Hakuna wakulima',
  newFarmer: 'Sajili mkulima',
  recordDelivery: 'Rekodi mavuno',
  consentActive: 'Ridhaa imetolewa',
  consentMissing: 'Hakuna ridhaa',
  notSentYet: 'Bado haijatumwa',
  refused: 'Imekataliwa na seva',

  memberNumber: 'Namba ya uanachama',
  fullName: 'Jina kamili',
  phone: 'Simu (si lazima), kama +254700000000',
  nationalId: 'Kitambulisho cha taifa (si lazima)',
  gender: 'Jinsia (si lazima)',
  female: 'Mwanamke',
  male: 'Mwanamume',
  other: 'Nyingine',
  consentTitle: 'Ridhaa',
  consentNoText: 'Tuma mara moja ili kupakua maandishi ya ridhaa.',
  consentRead: 'Nimesoma haya kwa sauti kwa lugha anayoielewa mkulima, na mkulima amekubali.',
  consentPlaceholder:
    'Maandishi haya ya ridhaa ni ya muda tu. Usitumie programu hii kwa wakulima halisi hadi yaidhinishwe.',

  plots: 'Mashamba',
  noPlots: 'Bado hakuna mashamba',
  mapPlot: 'Pima shamba',
  withdrawConsent: 'Rekodi kuondolewa kwa ridhaa',
  withdrawConfirm:
    'Mkulima ameomba kuondoa ridhaa. Hakuna mashamba au mavuno mapya yatakayorekodiwa kwake.',
  giveConsent: 'Rekodi ridhaa mpya',
  area: 'hekta {area}',
  statusPending: 'Inasubiri',
  statusOk: 'Sawa',
  statusFlagged: 'Imealamishwa',
  statusRejected: 'Imekataliwa',

  crop: 'Zao',
  coffee: 'Kahawa',
  macadamia: 'Makadamia',
  capturePoint: 'Nukta moja (mashamba ya hekta 4 au chini)',
  captureWalk: 'Tembea kuzunguka mpaka',
  takePoint: 'Rekodi nukta hii',
  startWalk: 'Anza kutembea',
  finishWalk: 'Maliza',
  walkHelp: 'Tembea polepole kuzunguka ukingo wa shamba. Shika simu mkononi.',
  walkPoints: 'Nukta {count}, takriban hekta {area}',
  accuracy: 'Usahihi: mita {metres}',
  locationDenied: 'Programu hii inahitaji mahali ulipo ili kupima mashamba.',

  plot: 'Shamba',
  weightKg: 'Uzito (kilo)',
  grade: 'Daraja',
  collectionPoint: 'Kituo cha kukusanya',

  problems: 'Matatizo ya kutuma',
  noProblems: 'Hakuna matatizo',
  language: 'English',

  error_consent_not_read: 'Thibitisha kwamba umesoma ridhaa kwa sauti.',
  error_consent_required: 'Mkulima huyu hana ridhaa. Rekodi ridhaa kwanza.',
  error_unknown_farmer: 'Mkulima hapatikani kwenye simu hii.',
  error_unknown_plot: 'Chagua moja ya mashamba ya mkulima huyu.',
  error_plot_rejected: 'Shamba hili limekataliwa na haliwezi kutumika.',
  error_wrong_crop: 'Shamba hili ni la zao lingine.',
  error_mocked_location:
    'Simu hii inatumia mahali bandia. Zima mahali bandia (mock location) kwenye mipangilio ya simu.',
  error_no_accuracy: 'Simu haikuonyesha usahihi wa GPS. Jaribu tena ukiwa nje.',
  error_too_few_points: 'Zunguka shamba lote kwanza.',
  error_crosses_itself: 'Mpaka unajikata wenyewe. Tembea tena.',
  error_too_many_points:
    'Matembezi haya yana nukta nyingi mno. Maliza, kisha pima mashamba makubwa kwa sehemu.',
  error_walk_abandoned: 'Matembezi haya yalisimamishwa kwa sababu ya mahali bandia.',
  error_invalid: 'Angalia thamani zilizowekwa alama.',
  error_unexpected: 'Hitilafu imetokea. Kazi yako nyingine iko salama.',
};
