// One spoken line per broker character, for a human to listen and approve.
//
// It uses the same settings as the server: DEFAULT_MODEL and voiceFor() from
// src/modules/voice/voices.config.js, so the clip you hear is the clip the
// Listen button will ask for. Tool only: nothing here is imported by the app.
//
// Money rules:
//   - the whole run is capped at BUDGET_USD (6 calls, a few hundredths of a cent each);
//   - each call is priced BEFORE it is made;
//   - the same model+voice+text is cached on disk and never paid twice;
//   - the running total lives in output/voice-lab/characters-spend.json.
//
// The API key is read from backend/.env and never printed. OPENROUTER_API_KEY
// is used when present, otherwise CHAT_API_KEY (also an OpenRouter key).
//
// Run: node scripts/voice-characters.mjs

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { DEFAULT_MODEL, voiceFor } from '../src/modules/voice/voices.config.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const BACKEND = path.resolve(HERE, '..')
const ROOT = path.resolve(BACKEND, '..')
const OUT = path.resolve(ROOT, 'output/voice-lab')
const DIR = path.join(OUT, 'characters')
const CACHE = path.join(DIR, '.cache')
const SPEND_FILE = path.join(OUT, 'characters-spend.json')
const INDEX = path.join(OUT, 'characters.html')

const API = 'https://openrouter.ai/api/v1'
const BUDGET_USD = 0.03
const FALLBACK_PRICE_PER_1000 = 0.01
const MAX_CHARS = 300

const LINES = [
  {
    character: 'hard_bargainer',
    mood: 'confident',
    text: "That's too high. I'm at twenty-one fifty on this one, and that's my max.",
  },
  {
    character: 'rookie',
    mood: 'confused',
    text: 'Uh, I think I can do twenty-three hundred? Let me check with my supervisor first.',
  },
  {
    character: 'veteran',
    mood: 'happy',
    text: 'Hey, good to hear from you. I can do twenty-four hundred on this load. Want me to book it?',
  },
  {
    character: 'rushed',
    mood: 'frustrated',
    text: "Look, twenty-four hundred, that's it. I got three other calls waiting on this load.",
  },
  {
    character: 'paperwork_strict',
    mood: 'neutral',
    text: 'Pickup is Friday at eight, delivery Monday by noon. Please give me the numbers exactly.',
  },
  {
    character: 'shady',
    mood: 'sarcastic',
    text: "This one is a sweetheart, trust me. We'll sort the payment out later, no worries.",
  },
]

function readKey() {
  const text = fs.readFileSync(path.join(BACKEND, '.env'), 'utf8')
  const values = {}
  for (const line of text.split(/\r?\n/)) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim())
    if (m) values[m[1]] = m[2].trim().replace(/^["']|["']$/g, '')
  }
  const key = values.OPENROUTER_API_KEY || values.CHAT_API_KEY
  if (!key) throw new Error('no OpenRouter key in backend/.env (OPENROUTER_API_KEY or CHAT_API_KEY)')
  return key
}

const KEY = readKey()
const HEADERS = { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' }

function loadSpend() {
  try {
    return JSON.parse(fs.readFileSync(SPEND_FILE, 'utf8'))
  } catch {
    return { budgetUsd: BUDGET_USD, spentUsd: 0, calls: [] }
  }
}

const saveSpend = (spend) => fs.writeFileSync(SPEND_FILE, `${JSON.stringify(spend, null, 2)}\n`)

async function getJson(url) {
  const res = await fetch(url, { headers: { Authorization: `Bearer ${KEY}` } })
  if (!res.ok) throw new Error(`${res.status} ${url}`)
  return res.json()
}

// USD per 1000 characters, from the model list pricing field. Text is
// counted as 4 characters per token (same assumption as the voice lab).
async function pricePerThousand() {
  try {
    const list = await getJson(`${API}/models?output_modalities=speech`)
    const model = (list.data ?? []).find((m) => m.id === DEFAULT_MODEL)
    const input = Number(model?.pricing?.prompt ?? NaN)
    if (!Number.isFinite(input) || input <= 0) return FALLBACK_PRICE_PER_1000
    const output = Number(model?.pricing?.completion ?? 0)
    const audio = output > 0 ? (1000 / 15) * 25 * output : 0
    return (1000 / 4) * input + audio
  } catch {
    return FALLBACK_PRICE_PER_1000
  }
}

async function synth({ voice, text, format }) {
  const body = { model: DEFAULT_MODEL, input: text, response_format: format }
  if (voice) body.voice = voice
  const started = Date.now()
  const res = await fetch(`${API}/audio/speech`, {
    method: 'POST',
    headers: HEADERS,
    body: JSON.stringify(body),
  })
  const latencyMs = Date.now() - started
  if (!res.ok) {
    const detail = await res.text()
    return { ok: false, status: res.status, detail: detail.slice(0, 300), latencyMs }
  }
  return { ok: true, buf: Buffer.from(await res.arrayBuffer()), latencyMs }
}

const hashKey = (parts) => crypto.createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 32)

async function main() {
  fs.mkdirSync(DIR, { recursive: true })
  fs.mkdirSync(CACHE, { recursive: true })

  const spend = loadSpend()
  spend.budgetUsd = BUDGET_USD
  saveSpend(spend)

  const perThousand = await pricePerThousand()
  const results = []
  let stopReason = null

  for (const line of LINES) {
    if (spend.spentUsd >= BUDGET_USD) {
      stopReason = 'budget reached'
      break
    }
    if (line.text.length > MAX_CHARS) throw new Error(`line too long: ${line.character}`)

    const { voice } = voiceFor(DEFAULT_MODEL, line.character, line.mood)
    const format = 'mp3'
    const cacheKey = hashKey([DEFAULT_MODEL, voice ?? '-', line.text, format])
    const cachedFile = path.join(CACHE, `${cacheKey}.${format}`)
    const file = path.join(DIR, `${line.character}.${format}`)

    if (fs.existsSync(cachedFile)) {
      fs.copyFileSync(cachedFile, file)
      results.push({ character: line.character, voice, mood: line.mood, text: line.text, file, latencyMs: null, estimateUsd: 0, cached: true })
      console.log(`  cached ${line.character}`)
      continue
    }

    const estimate = (perThousand * line.text.length) / 1000
    if (spend.spentUsd + estimate > BUDGET_USD) {
      stopReason = `next call would pass the budget (${spend.spentUsd.toFixed(5)} + ${estimate.toFixed(5)})`
      break
    }

    const attempt = await synth({ voice, text: line.text, format })
    if (!attempt.ok) {
      results.push({ character: line.character, voice, mood: line.mood, text: line.text, failed: true, status: attempt.status, detail: attempt.detail, latencyMs: attempt.latencyMs })
      console.log(`  ${line.character} failed: ${attempt.status} ${attempt.detail.slice(0, 120)}`)
      continue
    }

    fs.writeFileSync(file, attempt.buf)
    fs.writeFileSync(cachedFile, attempt.buf)
    spend.spentUsd += estimate
    spend.calls.push({
      model: DEFAULT_MODEL,
      character: line.character,
      voice,
      chars: line.text.length,
      estimateUsd: Number(estimate.toFixed(6)),
      latencyMs: attempt.latencyMs,
      at: new Date().toISOString(),
    })
    saveSpend(spend)

    results.push({ character: line.character, voice, mood: line.mood, text: line.text, file, latencyMs: attempt.latencyMs, estimateUsd: Number(estimate.toFixed(6)), cached: false })
    console.log(`  ${line.character}: ${voice}, ${attempt.latencyMs} ms, ~$${estimate.toFixed(5)} (total $${spend.spentUsd.toFixed(5)})`)
  }

  writePage(results, spend, stopReason, perThousand)
  console.log(`\nSpent: $${spend.spentUsd.toFixed(5)} of $${BUDGET_USD}.`)
  if (stopReason) console.log(`Stopped early: ${stopReason}`)
  console.log(`Page: ${path.relative(ROOT, INDEX)}`)
}

const ESC = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))

function writePage(results, spend, stopReason, perThousand) {
  const rows = results.map((r) => {
    const src = path.relative(OUT, r.file).replace(/\\/g, '/')
    const meta = r.failed
      ? `no audio (${ESC(r.status)}) ${ESC(r.detail)}`
      : `voice: ${ESC(r.voice ?? 'model default')} · mood: ${ESC(r.mood)} · ${r.cached ? 'cached' : `~$${(r.estimateUsd ?? 0).toFixed(5)}`}`
    return `<div class="row${r.failed ? ' failed' : ''}">
  <div class="who">${ESC(r.character)}</div>
  ${r.failed ? '' : `<audio controls preload="none" src="${ESC(src)}"></audio>`}
  <div class="meta">${meta}<br><q>${ESC(r.text)}</q></div>
</div>`
  }).join('\n')

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Broker characters — one voice each</title>
<style>
  :root { color-scheme: dark; }
  body { margin: 0 auto; max-width: 820px; padding: 32px 20px 64px; background: #101215; color: #e6e8ee; font: 15px/1.5 system-ui, sans-serif; }
  h1 { font-size: 20px; margin: 0 0 4px; }
  .sub { color: #9aa1ad; margin: 0 0 24px; }
  .row { display: grid; grid-template-columns: 160px 1fr; gap: 12px; padding: 12px 0; border-top: 1px solid #1d222a; align-items: start; }
  .row:first-of-type { border-top: 0; }
  .who { font-family: ui-monospace, monospace; font-size: 13px; color: #cfd4dd; padding-top: 6px; }
  .meta { grid-column: 1 / -1; color: #9aa1ad; font-size: 12.5px; }
  audio { width: 100%; max-width: 420px; }
  q { color: #cfd4dd; }
  .failed .meta { color: #e08a8a; }
  footer { color: #9aa1ad; font-size: 13px; border-top: 1px solid #262b33; padding-top: 12px; }
</style>
</head>
<body>
<h1>Broker characters</h1>
<p class="sub">One line per character, spoken with ${ESC(DEFAULT_MODEL)}. Listen and confirm.</p>
${rows}
<footer>
  Budget: $${spend.budgetUsd.toFixed(2)} · spent about $${spend.spentUsd.toFixed(5)} · price $${perThousand.toFixed(5)} per 1000 characters
  ${stopReason ? `<br>Stopped early: ${ESC(stopReason)}` : ''}
</footer>
</body>
</html>
`
  fs.writeFileSync(INDEX, html)
  fs.writeFileSync(path.join(DIR, 'results.json'), `${JSON.stringify({
    generatedAt: new Date().toISOString(),
    model: DEFAULT_MODEL,
    budgetUsd: BUDGET_USD,
    spentUsd: Number(spend.spentUsd.toFixed(6)),
    stopReason,
    results: results.map((r) => ({ ...r, file: path.relative(OUT, r.file).replace(/\\/g, '/') })),
  }, null, 2)}\n`)
}

main().catch((err) => {
  console.error(`character samples failed: ${err.message}`)
  process.exitCode = 1
})
