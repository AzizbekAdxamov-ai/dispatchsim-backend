// Turning a written broker line into one that is said out loud on a phone call.
// Pure functions, no I/O. The database keeps the written line (digits and all:
// the rate checks read digits); only the text handed to the voice is changed.

const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen']
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety']

// 0..999999 in words. Larger numbers are read digit by digit by the caller.
export function numberToWords(n) {
  if (n < 20) return ONES[n]
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? ` ${ONES[n % 10]}` : '')
  if (n < 1000) return `${ONES[Math.floor(n / 100)]} hundred${n % 100 ? ` ${numberToWords(n % 100)}` : ''}`
  if (n < 1000000) return `${numberToWords(Math.floor(n / 1000))} thousand${n % 1000 ? ` ${numberToWords(n % 1000)}` : ''}`
  return String(n).split('').map((d) => ONES[Number(d)]).join(' ')
}

const digitByDigit = (digits) => digits.split('').map((d) => ONES[Number(d)]).join(' ')

// $2,450 -> "two thousand four hundred fifty dollars"; 970 -> words; 3.5 ->
// "three point five"; an MC or phone number (5+ digits, no commas) is read
// digit by digit. A time ("3 PM", "10:30") is left as it is: a voice reads it
// right already.
const NUMBER = /(\$)?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?/g

export function spokenNumbers(text) {
  const source = String(text ?? '')
  return source.replace(NUMBER, (match, dollar, whole, fraction, offset) => {
    const before = source[offset - 1]
    const after = source.slice(offset + match.length)
    // Part of a time or a clock-like token.
    if (before === ':' || /^:\d/.test(after) || /^\s?(?:a\.?m\.?|p\.?m\.?)\b/i.test(after)) return match
    const digits = whole.replaceAll(',', '')
    const grouped = whole.includes(',')
    const integer = Number(digits)
    if (!grouped && digits.length >= 5 && !dollar && fraction === undefined) return digitByDigit(digits)
    if (integer > 999999) return digitByDigit(digits)
    if (dollar) {
      const dollars = `${numberToWords(integer)} dollar${integer === 1 ? '' : 's'}`
      if (fraction === undefined) return dollars
      const cents = Number(fraction.padEnd(2, '0').slice(0, 2))
      return cents === 0 ? dollars : `${dollars} and ${numberToWords(cents)} cent${cents === 1 ? '' : 's'}`
    }
    if (fraction !== undefined) return `${numberToWords(integer)} point ${digitByDigit(fraction)}`
    return numberToWords(integer)
  })
}

const wordCount = (s) => s.trim().split(/\s+/).filter(Boolean).length
const MUST_KEEP = /[$\d]/

// A phone line is short. Drop trailing sentences past maxWords, but never the
// first sentence and never one that carries a price or a number: cutting those
// would change what the dispatcher was told.
export function trimForCall(text, maxWords = 24) {
  const sentences = String(text ?? '').trim().split(/(?<=[.!?])\s+/).filter(Boolean)
  if (sentences.length <= 1) return sentences[0] ?? ''
  const kept = []
  let words = 0
  let full = false
  sentences.forEach((sentence, i) => {
    const n = wordCount(sentence)
    const must = i === 0 || MUST_KEEP.test(sentence)
    if (must || (!full && words + n <= maxWords)) {
      kept.push(sentence)
      words += n
    } else {
      full = true
    }
  })
  return kept.join(' ')
}
