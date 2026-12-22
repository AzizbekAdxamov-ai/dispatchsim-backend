// Speech for the broker chat: one short line at a time, on request.
//
// The dispatcher taps a button; this turns the broker's own sentence into
// audio. It never runs on its own and it never blocks the text: if the
// provider is down, the chat still works and only the button reports the
// failure.
//
// A line already spoken is kept in memory by content hash, so replaying the
// same message costs nothing.

import crypto from 'node:crypto'
import config from '../../config.js'
import { AppError } from '../../lib/errors.js'
import { DEFAULT_MODEL, MODEL_FORMATS, MODELS_WITH_INSTRUCTIONS, voiceFor } from './voices.config.js'

const CACHE_LIMIT = 40
const TIMEOUT_MS = 20_000
// A spoken line is shorter than the typed one: the route refuses anything
// over this, so a whole conversation cannot be sent to a paid endpoint.
export const MAX_SPEAK_CHARS = 400

const cache = new Map()

const keyFor = (parts) => crypto.createHash('sha256').update(parts.join('|')).digest('hex')

function remember(key, value) {
  if (cache.size >= CACHE_LIMIT) {
    const oldest = cache.keys().next().value
    cache.delete(oldest)
  }
  cache.set(key, value)
}

export function clearVoiceCache() {
  cache.clear()
}

// The mood is a delivery note, not content: capped and stripped to one line,
// so a caller cannot smuggle instructions or a second paragraph into it.
function moodLine(mood) {
  if (!mood) return ''
  const clean = String(mood).replace(/\s+/g, ' ').trim().slice(0, 80)
  return clean ? ` Delivery: ${clean}.` : ''
}

/**
 * Speak one broker line.
 *
 * @param {{ text: string, characterKey?: string, mood?: string }} input
 * @returns {Promise<{ audioBase64: string, mimeType: string, model: string, voice: string|null, cached: boolean }>}
 */
export async function speak({ text, characterKey, mood } = {}) {
  const line = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (!line) throw new AppError('VALIDATION_ERROR')
  if (line.length > MAX_SPEAK_CHARS) throw new AppError('VOICE_LINE_TOO_LONG')

  const model = config.brokerVoiceModel || DEFAULT_MODEL
  const formats = MODEL_FORMATS[model]
  if (!formats) throw new AppError('BROKER_VOICE_UNAVAILABLE')

  const { voice, instructions } = voiceFor(model, characterKey, mood)
  const delivery = MODELS_WITH_INSTRUCTIONS.includes(model) ? `${instructions}${moodLine(mood)}` : null

  const key = keyFor([model, voice ?? '-', delivery ?? '-', formats.format, line])
  const hit = cache.get(key)
  if (hit) return { ...hit, cached: true }

  if (!config.brokerVoiceApiKey) throw new AppError('BROKER_VOICE_UNAVAILABLE')

  const body = { model, input: line, response_format: formats.format }
  if (voice) body.voice = voice
  if (delivery) body.instructions = delivery

  let res
  try {
    res = await fetch(`${config.brokerVoiceBaseUrl}/audio/speech`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.brokerVoiceApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  } catch {
    // Timeout, DNS, a refused connection: all the same to the caller.
    throw new AppError('BROKER_VOICE_UNAVAILABLE')
  }

  if (!res.ok) throw new AppError('BROKER_VOICE_UNAVAILABLE')

  const buf = Buffer.from(await res.arrayBuffer())
  if (buf.length === 0) throw new AppError('BROKER_VOICE_UNAVAILABLE')

  const value = { audioBase64: buf.toString('base64'), mimeType: formats.mimeType, model, voice }
  remember(key, value)
  return { ...value, cached: false }
}
