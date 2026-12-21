// /voice with the flag off: the area does not exist. This file must set the
// flag before config.js is first imported, so the check runs at import time.

import { test } from 'node:test'
import assert from 'node:assert/strict'

process.env.BROKER_VOICE_ENABLED = 'false'

const { default: app } = await import('../src/app.js')
const { sign } = await import('../src/lib/token.js')

async function request(path, init) {
  const server = app.listen(0, '127.0.0.1')
  await new Promise((r) => server.once('listening', r))
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, init)
    return { status: res.status, body: await res.json() }
  } finally {
    await new Promise((r) => server.close(r))
  }
}

test('with the flag off, /voice/speak is a plain 404', async () => {
  // Kills: mounting the route without the flag guard.
  const token = sign({ id: '11111111-1111-4111-8111-111111111111' })
  const { status, body } = await request('/voice/speak', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ text: 'Hello.' }),
  })
  assert.equal(status, 404)
  assert.equal(body.error.code, 'ROUTE_NOT_FOUND')
})

test('with the flag off, /voice/status is a plain 404 too', async () => {
  const token = sign({ id: '11111111-1111-4111-8111-111111111111' })
  const { status } = await request('/voice/status', { headers: { authorization: `Bearer ${token}` } })
  assert.equal(status, 404)
})
