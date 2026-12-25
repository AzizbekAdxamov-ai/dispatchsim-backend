// The weekly sheet against the real schema: who owns a load, who may edit,
// what the history says, that the source records are never touched, and that
// the exported file says what the screen says. Everything is rolled back.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import { hasDb } from './helpers/db.js'
import { inRollback } from './helpers/rollback.js'
import { weeklyFixture } from './helpers/weeklySheetFixture.js'
import { pool } from '../src/db/pool.js'
import { LOCK_CELL_SQL } from '../src/modules/weeklySheet/weeklySheet.sql.js'
import { getHistory, getSheet, restoreCell, setCell } from '../src/modules/weeklySheet/weeklySheet.service.js'
import { COST_LABELS, SHEET_COLUMNS, buildWorkbook } from '../src/modules/weeklySheet/weeklySheet.xlsx.js'

const BANNED = /simulation|simulator|scenario|scorecard|\bscore\b|training|\btest\b/i

function scenario(name, fn) {
  test(name, { skip: !hasDb }, () => inRollback(pool, async (client) => {
    const f = await weeklyFixture(client)
    const as = (userId, isAdmin = false) => ({ userId, isAdmin })
    const tx = (work) => work(client)
    const sheet = (viewer = as(f.alex)) => getSheet({ viewer, week: f.week }, { client })
    const edit = (viewer, dispatcherId, field, value) =>
      setCell({ viewer, week: f.week, dispatcherId, field, value }, { tx })
    const restore = (viewer, dispatcherId, field) =>
      restoreCell({ viewer, week: f.week, dispatcherId, field }, { tx })
    await fn({ client, f, as, sheet, edit, restore })
  }))
}

const rowOf = (sheet, id) => sheet.rows.find((r) => r.dispatcherId === id)
const loadIds = (row) => row.drivers.flatMap((d) => d.loads.map((l) => l.id)).sort()

scenario('each load is on its booker’s row only; cancelled and unbooked loads are on none', async ({ f, sheet }) => {
  const result = await sheet()
  assert.deepEqual(loadIds(rowOf(result, f.alex)), [f.a1, f.a2].sort())
  assert.deepEqual(loadIds(rowOf(result, f.adam)), [f.b1])
  const everywhere = result.rows.flatMap(loadIds)
  assert.ok(!everywhere.includes(f.b2), 'cancelled load is on the sheet')
  assert.ok(!everywhere.includes(f.orphan), 'a load without a posting is on the sheet')
  assert.equal(result.rows.some((r) => r.dispatcherId === f.hr), false)
  assert.equal(result.rows.some((r) => r.dispatcherId === f.boss), false)
})

scenario('costs come from finance records, per load, settlement counted once', async ({ f, sheet }) => {
  const result = await sheet()
  const alex = rowOf(result, f.alex)
  assert.deepEqual(alex.costs, { fuel: 300, driverPay: 500, roadEvents: 50 })
  assert.deepEqual(
    Object.values(alex.cells).map((c) => c.value),
    [2, 3300, 1000, 850, 3.3, null], 'loads, gross, miles, expenses, rpm, profit')
  assert.equal(alex.openLoads, 1)
  const adam = rowOf(result, f.adam)
  assert.deepEqual(adam.costs, { fuel: null, driverPay: 700, roadEvents: null })
  assert.equal(adam.cells.profit.value, 800)
  assert.deepEqual(result.total, { loads: 3, gross: 4800, miles: 1500, rpm: 3.2, expenses: 1550, profit: null })
  assert.ok(result.weeks.some((w) => w.start === f.week && w.loads === 3))
  assert.equal(result.week.isCurrent, false)
})

scenario('a week after the current one is refused, and any day snaps to Monday', async ({ client, f, as }) => {
  const viewer = as(f.alex)
  const now = await getSheet({ viewer }, { client })
  assert.equal(now.week.start, now.week.currentStart)
  await assert.rejects(getSheet({ viewer, week: '9999-01-04' }, { client }), { code: 'VALIDATION_ERROR' })
  const sunday = (await getSheet({ viewer, week: f.week }, { client })).week.end
  assert.equal((await getSheet({ viewer, week: sunday }, { client })).week.start, f.week)
})

scenario('own line can be edited, another’s is refused, an admin may edit any', async ({ client, f, as, sheet, edit, restore }) => {
  const own = await edit(as(f.alex), f.alex, 'gross', 3500)
  assert.equal(rowOf(own, f.alex).cells.gross.value, 3500)

  await assert.rejects(edit(as(f.adam), f.alex, 'gross', 1), { code: 'FORBIDDEN' })
  await assert.rejects(restore(as(f.adam), f.alex, 'gross'), { code: 'FORBIDDEN' })
  assert.equal(rowOf(await sheet(), f.alex).cells.gross.value, 3500, 'a refused edit changed the value')
  const { entries } = await getHistory({ week: f.week }, { client })
  assert.equal(entries.length, 1, 'a refused edit left history')

  const byBoss = await edit(as(f.boss, true), f.adam, 'miles', 480)
  assert.equal(rowOf(byBoss, f.adam).cells.miles.editedBy, 'Boss Fixture')
  await assert.rejects(edit(as(f.boss, true), f.hr, 'miles', 1), { code: 'USER_NOT_FOUND' })
})

scenario('history records who, when, old and new; restore returns the original', async ({ client, f, as, edit, restore }) => {
  await edit(as(f.alex), f.alex, 'expenses', 900)
  const second = await edit(as(f.boss, true), f.alex, 'expenses', 950)
  assert.equal(rowOf(second, f.alex).cells.profit.value, 2350)
  // Same value again: nothing to record.
  await edit(as(f.alex), f.alex, 'expenses', 950)
  const restored = await restore(as(f.alex), f.alex, 'expenses')
  assert.deepEqual(
    [rowOf(restored, f.alex).cells.expenses.value, rowOf(restored, f.alex).cells.expenses.edited], [850, false])
  // Restoring what is not edited: nothing to record.
  await restore(as(f.alex), f.alex, 'expenses')

  const { entries } = await getHistory({ week: f.week }, { client })
  assert.deepEqual(
    entries.map((e) => [e.action, e.oldValue, e.newValue, e.changedBy, e.field, e.dispatcherName]),
    [
      ['restore', 950, 850, 'Alex Fixture', 'expenses', 'Alex Fixture'],
      ['edit', 900, 950, 'Boss Fixture', 'expenses', 'Alex Fixture'],
      ['edit', 850, 900, 'Alex Fixture', 'expenses', 'Alex Fixture'],
    ])
  assert.ok(entries.every((e) => e.changedAt instanceof Date))
  // All three were written in one transaction here: now() would stamp them alike.
  const { rows } = await client.query(
    'SELECT changed_at::text AS at FROM weekly_sheet_edits WHERE week_start = $1 ORDER BY id', [f.week])
  const stamps = rows.map((r) => r.at)
  assert.equal(new Set(stamps).size, 3)
  assert.deepEqual(stamps, [...stamps].sort())
})

scenario('an original with cents can be edited and the history keeps the cents', async ({ client, f, as, edit, restore }) => {
  await client.query(`UPDATE loads SET accessorials = '[{"label":"Detention","amountUsd":100.5}]' WHERE id = $1`, [f.a1])
  const edited = await edit(as(f.alex), f.alex, 'gross', 3400)
  assert.deepEqual(
    [rowOf(edited, f.alex).cells.gross.value, rowOf(edited, f.alex).cells.gross.original], [3400, 3300.5])
  await restore(as(f.alex), f.alex, 'gross')
  const { entries } = await getHistory({ week: f.week }, { client })
  assert.deepEqual(entries.map((e) => [e.oldValue, e.newValue]), [[3400, 3300.5], [3300.5, 3400]])
})

scenario('the cell is locked before anything about it is read', async ({ client, f, as }) => {
  const seen = []
  const recording = { query: (text, params) => { seen.push({ text, params }); return client.query(text, params) } }
  await setCell(
    { viewer: as(f.alex), week: f.week, dispatcherId: f.alex, field: 'gross', value: 1 },
    { tx: (work) => work(recording) })
  assert.ok(seen.length > 3)
  assert.equal(seen[0].text, LOCK_CELL_SQL, 'something was read before the lock')
  assert.deepEqual(seen[0].params, [`weekly_sheet:${f.week}:${f.alex}:gross`])
})

scenario('typing the original back removes the override', async ({ client, f, as, edit }) => {
  await edit(as(f.alex), f.alex, 'loads', 5)
  const back = await edit(as(f.alex), f.alex, 'loads', 2)
  assert.equal(rowOf(back, f.alex).cells.loads.edited, false)
  const { rows } = await client.query('SELECT 1 FROM weekly_sheet_overrides WHERE dispatcher_id = $1', [f.alex])
  assert.equal(rows.length, 0)
})

scenario('an edit leaves loads, postings and finance records exactly as they were', async ({ client, f, as, edit, restore }) => {
  const TABLES = ['loads', 'load_postings', 'cash_ledger', 'driver_settlements', 'load_events', 'stop_visits']
  const snapshot = async () => {
    const out = []
    for (const table of TABLES) {
      const { rows } = await client.query(`SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) AS h FROM ${table} t`)
      out.push(rows[0].h)
    }
    return out
  }
  const before = await snapshot()
  for (const field of ['loads', 'gross', 'miles', 'expenses']) await edit(as(f.alex), f.alex, field, 7)
  await restore(as(f.alex), f.alex, 'gross')
  assert.deepEqual(await snapshot(), before)
})

scenario('the exported file matches the sheet cell by cell and names nobody’s address', async ({ client, f, as, sheet, edit }) => {
  await edit(as(f.alex), f.alex, 'gross', 3500)
  // Zed's name is an address, and Zed is the one making the edit.
  await edit(as(f.zed), f.zed, 'expenses', 40)
  const result = await sheet()
  const { entries } = await getHistory({ week: f.week }, { client })
  const buffer = await buildWorkbook(result, entries).xlsx.writeBuffer()

  const book = new ExcelJS.Workbook()
  await book.xlsx.load(buffer)
  assert.deepEqual(book.worksheets.map((w) => w.name), ['Weekly sheet', 'Loads', 'Edits'])

  const page = book.getWorksheet('Weekly sheet')
  assert.match(page.getCell('A1').value, new RegExp(`${result.week.start} to ${result.week.end}`))
  assert.match(page.getCell('A2').value, /Costs included: Fuel, Driver pay, Road events\. Not included: Truck lease/)
  const expected = (v) => v ?? '—'
  const noteOf = (cell) => (typeof cell.note === 'string' ? cell.note : cell.note?.texts.map((t) => t.text).join(''))

  result.rows.forEach((row, index) => {
    const line = page.getRow(5 + index)
    assert.equal(line.getCell(1).value, row.name)
    SHEET_COLUMNS.forEach((column, i) => {
      const cell = line.getCell(i + 2)
      const data = row.cells[column.key]
      assert.equal(cell.value, expected(data.value), `${row.name} ${column.key}`)
      assert.equal(Boolean(cell.note), data.edited, `${row.name} ${column.key} note`)
      assert.equal(cell.fill?.pattern === 'solid', data.edited, `${row.name} ${column.key} fill`)
    })
    result.costs.included.forEach((key, i) => {
      assert.equal(line.getCell(SHEET_COLUMNS.length + 2 + i).value, expected(row.costs[key]), COST_LABELS[key])
    })
  })
  const alexLine = 5 + result.rows.findIndex((r) => r.dispatcherId === f.alex)
  assert.equal(noteOf(page.getCell(alexLine, 3)), 'Edited by Alex Fixture. Original: 3300')

  const total = page.getRow(5 + result.rows.length)
  assert.equal(total.getCell(1).value, 'Total')
  SHEET_COLUMNS.forEach((column, i) => {
    assert.equal(total.getCell(i + 2).value, expected(result.total[column.key]), `total ${column.key}`)
  })

  const loads = book.getWorksheet('Loads')
  const flat = result.rows.flatMap((r) => r.drivers.flatMap((d) => d.loads.map((l) => [r, d, l])))
  assert.equal(loads.rowCount, flat.length + 1)
  flat.forEach(([row, driver, load], index) => {
    assert.deepEqual(loads.getRow(index + 2).values.slice(1), [
      row.name, driver.name ?? '—', load.id, 'Dallas, TX', 'Atlanta, GA',
      load.gross, load.miles, expected(load.rpm), expected(load.expenses), expected(load.profit),
    ])
  })
  assert.equal(book.getWorksheet('Edits').rowCount, entries.length + 1)

  // Every text part of the file, metadata included.
  const zip = await JSZip.loadAsync(buffer)
  const parts = Object.keys(zip.files).filter((n) => /docProps|sharedStrings|comments|worksheets\/sheet|workbook\.xml$/.test(n))
  assert.ok(parts.length >= 6)
  for (const name of parts) {
    const text = (await zip.files[name].async('string')).replace(/<[^>]*>/g, ' ')
    assert.doesNotMatch(text, /@/, name)
    assert.doesNotMatch(text, BANNED, name)
  }
  assert.doesNotMatch(JSON.stringify([result, entries]), /@/, 'an address reached the JSON')
  assert.equal(rowOf(result, f.zed).name, `zed.${f.tag}`)
  assert.equal(rowOf(result, f.zed).cells.expenses.editedBy, `zed.${f.tag}`)
  assert.equal(entries.find((e) => e.dispatcherId === f.zed).changedBy, `zed.${f.tag}`)
})
