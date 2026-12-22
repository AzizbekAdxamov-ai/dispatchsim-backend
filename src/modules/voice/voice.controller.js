// HTTP layer for /voice. No provider call and no policy here: the call lives
// in voice.service.js.
import { speakSchema } from './voice.schemas.js'
import * as service from './voice.service.js'

export async function speak(req, res) {
  const input = speakSchema.parse(req.body)
  const result = await service.speak(input)
  res.status(200).json(result)
}
