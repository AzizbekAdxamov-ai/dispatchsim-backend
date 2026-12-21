// Route wiring for /voice. Mounted at /voice in app.js.
//
// BROKER_VOICE_ENABLED=false means the whole area does not exist: requests
// get the same 404 as any unknown path, so a build without the flag cannot
// spend money on speech and nothing in the UI changes.
import { Router } from 'express'
import config from '../../config.js'
import { AppError } from '../../lib/errors.js'
import { requireAuth } from '../../middleware/requireAuth.js'
import { voiceLimiter } from '../../middleware/rateLimit.js'
import * as controller from './voice.controller.js'

const router = Router()

router.use((req, res, next) => {
  if (!config.brokerVoiceEnabled) return next(new AppError('ROUTE_NOT_FOUND'))
  next()
})

router.use(requireAuth)

// The chat asks once whether speech is on, then shows or hides the button.
router.get('/status', (req, res) => res.status(200).json({ enabled: true }))

// Ten lines per user per minute: a stuck client loop cannot run up a bill.
router.post('/speak', voiceLimiter, controller.speak)

export default router
