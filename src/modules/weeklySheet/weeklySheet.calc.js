// The weekly sheet's arithmetic. Pure: no database, no clock. One rule runs
// through all of it -- a number nobody recorded is null ("—" on screen), never
// zero and never an estimate.

import { money } from '../../lib/money.js'

export const EDITABLE_FIELDS = Object.freeze(['loads', 'gross', 'miles', 'expenses'])
export const COST_KEYS = Object.freeze(['fuel', 'driverPay', 'roadEvents'])

export const COSTS = Object.freeze({
  included: COST_KEYS,
  // Finance does not tie any of these to a load, so they cannot be shared out.
  notIncluded: Object.freeze([
    'truckLease', 'maintenance', 'truckRefuel', 'insurance', 'interest', 'driverOnboarding', 'truckPurchase',
  ]),
})

// Sum of the values that exist; null when none does.
export function sumKnown(values) {
  const known = values.filter((v) => v != null)
  return known.length ? money(known.reduce((sum, v) => sum + v, 0)) : null
}

export function rpm(gross, miles) {
  return miles > 0 ? money(gross / miles) : null
}

// Names only, ever. Some accounts were registered with the address as the
// name; only the part before '@' is shown then.
export function publicName(name) {
  if (name == null) return null
  return String(name).split('@')[0].trim() || '—'
}

export function loadFigures(row) {
  const costs = {
    fuel: row.fuelUsd ?? null,
    driverPay: row.driverPayUsd ?? null,
    roadEvents: row.roadEventsUsd ?? null,
  }
  const gross = money(Number(row.gross))
  const expenses = sumKnown(COST_KEYS.map((key) => costs[key]))
  return {
    id: row.id,
    originCity: row.originCity,
    originState: row.originState,
    destinationCity: row.destinationCity,
    destinationState: row.destinationState,
    gross,
    miles: row.miles,
    rpm: rpm(gross, row.miles),
    expenses,
    // A load still on the road has costs yet to come.
    profit: row.delivered && expenses != null ? money(gross - expenses) : null,
    delivered: Boolean(row.delivered),
    costs,
  }
}

// `expensesOverridden`: a hand-entered total answers for the whole row, so
// loads with unknown profit no longer block it.
function rowProfit({ gross, expenses, openLoads, expensesOverridden }) {
  if (expenses == null) return null
  if (!expensesOverridden && openLoads > 0) return null
  return money(gross - expenses)
}

function editableCell(original, override) {
  return {
    value: override ? override.value : original,
    original,
    edited: Boolean(override),
    editedBy: override ? publicName(override.updatedByName) : null,
    editedAt: override ? override.updatedAt : null,
  }
}

function derivedCell(value, original) {
  return { value, original, edited: value !== original, editedBy: null, editedAt: null }
}

function groupByDriver(rows) {
  const groups = new Map()
  for (const row of rows) {
    const key = row.driverId ?? null
    if (!groups.has(key)) groups.set(key, { driverId: key, name: publicName(row.driverName), loads: [] })
    groups.get(key).loads.push(loadFigures(row))
  }
  // By name; loads with no driver go last.
  return [...groups.values()].sort((a, b) => {
    if (a.driverId === null) return 1
    if (b.driverId === null) return -1
    return a.name.localeCompare(b.name, 'en') || a.driverId.localeCompare(b.driverId)
  })
}

// One dispatcher's line. `loadRows` are that dispatcher's loads only;
// `overrides` maps field -> override.
export function buildRow({ dispatcher, loadRows, overrides = new Map() }) {
  const drivers = groupByDriver(loadRows)
  const loads = drivers.flatMap((d) => d.loads)
  const openLoads = loads.filter((l) => l.profit == null).length
  const original = {
    loads: loads.length,
    gross: money(loads.reduce((sum, l) => sum + l.gross, 0)),
    miles: loads.reduce((sum, l) => sum + l.miles, 0),
    expenses: sumKnown(loads.map((l) => l.expenses)),
  }

  const cells = {}
  for (const field of EDITABLE_FIELDS) cells[field] = editableCell(original[field], overrides.get(field))

  cells.rpm = derivedCell(
    rpm(cells.gross.value, cells.miles.value),
    rpm(original.gross, original.miles),
  )
  cells.profit = derivedCell(
    rowProfit({
      gross: cells.gross.value,
      expenses: cells.expenses.value,
      openLoads,
      expensesOverridden: cells.expenses.edited,
    }),
    rowProfit({ gross: original.gross, expenses: original.expenses, openLoads, expensesOverridden: false }),
  )

  const costs = {}
  for (const key of COST_KEYS) costs[key] = sumKnown(loads.map((l) => l.costs[key]))

  return { dispatcherId: dispatcher.id, name: publicName(dispatcher.name), openLoads, cells, costs, drivers }
}

export function buildTotal(rows) {
  const add = (field) => money(rows.reduce((sum, r) => sum + r.cells[field].value, 0))
  const gross = add('gross')
  const miles = add('miles')
  // One busy row with an unknown profit makes the company's profit unknown: a
  // partial sum would read as the whole. Idle rows do not count against it.
  const blocked = rows.some((r) => r.cells.profit.value == null && (r.cells.loads.value > 0 || r.cells.gross.value > 0))
  return {
    loads: add('loads'),
    gross,
    miles,
    rpm: rpm(gross, miles),
    expenses: sumKnown(rows.map((r) => r.cells.expenses.value)),
    profit: blocked ? null : sumKnown(rows.map((r) => r.cells.profit.value)),
  }
}

export function buildSheet({ dispatchers, loadRows, overrides, viewer }) {
  const rows = dispatchers
    .map((dispatcher) => {
      const row = buildRow({
        dispatcher,
        loadRows: loadRows.filter((l) => l.dispatcherId === dispatcher.id),
        overrides: new Map(overrides.filter((o) => o.dispatcherId === dispatcher.id).map((o) => [o.field, o])),
      })
      return { ...row, canEdit: canEdit(viewer, dispatcher.id) }
    })
    .sort((a, b) => a.name.localeCompare(b.name, 'en') || a.dispatcherId.localeCompare(b.dispatcherId))

  return {
    rows,
    total: buildTotal(rows),
    openLoads: rows.reduce((sum, r) => sum + r.openLoads, 0),
  }
}

// The whole right-to-edit rule: your own line, or any line for an admin.
export function canEdit(viewer, dispatcherId) {
  return viewer.isAdmin === true || viewer.userId === dispatcherId
}

// 'YYYY-MM-DD' helpers. UTC arithmetic only, so no time zone can move a date.
export function addDays(day, n) {
  const date = new Date(`${day}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + n)
  return date.toISOString().slice(0, 10)
}

export function mondayOf(day) {
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay()
  return addDays(day, -((weekday + 6) % 7))
}
