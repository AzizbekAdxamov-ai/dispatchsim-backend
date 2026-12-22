// BROKER_VOICE_ENABLED=false means voice and phone calls do not exist: the
// request gets the same 404 as any unknown path.
import config from '../config.js'
import { AppError } from '../lib/errors.js'

export function requireVoiceEnabled(req, res, next) {
  if (!config.brokerVoiceEnabled) return next(new AppError('ROUTE_NOT_FOUND'))
  next()
}
