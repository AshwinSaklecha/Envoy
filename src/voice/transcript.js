/**
 * Transcript quality helpers for the voice loop.
 * Tuned from live call CA495981… (2026-08-06): kn-IN mojibake scraps +
 * overlapping turns while Gemini was on get_profile.
 */

/** Languages we trust for TTS + STT pin after first confident detection. */
export const PINNABLE_LANGUAGES = new Set([
  'hi-IN',
  'en-IN',
  'ta-IN',
  'te-IN',
  'bn-IN',
  'mr-IN',
  'gu-IN',
  'kn-IN',
  'ml-IN',
  'pa-IN',
  'or-IN',
  'as-IN',
]);

/**
 * Drop empty / garbage STT fragments before they reach the LLM.
 * @param {string} text
 */
export function isUsableTranscript(text) {
  if (!text || typeof text !== 'string') return false;
  const t = text.trim();
  if (!t) return false;
  if (t.includes('\uFFFD')) return false;
  // Require at least 2 letters (Latin, Devanagari, etc.) — allows "ji"/"haan".
  const letters = t.match(/\p{L}/gu) || [];
  if (letters.length < 2) return false;
  // Reject strings that are mostly non-letters (noise symbols).
  const letterRatio = letters.length / t.replace(/\s/g, '').length;
  if (letterRatio < 0.35 && letters.length < 6) return false;
  return true;
}

/**
 * Indian app names that Sarvam reliably mis-transcribes on phone-quality audio
 * (live calls: "Zepto" came back as Depto, Jepto, and September).
 *
 * Only non-words are corrected here. Homophones of real English words
 * ("September", "lay") are deliberately left alone and handled by the system
 * prompt instead, so the LLM can use context — rewriting them blindly would
 * corrupt sentences where the caller meant the actual word.
 */
const BRAND_CORRECTIONS = [
  // Consonant confusions (Depto/Jepto/Xepto) plus the trailing-p variants the
  // recogniser adds on phone audio (Zaptop, Deptop).
  [/\b(?:[djxsgz]ept|zapt)(?:o|a|oh)p?\b/gi, 'Zepto'],
  [/\bblink(?:et|it|ed)t?\b/gi, 'Blinkit'],

  // Snack / grocery brands a caller orders on Zepto. Same rule as above: only
  // non-words go in here. Multi-token patterns come first so the trailing noun
  // ("Dairy Milk", "Coca Cola") is not consumed by the plain-noun rules below.
  [/\b(?:diary|dairi|dairy|derry|dery)[\s-]?(?:milk|melk)\b/gi, 'Dairy Milk'],
  [/\b(?:coca|koka|coke[\s-]?a|kok)[\s-]?(?:cola|kola)\b/gi, 'Coca Cola'],
  [/\b(?:parle|parley|parlay)[\s-]?(?:g|gee|jee|ji)\b/gi, 'Parle-G'],
  // "Allez" is the confirmed live-call mishearing (CA495981…: "search for Lays"
  // came back "Sir Four Allez"). "lays"/"allay" stay out — both are real words.
  [/\b(?:allez|alez|allezz|layes|laize)\b/gi, 'Lays'],
  [/\b(?:maggie|maggy|magi|maggii|maggee)\b/gi, 'Maggi'],
  [/\b(?:a{1,2}mool|aamul|ammul|amoul)\b/gi, 'Amul'],
  [/\bk[ua]r[\s-]?kur(?:e|ay|ey|i|ee)\b/gi, 'Kurkure'],
  [/\bbrit{1,2}an{1,2}(?:ia|iya|ya)\b/gi, 'Britannia'],
  [/\b(?:coak|koke|kok)\b/gi, 'Coke'],
  [/\b(?:pepsee|pepsie|pepsy|pipsi|pepci)\b/gi, 'Pepsi'],
  [/\bbisl[ea]r(?:y|i|ee|ie)\b/gi, 'Bisleri'],
  [/\b(?:thatha|tatha|taata)\b/gi, 'Tata'],
  [/\b(?:haldiram|halidram|holdiram|haldaram|haldi[\s-]ram)(?:['’]?s)?\b/gi, 'Haldiram'],
  // "bingo" and "bing" are left alone — only the non-word spellings are safe.
  [/\b(?:bhingo|bingoo|byngo)\b/gi, 'Bingo'],
  [/\b(?:oriyo|oreyo|orio|aureo)\b/gi, 'Oreo'],

  // Loose grocery nouns. Homophones of real words ("card"/"kurd" for curd,
  // "batter", "ships", "bred", "union") are deliberately absent.
  [/\b(?:melk|milq)\b/gi, 'milk'],
  [/\b(?:bredd|breadd|bhread)\b/gi, 'bread'],
  [/\b(?:eggz|egz|egs)\b/gi, 'eggs'],
  [/\b(?:onian|oniyan|onyan|aniyan)\b/gi, 'onion'],
  [/\b(?:tamato|tumato|tomatto|tomaato)\b/gi, 'tomato'],
  [/\b(?:benana|bunana|banaana|bananna)\b/gi, 'banana'],
  [/\b(?:panir|paner|panner|puneer|paneir)\b/gi, 'paneer'],
  [/\b(?:budder|bhutter|buttar)\b/gi, 'butter'],
  [/\b(?:cheeps|chipps|chps)\b/gi, 'chips'],
];

/**
 * Repair known brand mis-transcriptions in an utterance.
 * @param {string} text
 * @returns {string}
 */
export function correctBrandNames(text) {
  if (!text || typeof text !== 'string') return text;
  let out = text;
  for (const [pattern, replacement] of BRAND_CORRECTIONS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

/**
 * Prefer a pinnable language code; otherwise keep previous.
 * @param {string|null|undefined} detected
 * @param {string} current
 */
export function resolvePinnedLanguage(detected, current = 'hi-IN') {
  if (detected && PINNABLE_LANGUAGES.has(detected)) return detected;
  return current;
}
