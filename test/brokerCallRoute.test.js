// /broker-chat/:id/call/* with the voice flag off: the area does not exist,
// before auth and before any database work. The limiter test runs a mini app
// with no database.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import express from 'express'

process.env.BROKER_VOICE_ENABLED = 'false'

const { default: app } = await import('../src/app.js')
const { sign } = await import('../src/lib/token.js')
const { callTurnLimiter } = await import('../src/middleware/rateLimit.js')

const ID = '33333333-3333-4333-8333-333333333333'
const token = sign({ id: '11111111-1111-4111-8111-111111111111' })

async function post(path, body, { auth }) {
  const server = app.listen(0, '127.0.0.1')
  await new Promise((r) => server.once('listening', r))
  try {
    const headers = { 'content-type': 'application/json' }
    if (auth) headers.authorization = `Bearer ${token}`
    const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, { method: 'POST', headers, body: JSON.stringify(body) })
    return { status: res.status, body: await res.json() }
  } finally {
    await new Promise((r) => server.close(r))
  }
}

for (const auth of [true, false]) {
  test(`flag off: call/turn is a 404 ${auth ? 'with' : 'without'} a token`, async () => {
    const { status, body } = await post(`/broker-chat/${ID}/call/turn`, { text: 'Hello.' }, { auth })
    assert.equal(status, 404)
    assert.equal(body.error.code, 'ROUTE_NOT_FOUND')
  })
  test(`flag off: call/end is a 404 ${auth ? 'with' : 'without'} a token`, async () => {
    const { status, body } = await post(`/broker-chat/${ID}/call/end`, { seconds: 10 }, { auth })
    assert.equal(status, 404)
    assert.equal(body.error.code, 'ROUTE_NOT_FOUND')
  })
}

test('the call-turn limiter refuses the 31st request in a minute', async () => {
  const mini = express()
  mini.use((req, res, next) => { req.auth = { userId: 'limiter-user' }; next() })
  mini.post('/t', callTurnLimiter, (req, res) => res.json({ ok: true }))
  mini.use((err, req, res, next) => res.status(err.status ?? 429).json({ error: { code: err.code ?? 'RATE_LIMITED' } })) // eslint-disable-line no-unused-vars
  const server = mini.listen(0, '127.0.0.1')
  await new Promise((r) => server.once('listening', r))
  try {
    await callTurnLimiter.resetKey('limiter-user')
    const url = `http://127.0.0.1:${server.address().port}/t`
    for (let i = 0; i < 30; i += 1) assert.equal((await fetch(url, { method: 'POST' })).status, 200)
    assert.equal((await fetch(url, { method: 'POST' })).status, 429)
  } finally {
    await new Promise((r) => server.close(r))
  }
})
