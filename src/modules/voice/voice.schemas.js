// Zod validation for /voice. `.strict()` like the rest of the app: an
// unknown key is a validation error, never silently dropped.
import { z } from 'zod'

export const speakSchema = z
  .object({
    // A chat message may be 4000 characters; a spoken one is capped far
    // below that, because every character is paid for.
    text: z.string().trim().min(1).max(400),
    characterKey: z
      .enum(['hard_bargainer', 'rookie', 'veteran', 'rushed', 'paperwork_strict', 'shady'])
      .optional(),
    mood: z.string().trim().max(80).optional(),
  })
  .strict()
