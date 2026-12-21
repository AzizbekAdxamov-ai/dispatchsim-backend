// The broker voice service: what it sends to the provider, what it caches,
// and how it fails. No network: fetch is replaced.

import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'

process.env.BROKER_VOICE_ENABLED = 'true'
process.env.OPENROUTER_API_KEY = 'test-key'

const { speak, clearVoiceCache, MAX_SPEAK_CHARS } = await import('../src/modules/voice/voice.service.js')
const { voiceFor, DEFAULT_MODEL } = await import('../src/modules/voice/voices.config.js')

const AUDIO = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00])

function mockFetch(handler) {
  const calls = []
  globalThis.fetch = async (url, opts) => {
    calls.push({ url, body: JSON.parse(opts.body), headers: opts.headers })
    return handler(url, opts)
  }
  return calls
}

beforeEach(() => {
  clearVoiceCache()
})

test('a line is sent with the default model, the character voice and its instructions', async () => {
  const calls = mockFetch(() => new Response(AUDIO, { status: 200, headers: { 'content-type': 'audio/wav' } }))

  const result = await speak({ text: 'I can do twenty-four hundred on this load.', characterKey: 'hard_bargainer' })

  assert.equal(calls.length, 1)
  assert.match(calls[0].url, /\/audio\/speech$/)
  assert.equal(calls[0].body.model, DEFAULT_MODEL)
  assert.equal(calls[0].body.voice, 'Charon')
  assert.match(calls[0].body.instructions, /curt, impatient/)
  // Gemini TTS refuses mp3, so the service asks for wav.
  assert.equal(calls[0].body.response_format, 'wav')
  assert.equal(result.mimeType, 'audio/wav')
  assert.equal(result.voice, 'Charon')
  assert.equal(Buffer.from(result.audioBase64, 'base64').length, AUDIO.length)
  // Kills: leaking the key into the returned payload.
  assert.equal(JSON.stringify(result).includes('test-key'), false)
})

test('the same line is paid for once and then served from cache', async () => {
  const calls = mockFetch(() => new Response(AUDIO, { status: 200 }))
  const first = await speak({ text: 'Got it, thanks.', characterKey: 'rookie' })
  const second = await speak({ text: 'Got it,  thanks.  ', characterKey: 'rookie' })

  assert.equal(calls.length, 1)
  assert.equal(first.cached, false)
  assert.equal(second.cached, true)
})

test('a different character is a different voice, so a second call is made', async () => {
  const calls = mockFetch(() => new Response(AUDIO, { status: 200 }))
  await speak({ text: 'Same words.', characterKey: 'rookie' })
  await speak({ text: 'Same words.', characterKey: 'rushed' })

  assert.equal(calls.length, 2)
  assert.equal(calls[1].body.voice, 'Fenrir')
})

test('a failing provider is reported as unavailable, not thrown raw', async () => {
  mockFetch(() => new Response('{"error":"bad"}', { status: 500 }))
  await assert.rejects(
    () => speak({ text: 'I can offer twenty-two hundred.', characterKey: 'veteran' }),
    (err) => err.code === 'BROKER_VOICE_UNAVAILABLE',
  )
})

test('a network failure is the same unavailable error', async () => {
  globalThis.fetch = async () => { throw new Error('ECONNRESET') }
  await assert.rejects(
    () => speak({ text: 'Call me back.', characterKey: 'veteran' }),
    (err) => err.code === 'BROKER_VOICE_UNAVAILABLE',
  )
})

test('an empty body from the provider is not cached as silence', async () => {
  mockFetch(() => new Response(new Uint8Array(), { status: 200 }))
  await assert.rejects(
    () => speak({ text: 'Hello.', characterKey: 'veteran' }),
    (err) => err.code === 'BROKER_VOICE_UNAVAILABLE',
  )
})

test('a line over the cap is refused before any provider call', async () => {
  const calls = mockFetch(() => new Response(AUDIO, { status: 200 }))
  await assert.rejects(
    () => speak({ text: 'a'.repeat(MAX_SPEAK_CHARS + 1), characterKey: 'veteran' }),
    (err) => err.code === 'VOICE_LINE_TOO_LONG',
  )
  assert.equal(calls.length, 0)
})

test('every character has a voice on every model, except Fish which publishes none', () => {
  for (const key of ['hard_bargainer', 'rookie', 'veteran', 'rushed', 'paperwork_strict', 'shady', 'unknown-character']) {
    const gemini = voiceFor('google/gemini-2.5-flash-tts', key)
    assert.equal(typeof gemini.voice, 'string')
    assert.ok(gemini.instructions.length > 0)

    const fish = voiceFor('fish-audio/s3-pro:free', key)
    assert.equal(fish.voice, null)

    const mistral = voiceFor('mistralai/voxtral-mini-tts-3-0', key)
    assert.equal(typeof mistral.voice, 'string')
  }
})
