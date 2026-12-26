// /driver-chat is the dispatcher's desk, like /broker-chat. No database:
// pool.query is stubbed to answer the role lookup and the thread list.

import { test, after } from 'node:test'
import assert from 'node:assert/strict'

process.env.DATABASE_URL ??= 'postgresql://u:p@localhost:5432/x'
process.env.JWT_SECRET ??= 'x'.repeat(48)

const { default: app } = await import('../src/app.js')
const { pool } = await import('../src/db/pool.js')
const { sign } = await import('../src/lib/token.js')
const { globalLimiter } = await import('../src/middleware/rateLimit.js')

const realQuery = pool.query
let roles = []
let queries = []
pool.query = async (text) => {
  queries.push(text)
  return { rows: /FROM user_roles/.test(text) ? roles.map((role) => ({ role })) : [] }
}

await globalLimiter.resetKey('127.0.0.1')
const server = app.listen(0, '127.0.0.1')
await new Promise((r) => server.once('listening', r))
after(async () => {
  pool.query = realQuery
  await new Promise((r) => server.close(r))
})

const ID = '00000000-0000-4000-8000-000000000001'
const ROUTES = [['GET', ''], ['POST', ''], ['GET', `/${ID}`], ['POST', `/${ID}/messages`]]

async function call(method, path, token = sign({ id: ID })) {
  queries = []
  const res = await fetch(`http://127.0.0.1:${server.address().port}/driver-chat${path}`, {
    method,
    headers: token ? { authorization: `Bearer ${token}` } : {},
  })
  return { status: res.status, body: await res.json() }
}

test('no token is 401 on every route', async () => {
  for (const [method, path] of ROUTES) {
    assert.equal((await call(method, path, null)).status, 401, `${method} ${path}`)
  }
})

test('other roles and no role at all are FORBIDDEN on every route', async () => {
  for (const granted of [['hr'], ['finance'], ['fleet-manager'], []]) {
    roles = granted
    for (const [method, path] of ROUTES) {
      const { status, body } = await call(method, path)
      const label = `${granted.join() || 'no role'} ${method} ${path}`
      assert.equal(status, 403, label)
      assert.equal(body.error.code, 'FORBIDDEN', label)
      // Only the role lookup ran: the handler was never reached.
      assert.equal(queries.length, 1, label)
    }
  }
})

test('a dispatcher gets the thread list, alone or among other roles', async () => {
  for (const granted of [['dispatcher'], ['hr', 'dispatcher']]) {
    roles = granted
    const { status, body } = await call('GET', '')
    assert.equal(status, 200, granted.join())
    assert.deepEqual(body, { threads: [] })
  }
})
