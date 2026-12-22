// POST /voice/speak with the flag on: auth, the length cap, the per-user
// rate limit, and the shape of a successful answer. The provider is mocked,
// so no money is spent and no network is used.

import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'

process.env.BROKER_VOICE_ENABLED = 'true'
process.env.OPENROUTER_API_KEY = 'test-key'

const { default: app } = await import('../src/app.js')
const { sign } = await import('../src/lib/token.js')
const { clearVoiceCache } = await import('../src/modules/voice/voice.service.js')
const { voiceLimiter } = await import('../src/middleware/rateLimit.js')

const AUDIO = new Uint8Array([0x49, 0x44, 0x33])
const USER = '22222222-2222-4222-8222-222222222222'
const token = sign({ id: USER })

// The provider is mocked, the test's own requests to the local server are
// not: keep the real fetch first.
const realFetch = globalThis.fetch.bind(globalThis)
let fetchCalls = 0
globalThis.fetch = async () => {
  fetchCalls += 1
  return new Response(AUDIO, { status: 200, headers: { 'content-type': 'audio/mpeg' } })
}

async function post(body, { auth = true } = {}) {
  const server = app.listen(0, '127.0.0.1')
  await new Promise((r) => server.once('listening', r))
  try {
    const headers = { 'content-type': 'application/json' }
    if (auth) headers.authorization = `Bearer ${token}`
    const res = await realFetch(`http://127.0.0.1:${server.address().port}/voice/speak`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    })
    return { status: res.status, body: await res.json() }
  } finally {
    await new Promise((r) => server.close(r))
  }
}

beforeEach(async () => {
  clearVoiceCache()
  await voiceLimiter.resetKey(USER)
})

test('status reports that speech is on', async () => {
  const server = app.listen(0, '127.0.0.1')
  await new Promise((r) => server.once('listening', r))
  try {
    const res = await realFetch(`http://127.0.0.1:${server.address().port}/voice/status`, {
      headers: { authorization: `Bearer ${token}` },
    })
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), { enabled: true })
  } finally {
    await new Promise((r) => server.close(r))
  }
})

test('a signed-in caller gets base64 audio back', async () => {
  const before = fetchCalls
  const { status, body } = await post({ text: 'I can do twenty-four hundred.', characterKey: 'veteran' })
  assert.equal(status, 200)
  assert.equal(body.mimeType, 'audio/mpeg')
  assert.equal(body.voice, 'en_paul_cheerful')
  assert.equal(Buffer.from(body.audioBase64, 'base64').length, AUDIO.length)
  assert.equal(fetchCalls, before + 1)
})

test('the second request for the same line does not call the provider', async () => {
  await post({ text: 'Sounds good.', characterKey: 'rookie' })
  const before = fetchCalls
  const { status, body } = await post({ text: 'Sounds good.', characterKey: 'rookie' })
  assert.equal(status, 200)
  assert.equal(body.cached, true)
  assert.equal(fetchCalls, before)
})

test('without a token the route is 401', async () => {
  const { status, body } = await post({ text: 'Hello.' }, { auth: false })
  assert.equal(status, 401)
  assert.equal(body.error.code, 'UNAUTHORIZED')
})

test('a line over 400 characters is a 400, not a paid call', async () => {
  const before = fetchCalls
  const { status, body } = await post({ text: 'a'.repeat(401) })
  assert.equal(status, 400)
  assert.equal(body.error.code, 'VALIDATION_ERROR')
  assert.equal(fetchCalls, before)
})

test('an unknown field is refused', async () => {
  const { status } = await post({ text: 'Hello.', model: 'openai/tts-1' })
  assert.equal(status, 400)
})

test('an unknown character is refused rather than spoken in a default costume', async () => {
  const { status } = await post({ text: 'Hello.', characterKey: 'pirate' })
  assert.equal(status, 400)
})

// A call speaks a greeting, fillers and a reply sentence by sentence, so the
// ceiling is 60 a minute per user.
test('a sixty-first line in a minute is rate limited', async () => {
  for (let i = 0; i < 60; i += 1) {
    const { status } = await post({ text: `Line number ${i}.` })
    assert.equal(status, 200)
  }
  const { status, body } = await post({ text: 'One too many.' })
  assert.equal(status, 429)
  assert.equal(body.error.code, 'RATE_LIMITED')
})
