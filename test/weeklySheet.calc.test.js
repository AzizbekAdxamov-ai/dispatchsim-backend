// The weekly sheet's arithmetic, without a database.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  addDays, buildRow, buildSheet, canEdit, loadFigures, mondayOf, publicName, rpm, sumKnown,
} from '../src/modules/weeklySheet/weeklySheet.calc.js'

const dispatcher = { id: 'u1', name: 'Alex' }
const load = (over = {}) => ({
  dispatcherId: 'u1', id: '1000', gross: 1000, miles: 400, delivered: true,
  driverId: 'd1', driverName: 'Rosa', fuelUsd: null, driverPayUsd: null, roadEventsUsd: null, ...over,
})
const override = (field, value) => [field, { field, value, updatedByName: 'Boss', updatedAt: 'now' }]
const values = (row) => Object.fromEntries(Object.entries(row.cells).map(([k, c]) => [k, c.value]))

test('RPM is gross over miles to the cent, and nothing when there are no miles', () => {
  assert.equal(rpm(1000, 300), 3.33)
  assert.equal(rpm(1000, 0), null)
})

test('a cost nobody recorded is null, never zero', () => {
  assert.equal(sumKnown([null, null]), null)
  assert.equal(sumKnown([null, 5, 0]), 5)
  const bare = loadFigures(load())
  assert.equal(bare.expenses, null)
  assert.equal(bare.profit, null)
})

test('a load has a profit only when delivered and costed', () => {
  assert.equal(loadFigures(load({ fuelUsd: 100, driverPayUsd: 200 })).profit, 700)
  const open = loadFigures(load({ fuelUsd: 100, delivered: false }))
  assert.equal(open.expenses, 100)
  assert.equal(open.profit, null)
})

test('an empty row: zeros for what was counted, dashes for what was not recorded', () => {
  const row = buildRow({ dispatcher, loadRows: [] })
  assert.deepEqual(values(row), { loads: 0, gross: 0, miles: 0, rpm: null, expenses: null, profit: null })
  assert.deepEqual(row.costs, { fuel: null, driverPay: null, roadEvents: null })
  assert.equal(row.openLoads, 0)
})

test('a partly costed row shows the known expenses and no profit', () => {
  const row = buildRow({ dispatcher, loadRows: [load({ fuelUsd: 300 }), load({ id: '1001' })] })
  assert.equal(row.cells.expenses.value, 300)
  assert.equal(row.openLoads, 1)
  assert.equal(row.cells.profit.value, null)
})

test('a fully costed row has a profit', () => {
  const row = buildRow({ dispatcher, loadRows: [load({ fuelUsd: 300 }), load({ id: '1001', driverPayUsd: 200 })] })
  assert.equal(row.cells.profit.value, 1500)
  assert.equal(row.cells.profit.edited, false)
})

test('overriding gross and miles recomputes RPM and profit, keeping the originals', () => {
  const row = buildRow({
    dispatcher,
    loadRows: [load({ fuelUsd: 300 })],
    overrides: new Map([override('gross', 1300), override('miles', 500)]),
  })
  assert.deepEqual(
    [row.cells.rpm.value, row.cells.rpm.original, row.cells.rpm.edited], [2.6, 2.5, true])
  assert.deepEqual([row.cells.profit.value, row.cells.profit.original], [1000, 700])
  assert.deepEqual(
    [row.cells.gross.original, row.cells.gross.edited, row.cells.gross.editedBy], [1000, true, 'Boss'])
})

test('overridden expenses give a profit even with open loads', () => {
  const row = buildRow({ dispatcher, loadRows: [load()], overrides: new Map([override('expenses', 250)]) })
  assert.equal(row.cells.profit.value, 750)
  assert.equal(row.cells.profit.original, null)
})

test('total: sums, RPM from totals, and no profit while a busy row has none', () => {
  const make = (loadRows) => buildSheet({
    dispatchers: [{ id: 'u1', name: 'Alex' }, { id: 'u2', name: 'Adam' }, { id: 'u3', name: 'Idle' }],
    loadRows, overrides: [], viewer: { userId: 'u1', isAdmin: false },
  })
  const done = make([load({ fuelUsd: 100 }), load({ dispatcherId: 'u2', id: '2000', gross: 2000, miles: 500, fuelUsd: 500 })])
  assert.deepEqual(done.total, { loads: 2, gross: 3000, miles: 900, rpm: 3.33, expenses: 600, profit: 2400 })
  assert.deepEqual(done.rows.map((r) => r.name), ['Adam', 'Alex', 'Idle'])
  assert.deepEqual(done.rows.map((r) => r.canEdit), [false, true, false])

  const open = make([load({ fuelUsd: 100 }), load({ dispatcherId: 'u2', id: '2000' })])
  assert.equal(open.total.profit, null)
  assert.equal(open.total.expenses, 100)
  assert.equal(open.openLoads, 1)

  const none = make([])
  assert.deepEqual(none.total, { loads: 0, gross: 0, miles: 0, rpm: null, expenses: null, profit: null })
})

test('one row only ever holds its own loads', () => {
  const sheet = buildSheet({
    dispatchers: [{ id: 'u1', name: 'Alex' }, { id: 'u2', name: 'Adam' }],
    loadRows: [load()], overrides: [], viewer: { userId: 'u2', isAdmin: false },
  })
  assert.deepEqual(sheet.rows.map((r) => [r.name, r.cells.loads.value]), [['Adam', 0], ['Alex', 1]])
})

test('own line or admin, nothing else', () => {
  assert.equal(canEdit({ userId: 'a', isAdmin: false }, 'a'), true)
  assert.equal(canEdit({ userId: 'a', isAdmin: false }, 'b'), false)
  assert.equal(canEdit({ userId: 'a', isAdmin: true }, 'b'), true)
})

test('an address used as a name is cut at the @', () => {
  assert.equal(publicName('jane.doe@example.test'), 'jane.doe')
  assert.equal(publicName(null), null)
})

test('weeks run Monday to Sunday', () => {
  assert.equal(mondayOf('2026-12-24'), '2026-12-21')
  assert.equal(mondayOf('2026-12-27'), '2026-12-21')
  assert.equal(mondayOf('2026-12-21'), '2026-12-21')
  assert.equal(addDays('2026-12-28', 6), '2027-01-03')
})
