// Route wiring for /auth/*. Mounted at /auth in app.js.

import { Router } from 'express'
import { authLimiter, registerLimiter } from '../../middleware/rateLimit.js'
import { requireAuth } from '../../middleware/requireAuth.js'
import * as authController from './auth.controller.js'

const router = Router()

// Public and database-free: the sign-up page needs to know whether an invite
// is mandatory before anyone has an account.
router.get('/registration', authController.registration)
router.post('/register', registerLimiter, authController.register)
router.post('/login', authLimiter, authController.login)
// No rate limiter here: this is an authenticated read, not a credential
// guess-able endpoint, so it doesn't need brute-force throttling.
router.get('/me', requireAuth, authController.me)
// No rate limiter here either: this only switches between roles the caller
// already has (enforced by usersRepo.setActiveRole's WHERE EXISTS plus the
// deferred users_active_role_fk), so there is no credential/secret here for
// a limiter to protect.
router.patch('/active-role', requireAuth, authController.setActiveRole)
// Rate-limited like login: it checks a password, so it can be used to guess one.
router.post('/password', authLimiter, requireAuth, authController.changePassword)

export default router
