// Voice settings for the broker chat.
//
// The character is fixed per broker (see brokerChat.prompt.js); the voice is
// fixed per character, so the same broker sounds the same every time. The
// model is one setting: swapping it changes the voice ids, which is why each
// model has its own line in CHARACTER_VOICES.
//
// Voice ids below are copied from the model's own published list (GET
// /api/v1/audio/speech/models/{author}/{slug}), never guessed. Fish Audio
// publishes no list at all, so its voice stays null and the provider picks.

export const DEFAULT_MODEL = 'mistralai/voxtral-mini-tts-3-0'

// Output format per model. Gemini TTS rejects mp3 (documented), so it gets
// wav; the other two stream mp3.
export const MODEL_FORMATS = Object.freeze({
  'google/gemini-2.5-flash-tts': Object.freeze({ format: 'wav', mimeType: 'audio/wav' }),
  'fish-audio/s3-pro:free': Object.freeze({ format: 'mp3', mimeType: 'audio/mpeg' }),
  'mistralai/voxtral-mini-tts-3-0': Object.freeze({ format: 'mp3', mimeType: 'audio/mpeg' }),
})

// Which models accept free-text delivery instructions. Mistral carries the
// mood in the voice id instead (en_paul_frustrated and so on).
export const MODELS_WITH_INSTRUCTIONS = Object.freeze([
  'google/gemini-2.5-flash-tts',
  'fish-audio/s3-pro:free',
])

const MISTRAL = 'mistralai/voxtral-mini-tts-3-0'

// Every mood voice Mistral publishes, by base voice. Taken from the model's
// voice enum on 2026-12-22; a mood is only used when its variant is listed
// here, so a request can never name a voice that does not exist.
export const MISTRAL_VOICE_VARIANTS = Object.freeze({
  en_paul: Object.freeze(['neutral', 'happy', 'sad', 'angry', 'frustrated', 'excited', 'confident', 'cheerful']),
  gb_oliver: Object.freeze(['neutral', 'sad', 'excited', 'curious', 'confident', 'cheerful', 'angry']),
  gb_jane: Object.freeze(['neutral', 'sad', 'frustrated', 'curious', 'confident', 'sarcasm', 'confused', 'shameful', 'jealousy']),
})

// A mood word maps to one Mistral variant. One plain table: no parsing, no
// inference. A mood that is missing here, or a variant the base voice does
// not publish, keeps the character's own voice.
export const MOOD_VARIANTS = Object.freeze({
  neutral: 'neutral',
  calm: 'neutral',
  plain: 'neutral',
  happy: 'happy',
  cheerful: 'cheerful',
  glad: 'happy',
  excited: 'excited',
  confident: 'confident',
  sure: 'confident',
  sad: 'sad',
  low: 'sad',
  angry: 'angry',
  annoyed: 'angry',
  mad: 'angry',
  frustrated: 'frustrated',
  rushed: 'frustrated',
  hurried: 'frustrated',
  impatient: 'frustrated',
  confused: 'confused',
  unsure: 'confused',
  curious: 'curious',
  sarcastic: 'sarcasm',
  sarcasm: 'sarcasm',
  shameful: 'shameful',
  jealous: 'jealousy',
  jealousy: 'jealousy',
})

export const CHARACTER_VOICES = Object.freeze({
  hard_bargainer: Object.freeze({
    instructions: 'A US trucking broker on a recorded line: curt, impatient, low offer, hard edge. Short sentences.',
    voices: Object.freeze({
      'google/gemini-2.5-flash-tts': 'Charon',
      'fish-audio/s3-pro:free': null,
      'mistralai/voxtral-mini-tts-3-0': 'en_paul_confident',
    }),
  }),
  rookie: Object.freeze({
    instructions: 'A young US trucking broker, unsure and slightly nervous, polite, thinking out loud.',
    voices: Object.freeze({
      'google/gemini-2.5-flash-tts': 'Puck',
      'fish-audio/s3-pro:free': null,
      'mistralai/voxtral-mini-tts-3-0': 'en_paul_neutral',
    }),
  }),
  veteran: Object.freeze({
    instructions: 'A warm, friendly US trucking broker with twenty years on the desk: relaxed, helpful, easy.',
    voices: Object.freeze({
      'google/gemini-2.5-flash-tts': 'Orus',
      'fish-audio/s3-pro:free': null,
      'mistralai/voxtral-mini-tts-3-0': 'en_paul_cheerful',
    }),
  }),
  rushed: Object.freeze({
    instructions: 'A rushed US trucking broker: clipped, hurried, no patience for a long question.',
    voices: Object.freeze({
      'google/gemini-2.5-flash-tts': 'Fenrir',
      'fish-audio/s3-pro:free': null,
      'mistralai/voxtral-mini-tts-3-0': 'en_paul_frustrated',
    }),
  }),
  paperwork_strict: Object.freeze({
    instructions: 'A precise US trucking broker: even, matter-of-fact, no warmth and no rush.',
    voices: Object.freeze({
      'google/gemini-2.5-flash-tts': 'Algenib',
      'fish-audio/s3-pro:free': null,
      // A second male voice, so two brokers at the same desk do not sound alike.
      'mistralai/voxtral-mini-tts-3-0': 'gb_oliver_neutral',
    }),
  }),
  shady: Object.freeze({
    instructions: 'A smooth, over-friendly US trucking broker who is in a hurry to close and a little too casual.',
    voices: Object.freeze({
      'google/gemini-2.5-flash-tts': 'Iapetus',
      'fish-audio/s3-pro:free': null,
      // The one female voice: smooth and a little sly, not another Paul.
      'mistralai/voxtral-mini-tts-3-0': 'gb_jane_sarcasm',
    }),
  }),
})

// Any line from an unknown character still gets a spoken voice.
export const DEFAULT_VOICE_KEY = 'veteran'

const MISTRAL_PREFIXES = Object.keys(MISTRAL_VOICE_VARIANTS)

// The voice id for a mood, or null when this base voice does not publish it.
function moodVoice(baseVoice, mood) {
  const prefix = MISTRAL_PREFIXES.find((p) => baseVoice.startsWith(`${p}_`))
  if (!prefix) return null
  const word = String(mood ?? '').toLowerCase().match(/[a-z]+/g) ?? []
  for (const token of word) {
    const variant = MOOD_VARIANTS[token]
    if (variant && MISTRAL_VOICE_VARIANTS[prefix].includes(variant)) return `${prefix}_${variant}`
  }
  return null
}

export function voiceFor(model, characterKey, mood) {
  const entry = CHARACTER_VOICES[characterKey] ?? CHARACTER_VOICES[DEFAULT_VOICE_KEY]
  const base = entry.voices[model] ?? null
  const voice = model === MISTRAL && base && mood ? moodVoice(base, mood) ?? base : base
  return { voice, instructions: entry.instructions }
}

// The character the broker's own persona describes. The personas are free
// text (migrations 013 and 052), so this reads keywords in one fixed order:
// the first group that matches wins, and a persona that matches none keeps
// the default voice. Server code only -- the dispatcher never sees a key.
const PERSONA_CHARACTER = Object.freeze([
  ['shady', /\b(?:charming|smooth|evasive|overly agreeable|vague|non-answer)\b/i],
  ['hard_bargainer', /\b(?:haggle|pushes? hard|push on price|opens low|counter every number)\b/i],
  ['paperwork_strict', /\b(?:precise|methodical|exact|formal|to the cent)\b/i],
  ['rushed', /\b(?:blunt|fast|efficient|impersonal|no small talk)\b/i],
  ['rookie', /\b(?:apologetic|juggling|scattered|unsure|nervous)\b/i],
])

export function characterKeyForPersona(persona) {
  const text = String(persona ?? '')
  for (const [key, pattern] of PERSONA_CHARACTER) if (pattern.test(text)) return key
  return DEFAULT_VOICE_KEY
}
