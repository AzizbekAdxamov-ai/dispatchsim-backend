// A phone turn goes through the same sendMessage as a typed one, marked
// channel 'call'. Real service, in-memory repo, mocked model.
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { sendMessage, sendCallTurn, endCall, getThread } from '../src/modules/brokerChat/brokerChat.service.js'
import { callMaxTokens } from '../src/constants/chatBudget.js'
import { makeFakeBrokerRepo, fakePosting, FAKE_IDS } from './helpers/fakeBrokerRepo.js'

const ids = { conversationId: FAKE_IDS.conversation, userId: FAKE_IDS.user }

function setup({ reply = 'Still open. Where is your truck?', posting = fakePosting() } = {}) {
  const fake = makeFakeBrokerRepo({ posting })
  const calls = []
  const state = { reply }
  const deps = {
    repo: fake.repo,
    getCarrier: async () => ({ name: 'Example Freight', mcNumber: 'MC-741309' }),
    findById: async () => null, assertCanSend: async () => {},
    chatConfigFor: () => ({ model: 'fake' }), logTurn: async () => {},
    chatText: async (args) => { calls.push(args); return state.reply },
  }
  return { fake, deps, calls, state }
}

test('a call turn stores both rows as channel call and returns the reply', async () => {
  const t = setup()
  const r = await sendCallTurn({ ...ids, text: 'Is this load still available?' }, { deps: t.deps })
  assert.equal(r.reply, 'Still open. Where is your truck?')
  assert.equal(r.spoken, 'Still open. Where is your truck?')
  const rows = t.fake.state.messages
  assert.deepEqual(rows.map((m) => [m.role, m.channel]), [['dispatcher', 'call'], ['broker', 'call']])
})

test('the chat thread does not return call rows but does return the call log', async () => {
  const t = setup()
  await sendCallTurn({ ...ids, text: 'Hello sir.' }, { deps: t.deps })
  await sendMessage({ ...ids, text: 'Typed hello.' }, { deps: t.deps })
  await endCall({ ...ids, seconds: 192 }, { deps: t.deps })
  const thread = await getThread(ids, { deps: t.deps })
  assert.ok(thread.messages.every((m) => m.channel !== 'call'))
  assert.equal(thread.messages.filter((m) => m.kind === 'call_log').length, 1)
  assert.ok(thread.messages.some((m) => m.content === 'Typed hello.'))
})

test('the next typed turn sees the phone lines, marked [phone]', async () => {
  const t = setup()
  await sendCallTurn({ ...ids, text: 'My truck is in Memphis.' }, { deps: t.deps })
  t.calls.length = 0
  await sendMessage({ ...ids, text: 'What did I say about my truck?' }, { deps: t.deps })
  const user = t.calls[0].messages.find((m) => m.role === 'user' && m.content.startsWith('REFERENCE RECORD'))
  const record = JSON.parse(user.content.split('\n').slice(1).join('\n'))
  assert.ok(record.recentCarrierMessages.some((l) => l.startsWith('[phone] ') && l.includes('Memphis')))
  assert.ok(record.yourRecentReplies.some((l) => l.startsWith('[phone] ')))
})

test('the same ask on the phone and in chat gets the same decision and rate', async () => {
  const ask = 'Can you do $3,400 on this load?'
  const chat = setup({ reply: 'We are at $3,000 all-in.' })
  const call = setup({ reply: 'We are at $3,000 all-in.' })
  await sendMessage({ ...ids, text: ask }, { deps: chat.deps })
  await sendCallTurn({ ...ids, text: ask }, { deps: call.deps })
  const a = chat.fake.state.conversation
  const b = call.fake.state.conversation
  assert.equal(b.brokerOfferUsd, a.brokerOfferUsd)
  assert.equal(b.agreedRateUsd, a.agreedRateUsd)
  assert.equal(b.negotiationStage, a.negotiationStage)
  assert.equal(call.fake.state.messages.at(-1).content, chat.fake.state.messages.at(-1).content)
})

test('a banned-word reply is regenerated on a call too', async () => {
  const t = setup()
  let n = 0
  t.deps.chatText = async (args) => { t.calls.push(args); n += 1; return n === 1 ? 'This is just a simulation, friend.' : 'Still open, go ahead.' }
  const r = await sendCallTurn({ ...ids, text: 'Is it open?' }, { deps: t.deps })
  assert.equal(n, 2)
  assert.equal(r.reply, 'Still open, go ahead.')
  assert.equal(t.calls[1].cause, 'regenerate')
})

test('endCall writes exactly one call log row; a rate agreed on the thread is added', async () => {
  const t = setup()
  const r = await endCall({ ...ids, seconds: 192 }, { deps: t.deps })
  assert.equal(r.message.content, 'Phone call · 3:12')
  assert.equal(t.fake.state.messages.filter((m) => m.kind === 'call_log').length, 1)

  const t2 = setup()
  t2.fake.state.conversation.status = 'agreed'
  t2.fake.state.conversation.agreedRateUsd = 2450
  const r2 = await endCall({ ...ids, seconds: 5 }, { deps: t2.deps })
  assert.equal(r2.message.content, 'Phone call · 0:05 · rate agreed $2,450')
})

test('endCall clamps to the ten-minute limit and refuses a stranger', async () => {
  const t = setup()
  const r = await endCall({ ...ids, seconds: 3000 }, { deps: t.deps })
  assert.equal(r.message.content, 'Phone call · 10:00')
  await assert.rejects(endCall({ conversationId: ids.conversationId, userId: 'someone-else', seconds: 1 }, { deps: t.deps }), { code: 'CONVERSATION_NOT_FOUND' })
})

test('a call turn sends the small call token budget; a typed turn does not', async () => {
  const t = setup()
  await sendCallTurn({ ...ids, text: 'Hello.' }, { deps: t.deps })
  assert.equal(t.calls[0].maxTokens, callMaxTokens())
  const typed = setup()
  await sendMessage({ ...ids, text: 'Hello.' }, { deps: typed.deps })
  assert.equal(typed.calls[0].maxTokens, undefined)
})

test('the call prompt asks for short spoken lines', async () => {
  const t = setup()
  await sendCallTurn({ ...ids, text: 'Hello.' }, { deps: t.deps })
  const system = t.calls[0].messages[0].content
  assert.match(system, /live phone call/)
  assert.match(system, /20 words at most/)
})

test('call_log rows are not read as anything said', async () => {
  const t = setup()
  await endCall({ ...ids, seconds: 30 }, { deps: t.deps })
  await sendMessage({ ...ids, text: 'Hello.' }, { deps: t.deps })
  const system = t.calls[0].messages.map((m) => m.content).join('\n')
  assert.ok(!system.includes('Phone call ·'))
})

test('two quick endCall reports leave exactly one call log row', async () => {
  const t = setup()
  const a = await endCall({ ...ids, seconds: 40 }, { deps: t.deps })
  const b = await endCall({ ...ids, seconds: 40 }, { deps: t.deps })
  assert.equal(b.message.id, a.message.id)
  assert.equal(t.fake.state.messages.filter((m) => m.kind === 'call_log').length, 1)
  // A new call line after it means a new call: a second row is allowed.
  await sendCallTurn({ ...ids, text: 'Hello again.' }, { deps: t.deps })
  await endCall({ ...ids, seconds: 5 }, { deps: t.deps })
  assert.equal(t.fake.state.messages.filter((m) => m.kind === 'call_log').length, 2)
})

test('a call log with a rate in it does not move the settled basis', async () => {
  const { settledRateBasis, pendingBasisAskUsd } = await import('../src/modules/brokerChat/negotiation.js')
  const posting = fakePosting({ rateBasis: 'split', fuelSurchargeUsd: 300 })
  const thread = [
    { role: 'dispatcher', kind: 'call_log', content: 'Phone call · 1:00 · rate agreed $2,450' },
    { role: 'dispatcher', kind: 'text', content: 'ok' },
  ]
  assert.equal(settledRateBasis(thread, posting), settledRateBasis(thread.slice(1), posting))
  assert.equal(pendingBasisAskUsd(thread, posting), pendingBasisAskUsd(thread.slice(1), posting))
})

test('a [phone] mark the model copies is stripped before saving, on both channels', async () => {
  for (const channel of ['call', 'chat']) {
    const t = setup({ reply: '[phone] Still open. Where is your truck?' })
    if (channel === 'call') await sendCallTurn({ ...ids, text: 'Is it open?' }, { deps: t.deps })
    else await sendMessage({ ...ids, text: 'Is it open?' }, { deps: t.deps })
    assert.equal(t.fake.state.messages.at(-1).content, 'Still open. Where is your truck?')
  }
})

test('on a call the paper keeps the chat delay rule (only the reply delay is forced to 0)', async () => {
  const t = setup()
  let seen
  const orig = t.fake.repo.completeChatTurn
  t.fake.repo.completeChatTurn = async (a) => { seen = a; return orig(a) }
  await sendCallTurn({ ...ids, text: 'Hello.' }, { deps: t.deps })
  assert.equal(seen.delaySec, 0)
  const { brokerReplyDelaySec } = await import('../src/modules/brokerChat/replyTiming.js')
  assert.equal(seen.paperDelaySec, brokerReplyDelaySec('A'))
})
