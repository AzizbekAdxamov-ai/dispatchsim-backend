// Zod validation schemas for /weekly-sheet/*.

import { z } from 'zod'
import { EDITABLE_FIELDS } from './weeklySheet.calc.js'

// A real calendar date: '2026-02-30' is refused, not rolled into March. Years
// before 2000 too: PostgreSQL has no year 0000 and would answer with a 500.
export const weekSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((day) => {
    const date = new Date(`${day}T00:00:00Z`)
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === day
  }, 'not a calendar date')
  .refine((day) => day >= '2000-01-01', 'week is too far in the past')

export const weekQuerySchema = z.object({ week: weekSchema.optional() }).strict()

export const cellParamsSchema = z
  .object({
    week: weekSchema,
    dispatcherId: z.string().uuid().toLowerCase(),
    field: z.enum(EDITABLE_FIELDS),
  })
  .strict()

const MAX_VALUE = { loads: 999, gross: 10_000_000, miles: 10_000_000, expenses: 10_000_000 }

export function valueSchema(field) {
  return z.object({ value: z.number().int().min(0).max(MAX_VALUE[field]) }).strict()
}
