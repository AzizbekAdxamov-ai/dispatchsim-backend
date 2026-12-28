// Which origins the API answers, and which it refuses.
//
// This exists because of a bug that cost an hour and pointed at the wrong
// thing: Vite took port 5174 when 5173 was busy, the hardcoded CORS origin
// refused every request from it, the browser hid the refusal (that is what
// a CORS refusal IS), and the login page said "Cannot reach the server. Is
// the API running?" -- while /health answered fine. The message named a
// cause that was not the cause.
//
// The regex is tested rather than the middleware: cors() is a dependency,
// the decision is ours. Each test names the mutation it kills.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import cors from 'cors'
import { parseCorsOrigins } from '../src/constants/corsOrigins.js'

const here = dirname(fileURLToPath(import.meta.url))

// Read the pattern out of app.js rather than restating it -- a copy here
// would pass while the shipped one drifted.
function localhostPattern() {
  const src = readFileSync(join(here, '../src/app.js'), 'utf8')
  const m = src.match(/const LOCALHOST_ORIGIN = (\/.*\/)\n/)
  assert.ok(m, 'expected LOCALHOST_ORIGIN in app.js')
  // eslint-disable-next-line no-eval
  return eval(m[1])
}

test('any localhost port is allowed in development', () => {
  const re = localhostPattern()
  // Kills: the pattern pinned to one port again -- the bug itself.
  for (const origin of [
    'http://localhost:5173', 'http://localhost:5174', 'http://localhost:4173',
    'http://127.0.0.1:5173', 'http://localhost',
  ]) {
    assert.ok(re.test(origin), `${origin} should be allowed in dev`)
  }
})

test('a host that merely contains "localhost" is refused', () => {
  const re = localhostPattern()
  // Kills: an unanchored pattern, or one built with .includes() -- the
  // classic way a dev convenience becomes a hole. `localhost.evil.com`
  // resolves wherever its owner points it.
  for (const origin of [
    'http://localhost.evil.com', 'http://evil.com:5173', 'https://evil.com',
    'http://notlocalhost', 'http://localhost@evil.com', 'http://evil.com/localhost',
  ]) {
    assert.ok(!re.test(origin), `${origin} must be refused`)
  }
})

test('production does not use the localhost pattern at all', () => {
  const src = readFileSync(join(here, '../src/app.js'), 'utf8')
  // Kills: the widened origin leaking into production, where an attacker
  // is not on the developer's own machine and localhost means nothing.
  assert.match(src, /config\.isProd\s*\?\s*config\.corsOrigins\s*:/,
    'production must take config.corsOrigins, not the pattern')
})

const SITE = 'https://www.grossmasters.com'
const VERCEL = 'https://dispatchsim-frontend.vercel.app'

test('one value becomes a list of one', () => {
  // Kills: the parser returning the bare string, which cors() would treat
  // as a fixed header rather than a list to match against.
  assert.deepEqual(parseCorsOrigins(SITE), { origins: [SITE], invalid: [] })
})

test('two values are trimmed, lose trailing slashes and are not repeated', () => {
  // Kills: no trim, no slash strip, no dedupe, or empty entries kept.
  assert.deepEqual(parseCorsOrigins(` ${SITE}/ , ${VERCEL} ,, ${SITE} `),
    { origins: [SITE, VERCEL], invalid: [] })
})

test('unset or blank falls back to the local dev server', () => {
  // Kills: an empty list, which would refuse every browser.
  for (const raw of [undefined, '', '   ', ' , ']) {
    assert.deepEqual(parseCorsOrigins(raw), { origins: ['http://localhost:5173'], invalid: [] })
  }
})

test("'*' is refused", () => {
  // Kills: a wildcard slipping through, alone, beside a real origin, or
  // inside a host name.
  for (const raw of ['*', `${SITE},*`, 'https://*.vercel.app']) {
    assert.equal(parseCorsOrigins(raw).invalid.length, 1, raw)
  }
})

test('a value with a path is refused', () => {
  // Kills: checking only that the value parses as a URL.
  for (const raw of [`${SITE}/login`, `${SITE}?a=1`, 'https://user@evil.com']) {
    assert.deepEqual(parseCorsOrigins(raw).invalid, [raw])
  }
})

test('a value without a scheme, or with a non-web one, is refused', () => {
  // Kills: a bare host accepted, which no Origin header would ever equal.
  for (const raw of ['www.grossmasters.com', 'localhost:5173', 'ftp://grossmasters.com']) {
    assert.deepEqual(parseCorsOrigins(raw).invalid, [raw])
  }
})

// The real cors package, given the array the way app.js gives it.
function allowedOrigin(list, origin) {
  const headers = {}
  const res = {
    getHeader: (name) => headers[name.toLowerCase()],
    setHeader: (name, value) => { headers[name.toLowerCase()] = value },
  }
  cors({ origin: list })({ method: 'GET', headers: { origin } }, res, () => {})
  return headers['access-control-allow-origin']
}

test('cors reflects a listed origin and gives nothing to any other', () => {
  const { origins } = parseCorsOrigins(`${SITE},${VERCEL}`)
  // Kills: only the first entry honoured, a wildcard answer, or prefix
  // matching that would let a lookalike host in.
  assert.equal(allowedOrigin(origins, SITE), SITE)
  assert.equal(allowedOrigin(origins, VERCEL), VERCEL)
  for (const origin of ['https://evil.com', `${SITE}.evil.com`, 'http://www.grossmasters.com', 'http://localhost:5173']) {
    assert.equal(allowedOrigin(origins, origin), undefined, origin)
  }
})
