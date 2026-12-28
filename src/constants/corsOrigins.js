// CORS_ORIGIN as a list: the site answers on its own domain and on the
// vercel.app address at the same time, so one value is no longer enough.
// Pure, so tests can import it without loading config.js.
export const DEFAULT_CORS_ORIGIN = 'http://localhost:5173'

// Exactly what a browser sends in the Origin header: http(s), no path, no
// query, lower-case host, no default port. cors() compares the strings, so
// anything else would sit in the list and never match. '*' is refused by
// name too, since `new URL` accepts it inside a host.
function isBareOrigin(value) {
  if (value.includes('*')) return false
  try {
    const url = new URL(value)
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.origin === value
  } catch {
    return false
  }
}

export function parseCorsOrigins(raw) {
  const entries = (raw ?? '')
    .split(',')
    .map((entry) => entry.trim().replace(/\/+$/, ''))
    .filter((entry) => entry !== '')
  const origins = entries.length > 0 ? [...new Set(entries)] : [DEFAULT_CORS_ORIGIN]
  return { origins, invalid: origins.filter((origin) => !isBareOrigin(origin)) }
}
