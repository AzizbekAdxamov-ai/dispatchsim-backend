// HTTP layer for /weekly-sheet/*. No SQL, no business logic. Every route is
// behind requireAuth + requireSheetAccess (see weeklySheet.routes.js), which
// puts the caller in req.viewer.

import { cellParamsSchema, valueSchema, weekQuerySchema, weekSchema } from './weeklySheet.schemas.js'
import * as service from './weeklySheet.service.js'
import { buildWorkbook } from './weeklySheet.xlsx.js'

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

export async function getSheet(req, res) {
  const { week } = weekQuerySchema.parse(req.query)
  res.status(200).json(await service.getSheet({ viewer: req.viewer, week }))
}

export async function setCell(req, res) {
  const params = cellParamsSchema.parse(req.params)
  const { value } = valueSchema(params.field).parse(req.body)
  res.status(200).json(await service.setCell({ viewer: req.viewer, ...params, value }))
}

export async function restoreCell(req, res) {
  const params = cellParamsSchema.parse(req.params)
  res.status(200).json(await service.restoreCell({ viewer: req.viewer, ...params }))
}

export async function getHistory(req, res) {
  const week = weekSchema.parse(req.params.week)
  res.status(200).json(await service.getHistory({ week }))
}

// Built from the same service result the screen gets, so the numbers cannot
// disagree.
export async function exportSheet(req, res) {
  const { week } = weekQuerySchema.parse(req.query)
  const sheet = await service.getSheet({ viewer: req.viewer, week })
  const { entries } = sheet.week ? await service.getHistory({ week: sheet.week.start }, { limit: null }) : { entries: [] }
  const file = await buildWorkbook(sheet, entries).xlsx.writeBuffer()
  const name = sheet.week ? `weekly-sheet-${sheet.week.start}.xlsx` : 'weekly-sheet.xlsx'
  res.setHeader('Content-Type', XLSX_TYPE)
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`)
  res.status(200).send(Buffer.from(file))
}
