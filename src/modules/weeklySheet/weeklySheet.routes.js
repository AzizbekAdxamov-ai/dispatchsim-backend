// Route wiring for /weekly-sheet. Mounted at /weekly-sheet in app.js.

import { Router } from 'express'
import { requireAuth } from '../../middleware/requireAuth.js'
import * as usersRepo from '../auth/users.repository.js'
import * as userRolesRepo from '../auth/userRoles.repository.js'
import { AppError } from '../../lib/errors.js'
import * as controller from './weeklySheet.controller.js'

// The dispatcher role OR an administrator, both read fresh from the database.
// requireRole alone would turn away an admin with no dispatcher role, and the
// admin is the one who may correct any line.
export async function requireSheetAccess(req, res, next) {
  const user = await usersRepo.findAdminFlagById(req.auth.userId)
  const isAdmin = user?.isAdmin === true
  if (!isAdmin) {
    const granted = await userRolesRepo.listByUserId(req.auth.userId)
    if (!granted.some((row) => row.role === 'dispatcher')) return next(new AppError('FORBIDDEN'))
  }
  req.viewer = { userId: req.auth.userId, isAdmin }
  return next()
}

const router = Router()

router.use(requireAuth, requireSheetAccess)

router.get('/', controller.getSheet)
router.get('/export', controller.exportSheet)
router.get('/:week/history', controller.getHistory)
router.put('/:week/rows/:dispatcherId/:field', controller.setCell)
router.delete('/:week/rows/:dispatcherId/:field', controller.restoreCell)

export default router
