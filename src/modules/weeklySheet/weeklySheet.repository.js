// Database access for the weekly sheet. Every function takes the client (or
// the pool) it runs on, so a test can run them inside a rolled-back
// transaction and an edit can run them under its own lock.

import * as sql from './weeklySheet.sql.js'

export async function currentWeekStart(client, now = null) {
  const result = await client.query(sql.CURRENT_WEEK_SQL, [now])
  return result.rows[0].start
}

export async function listWeekLoads(client, weekStart) {
  return (await client.query(sql.WEEK_LOADS_SQL, [weekStart])).rows
}

export async function listWeeks(client) {
  return (await client.query(sql.WEEKS_SQL)).rows
}

export async function listDispatchers(client, extraIds) {
  return (await client.query(sql.DISPATCHERS_SQL, [extraIds])).rows
}

export async function listOverrides(client, weekStart) {
  return (await client.query(sql.OVERRIDES_SQL, [weekStart])).rows
}

export async function lockCell(client, weekStart, dispatcherId, field) {
  await client.query(sql.LOCK_CELL_SQL, [`weekly_sheet:${weekStart}:${dispatcherId}:${field}`])
}

export async function upsertOverride(client, { weekStart, dispatcherId, field, value, userId }) {
  await client.query(sql.UPSERT_OVERRIDE_SQL, [weekStart, dispatcherId, field, value, userId])
}

export async function deleteOverride(client, { weekStart, dispatcherId, field }) {
  await client.query(sql.DELETE_OVERRIDE_SQL, [weekStart, dispatcherId, field])
}

export async function insertEdit(client, { weekStart, dispatcherId, field, action, oldValue, newValue, userId }) {
  await client.query(sql.INSERT_EDIT_SQL, [weekStart, dispatcherId, field, action, oldValue, newValue, userId])
}

export async function listHistory(client, weekStart, limit) {
  return (await client.query(sql.HISTORY_SQL, [weekStart, limit])).rows
}
