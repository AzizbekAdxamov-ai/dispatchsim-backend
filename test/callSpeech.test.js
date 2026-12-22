import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spokenNumbers, trimForCall, numberToWords } from '../src/modules/brokerChat/callSpeech.js'

test('a dollar amount is said in words', () => {
  assert.equal(spokenNumbers('I can do $2,450 all-in.'), 'I can do two thousand four hundred fifty dollars all-in.')
  assert.equal(spokenNumbers('$1 flat'), 'one dollar flat')
  assert.equal(spokenNumbers('$3.50 a mile'), 'three dollars and fifty cents a mile')
})

test('plain integers up to four digits and decimals are said in words', () => {
  assert.equal(spokenNumbers('970 miles'), 'nine hundred seventy miles')
  assert.equal(spokenNumbers('3.5 hours'), 'three point five hours')
  assert.equal(numberToWords(0), 'zero')
  assert.equal(numberToWords(1000), 'one thousand')
})

test('an MC or phone number is read digit by digit', () => {
  assert.equal(spokenNumbers('MC 207863'), 'MC two zero seven eight six three')
})

test('times are left alone', () => {
  assert.equal(spokenNumbers('pickup at 3 PM'), 'pickup at 3 PM')
  assert.equal(spokenNumbers('see you 10:30 tomorrow'), 'see you 10:30 tomorrow')
})

test('trimForCall keeps the first sentence and any sentence with a number', () => {
  const text = 'Sure thing. I can do $2,450. Let me know what else you need to move forward with this one today please. Thanks a lot.'
  const out = trimForCall(text, 8)
  assert.ok(out.startsWith('Sure thing.'))
  assert.ok(out.includes('$2,450'))
  assert.ok(!out.includes('move forward'))
})

test('trimForCall leaves a short reply alone', () => {
  assert.equal(trimForCall('Okay. Go ahead.'), 'Okay. Go ahead.')
  assert.equal(trimForCall(''), '')
})

test('what is said aloud has no banned words', () => {
  const out = spokenNumbers(trimForCall('We are at $2,450 all-in on this one.'))
  assert.doesNotMatch(out, /simulat|scenario|score|training|\btest/i)
})
