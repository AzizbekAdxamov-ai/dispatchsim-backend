// Which spoken character a broker gets: read from the broker's own persona
// text (see migrations 013 and 052), then carried on the thread so the
// dispatcher's Listen button asks for the right voice.

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { characterKeyForPersona, DEFAULT_VOICE_KEY, voiceFor } from '../src/modules/voice/voices.config.js'
import { getThread } from '../src/modules/brokerChat/brokerChat.service.js'
import { makeFakeBrokerRepo, fakePosting, FAKE_IDS } from './helpers/fakeBrokerRepo.js'

test('the seeded broker personas each pick their own character', () => {
  const personas = {
    'Warm but brisk. You confirm the lane in a couple of words and get straight to whether the truck works.':
      'veteran',
    'Methodical and calm. You write in full sentences, and before you move on you read what they told you back':
      'paperwork_strict',
    'Blunt and fast. Messages of three to eight words. No greetings, no small talk, no thanks.':
      'rushed',
    'Friendly and chatty. You use the other person\'s first name once you know it':
      'veteran',
    'Precise and polite, a little formal. Numbers to the cent, times to the minute.':
      'paperwork_strict',
    'Easygoing, unhurried, a bit of a drawl in how you write':
      'veteran',
    'You love the haggle and you do not hide it. You push on price, counter every number at least once':
      'hard_bargainer',
    'Efficient and impersonal. You answer exactly what was asked and nothing more.':
      'rushed',
    'Overly agreeable. You say yes quickly and sound easygoing, but you are vague':
      'shady',
    'Apologetic and a little slow. You are juggling too much':
      'rookie',
    'Charming and smooth. You talk a load up and are generous with compliments.':
      'shady',
  }
  for (const [persona, expected] of Object.entries(personas)) {
    assert.equal(characterKeyForPersona(persona), expected, persona)
  }
  // Kills: a persona that matched nothing still gets the default voice.
  assert.equal(characterKeyForPersona(''), DEFAULT_VOICE_KEY)
  assert.equal(characterKeyForPersona(null), DEFAULT_VOICE_KEY)
})

test('the thread names the broker character, and its voice follows', async () => {
  const fake = makeFakeBrokerRepo({
    posting: fakePosting({ persona: 'Charming and smooth. You talk a load up and are generous with compliments.' }),
  })
  const thread = await getThread(
    { conversationId: FAKE_IDS.conversation, userId: FAKE_IDS.user },
    { deps: { repo: fake.repo } },
  )
  assert.equal(thread.broker.characterKey, 'shady')
  assert.equal(voiceFor('mistralai/voxtral-mini-tts-3-0', thread.broker.characterKey).voice, 'gb_jane_sarcasm')
  // The old fields are still there.
  assert.equal(thread.broker.name, 'Redline Freight Services')
  assert.equal(thread.broker.contactName, 'Devin')
})
