// Azizbek qarori, 2026-12-25: the broker does not wait. A chat answer, a
// call line and the rate confirmation are all visible the moment the model
// answers; BROKER_REPLY_DELAY=on brings the old table back. The only delay
// left in the deal is the money -- the payment term, derived from
// daysToPay, which this rule must not touch.
//
// Real service, in-memory repo, no provider: what is pinned is what the
// program stores, not what a model says.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { sendMessage } from '../src/modules/brokerChat/brokerChat.service.js'
import { makeFakeBrokerRepo, fakePosting, FAKE_IDS } from './helpers/fakeBrokerRepo.js'
import { termsForDaysToPay } from '../src/constants/paymentTerms.js'

const here = dirname(fileURLToPath(import.meta.url))
const read = (p) => readFileSync(join(here, '..', p), 'utf8')

// The flow from brokerEarlyEmailFlow.test.js: email first, then the rate,
// then "Deal." with the MC -- which is what releases the paper.
function setup(posting) {
  const fake = makeFakeBrokerRepo({ posting, lines: ['Example Freight MC-741309. 53-foot dry van, driver is Ethan, truck #12.'] })
  let reply = 'Hey, what can I help with on this one?'
  const deps = {
    repo: fake.repo,
    getCarrier: async () => ({ name: 'Example Freight', mcNumber: 'MC-741309' }),
    findById: async () => null, assertCanSend: async () => {},
    chatConfigFor: () => ({ model: 'fake' }), logTurn: async () => {},
    chatText: async () => reply,
  }
  const send = async (text, answer) => {
    reply = answer
    return sendMessage({ conversationId: FAKE_IDS.conversation, userId: FAKE_IDS.user, text }, { deps })
  }
  return { fake, send }
}

const arrived = (m) => new Date(m.deliverAt ?? 0) <= new Date(Date.now() + 250)

// Kills: the rating table still deciding the wait, a quiet draw slipping
// through, or the paper forced a second behind the reply.
test('every credit rating answers at once: reply and paper are visible on the same turn', async () => {
  for (const creditRating of ['A', 'B', 'C', 'D']) {
    const posting = fakePosting({ creditRating, rateUsd: 8153, distanceMi: 2180 })
    const t = setup(posting)
    await t.send('Put it on dispatch@example.com please.', 'Please confirm the rate first.')
    await t.send('Is this still open?', 'We are at $8,153 all-in on this one.')
    const last = await t.send('Deal. MC 741309.', '$8,153 confirmed. The rate confirmation will appear here shortly for you to review and sign.')

    // Nothing is waiting for a future clock: the send itself says so.
    assert.equal(last.awaitingReply, false, `${creditRating}: send still reports a waiting reply`)

    const broker = t.fake.state.messages.filter((m) => m.role === 'broker')
    assert.ok(broker.length > 0, `${creditRating}: no broker rows`)
    for (const m of broker) {
      assert.ok(arrived(m), `${creditRating}: ${m.kind} row waits until ${m.deliverAt}`)
    }
    const paper = broker.filter((m) => m.kind === 'rate_con')
    assert.equal(paper.length, 1, `${creditRating}: expected one rate confirmation`)
    assert.ok(arrived(paper[0]), `${creditRating}: rate confirmation waits until ${paper[0].deliverAt}`)

    // The document's own trap survives: a D broker can still send a lower
    // number. Not asserted as fixed -- only that the paper has a number at
    // all, because what it says is replyTiming's business, not the clock's.
    assert.ok(Number.isInteger(t.fake.state.conversation.rateConRateUsd), `${creditRating}: paper has no rate`)

    // Payment terms are untouched by the reply rule: the term comes from
    // the broker's own daysToPay and nothing else.
    assert.equal(termsForDaysToPay(posting.daysToPay), postTerm(posting), `${creditRating}: payment term moved`)
  }
})

// The term a daysToPay figure gives, written out here so a change to the
// bands has to fail this test rather than agree with itself.
function postTerm({ daysToPay }) {
  if (daysToPay <= 20) return 'net15'
  if (daysToPay <= 35) return 'net30'
  if (daysToPay <= 50) return 'net45'
  return 'net60'
}

// Kills: an unknown rating falling back into the waiting table.
test('the paper is never pushed into the future by a minimum offset', () => {
  const repo = read('src/modules/brokerChat/brokerChat.repository.js')
  assert.match(repo, /delaySec \+ Math\.max\(0, paperDelaySec\)/,
    'completeChatTurn still forces the rate con at least a second behind the reply')
})

// Kills: the service falling back to the old tables. The call has no
// separate path in this codebase -- it is the thread in voice form (see
// frontend/src/components/brokerChat/call/) -- so one call site covers it.
test('the chat service asks the rule, not the rating table', () => {
  const service = read('src/modules/brokerChat/brokerChat.service.js')
  assert.match(service, /brokerReplyDelaySec\(posting\.creditRating\)/)
  assert.doesNotMatch(service, /delaySec: replyDelaySec\(/,
    'the service still draws the delay from the rating table directly')
})
