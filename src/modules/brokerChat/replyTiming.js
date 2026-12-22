// How long a broker takes to answer, and whether the paper matches the
// handshake. Both are derived from the broker's own credit rating.
//
// Azizbek, 2026-12-25: the broker does NOT wait. A chat message or a call
// line gets its answer as soon as the model answers, because the wait was
// noise in a session, not a lesson. The only delay left in the deal is the
// money: how many days the invoice is paid in (constants/paymentTerms.js),
// which this file does not touch. The tables below stay because
// BROKER_REPLY_DELAY=on brings them back (config.js) for a session that
// wants to show who is quick and who goes quiet; that is the only caller of
// replyDelaySec now. brokerReplyDelaySec is what the chat uses.
//
// The old reasoning, kept for the 'on' switch: the delay was not
// decoration. A dispatcher's real skill is working four or five loads at
// once, and that skill only exists because nobody answers instantly. The
// scale was compressed on purpose: a real broker can take an hour, a
// student in a forty-minute session would never see the reply.

// [min, max] seconds. Read as: A answers while you are still looking at
// the screen, D makes you go do something else.
import config from '../../config.js'
import { compressDelay, tableSpan, BROKER_FAST_CAP_SEC } from '../../constants/replySpeed.js'

export const REPLY_DELAY_SEC = Object.freeze({
  A: [20, 60],
  B: [60, 120],
  C: [150, 300],
  D: [240, 420],
})

// Sometimes a broker just does not get back to you. The message still
// arrives eventually -- a thread that dies forever is a bug the student
// cannot tell apart from a broken app -- but late enough that the right
// move is to stop waiting and work another load.
export const QUIET_CHANCE = Object.freeze({ A: 0, B: 0.05, C: 0.15, D: 0.35 })
export const QUIET_DELAY_SEC = Object.freeze([600, 900])

// How often the rate confirmation comes back at a different number than
// the one that was agreed. Always LOWER -- a broker's paperwork error
// never favours the carrier.
export const MISMATCH_CHANCE = Object.freeze({ A: 0, B: 0.05, C: 0.15, D: 0.30 })
export const MISMATCH_CUT = Object.freeze([0.03, 0.08])  // 3-8% off

const DEFAULT_RATING = 'C'

function rate(rating) {
  return REPLY_DELAY_SEC[rating] ? rating : DEFAULT_RATING
}

function between(rng, [lo, hi]) {
  return lo + rng() * (hi - lo)
}

// Seconds until a reply from this broker should become visible.
// rng is injectable so tests can pin it; production passes Math.random.
//
// `fast` is CHAT_FAST_REPLIES (config.js): the same draw, squeezed into a
// minute end to end by src/constants/replySpeed.js. A parameter so the
// tests can check both sides without touching the environment.
//
// CHAT_FAST_REPLIES no longer matters in practice: with BROKER_REPLY_DELAY
// off (the default) nothing calls this, and with it on the full table is
// what 'on' is asking for. Kept because the driver chat still reads it and
// because removing it would change what an existing .env means.
export function replyDelaySec(creditRating, rng = Math.random, fast = config.chatFastReplies) {
  const r = rate(creditRating)
  const raw = rng() < QUIET_CHANCE[r]
    ? Math.round(between(rng, QUIET_DELAY_SEC))
    : Math.round(between(rng, REPLY_DELAY_SEC[r]))
  return fast ? compressDelay(raw, BROKER_SPAN, BROKER_FAST_CAP_SEC) : raw
}

// Every broker delay there is, from the quickest A to the quietest
// broker -- the range fast mode squeezes, computed from the tables above
// so a new rating cannot fall outside it.
export const BROKER_SPAN = tableSpan(...Object.values(REPLY_DELAY_SEC), QUIET_DELAY_SEC)

// Seconds until the broker's answer becomes visible, under the current
// rule. Zero unless BROKER_REPLY_DELAY=on (config.js), in which case the
// rating decides, exactly as before. `on` is a parameter so the tests can
// check both sides without touching the environment.
export function brokerReplyDelaySec(creditRating, { rng = Math.random, on = config.brokerReplyDelay } = {}) {
  if (!on) return 0
  return replyDelaySec(creditRating, rng)
}

// What the rate confirmation actually says. Returns the agreed number
// unchanged most of the time; when it does not match, the cut is rounded
// to $25 so the document reads like a document and not like a random
// float.
//
// minRate is not optional in practice: agreeRate bounds the AGREED number
// to the loads_rpm_band (distance .. distance * 5), and taking 3-8% off a
// rate that was already near that floor produces a document whose number
// no load row can hold. The failure would surface at accept time as a
// CHECK violation with nothing on screen to explain it. Clamping here
// means the worst case is a rate con that matches the handshake -- a
// missed trap, not a broken flow.
export function rateConAmount(agreedRateUsd, creditRating, { minRate = 100, rng = Math.random } = {}) {
  const r = rate(creditRating)
  if (rng() >= MISMATCH_CHANCE[r]) return agreedRateUsd

  const cut = between(rng, MISMATCH_CUT)
  const lowered = Math.round((agreedRateUsd * (1 - cut)) / 25) * 25
  // A "mismatch" that rounds back onto the agreed number is not a
  // mismatch; drop one more increment so the document really differs.
  const stepped = lowered >= agreedRateUsd ? agreedRateUsd - 25 : lowered
  // 100 is conversations_ratecon_range; minRate is the posting's own band.
  const floor = Math.max(100, Math.ceil(minRate))
  return Math.max(floor, Math.min(stepped, agreedRateUsd))
}
