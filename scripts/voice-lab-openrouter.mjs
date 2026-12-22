// Local voice lab for the broker voice feature.
//
// It asks the three candidate OpenRouter text-to-speech models to read four
// short broker lines, so a human can listen and pick one. It is a tool, not
// app code: nothing here is imported by the server.
//
// Money rules (they are the reason this file is careful):
//   - the whole run is capped at BUDGET_USD;
//   - every call is priced BEFORE it is made, from the pricing of
//     GET /api/v1/models?output_modalities=speech;
//   - the running total lives in output/voice-lab/spend.json;
//   - the same model+voice+instructions+text is never paid for twice: the
//     audio is cached on disk by hash.
//
// The API key is read from backend/.env and never printed. If
// OPENROUTER_API_KEY is absent, CHAT_API_KEY is used (it is an OpenRouter key
// in the same file) -- key names only, never values.
//
// Run: node scripts/voice-lab-openrouter.mjs

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const BACKEND = path.resolve(HERE, '..')
const ROOT = path.resolve(BACKEND, '..')
const OUT = path.resolve(ROOT, 'output/voice-lab')
const CACHE = path.join(OUT, '.cache')
const SPEND_FILE = path.join(OUT, 'spend.json')

const API = 'https://openrouter.ai/api/v1'
const BUDGET_USD = 0.25
const FALLBACK_PRICE_PER_CALL = 0.02
const MAX_CHARS = 300

const MODELS = [
  { id: 'google/gemini-2.5-flash-tts', slug: 'google_gemini-2.5-flash-tts', formats: ['mp3', 'wav'] },
  { id: 'fish-audio/s3-pro:free', slug: 'fish-audio_s3-pro-free', formats: ['mp3'] },
  { id: 'mistralai/voxtral-mini-tts-3-0', slug: 'mistralai_voxtral-mini-tts-3-0', formats: ['mp3'] },
]

// One line per character, written the way that broker actually writes in the
// chat templates (see src/modules/brokerChat/brokerLines.js) and kept under
// MAX_CHARS. "friendly" is the warm register of the veteran persona.
const LINES = [
  {
    character: 'hard_bargainer',
    text: "That's too high. I'm at twenty-one fifty on this one, and that's my max.",
    mood: 'curt, impatient, US trucking broker',
  },
  {
    character: 'rookie',
    text: 'Uh, I think I can offer two thousand three hundred? Let me check with my supervisor first.',
    mood: 'young, unsure, slightly nervous US trucking broker',
  },
  {
    character: 'friendly',
    text: 'Hey, good to hear from you. I can do twenty-four hundred on this load. Want me to book it?',
    mood: 'warm, friendly, relaxed US trucking broker',
  },
  {
    character: 'rushed',
    text: "Look, twenty-four hundred, that's it. I got three other calls waiting on this load.",
    mood: 'rushed, clipped, impatient US trucking broker',
  },
]

// Voices come from each model's own published list (README of the lab run
// prints them). Fish Audio publishes no voice list ("unknown"), so the
// request omits the field rather than guessing an id.
const VOICES = {
  'google/gemini-2.5-flash-tts': {
    hard_bargainer: 'Charon',
    rookie: 'Puck',
    friendly: 'Kore',
    rushed: 'Fenrir',
  },
  'fish-audio/s3-pro:free': {
    hard_bargainer: null,
    rookie: null,
    friendly: null,
    rushed: null,
  },
  'mistralai/voxtral-mini-tts-3-0': {
    hard_bargainer: 'en_paul_confident',
    rookie: 'en_paul_neutral',
    friendly: 'en_paul_cheerful',
    rushed: 'en_paul_frustrated',
  },
}

// Only these two models accept free-text delivery instructions; Mistral gets
// its mood from the voice name instead.
const INSTRUCTION_MODELS = new Set(['google/gemini-2.5-flash-tts', 'fish-audio/s3-pro:free'])

function readKey() {
  const envFile = path.join(BACKEND, '.env')
  const text = fs.readFileSync(envFile, 'utf8')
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

function saveSpend(spend) {
  fs.mkdirSync(OUT, { recursive: true })
  fs.writeFileSync(SPEND_FILE, `${JSON.stringify(spend, null, 2)}\n`)
}

// USD per 1000 characters, from the model's published pricing. Text is
// counted as 4 characters per token. When the model bills audio as output
// tokens (completion > 0), speech is estimated at 150 words/minute, which is
// 25 audio tokens per second on Gemini's scale. Otherwise the input price is
// charged for every character.
function pricePerThousand(pricing) {
  if (!pricing) return null
  const input = Number(pricing.prompt ?? 0)
  const output = Number(pricing.completion ?? 0)
  if (!Number.isFinite(input)) return null
  const inputUsd = (1000 / 4) * input
  const audioUsd = output > 0 ? (1000 / 15) * 25 * output : 0
  const perThousand = inputUsd + audioUsd
  return perThousand > 0 ? perThousand : 0
}

function estimateCost(pricing, text) {
  const perThousand = pricePerThousand(pricing)
  if (perThousand === null) return FALLBACK_PRICE_PER_CALL
  return (perThousand * text.length) / 1000
}

const cents = (usd) => `$${usd.toFixed(5)}`

async function getJson(url) {
  const res = await fetch(url, { headers: { Authorization: `Bearer ${KEY}` } })
  if (!res.ok) throw new Error(`${res.status} ${url}`)
  return res.json()
}

async function discoverModels() {
  const list = await getJson(`${API}/models?output_modalities=speech`)
  const byId = new Map((list.data ?? []).map((m) => [m.id, m]))

  const found = []
  for (const model of MODELS) {
    const entry = byId.get(model.id)
    const voicesPayload = await getJson(`${API}/audio/speech/models/${model.id}`)
    const speech = (voicesPayload.output_modalities ?? []).find((o) => o.type === 'speech')
    const params = speech?.supported_parameters ?? {}
    found.push({
      ...model,
      pricing: entry?.pricing ?? null,
      perThousandUsd: pricePerThousand(entry?.pricing),
      voiceParam: params.voice ?? null,
      formatsSupported: params.response_format?.values ?? [],
      supportsInstructions: Boolean(params.instructions),
      listed: true,
    })
  }
  return found
}

async function synth({ model, voice, instructions, text, format }) {
  const body = { model: model.id, input: text, response_format: format }
  if (voice) body.voice = voice
  if (instructions) body.instructions = instructions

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
  const buf = Buffer.from(await res.arrayBuffer())
  const contentType = res.headers.get('content-type') ?? ''
  if (contentType.includes('application/json')) {
    return { ok: false, status: 502, detail: 'unexpected JSON body', latencyMs }
  }
  return { ok: true, buf, latencyMs, generationId: res.headers.get('x-generation-id') }
}

async function actualCost(generationId) {
  if (!generationId) return null
  try {
    const info = await getJson(`${API}/generation?id=${encodeURIComponent(generationId)}`)
    const cost = Number(info?.data?.total_cost ?? info?.total_cost)
    return Number.isFinite(cost) ? cost : null
  } catch {
    return null
  }
}

const hashKey = (parts) => crypto.createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 32)

function modelFormatOrder(model) {
  return model.formats.filter((f) => !model.formatsSupported.length || model.formatsSupported.includes(f))
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true })
  fs.mkdirSync(CACHE, { recursive: true })

  let spend = loadSpend()
  spend.budgetUsd = BUDGET_USD
  saveSpend(spend)

  console.log('Pricing (USD per 1000 characters, from the speech models list):')
  const models = await discoverModels()
  for (const m of models) {
    const voices = m.voiceParam?.values ?? []
    console.log(`  ${m.id}: ${m.perThousandUsd === null ? 'no pricing' : cents(m.perThousandUsd)}/1000 chars, formats=${m.formatsSupported.join('/') || 'n/a'}, voices=${voices.length || m.voiceParam?.type || 'n/a'}`)
    for (const f of [m.voiceParam]) {
      if (f?.type === 'enum') console.log(`    voices: ${f.values.join(', ')}`)
    }
  }

  const results = []
  const skippedModels = []
  let stopReason = null

  for (const model of models) {
    let modelDown = null
    for (const line of LINES) {
      if (spend.spentUsd >= BUDGET_USD) {
        stopReason = `budget reached (${cents(spend.spentUsd)} of ${cents(BUDGET_USD)})`
        break
      }
      if (line.text.length > MAX_CHARS) throw new Error(`line too long: ${line.character}`)

      const voice = VOICES[model.id]?.[line.character] ?? null
      const instructions = INSTRUCTION_MODELS.has(model.id) ? line.mood : null
      const estimate = estimateCost(model.pricing, line.text)
      if (spend.spentUsd + estimate > BUDGET_USD) {
        stopReason = `next call (${cents(estimate)}) would pass the budget (${cents(spend.spentUsd)})`
        break
      }

      const formats = modelFormatOrder(model)
      const cacheKey = hashKey([model.id, voice ?? '-', instructions ?? '-', line.text, formats.join(',')])
      const cached = formats.map((f) => ({ format: f, file: path.join(CACHE, `${cacheKey}.${f}`) }))
        .find((c) => fs.existsSync(c.file))

      if (cached) {
        const dir = path.join(OUT, model.slug)
        fs.mkdirSync(dir, { recursive: true })
        const file = path.join(dir, `${line.character}.${cached.format}`)
        fs.copyFileSync(cached.file, file)
        results.push({ model: model.id, slug: model.slug, character: line.character, voice, instructions, text: line.text, file: path.relative(OUT, file), format: cached.format, latencyMs: null, estimateUsd: 0, actualUsd: 0, cached: true })
        console.log(`  cached ${model.id} / ${line.character}`)
        continue
      }

      let attempt = null
      let format = formats[0] ?? 'mp3'
      for (const f of formats.length ? formats : ['mp3']) {
        format = f
        attempt = await synth({ model, voice, instructions, text: line.text, format })
        if (attempt.ok) break
        console.log(`  ${model.id} ${f} failed: ${attempt.status} ${attempt.detail.slice(0, 120)}`)
        // A rejected format is worth one more try; anything else ends the model.
        if (attempt.status !== 400) break
      }

      if (!attempt?.ok) {
        results.push({ model: model.id, slug: model.slug, character: line.character, voice, instructions, text: line.text, failed: true, status: attempt?.status ?? null, detail: attempt?.detail ?? '', latencyMs: attempt?.latencyMs ?? null, estimateUsd: 0, actualUsd: 0 })
        // 402 (no credit for this model) and 404 (model gone) take the whole
        // model out of the run, not the whole run: the other two still get
        // their calls, and the report says which one was skipped and why.
        if (attempt?.status === 402 || attempt?.status === 404) {
          modelDown = `${model.id} skipped: ${attempt.status} ${attempt.detail.slice(0, 160)}`
          skippedModels.push(modelDown)
          console.log(`  ${modelDown}`)
          break
        }
        continue
      }

      const dir = path.join(OUT, model.slug)
      fs.mkdirSync(dir, { recursive: true })
      const file = path.join(dir, `${line.character}.${format}`)
      fs.writeFileSync(file, attempt.buf)
      fs.writeFileSync(path.join(CACHE, `${cacheKey}.${format}`), attempt.buf)

      const real = await actualCost(attempt.generationId)
      const charged = real ?? estimate
      spend.spentUsd += charged
      spend.calls.push({
        model: model.id,
        character: line.character,
        voice,
        chars: line.text.length,
        estimateUsd: Number(estimate.toFixed(6)),
        actualUsd: real === null ? null : Number(real.toFixed(6)),
        chargedUsd: Number(charged.toFixed(6)),
        latencyMs: attempt.latencyMs,
        at: new Date().toISOString(),
      })
      saveSpend(spend)

      results.push({
        model: model.id,
        slug: model.slug,
        character: line.character,
        voice,
        instructions,
        text: line.text,
        file: path.relative(OUT, file).replace(/\\/g, '/'),
        format,
        latencyMs: attempt.latencyMs,
        estimateUsd: Number(estimate.toFixed(6)),
        actualUsd: real === null ? null : Number(real.toFixed(6)),
        cached: false,
      })
      console.log(`  ${model.id} / ${line.character}: ${format}, ${attempt.latencyMs} ms, ${cents(charged)} (total ${cents(spend.spentUsd)})`)
    }
    if (stopReason) break
  }

  writeIndex(models, results, spend, stopReason, skippedModels)
  console.log(`\nSpent: ${cents(spend.spentUsd)} of ${cents(BUDGET_USD)}. Left: ${cents(BUDGET_USD - spend.spentUsd)}.`)
  if (stopReason) console.log(`Stopped early: ${stopReason}`)
  console.log(`Page: ${path.relative(ROOT, path.join(OUT, 'index.html'))}`)
}

const ESC = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))

function writeIndex(models, results, spend, stopReason, skippedModels = []) {
  const byModel = models.map((m) => ({ model: m, rows: results.filter((r) => r.model === m.id) }))
  const cards = byModel.map(({ model, rows }) => {
    const perThousand = model.perThousandUsd === null ? 'n/a' : `$${model.perThousandUsd.toFixed(5)}`
    const items = rows.map((r) => {
      if (r.failed) {
        return `<div class="row failed"><div class="who">${ESC(r.character)}</div><div class="meta">no audio (${ESC(r.status)}) ${ESC(r.detail)}</div></div>`
      }
      const latency = r.latencyMs === null ? 'cached' : `${r.latencyMs} ms`
      const price = r.actualUsd === null ? `~$${(r.estimateUsd ?? 0).toFixed(5)} est.` : `$${r.actualUsd.toFixed(5)}`
      return `<div class="row">
  <div class="who">${ESC(r.character)}</div>
  <audio controls preload="none" src="${ESC(r.file)}"></audio>
  <div class="meta">voice: ${ESC(r.voice ?? 'model default')} · ${latency} · ${price} · ${ESC(r.format)}<br>instructions: ${ESC(r.instructions ?? 'none')}<br><q>${ESC(r.text)}</q></div>
</div>`
    }).join('\n')
    return `<section class="model">
  <h2>${ESC(model.id)}</h2>
  <p class="price">${perThousand} / 1000 characters · formats: ${ESC(model.formatsSupported.join(', ') || 'n/a')}</p>
  ${items || '<p class="meta">no audio</p>'}
</section>`
  }).join('\n')

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Broker voice lab — 2026-12-22</title>
<style>
  :root { color-scheme: dark; }
  body { margin: 0 auto; max-width: 880px; padding: 32px 20px 64px; background: #101215; color: #e6e8ee; font: 15px/1.5 system-ui, sans-serif; }
  h1 { font-size: 20px; margin: 0 0 4px; }
  h2 { font-size: 15px; margin: 0; }
  .sub { color: #9aa1ad; margin: 0 0 24px; }
  .model { border: 1px solid #262b33; border-radius: 10px; padding: 16px; margin: 0 0 16px; }
  .price { color: #9aa1ad; font-size: 13px; margin: 6px 0 12px; }
  .row { display: grid; grid-template-columns: 150px 1fr; gap: 12px; padding: 10px 0; border-top: 1px solid #1d222a; align-items: start; }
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
<h1>Broker voice lab</h1>
<p class="sub">Four broker lines, three text-to-speech models. Listen and compare. Generated 2026-12-22, local build.</p>
${cards}
<footer>
  Budget: $${spend.budgetUsd.toFixed(2)} · spent about $${spend.spentUsd.toFixed(5)} · ${stopReason ? `stopped early: ${ESC(stopReason)}` : 'all calls made'}
  ${skippedModels.length ? `<br>Skipped: ${skippedModels.map(ESC).join(' · ')}` : ''}<br>
  Price per 1000 characters is estimated from the model list pricing field.
</footer>
</body>
</html>
`
  fs.writeFileSync(path.join(OUT, 'index.html'), html)
  fs.writeFileSync(path.join(OUT, 'results.json'), `${JSON.stringify({ generatedAt: new Date().toISOString(), budgetUsd: BUDGET_USD, spentUsd: Number(spend.spentUsd.toFixed(6)), stopReason, skippedModels, models: models.map(({ id, pricing, perThousandUsd, formatsSupported, voiceParam }) => ({ id, pricing, perThousandUsd, formatsSupported, voices: voiceParam?.values ?? null })), results }, null, 2)}\n`)
}

main().catch((err) => {
  console.error(`voice lab failed: ${err.message}`)
  process.exitCode = 1
})
