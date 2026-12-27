/**
 * Text for the two public pages (approval link and visitor pass) in English, Hindi and Marathi (NFR-6). The Hindi
 * and Marathi text is a first draft for a native speaker to review (known issue 22).
 */
export const PUB_LANGS = ['en', 'hi', 'mr'] as const;
export type PubLang = (typeof PUB_LANGS)[number];
export const PUB_LANG_NAME: Record<PubLang, string> = { en: 'English', hi: 'हिन्दी', mr: 'मराठी' };

const en = {
  approveTitle: 'A vehicle is at the gate',
  linkTitle: 'Approval link',
  approveLead: '{company} at {building}. The guard is waiting for your answer.',
  plate: 'Vehicle plate',
  purpose: 'Purpose',
  noPurpose: 'None given',
  approve: 'Approve',
  decline: 'Decline',
  confirmHint: 'Choose one. The link works once.',
  approvedDone: 'Approved. The guard can let the vehicle in for the next few hours, once.',
  declinedDone: 'Declined. The guard will turn the vehicle away.',
  alreadyApproved: 'This request was already approved.',
  alreadyDeclined: 'This request was already declined.',
  alreadyExpired: 'This request ran out of time and is closed.',
  alreadyCancelled: 'The guard cancelled this request.',
  alreadyRevoked: 'This approval was taken back by the building manager.',
  linkUsed: 'This link was already used.',
  linkExpired: 'This link has expired.',
  notFound: 'This link is not valid.',
  forbidden: 'You can no longer answer for this company.',
  language: 'Language',
  passTitle: 'Visitor pass',
  passFor: 'For {name}',
  passAt: '{company} at {building}',
  passCode: 'Show this code or QR at the gate',
  passPlate: 'Vehicle',
  passAnyPlate: 'The plate the guard confirms at the gate',
  passValid: 'Valid',
  passEntries: 'Entries used',
  statusACTIVE: 'Active',
  statusUSED: 'All entries used',
  statusREVOKED: 'Revoked by the company',
  statusEXPIRED: 'Expired',
  passNotYet: 'Not valid yet. It starts on {from}. The code appears here then',
};
export type PubKey = keyof typeof en;
type Cat = Record<PubKey, string>;

const hi: Cat = {
  approveTitle: 'गेट पर एक वाहन है',
  linkTitle: 'मंज़ूरी का लिंक',
  approveLead: '{building} में {company}। गार्ड आपके जवाब का इंतज़ार कर रहा है।',
  plate: 'वाहन नंबर',
  purpose: 'उद्देश्य',
  noPurpose: 'नहीं बताया गया',
  approve: 'मंज़ूर करें',
  decline: 'मना करें',
  confirmHint: 'एक चुनें। यह लिंक एक ही बार काम करता है।',
  approvedDone: 'मंज़ूर। गार्ड अगले कुछ घंटों में वाहन को एक बार अंदर आने दे सकता है।',
  declinedDone: 'मना किया गया। गार्ड वाहन को वापस भेज देगा।',
  alreadyApproved: 'यह अनुरोध पहले ही मंज़ूर हो चुका है।',
  alreadyDeclined: 'यह अनुरोध पहले ही मना किया जा चुका है।',
  alreadyExpired: 'इस अनुरोध का समय निकल गया और यह बंद है।',
  alreadyCancelled: 'गार्ड ने यह अनुरोध रद्द कर दिया।',
  alreadyRevoked: 'इमारत के प्रबंधक ने यह मंज़ूरी वापस ले ली।',
  linkUsed: 'यह लिंक पहले ही इस्तेमाल हो चुका है।',
  linkExpired: 'यह लिंक समाप्त हो गया है।',
  notFound: 'यह लिंक सही नहीं है।',
  forbidden: 'अब आप इस कंपनी की ओर से जवाब नहीं दे सकते।',
  language: 'भाषा',
  passTitle: 'आगंतुक पास',
  passFor: '{name} के लिए',
  passAt: '{building} में {company}',
  passCode: 'गेट पर यह कोड या QR दिखाएँ',
  passPlate: 'वाहन',
  passAnyPlate: 'गेट पर गार्ड जो नंबर पक्का करेगा',
  passValid: 'मान्य',
  passEntries: 'इस्तेमाल हुए प्रवेश',
  statusACTIVE: 'चालू',
  statusUSED: 'सभी प्रवेश इस्तेमाल हो गए',
  statusREVOKED: 'कंपनी ने रद्द किया',
  statusEXPIRED: 'समाप्त',
  passNotYet: 'अभी मान्य नहीं। यह {from} से शुरू होगा। कोड तब यहाँ दिखेगा',
};

const mr: Cat = {
  approveTitle: 'गेटवर एक वाहन आहे',
  linkTitle: 'मंजुरीची लिंक',
  approveLead: '{building} मधील {company}. गार्ड तुमच्या उत्तराची वाट पाहत आहे.',
  plate: 'वाहन क्रमांक',
  purpose: 'उद्देश',
  noPurpose: 'सांगितलेला नाही',
  approve: 'मंजूर करा',
  decline: 'नाकारा',
  confirmHint: 'एक निवडा. ही लिंक एकदाच चालते.',
  approvedDone: 'मंजूर. गार्ड पुढील काही तासांत वाहनाला एकदा आत येऊ देऊ शकतो.',
  declinedDone: 'नाकारले. गार्ड वाहनाला परत पाठवेल.',
  alreadyApproved: 'ही विनंती आधीच मंजूर झाली आहे.',
  alreadyDeclined: 'ही विनंती आधीच नाकारली आहे.',
  alreadyExpired: 'या विनंतीची वेळ संपली आणि ती बंद आहे.',
  alreadyCancelled: 'गार्डने ही विनंती रद्द केली.',
  alreadyRevoked: 'इमारतीच्या व्यवस्थापकाने ही मंजुरी मागे घेतली.',
  linkUsed: 'ही लिंक आधीच वापरली आहे.',
  linkExpired: 'ही लिंक संपली आहे.',
  notFound: 'ही लिंक वैध नाही.',
  forbidden: 'आता तुम्ही या कंपनीच्या वतीने उत्तर देऊ शकत नाही.',
  language: 'भाषा',
  passTitle: 'पाहुण्यांचा पास',
  passFor: '{name} यांच्यासाठी',
  passAt: '{building} मधील {company}',
  passCode: 'गेटवर हा कोड किंवा QR दाखवा',
  passPlate: 'वाहन',
  passAnyPlate: 'गेटवर गार्ड जो क्रमांक पक्का करेल',
  passValid: 'वैध',
  passEntries: 'वापरलेले प्रवेश',
  statusACTIVE: 'सुरू',
  statusUSED: 'सर्व प्रवेश वापरले',
  statusREVOKED: 'कंपनीने रद्द केला',
  statusEXPIRED: 'संपला',
  passNotYet: 'अजून वैध नाही. तो {from} पासून सुरू होईल. कोड तेव्हा इथे दिसेल',
};

const CAT: Record<PubLang, Cat> = { en, hi, mr };

export const pickLang = (v: string | undefined): PubLang =>
  (PUB_LANGS as readonly string[]).includes(v ?? '') ? (v as PubLang) : 'en';

export function pt(lang: PubLang, key: PubKey, vars: Record<string, string> = {}): string {
  return CAT[lang][key].replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? '');
}
