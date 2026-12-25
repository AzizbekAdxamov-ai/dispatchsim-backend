// The weekly sheet: one company, one sheet, every dispatcher sees every line.
// Reads compute it fresh; edits write only weekly_sheet_overrides and
// weekly_sheet_edits -- never a load, a posting or a ledger row.

import * as repo from './weeklySheet.repository.js'
import { COSTS, addDays, buildSheet, canEdit, mondayOf, publicName } from './weeklySheet.calc.js'
import { pool, withTransaction } from '../../db/pool.js'
import { AppError } from '../../lib/errors.js'

const HISTORY_LIMIT = 200

function invalid(path, message) {
  return new AppError('VALIDATION_ERROR', [{ path, message }])
}

export async function getSheet({ viewer, week = null }, { client = pool } = {}) {
  const currentStart = await repo.currentWeekStart(client)
  const who = { userId: viewer.userId, isAdmin: viewer.isAdmin }

  // No opening balance yet means no company calendar, so no weeks either.
  if (!currentStart) {
    const empty = buildSheet({ dispatchers: [], loadRows: [], overrides: [], viewer: who })
    return { week: null, weeks: [], viewer: who, costs: COSTS, ...empty }
  }

  const start = week ? mondayOf(week) : currentStart
  if (start > currentStart) throw invalid('week', 'week has not started yet')

  // One after another: inside a transaction these share a single connection.
  const weeks = await repo.listWeeks(client)
  const loadRows = await repo.listWeekLoads(client, start)
  const overrides = await repo.listOverrides(client, start)
  const owners = [...new Set([...loadRows, ...overrides].map((r) => r.dispatcherId))]
  const dispatchers = await repo.listDispatchers(client, owners)

  return {
    week: { start, end: addDays(start, 6), isCurrent: start === currentStart, currentStart },
    weeks: weeks.map((w) => ({ start: w.start, end: addDays(w.start, 6), loads: w.loads })),
    viewer: who,
    costs: COSTS,
    ...buildSheet({ dispatchers, loadRows, overrides, viewer: who }),
  }
}

// Shared by edit and restore. `next` is the value to set, or null to restore.
// `tx` exists so a test can hand in a rolled-back client.
async function changeCell({ viewer, week, dispatcherId, field, next }, { tx = withTransaction } = {}) {
  // The permission check comes first and is made here, not in the screen.
  if (!canEdit(viewer, dispatcherId)) throw new AppError('FORBIDDEN')

  return tx(async (client) => {
    const weekStart = mondayOf(week)
    await repo.lockCell(client, weekStart, dispatcherId, field)

    const sheet = await getSheet({ viewer, week: weekStart }, { client })
    if (!sheet.week) throw invalid('week', 'there is no company calendar yet')
    const row = sheet.rows.find((r) => r.dispatcherId === dispatcherId)
    if (!row) throw new AppError('USER_NOT_FOUND')

    const cell = row.cells[field]
    const restore = next === null || next === cell.original
    // Nothing would change: write nothing, so the history stays truthful.
    if (restore ? !cell.edited : next === cell.value) return sheet

    const key = { weekStart, dispatcherId, field }
    if (restore) await repo.deleteOverride(client, key)
    else await repo.upsertOverride(client, { ...key, value: next, userId: viewer.userId })

    await repo.insertEdit(client, {
      ...key,
      action: restore ? 'restore' : 'edit',
      oldValue: cell.value,
      newValue: restore ? cell.original : next,
      userId: viewer.userId,
    })

    return getSheet({ viewer, week: weekStart }, { client })
  })
}

export function setCell({ viewer, week, dispatcherId, field, value }, deps) {
  return changeCell({ viewer, week, dispatcherId, field, next: value }, deps)
}

export function restoreCell({ viewer, week, dispatcherId, field }, deps) {
  return changeCell({ viewer, week, dispatcherId, field, next: null }, deps)
}

// The screen shows the latest entries; the export passes `limit: null` for all.
export async function getHistory({ week }, { client = pool, limit = HISTORY_LIMIT } = {}) {
  const rows = await repo.listHistory(client, mondayOf(week), limit)
  return {
    entries: rows.map((r) => ({
      ...r,
      dispatcherName: publicName(r.dispatcherName),
      changedBy: publicName(r.changedBy),
    })),
  }
}
