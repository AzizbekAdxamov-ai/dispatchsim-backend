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

export const DEFAULT_MODEL = 'google/gemini-2.5-flash-tts'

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
      'mistralai/voxtral-mini-tts-3-0': 'en_paul_neutral',
    }),
  }),
  shady: Object.freeze({
    instructions: 'A smooth, over-friendly US trucking broker who is in a hurry to close and a little too casual.',
    voices: Object.freeze({
      'google/gemini-2.5-flash-tts': 'Iapetus',
      'fish-audio/s3-pro:free': null,
      'mistralai/voxtral-mini-tts-3-0': 'en_paul_confident',
    }),
  }),
})

// Any line from an unknown character still gets a spoken voice.
export const DEFAULT_VOICE_KEY = 'veteran'

export function voiceFor(model, characterKey) {
  const entry = CHARACTER_VOICES[characterKey] ?? CHARACTER_VOICES[DEFAULT_VOICE_KEY]
  return { voice: entry.voices[model] ?? null, instructions: entry.instructions }
}
