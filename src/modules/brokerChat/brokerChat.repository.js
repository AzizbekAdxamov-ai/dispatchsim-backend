// SQL for broker conversations. One table pair: broker_conversations holds
// the thread and the agreed rate, broker_messages holds the turns.
import { query, withTransaction } from '../../db/pool.js'
import { withdrawBookedLoad } from '../loads/loadWithdrawal.js'
import { AppError } from '../../lib/errors.js'
import { chatIntent } from './negotiation.js'
import { rateQuote, ALL_IN } from './rateQuote.js'
import { HOLD_MINUTES, NOTICE_WARN, NOTICE_COVERED, heldByOther, effectiveExpiry } from './postingHold.js'
import { blockUntil, BROKER_BLOCK_DAYS, BLOCK_REASON_CARRIER_CANCEL, BLOCK_REASON_WAIT_NO_ETA } from './blockPolicy.js'

// rate_con_rate_usd is deliberately ABSENT here.
//
// This constant feeds every conversation payload the client receives, and
// the number on the paper is not the dispatcher's to know until the paper
// arrives. Shipping it on the Agree response handed away the whole point
// of the rate confirmation: a broker whose document comes back 3-8% light
// (replyTiming.rateConAmount) was exposed in the JSON minutes before the
// message was delivered, so the only reader who ever fell for the trap
// was one who did not open dev tools.
//
// Booking reads it server-side through getAgreedRate, and the PDF prints
// it once rateConDelivered() says the broker has sent it. listMessages
// returns it on a delivered, unvoided rate con row, for the card.
const CONVERSATION_COLUMNS = `
  c.id, c.posting_id AS "postingId", c.user_id AS "userId",
  c.agreed_rate_usd AS "agreedRateUsd", c.status,
  c.negotiation_stage AS "negotiationStage", c.broker_offer_usd AS "brokerOfferUsd",
  c.recipient_email AS "recipientEmail", c.rate_push_count AS "ratePushCount",
  c.best_counter_used AS "bestCounterUsed", c.negotiation_revision AS "negotiationRevision",
  c.pending_close_usd AS "pendingCloseUsd",
  c.expiry_warned_at AS "expiryWarnedAt", c.expiry_noticed_at AS "expiryNoticedAt",
  c.created_at AS "createdAt", c.updated_at AS "updatedAt"
`

// The posting plus its broker profile — everything the prompt needs, in one
// round trip. Returns null when the posting is gone, expired, or has not
// dripped onto the board yet.
export async function getPostingWithBroker(postingId) {
  const result = await query(
    `SELECT p.id, p.origin_city AS "originCity", p.origin_state AS "originState",
            p.destination_city AS "destinationCity", p.destination_state AS "destinationState",
            p.commodity, p.rate_usd AS "rateUsd", p.distance_mi AS "distanceMi",
            -- The broker knows the number whether or not the board printed
            -- it. This is the one place rate_usd is read unsuppressed, and
            -- it is correct: a "call for rate" load has a rate, and the
            -- whole point is that you have to ask the person who knows it.
            p.rate_hidden AS "rateHidden",
            p.rate_basis AS "rateBasis", p.fuel_surcharge_usd AS "fuelSurchargeUsd",
            p.weight_lbs AS "weightLbs", p.equipment_type AS "equipmentType",
            p.equipment_length_ft AS "equipmentLengthFt",
            p.pickup_at AS "pickupAt", p.delivery_at AS "deliveryAt",
            p.status, p.posted_at AS "postedAt", p.expires_at AS "expiresAt",
            p.held_by_conversation_id AS "heldByConversationId", p.held_until AS "heldUntil",
            (SELECT hc.user_id FROM broker_conversations hc WHERE hc.id = p.held_by_conversation_id) AS "heldByUserId",
            b.id AS "brokerId", b.name, b.contact_name AS "contactName",
            b.persona, b.credit_rating AS "creditRating",
            b.mc_number AS "mcNumber", b.days_to_pay AS "daysToPay"
       FROM load_postings p
       LEFT JOIN brokers b ON b.id = p.broker_id
      WHERE p.id = $1`,
    [postingId],
  )
  return result.rows[0] ?? null
}

// Find or create the thread. ON CONFLICT makes this safe to call from two
// tabs at once — the unique index (posting_id, user_id) is what guarantees
// one thread per dispatcher per posting.
export async function openConversation(postingId, userId) {
  const result = await query(
    `INSERT INTO broker_conversations (posting_id, user_id)
     VALUES ($1, $2)
     ON CONFLICT (posting_id, user_id) DO UPDATE SET updated_at = now()
     RETURNING ${CONVERSATION_COLUMNS.replaceAll('c.', '')}`,
    [postingId, userId],
  )
  return result.rows[0]
}

export async function getConversation(conversationId, userId) {
  const result = await query(
    `SELECT ${CONVERSATION_COLUMNS} FROM broker_conversations c
      WHERE c.id = $1 AND c.user_id = $2`,
    [conversationId, userId],
  )
  return result.rows[0] ?? null
}

// Only what has actually arrived. A broker reply sits in the table with a
// future deliver_at and is invisible until it comes due -- the wait is
// enforced in the database, so closing the tab, reloading, or opening a
// second window cannot skip it.
export async function listMessages(conversationId) {
  const result = await query(
    `SELECT m.id, m.role, m.content, m.kind, m.channel, m.created_at AS "createdAt", m.voided_at AS "voidedAt",
            -- The paper's own figures, only on a rate con that has arrived (deliver_at
            -- below) and was not voided: the dispatcher reads them on the card.
            CASE WHEN m.kind = 'rate_con' AND m.voided_at IS NULL THEN c.rate_con_rate_usd END AS "rateConRateUsd",
            CASE WHEN m.kind = 'rate_con' AND m.voided_at IS NULL THEN c.rate_con_basis END AS "rateConBasis",
            CASE WHEN m.kind = 'rate_con' AND m.voided_at IS NULL THEN c.rate_con_fuel_surcharge_usd END AS "rateConFuelSurchargeUsd"
       FROM broker_messages m
       JOIN broker_conversations c ON c.id = m.conversation_id
      WHERE m.conversation_id = $1 AND m.deliver_at <= now()
      ORDER BY m.deliver_at ASC, m.created_at ASC, m.id ASC`,
    [conversationId],
  )
  return result.rows
}

// Is a reply written but not yet due? The UI shows a waiting state from
// this -- never the remaining seconds, which would turn the broker's
// silence back into a number the program prints.
export async function hasPendingReply(conversationId) {
  const result = await query(
    `SELECT EXISTS (
       SELECT 1 FROM broker_messages
        WHERE conversation_id = $1 AND deliver_at > now()
     ) AS pending`,
    [conversationId],
  )
  return result.rows[0].pending
}

// delaySec is seconds from now until the message becomes visible. A
// dispatcher's own words always pass 0 -- what you type appears when you
// type it.
export async function addMessage(conversationId, role, content, { kind = 'text', delaySec = 0 } = {}) {
  const result = await query(
    `INSERT INTO broker_messages (conversation_id, role, content, kind, deliver_at)
     VALUES ($1, $2, $3, $4, now() + make_interval(secs => $5))
     RETURNING id, role, content, kind, created_at AS "createdAt", deliver_at AS "deliverAt"`,
    [conversationId, role, content, kind, delaySec],
  )
  await query('UPDATE broker_conversations SET updated_at = now() WHERE id = $1', [conversationId])
  return result.rows[0]
}

// A second message sent while a reply is still in flight must NOT queue a
// second reply. Somebody who types "hello" three times because nothing has
// come back yet would otherwise get three answers to one greeting, each
// costing its own model call.
//
// Instead the new reply takes the pending one's DELIVERY SLOT: the broker
// still answers once, at the moment they were always going to, and the
// answer accounts for everything that was said. Which is what a real
// broker does -- they read the whole thread when they finally get to it.
//
// One statement, so the delete and the insert cannot interleave with
// another send. Data-modifying CTEs always run to completion in Postgres,
// so `del` fires even though the outer query does not read it. Returns
// undefined when nothing was pending, and the caller then schedules a
// fresh delay. Pending rate confirmations are left alone (kind = 'text').
export async function replacePendingReply(conversationId, content) {
  const result = await query(
    `WITH pending AS (
       SELECT id, deliver_at FROM broker_messages
        WHERE conversation_id = $1 AND role = 'broker'
          AND kind = 'text' AND deliver_at > now()
     ),
     slot AS (SELECT min(deliver_at) AS deliver_at FROM pending),
     del AS (DELETE FROM broker_messages WHERE id IN (SELECT id FROM pending))
     INSERT INTO broker_messages (conversation_id, role, content, kind, deliver_at)
     SELECT $1, 'broker', $2, 'text', slot.deliver_at
       FROM slot WHERE slot.deliver_at IS NOT NULL
     RETURNING id, role, content, kind, created_at AS "createdAt", deliver_at AS "deliverAt"`,
    [conversationId, content],
  )
  return result.rows[0] ?? null
}

// Record the rate the dispatcher says they settled on. Deliberately NOT
// parsed out of the broker's prose: reading a number out of free text is
// fragile, and a wrong number here silently changes what the load is worth.
// The dispatcher states it, the constraint keeps it honest.
export async function setAgreedRate(conversationId, userId, rateUsd) {
  const result = await query(
    `UPDATE broker_conversations
        SET agreed_rate_usd = $3, status = 'agreed', updated_at = now()
      WHERE id = $1 AND user_id = $2 AND status IN ('open', 'agreed')
      RETURNING ${CONVERSATION_COLUMNS.replaceAll('c.', '')}`,
    [conversationId, userId, rateUsd],
  )
  return result.rows[0] ?? null
}

// Messages this user sent today, for the daily cap. Counts only dispatcher
// turns — a broker reply is a consequence of one, never its own cost.
// The per-chat daily counter that used to live here is gone -- see
// src/modules/chat/chatBudget.sql.js. It counted the broker chat against
// its own cap of 60 while the driver chat counted itself against another
// 60, on one key rated for fewer requests than the two of them together.

// The dispatcher's threads, newest activity first. Joined to the posting so
// the list can show what each conversation is about without N+1 lookups.
export async function listConversations(userId) {
  const result = await query(
    `SELECT c.id, c.posting_id AS "postingId", c.agreed_rate_usd AS "agreedRateUsd",
            c.status, c.updated_at AS "updatedAt",
            p.origin_city AS "originCity", p.origin_state AS "originState",
            p.destination_city AS "destinationCity", p.destination_state AS "destinationState",
            CASE WHEN p.rate_hidden THEN NULL ELSE p.rate_usd END AS "rateUsd", p.distance_mi AS "distanceMi",
            CASE WHEN p.rate_hidden THEN NULL ELSE p.rate_basis END AS "rateBasis",
            CASE WHEN p.rate_hidden THEN NULL ELSE p.fuel_surcharge_usd END AS "fuelSurchargeUsd",
            p.equipment_type AS "equipmentType",
            p.status AS "postingStatus", p.expires_at AS "expiresAt",
            b.name AS "brokerName", b.contact_name AS "brokerContactName",
            -- No credit_rating here. The rating is something the dispatcher
            -- looks up in Broker Check; a thread list that prints it hands
            -- back exactly what the board stopped giving away.
            (SELECT content FROM broker_messages m
              WHERE m.conversation_id = c.id AND m.deliver_at <= now() AND m.channel = 'chat'
              ORDER BY m.deliver_at DESC LIMIT 1) AS "lastMessage",
            (SELECT count(*)::int FROM broker_messages m
              WHERE m.conversation_id = c.id AND m.deliver_at <= now() AND m.channel = 'chat') AS "messageCount",
            EXISTS (SELECT 1 FROM broker_messages m
                     WHERE m.conversation_id = c.id AND m.deliver_at > now()) AS "awaitingReply"
       FROM broker_conversations c
       JOIN load_postings p ON p.id = c.posting_id
       LEFT JOIN brokers b ON b.id = p.broker_id
      WHERE c.user_id = $1
      ORDER BY c.updated_at DESC
      LIMIT 50`,
    [userId],
  )
  return result.rows
}

// Full conversation data for rate confirmation PDF generation.
// Joins conversation → posting → broker in one round trip.
export async function getConversationForPDF(conversationId, userId) {
  const result = await query(
    `SELECT c.id, c.agreed_rate_usd AS "agreedRateUsd",
            c.rate_con_rate_usd AS "rateConRateUsd", c.status, c.recipient_email AS "recipientEmail",
            c.rate_con_basis AS "rateConBasis", c.rate_con_fuel_surcharge_usd AS "rateConFuelSurchargeUsd",
            c.rate_con_stops AS "rateConStops",
            c.updated_at AS "updatedAt",
            p.id AS "postingId", p.origin_city AS "originCity",
            p.origin_state AS "originState",
            p.destination_city AS "destinationCity",
            p.destination_state AS "destinationState",
            p.commodity, p.rate_usd AS "rateUsd",
            p.rate_basis AS "rateBasis", p.fuel_surcharge_usd AS "fuelSurchargeUsd",
            p.distance_mi AS "distanceMi", p.weight_lbs AS "weightLbs",
            p.equipment_type AS "equipmentType",
            p.equipment_length_ft AS "equipmentLengthFt",
            p.pickup_at AS "pickupAt", p.delivery_at AS "deliveryAt",
            p.booked_load_id AS "bookedLoadId",
            b.name AS "brokerName", b.contact_name AS "brokerContactName",
            b.mc_number AS "mcNumber", b.credit_rating AS "creditRating",
            b.days_to_pay AS "daysToPay",
            u.company AS "carrierName", u.name AS "carrierContactName"
       FROM broker_conversations c
       JOIN load_postings p ON p.id = c.posting_id
       LEFT JOIN brokers b ON b.id = p.broker_id
       JOIN users u ON u.id = c.user_id
      WHERE c.id = $1 AND c.user_id = $2`,
    [conversationId, userId],
  )
  return result.rows[0] ?? null
}

// What the load is worth, read at booking time. COALESCE puts the rate
// confirmation FIRST on purpose: when the paper disagrees with the
// handshake, the paper is what the carrier gets paid, and a dispatcher
// who accepted a rate con without reading it should see that number on
// the load. agreed_rate_usd is the fallback for threads booked before
// migration 018 added the column.
export async function getAgreedRate(client, postingId, userId, agreement = null, { withQuote = false } = {}) {
  const result = await client.query(
    `SELECT coalesce(rate_con_rate_usd, agreed_rate_usd) AS rate,
            rate_con_basis AS "rateBasis", rate_con_fuel_surcharge_usd AS "fuelSurchargeUsd"
       FROM broker_conversations
      WHERE posting_id = $1 AND user_id = $2 AND status IN ('agreed', 'booked')
        AND ($3::uuid IS NULL OR (id = $3 AND negotiation_revision = $4
          AND rate_con_rate_usd IS NOT NULL
          AND EXISTS (SELECT 1 FROM broker_messages m WHERE m.conversation_id = broker_conversations.id
            AND m.kind = 'rate_con' AND m.deliver_at <= now())))
      FOR UPDATE`,
    [postingId, userId, agreement?.conversationId ?? null, agreement?.revision ?? null],
  )
  const row = result.rows[0]
  return withQuote && row ? rateQuote({ rateBasis: row.rateBasis ?? ALL_IN, fuelSurchargeUsd: row.fuelSurchargeUsd ?? 0 }, row.rate) : row?.rate ?? null
}

// The broker sends the paper. Stored on the conversation rather than
// parsed back out of the PDF later.
export async function setRateCon(conversationId, rateConRateUsd, source = {}) {
  const quote = rateQuote(source, rateConRateUsd)
  const result = await query(
    `UPDATE broker_conversations
        SET rate_con_rate_usd = $2, rate_con_basis = $3, rate_con_fuel_surcharge_usd = $4, updated_at = now()
      WHERE id = $1 AND status = 'agreed'
      RETURNING ${CONVERSATION_COLUMNS.replaceAll('c.', '')}`,
    [conversationId, rateConRateUsd, quote.rateBasis, quote.fuelSurchargeUsd],
  )
  return result.rows[0] ?? null
}

// Stores the shipper and receiver for a paper issued before names were frozen.
// Only fills an empty column, so two readers racing keep the first names;
// returns the stored stops either way.
export async function freezeRateConStops(conversationId, stops) {
  const result = await query(
    `UPDATE broker_conversations SET rate_con_stops = $2::jsonb
      WHERE id = $1 AND rate_con_stops IS NULL
      RETURNING rate_con_stops AS "rateConStops"`,
    [conversationId, JSON.stringify(stops)],
  )
  if (result.rows[0]) return result.rows[0].rateConStops
  const stored = await query('SELECT rate_con_stops AS "rateConStops" FROM broker_conversations WHERE id = $1', [conversationId])
  return stored.rows[0]?.rateConStops ?? null
}

// A re-negotiation invalidates the paper that was already on its way.
// rate_con_stops is NOT cleared here or in completeChatTurn: one posting has
// one shipper and receiver, so a re-issued paper carries the same names.
// Returns how many rate confirmations were withdrawn.
export async function clearRateCon(conversationId) {
  await query('UPDATE broker_conversations SET rate_con_rate_usd = NULL, rate_con_basis = NULL, rate_con_fuel_surcharge_usd = NULL WHERE id = $1', [conversationId])
  const result = await query(
    `UPDATE broker_messages SET voided_at = now(), void_reason = 'superseded' WHERE conversation_id = $1 AND kind = 'rate_con' AND voided_at IS NULL`,
    [conversationId],
  )
  return result.rowCount
}

// The accept step. Conditional on status = 'agreed', so two clicks from
// two tabs cannot both create a load: the second one gets no row back.
export async function markBooked(conversationId, userId) {
  const result = await query(
    `UPDATE broker_conversations
        SET status = 'booked', negotiation_stage = 'booked', updated_at = now()
      WHERE id = $1 AND user_id = $2 AND status = 'agreed'
        AND rate_con_rate_usd IS NOT NULL
      RETURNING ${CONVERSATION_COLUMNS.replaceAll('c.', '')}`,
    [conversationId, userId],
  )
  return result.rows[0] ?? null
}

// Lock posting before conversation, the same order booking uses. FOR NO KEY UPDATE, not
// FOR SHARE: completeChatTurn may write the hold on this row, and two share-lockers
// upgrading at once would deadlock. No AI call runs
// inside a transaction. Reserving a revision makes an older in-flight answer inert.
async function lockedConversation(client, conversationId, userId) {
  const found = await client.query('SELECT posting_id FROM broker_conversations WHERE id = $1 AND user_id = $2', [conversationId, userId])
  if (!found.rows[0]) throw new AppError('CONVERSATION_NOT_FOUND')
  const p = await client.query('SELECT status, posted_at, expires_at, held_by_conversation_id AS "heldByConversationId", held_until AS "heldUntil", rate_basis AS "rateBasis", fuel_surcharge_usd AS "fuelSurchargeUsd" FROM load_postings WHERE id = $1 FOR NO KEY UPDATE', [found.rows[0].posting_id])
  const posting = p.rows[0]
  if (!posting || new Date(posting.posted_at) > new Date()) throw new AppError('POSTING_NOT_FOUND')
  if (posting.status !== 'open') throw new AppError('POSTING_TAKEN')
  // Held for another conversation: not this one's to talk about. Held for
  // this one: the hold may carry it past the posted expiry.
  if (heldByOther(posting, conversationId)) throw new AppError('POSTING_TAKEN')
  if (effectiveExpiry({ expiresAt: posting.expires_at, heldByConversationId: posting.heldByConversationId, heldUntil: posting.heldUntil }, conversationId) <= new Date()) throw new AppError('POSTING_EXPIRED')
  const c = await client.query(`SELECT ${CONVERSATION_COLUMNS} FROM broker_conversations c WHERE c.id = $1 AND c.user_id = $2 FOR UPDATE`, [conversationId, userId])
  return { ...c.rows[0], postingRateBasis: posting.rateBasis, postingFuelSurchargeUsd: posting.fuelSurchargeUsd }
}

// Hold the posting for this conversation (migration 077). One conditional
// UPDATE is the race gate: it only matches a posting nobody holds, a hold that
// has run out, or this conversation's own hold -- which keeps its end time
// (a second agreement never extends it). No row means another conversation
// got there first, and this turn is rolled back with POSTING_TAKEN.
// The hold ends HOLD_MINUTES from now, or at pickup if that comes first.
async function holdPosting(client, conversationId, postingId) {
  const result = await client.query(
    `UPDATE load_postings
        SET held_by_conversation_id = $2,
            held_until = CASE WHEN held_by_conversation_id = $2 THEN held_until
                              ELSE LEAST(pickup_at, now() + make_interval(mins => $3)) END
      WHERE id = $1
        AND (held_by_conversation_id IS NULL OR held_by_conversation_id = $2 OR held_until <= now())`,
    [postingId, conversationId, HOLD_MINUTES],
  )
  if (result.rowCount === 0) throw new AppError('POSTING_TAKEN')
}

// Let the posting go: the agreement was taken back, or the thread walked.
async function releaseHold(client, conversationId) {
  await client.query(
    'UPDATE load_postings SET held_by_conversation_id = NULL, held_until = NULL WHERE held_by_conversation_id = $1',
    [conversationId],
  )
}

// One-shot broker message about the end of the hold. The conditional UPDATE
// decides who writes it: a second reader of the thread matches no row. A null
// line only records that the notice is spent (the caller said it another way).
const NOTICE_COLUMNS = Object.freeze({ [NOTICE_WARN]: 'expiry_warned_at', [NOTICE_COVERED]: 'expiry_noticed_at' })
export async function deliverExpiryNotice(conversationId, kind, line) {
  const column = NOTICE_COLUMNS[kind]
  if (!column) throw new Error(`unknown expiry notice: ${kind}`)
  return withTransaction(async (client) => {
    const marked = await client.query(`UPDATE broker_conversations SET ${column} = now() WHERE id = $1 AND ${column} IS NULL RETURNING id`, [conversationId])
    if (marked.rowCount === 0) return false
    if (line) await client.query("INSERT INTO broker_messages (conversation_id, role, content, deliver_at) VALUES ($1, 'broker', $2, clock_timestamp())", [conversationId, line])
    return true
  })
}

export async function beginChatTurn(conversationId, userId, text, { channel = 'chat' } = {}) {
  return withTransaction(async (client) => {
    const conversation = await lockedConversation(client, conversationId, userId)
    const intent = chatIntent(text, { rateBasis: conversation.postingRateBasis, fuelSurchargeUsd: conversation.postingFuelSurchargeUsd })
    const invalidate = ['hold', 'walk', 'push', 'cancel'].includes(intent.kind)
      || (['offer', 'accept_amount'].includes(intent.kind) && conversation.agreedRateUsd !== null && intent.rateUsd !== conversation.agreedRateUsd)
    const updated = await client.query(`UPDATE broker_conversations SET negotiation_revision = negotiation_revision + 1,
      agreed_rate_usd = CASE WHEN $3 THEN NULL ELSE agreed_rate_usd END,
      rate_con_rate_usd = CASE WHEN $3 THEN NULL ELSE rate_con_rate_usd END,
      rate_con_basis = CASE WHEN $3 THEN NULL ELSE rate_con_basis END,
      rate_con_fuel_surcharge_usd = CASE WHEN $3 THEN NULL ELSE rate_con_fuel_surcharge_usd END,
      recipient_email = CASE WHEN $3 THEN NULL ELSE recipient_email END,
      pending_close_usd = CASE WHEN $3 THEN NULL ELSE pending_close_usd END,
      status = CASE WHEN $3 THEN 'open' ELSE status END,
      negotiation_stage = CASE WHEN $3 THEN $4 ELSE negotiation_stage END, updated_at = now()
      WHERE id = $1 AND user_id = $2 RETURNING negotiation_revision`,
    [conversationId, userId, invalidate, intent.kind === 'hold' ? 'held' : 'negotiating'])
    if (invalidate) {
      await client.query("UPDATE broker_messages SET voided_at = now(), void_reason = 'superseded' WHERE conversation_id = $1 AND kind = 'rate_con' AND voided_at IS NULL", [conversationId])
      await releaseHold(client, conversationId)
    }
    // Superseded pending prose must not say a previous rate was accepted after a hold.
    await client.query("DELETE FROM broker_messages WHERE conversation_id = $1 AND role = 'broker' AND kind = 'text' AND deliver_at > now()", [conversationId])
    const message = await client.query(`INSERT INTO broker_messages (conversation_id, role, content, channel)
      VALUES ($1, 'dispatcher', $2, $3) RETURNING id, role, content, kind, created_at AS "createdAt"`, [conversationId, text, channel])
    return { conversation: { ...conversation, negotiationRevision: updated.rows[0].negotiation_revision }, dispatcherMessage: message.rows[0] }
  })
}

export async function completeChatTurn({ conversationId, userId, revision, decision, reply, delaySec, paperDelaySec, paperRate, paperStops = null, channel = 'chat' }) {
  return withTransaction(async (client) => {
    const conversation = await lockedConversation(client, conversationId, userId)
    if (conversation.negotiationRevision !== revision) return false
    const s = decision.state
    if (s.agreed !== null || s.pendingClose != null) await holdPosting(client, conversationId, conversation.postingId)
    else await releaseHold(client, conversationId)
    const paperQuote = decision.issuePaper ? rateQuote(decision.rateQuote ?? {}, paperRate) : null
    if (decision.invalidatePaper) await client.query("UPDATE broker_messages SET voided_at = now(), void_reason = 'superseded' WHERE conversation_id = $1 AND kind = 'rate_con' AND voided_at IS NULL", [conversationId])
    await client.query(`UPDATE broker_conversations SET broker_offer_usd = $3,
      agreed_rate_usd = $4, status = CASE WHEN $4::integer IS NULL THEN 'open' ELSE 'agreed' END,
      negotiation_stage = $5, recipient_email = $6, rate_push_count = $7, best_counter_used = $8,
      rate_con_rate_usd = CASE WHEN $9 THEN $10::integer WHEN $11 THEN NULL ELSE rate_con_rate_usd END,
      rate_con_basis = CASE WHEN $9 THEN $12::text WHEN $11 THEN NULL ELSE rate_con_basis END,
      rate_con_fuel_surcharge_usd = CASE WHEN $9 THEN $13::integer WHEN $11 THEN NULL ELSE rate_con_fuel_surcharge_usd END,
      pending_close_usd = $14::integer,
      rate_con_stops = CASE WHEN $9 THEN COALESCE(rate_con_stops, $15::jsonb) ELSE rate_con_stops END,
      updated_at = now() WHERE id = $1 AND user_id = $2`,
    [conversationId, userId, s.offer, s.agreed, s.stage, s.recipient, s.pushes, s.bestCounterUsed, decision.issuePaper, paperRate, decision.invalidatePaper,
      paperQuote?.rateBasis ?? null, paperQuote?.fuelSurchargeUsd ?? null, s.pendingClose ?? null,
      paperStops ? JSON.stringify(paperStops) : null])
    await client.query(`INSERT INTO broker_messages (conversation_id, role, content, deliver_at, channel)
      VALUES ($1, 'broker', $2, now() + make_interval(secs => $3), $4)`, [conversationId, reply, delaySec, channel])
    if (decision.issuePaper) {
      // Conversation lock + existence check make retries and duplicate email sends idempotent.
      // The paper lands at now() when there is no delay (BROKER_REPLY_DELAY
      // off): Azizbek, 2026-12-25. It used to be forced at least a second
      // behind the reply, which read as a wait that no longer exists.
      await client.query(`INSERT INTO broker_messages (conversation_id, role, content, kind, deliver_at)
        SELECT $1, 'broker', 'Rate confirmation attached. Please review the details before signing.', 'rate_con',
          now() + make_interval(secs => $2)
        WHERE NOT EXISTS (SELECT 1 FROM broker_messages WHERE conversation_id = $1 AND kind = 'rate_con' AND voided_at IS NULL)`,
      [conversationId, delaySec + Math.max(0, paperDelaySec)])
    }
    return true
  })
}

// The one visible trace of a phone call: a system row in the chat thread
// ("Phone call · 3:12"). Not talk and not a model turn, so it costs no
// provider request (0) and every fact reader skips kind 'call_log'.
//
// Idempotent: hang up, pagehide and beforeunload can all report the same call.
// If the newest call_log is under CALL_LOG_DEDUPE_SEC old and no call-channel
// line is newer than it, that row is returned instead of a second one. The
// conversation row is locked so two simultaneous reports cannot both insert.
export const CALL_LOG_DEDUPE_SEC = 20
export async function addCallLog(conversationId, content, { run = withTransaction } = {}) {
  return run(async (client) => {
    await client.query('SELECT id FROM broker_conversations WHERE id = $1 FOR UPDATE', [conversationId])
    const existing = await client.query(
      `SELECT l.id, l.role, l.content, l.kind, l.channel, l.created_at AS "createdAt"
         FROM broker_messages l
        WHERE l.conversation_id = $1 AND l.kind = 'call_log'
          AND l.created_at > clock_timestamp() - make_interval(secs => $2)
          AND NOT EXISTS (SELECT 1 FROM broker_messages c WHERE c.conversation_id = $1
                            AND c.channel = 'call' AND c.created_at > l.created_at)
        ORDER BY l.created_at DESC LIMIT 1`,
      [conversationId, CALL_LOG_DEDUPE_SEC],
    )
    if (existing.rows[0]) return existing.rows[0]
    const result = await client.query(
      `INSERT INTO broker_messages (conversation_id, role, content, kind, channel, provider_requests, created_at, deliver_at)
       VALUES ($1, 'dispatcher', $2, 'call_log', 'chat', 0, clock_timestamp(), clock_timestamp())
       RETURNING id, role, content, kind, channel, created_at AS "createdAt"`,
      [conversationId, content],
    )
    await client.query('UPDATE broker_conversations SET updated_at = now() WHERE id = $1', [conversationId])
    return result.rows[0]
  })
}

// Has the rate confirmation actually landed in the thread yet? Accepting
// a document that has not arrived is not a thing a dispatcher can do.
export async function rateConDelivered(conversationId) {
  const result = await query(
    `SELECT EXISTS (
       SELECT 1 FROM broker_messages
        WHERE conversation_id = $1 AND kind = 'rate_con' AND voided_at IS NULL AND deliver_at <= now()
     ) AS delivered`,
    [conversationId],
  )
  return result.rows[0].delivered
}

// What one dispatcher turn cost at the provider (055): every request its
// reply took, second tries included. Written after the reply, success or
// failure -- a failed call that sent three requests still spent three.
export async function setProviderRequests(messageId, n) {
  await query('UPDATE broker_messages SET provider_requests = $2 WHERE id = $1', [messageId, n])
}

export async function invalidatePaper(conversationId) {
  await query(`UPDATE broker_conversations
    SET agreed_rate_usd = NULL, rate_con_rate_usd = NULL, rate_con_basis = NULL,
        rate_con_fuel_surcharge_usd = NULL, recipient_email = NULL,
        negotiation_stage = 'held', status = 'open', updated_at = now()
    WHERE id = $1`, [conversationId])
  const result = await query(`DELETE FROM broker_messages
     WHERE conversation_id = $1 AND kind = 'rate_con' AND voided_at IS NULL`, [conversationId])
  return result.rowCount
}

export async function createBrokerBlock({ conversationId, brokerId = null, brokerMc = null, brokerContact = null, reason = BLOCK_REASON_CARRIER_CANCEL } = {}) {
  const result = await query(`INSERT INTO broker_blocks
    (broker_id, broker_mc, broker_contact, blocked_until, reason, conversation_id)
    VALUES ($1, $2, $3, $4, $5, $6)
    RETURNING id, blocked_until AS "blockedUntil", reason`,
  [brokerId, brokerMc, brokerContact, blockUntil(new Date(), BROKER_BLOCK_DAYS), reason, conversationId])
  return result.rows[0]
}

// Take the agreement back: clear the rate and paper fields, put the thread
// back to open/held and void (not delete) the rate confirmation so the audit
// trail keeps it. Runs inside the caller's transaction.
async function withdrawAgreement(client, conversationId, voidReason) {
  // A booked thread owns a load (created when the rate confirmation was
  // accepted). Withdrawing the agreement takes that load back too, in this
  // transaction -- otherwise it sits 'neutral' and dispatchable for a broker
  // who has already given it away. Locked FOR UPDATE so a concurrent accept
  // cannot book between this read and the status change below.
  const booked = await client.query(`SELECT p.booked_load_id AS "bookedLoadId"
      FROM broker_conversations c JOIN load_postings p ON p.id = c.posting_id
     WHERE c.id = $1 AND c.status = 'booked' AND p.booked_by_user_id = c.user_id
       FOR UPDATE OF c`, [conversationId])
  const loadId = booked.rows[0]?.bookedLoadId
  if (loadId) await withdrawBookedLoad(client, { loadId, reason: voidReason })
  await releaseHold(client, conversationId)
  await client.query(`UPDATE broker_conversations SET agreed_rate_usd = NULL, rate_con_rate_usd = NULL,
    rate_con_basis = NULL, rate_con_fuel_surcharge_usd = NULL, recipient_email = NULL,
    pending_close_usd = NULL,
    negotiation_stage = 'held', status = 'open', updated_at = now() WHERE id = $1`, [conversationId])
  await client.query(`UPDATE broker_messages SET voided_at = now(), void_reason = $2
    WHERE conversation_id = $1 AND kind = 'rate_con' AND voided_at IS NULL`, [conversationId, voidReason])
}

// The dispatcher's line and the broker's answer, written together.
//
// clock_timestamp(), not the default now(): now() is the TRANSACTION start,
// so both rows got the same created_at and listMessages (deliver_at,
// created_at, id) could order the broker's answer above the line it answers
// -- the id is a random uuid. clock_timestamp() advances between statements.
export async function insertExchange(client, conversationId, text, line, channel = 'chat') {
  const dispatcher = await client.query(`INSERT INTO broker_messages (conversation_id, role, content, channel, created_at, deliver_at)
    VALUES ($1, 'dispatcher', $2, $3, clock_timestamp(), clock_timestamp())
    RETURNING id, role, content, kind, created_at AS "createdAt"`, [conversationId, text, channel])
  await client.query(`INSERT INTO broker_messages (conversation_id, role, content, channel, created_at, deliver_at)
    VALUES ($1, 'broker', $2, $3, clock_timestamp(), clock_timestamp())`, [conversationId, line, channel])
  return dispatcher.rows[0]
}

export async function cancelAndBlock(
  { conversationId, text, line, brokerId = null, brokerMc = null, brokerContact = null, reason = BLOCK_REASON_CARRIER_CANCEL, alreadyBlocked = false, channel = 'chat' } = {},
  { run = withTransaction } = {},
) {
  return run(async (client) => {
    await withdrawAgreement(client, conversationId, 'carrier_cancelled')
    // alreadyBlocked: the broker blocked this carrier over another load; the
    // booking is still cancelled and told, but no second block row is added.
    let blockId = null
    if (!alreadyBlocked) {
      const block = await client.query(`INSERT INTO broker_blocks
        (broker_id, broker_mc, broker_contact, blocked_until, reason, conversation_id)
        VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [brokerId, brokerMc, brokerContact, blockUntil(new Date(), BROKER_BLOCK_DAYS), reason, conversationId])
      blockId = block.rows[0].id
    }
    const dispatcher = await insertExchange(client, conversationId, text, line, channel)
    return { ...dispatcher, blockId }
  })
}

// "Can you wait?" with no ETA: the broker takes the load back. No block --
// the carrier did not cancel, they asked for time -- but the agreement and
// paper are withdrawn (the paper is voided, not deleted).
export async function releaseForNoEta({ conversationId, text, line, channel = 'chat' } = {}, { run = withTransaction } = {}) {
  return run(async (client) => {
    await withdrawAgreement(client, conversationId, BLOCK_REASON_WAIT_NO_ETA)
    return insertExchange(client, conversationId, text, line, channel)
  })
}

// "Can you wait?" the first time: the broker asks for an ETA. Nothing is
// withdrawn yet.
export async function addExchange({ conversationId, text, line, channel = 'chat' } = {}, { run = withTransaction } = {}) {
  return run((client) => insertExchange(client, conversationId, text, line, channel))
}

export async function isBrokerBlocked({ brokerId = null, brokerMc = null } = {}) {
  const result = await query(`SELECT EXISTS (
    SELECT 1 FROM broker_blocks
    WHERE blocked_until > now() AND (($1::uuid IS NOT NULL AND broker_id = $1) OR ($2::text IS NOT NULL AND broker_mc = $2))
  ) AS blocked`, [brokerId, brokerMc])
  return result.rows[0]?.blocked === true
}

// The load behind a booked thread, with what the post-booking talk reads:
// stage inputs, the signed rate, invoice facts and any open road event. The
// broker's credit rating is not selected -- only days_to_pay.
export async function bookedLoadFacts(conversationId, userId) {
  const result = await query(
    `SELECT l.id, l.status, l.dispatched_at AS "dispatchedAt", l.eta_at AS "etaAt",
            l.delivered_at AS "deliveredAt", l.rate_usd AS "rateUsd", l.accessorials,
            l.invoice_due_at AS "invoiceDueAt", l.invoice_paid_at AS "invoicePaidAt",
            l.payment_terms AS "paymentTerms", b.days_to_pay AS "daysToPay",
            l.origin_city AS "originCity", l.origin_state AS "originState",
            l.destination_city AS "destinationCity", l.destination_state AS "destinationState",
            CASE WHEN ev.id IS NULL THEN NULL
                 ELSE jsonb_build_object('eventType', ev.event_type, 'place', ev.place, 'occurredAt', ev.occurred_at)
            END AS "openEvent"
       FROM broker_conversations c
       JOIN load_postings p ON p.id = c.posting_id
       JOIN loads l ON l.id = p.booked_load_id AND p.booked_by_user_id = c.user_id
       LEFT JOIN brokers b ON b.id = p.broker_id
       LEFT JOIN LATERAL (
              SELECT e.id, e.event_type, e.place, e.occurred_at
                FROM load_events e WHERE e.load_id = l.id AND e.resolved_at IS NULL LIMIT 1
            ) ev ON true
      WHERE c.id = $1 AND c.user_id = $2`,
    [conversationId, userId],
  )
  return result.rows[0] ?? null
}

// Find or create the thread behind a booked load, for the "message the
// broker" link on the load page. Only the user who booked it gets one. The
// row is made 'booked' with the signed rate so it is the same thread the
// accept step would have left; ON CONFLICT leaves an existing thread alone.
export async function openLoadConversation(loadId, userId) {
  const result = await query(
    `INSERT INTO broker_conversations
        (posting_id, user_id, status, negotiation_stage, agreed_rate_usd, rate_con_rate_usd)
     SELECT p.id, $2::uuid, 'booked', 'booked', l.rate_usd, l.rate_usd
       FROM load_postings p JOIN loads l ON l.id = p.booked_load_id
      WHERE p.booked_load_id = $1 AND p.booked_by_user_id = $2
     ON CONFLICT (posting_id, user_id) DO UPDATE SET updated_at = now()
     RETURNING ${CONVERSATION_COLUMNS.replaceAll('c.', '')}`,
    [loadId, userId],
  )
  return result.rows[0] ?? null
}
