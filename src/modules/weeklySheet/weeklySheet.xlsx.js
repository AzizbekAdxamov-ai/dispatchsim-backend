// The weekly sheet as an .xlsx workbook. It is handed the service result the
// screen is drawn from and never computes a number of its own.

import ExcelJS from 'exceljs'

const DASH = '—'
const MONEY = '$#,##0;-$#,##0'
const MONEY_CENTS = '$#,##0.00;-$#,##0.00'
const COUNT = '#,##0'
const RPM = '$0.00'
// A file has no theme, so the edited-cell fill is a fixed ARGB value here.
const EDITED_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF2CC' } }

export const COST_LABELS = Object.freeze({
  fuel: 'Fuel',
  driverPay: 'Driver pay',
  roadEvents: 'Road events',
  truckLease: 'Truck lease',
  maintenance: 'Maintenance',
  truckRefuel: 'Truck refuel',
  insurance: 'Insurance',
  interest: 'Interest',
  driverOnboarding: 'Driver onboarding',
  truckPurchase: 'Truck purchase',
})

const FIELD_LABELS = { loads: 'Loads', gross: 'Gross', miles: 'Miles', expenses: 'Expenses' }
const ACTION_LABELS = { edit: 'Edit', restore: 'Restore' }

export const SHEET_COLUMNS = Object.freeze([
  { key: 'loads', header: 'Loads', format: COUNT },
  { key: 'gross', header: 'Gross', format: MONEY },
  { key: 'miles', header: 'Miles', format: COUNT },
  { key: 'rpm', header: 'RPM', format: RPM },
  { key: 'expenses', header: 'Expenses', format: MONEY },
  { key: 'profit', header: 'Profit', format: MONEY },
])

// A real number with a format, or "—" where the sheet has none. Money is
// whole dollars unless an accessorial brought cents with it.
function put(cell, value, format) {
  if (value == null) {
    cell.value = DASH
    cell.alignment = { horizontal: 'right' }
    return
  }
  cell.value = value
  cell.numFmt = format === MONEY && !Number.isInteger(value) ? MONEY_CENTS : format
}

function markEdited(target, cell) {
  target.fill = EDITED_FILL
  const was = cell.original ?? DASH
  target.note = cell.editedBy
    ? `Edited by ${cell.editedBy}. Original: ${was}`
    : `Calculated from edited values. Original: ${was}`
}

function headerRow(sheet, rowNumber, headers) {
  const row = sheet.getRow(rowNumber)
  headers.forEach((header, i) => { row.getCell(i + 1).value = header })
  row.font = { bold: true }
}

function addSummary(workbook, sheet) {
  const page = workbook.addWorksheet('Weekly sheet')
  const range = sheet.week ? ` ${sheet.week.start} to ${sheet.week.end}` : ''
  page.getCell('A1').value = `Weekly sheet${range}`
  page.getCell('A1').font = { bold: true, size: 14 }
  const names = (keys) => keys.map((key) => COST_LABELS[key]).join(', ')
  page.getCell('A2').value = `Costs included: ${names(sheet.costs.included)}. `
    + `Not included: ${names(sheet.costs.notIncluded)}.`

  const costKeys = sheet.costs.included
  headerRow(page, 4, ['Dispatcher', ...SHEET_COLUMNS.map((c) => c.header), ...costKeys.map((k) => COST_LABELS[k])])
  const costStart = SHEET_COLUMNS.length + 2

  let line = 5
  for (const row of sheet.rows) {
    const target = page.getRow(line)
    target.getCell(1).value = row.name
    SHEET_COLUMNS.forEach((column, i) => {
      const cell = row.cells[column.key]
      put(target.getCell(i + 2), cell.value, column.format)
      if (cell.edited) markEdited(target.getCell(i + 2), cell)
    })
    costKeys.forEach((key, i) => put(target.getCell(costStart + i), row.costs[key], MONEY))
    line += 1
  }

  const total = page.getRow(line)
  total.getCell(1).value = 'Total'
  SHEET_COLUMNS.forEach((column, i) => put(total.getCell(i + 2), sheet.total[column.key], column.format))
  costKeys.forEach((key, i) => {
    const known = sheet.rows.map((r) => r.costs[key]).filter((v) => v != null)
    put(total.getCell(costStart + i), known.length ? known.reduce((sum, v) => sum + v, 0) : null, MONEY)
  })
  total.font = { bold: true }

  page.getColumn(1).width = 28
  for (let i = 2; i < costStart + costKeys.length; i += 1) page.getColumn(i).width = 14
}

function addLoads(workbook, sheet) {
  const page = workbook.addWorksheet('Loads')
  headerRow(page, 1, ['Dispatcher', 'Driver', 'Load ID', 'From', 'To', 'Gross', 'Miles', 'RPM', 'Expenses', 'Profit'])
  let line = 2
  for (const row of sheet.rows) {
    for (const driver of row.drivers) {
      for (const load of driver.loads) {
        const target = page.getRow(line)
        const text = [
          row.name,
          driver.name ?? DASH,
          String(load.id),
          `${load.originCity}, ${load.originState}`,
          `${load.destinationCity}, ${load.destinationState}`,
        ]
        text.forEach((value, i) => { target.getCell(i + 1).value = value })
        put(target.getCell(6), load.gross, MONEY)
        put(target.getCell(7), load.miles, COUNT)
        put(target.getCell(8), load.rpm, RPM)
        put(target.getCell(9), load.expenses, MONEY)
        put(target.getCell(10), load.profit, MONEY)
        line += 1
      }
    }
  }
  ;[24, 24, 10, 22, 22, 12, 10, 8, 12, 12].forEach((width, i) => { page.getColumn(i + 1).width = width })
}

function addEdits(workbook, entries) {
  const page = workbook.addWorksheet('Edits')
  headerRow(page, 1, ['When (UTC)', 'Dispatcher', 'Field', 'Action', 'Old value', 'New value', 'Changed by'])
  entries.forEach((entry, index) => {
    const target = page.getRow(index + 2)
    target.getCell(1).value = new Date(entry.changedAt)
    target.getCell(1).numFmt = 'yyyy-mm-dd hh:mm'
    target.getCell(2).value = entry.dispatcherName ?? DASH
    target.getCell(3).value = FIELD_LABELS[entry.field]
    target.getCell(4).value = ACTION_LABELS[entry.action]
    const format = entry.field === 'loads' || entry.field === 'miles' ? COUNT : MONEY
    put(target.getCell(5), entry.oldValue, format)
    put(target.getCell(6), entry.newValue, format)
    target.getCell(7).value = entry.changedBy ?? DASH
  })
  ;[18, 24, 12, 10, 12, 12, 24].forEach((width, i) => { page.getColumn(i + 1).width = width })
}

export function buildWorkbook(sheet, entries) {
  const workbook = new ExcelJS.Workbook()
  // File properties are visible to whoever opens it: neutral, no address.
  workbook.creator = 'Dispatch'
  workbook.lastModifiedBy = 'Dispatch'
  workbook.title = 'Weekly sheet'
  addSummary(workbook, sheet)
  addLoads(workbook, sheet)
  addEdits(workbook, entries)
  return workbook
}
