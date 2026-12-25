// /weekly-sheet over HTTP, against the real schema. The app's pool is pointed
// at one rolled-back client for the length of each test: a BEGIN/COMMIT inside
// a request becomes a savepoint, so nothing is ever committed.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import ExcelJS from 'exceljs'
import { hasDb } from './helpers/db.js'
import { inRollback } from './helpers/rollback.js'
import { weeklyFixture } from './helpers/weeklySheetFixture.js'
import app from '../src/app.js'
import { pool } from '../src/db/pool.js'
import { sign } from '../src/lib/token.js'
import { globalLimiter } from '../src/middleware/rateLimit.js'

const NESTED = { BEGIN: 'SAVEPOINT request', COMMIT: 'RELEASE SAVEPOINT request', ROLLBACK: 'ROLLBACK TO SAVEPOINT request' }

function http(name, fn) {
  test(name, { skip: !hasDb }, () => inRollback(pool, async (client) => {
    const f = await weeklyFixture(client)
    const real = { query: pool.query, connect: pool.connect }
    const borrowed = { query: (text, params) => client.query(NESTED[text] ?? text, params), release() {} }
    pool.query = borrowed.query
    pool.connect = async () => borrowed
    const server = app.listen(0, '127.0.0.1')
    await new Promise((r) => server.once('listening', r))
    const base = `http://127.0.0.1:${server.address().port}/weekly-sheet`
    const call = async (userId, method, path, body) => {
      await globalLimiter.resetKey('127.0.0.1')
      const headers = userId ? { authorization: `Bearer ${sign({ id: userId })}` } : {}
      if (body !== undefined) headers['content-type'] = 'application/json'
      const res = await fetch(`${base}${path}`, { method, headers, body: body && JSON.stringify(body) })
      const json = res.headers.get('content-type')?.includes('application/json') ? await res.json() : null
      const file = json ? null : Buffer.from(await res.arrayBuffer())
      return { status: res.status, headers: res.headers, json, file, code: json?.error?.code }
    }
    try {
      await fn({ f, call, client })
    } finally {
      Object.assign(pool, real)
      await new Promise((r) => server.close(r))
    }
  }))
}

test.after(() => pool.end())

http('dispatchers and admins read the sheet; others do not', async ({ f, call }) => {
  assert.equal((await call(null, 'GET', '')).status, 401)
  assert.equal((await call(f.hr, 'GET', '')).status, 403)
  const mine = await call(f.alex, 'GET', `?week=${f.week}`)
  assert.equal(mine.status, 200)
  assert.deepEqual(mine.json.viewer, { userId: f.alex, isAdmin: false })
  assert.deepEqual(mine.json.rows.filter((r) => r.canEdit).map((r) => r.dispatcherId), [f.alex])
  const all = await call(f.boss, 'GET', `?week=${f.week}`)
  assert.equal(all.status, 200)
  assert.ok(all.json.rows.every((r) => r.canEdit))
  assert.equal((await call(f.hr, 'GET', '/export')).status, 403)
  assert.equal((await call(f.hr, 'GET', `/${f.week}/history`)).status, 403)
})

http('editing over HTTP: own 200, other 403, admin 200, non-dispatcher 403', async ({ f, call }) => {
  const cell = (id, field = 'gross') => `/${f.week}/rows/${id}/${field}`
  const own = await call(f.alex, 'PUT', cell(f.alex), { value: 4000 })
  assert.equal(own.status, 200)
  assert.equal(own.json.rows.find((r) => r.dispatcherId === f.alex).cells.gross.value, 4000)

  const other = await call(f.adam, 'PUT', cell(f.alex), { value: 1 })
  assert.deepEqual([other.status, other.code], [403, 'FORBIDDEN'])
  assert.equal((await call(f.adam, 'DELETE', cell(f.alex))).status, 403)
  assert.equal((await call(f.hr, 'PUT', cell(f.hr), { value: 1 })).status, 403)
  assert.equal((await call(f.boss, 'PUT', cell(f.alex), { value: 4100 })).status, 200)
  assert.equal((await call(f.alex, 'DELETE', cell(f.alex))).status, 200)

  const history = await call(f.adam, 'GET', `/${f.week}/history`)
  assert.deepEqual(history.json.entries.map((e) => e.action), ['restore', 'edit', 'edit'])
})

http('bad input is refused', async ({ f, call }) => {
  const put = (path, body) => call(f.boss, 'PUT', path, body)
  const good = `/${f.week}/rows/${f.alex}`
  assert.equal((await put(`${good}/profit`, { value: 1 })).status, 400)
  assert.equal((await put(`${good}/gross`, { value: -1 })).status, 400)
  assert.equal((await put(`${good}/gross`, { value: 1.5 })).status, 400)
  assert.equal((await put(`${good}/gross`, { value: '5' })).status, 400)
  assert.equal((await put(`${good}/loads`, { value: 1000 })).status, 400)
  assert.equal((await put(`/9999-01-04/rows/${f.alex}/gross`, { value: 1 })).status, 400)
  assert.equal((await put(`/2026-02-30/rows/${f.alex}/gross`, { value: 1 })).status, 400)
  const missing = await put(`/${f.week}/rows/00000000-0000-0000-0000-000000000000/gross`, { value: 1 })
  assert.deepEqual([missing.status, missing.code], [404, 'USER_NOT_FOUND'])
  assert.equal((await call(f.alex, 'GET', '?week=9999-01-04')).status, 400)
  // Year 0000 is a JavaScript date and not a PostgreSQL one.
  for (const week of ['0000-01-01', '1999-12-31']) {
    assert.equal((await call(f.alex, 'GET', `?week=${week}`)).status, 400)
    assert.equal((await call(f.alex, 'GET', `/export?week=${week}`)).status, 400)
    assert.equal((await call(f.alex, 'GET', `/${week}/history`)).status, 400)
    assert.equal((await put(`/${week}/rows/${f.alex}/gross`, { value: 1 })).status, 400)
  }
})

http('export is an attachment named after the week', async ({ f, call }) => {
  const res = await call(f.alex, 'GET', `/export?week=${f.week}`)
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('content-disposition'), `attachment; filename="weekly-sheet-${f.week}.xlsx"`)
  assert.match(res.headers.get('content-type'), /spreadsheetml/)
})

http('the screen history stops at 200; the export holds every entry', async ({ f, call, client }) => {
  await client.query(
    `INSERT INTO weekly_sheet_edits (week_start, dispatcher_id, field, action, old_value, new_value, changed_by)
     SELECT $1::date, $2::uuid, 'gross', 'edit', n, n + 1, $2::uuid FROM generate_series(1, 205) n`,
    [f.week, f.alex])
  const screen = await call(f.alex, 'GET', `/${f.week}/history`)
  assert.equal(screen.json.entries.length, 200)
  assert.equal(screen.json.entries[0].oldValue, 205)
  const book = new ExcelJS.Workbook()
  await book.xlsx.load((await call(f.alex, 'GET', `/export?week=${f.week}`)).file)
  assert.equal(book.getWorksheet('Edits').rowCount, 206)
})
