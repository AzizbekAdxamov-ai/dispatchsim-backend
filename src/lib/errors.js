// Central catalog of application error codes. Every AppError thrown anywhere
// in the app must reference one of these keys, so error responses stay
// consistent in shape and in the exact message text sent to clients.

export const ERROR_CODES = {
  VALIDATION_ERROR:    { status: 400, message: 'Request body is invalid' },
  INVALID_CREDENTIALS: { status: 401, message: 'Email or password is incorrect' },
  UNAUTHORIZED:        { status: 401, message: 'Authentication required' },
  TOKEN_EXPIRED:       { status: 401, message: 'Session has expired' },
  EMAIL_TAKEN:         { status: 409, message: 'This email is already registered' },
  USER_NOT_FOUND:      { status: 404, message: 'User not found' },
  RATE_LIMITED:        { status: 429, message: 'Too many attempts, try again later' },
  ROUTE_NOT_FOUND:     { status: 404, message: 'Route not found' },
  // express.json() failures: the client's fault, not ours (Express 5 raises
  // them with these codes in err.type).
  INVALID_JSON:        { status: 400, message: 'Request body is not valid JSON' },
  PAYLOAD_TOO_LARGE:   { status: 413, message: 'Request body is too large' },
  INTERNAL_ERROR:      { status: 500, message: 'Something went wrong' },
  // Authenticated, but not an administrator — trying to reach /admin/*.
  FORBIDDEN:           { status: 403, message: 'You do not have access to this area' },
  // Academy: a cohort or student outside the caller's scope is reported as missing.
  COHORT_NOT_FOUND:    { status: 404, message: 'Cohort not found' },
  STUDENT_NOT_FOUND:   { status: 404, message: 'Student not found' },
  ACADEMY_EMAIL_NOT_FOUND: { status: 404, message: 'No account with that email' },
  // Would drop the last remaining admin, leaving the system with nobody
  // able to grant admin access to anyone (including themselves).
  LAST_ADMIN:          { status: 409, message: 'At least one administrator must remain' },
  // An admin tried to change their own `isAdmin` flag through the admin
  // endpoint — always rejected, so removing/granting admin access always
  // requires a second, independent administrator.
  SELF_ADMIN_CHANGE:   { status: 409, message: 'You cannot change your own administrator access' },
  // PATCH /auth/active-role targeted a role the caller does not currently
  // have granted (an admin never granted it, or just revoked it). Guarded
  // at two independent layers — see users.repository.js's setActiveRole
  // and the users_active_role_fk composite FK in migration 003.
  ROLE_NOT_GRANTED:    { status: 403, message: 'You do not have access to that workspace' },
  // The invite code on POST /auth/register was missing, malformed, expired,
  // fully used, or deactivated — these are deliberately not distinguished
  // from one another in the response (see Qaror B in the plan), so the
  // error itself never becomes a probe for which of those states a code is
  // in.
  INVITE_INVALID:      { status: 400, message: 'This invite code is invalid or has expired' },
  // REQUIRE_INVITE=on and the register request carried no invite code.
  INVITE_REQUIRED:     { status: 403, message: 'Registration requires an invite code. Ask your administrator for an invite link.' },
  // PATCH /admin/invites/:id targeted an id that doesn't exist.
  INVITE_NOT_FOUND:    { status: 404, message: 'Invite code not found' },
  // Random code generation collided with an existing code on every attempt
  // (astronomically unlikely at ~39 bits of entropy — see lib/inviteCode.js
  // — but handled rather than surfaced as a raw 500).
  INVITE_CODE_TAKEN:   { status: 409, message: 'Could not generate a unique invite code, try again' },
  // GET /loads/:id, /drivers/:id, /fleet/trucks/:id targeted an id that
  // doesn't exist. Read-only lookups added alongside migrations 005-009.
  LOAD_NOT_FOUND:    { status: 404, message: 'Load not found' },
  DRIVER_NOT_FOUND:  { status: 404, message: 'Driver not found' },
  TRUCK_NOT_FOUND:   { status: 404, message: 'Truck not found' },
  POSTING_NOT_FOUND: { status: 404, message: 'Posting not found' },

  CONVERSATION_NOT_FOUND: { status: 404, message: 'Conversation not found' },
  BROKER_UNAVAILABLE:     { status: 409, message: 'This posting has no broker on file' },
  BROKER_BLOCKED:         { status: 409, message: 'This broker has blocked this carrier' },
  CHAT_DAILY_LIMIT:       { status: 429, message: 'Daily message limit reached, try again tomorrow' },
  CHAT_PROVIDER_BUSY:     { status: 503, message: 'The chat provider is busy right now. Try again later.' },
  CHAT_UNAVAILABLE:       { status: 503, message: 'The broker cannot be reached right now' },
  // The optional spoken line. Reads are text first: a failed voice never
  // stops the conversation, it only greys one button.
  BROKER_VOICE_UNAVAILABLE: { status: 503, message: 'The voice is not available right now' },
  VOICE_LINE_TOO_LONG:    { status: 400, message: 'That line is too long to speak' },
  // The same outage, said about the right person. Reusing the broker's
  // wording in the driver chat would put a message on screen about someone
  // the dispatcher is not talking to.
  DRIVER_UNREACHABLE:     { status: 503, message: 'Cannot reach the driver right now' },
  RATE_OUT_OF_BAND:       { status: 400, message: 'That rate is outside the allowed range for this distance' },
  LOAD_HAS_NO_BROKER_THREAD: { status: 404, message: 'No broker conversation for this load' },
  // Cancel booking from the load page: delivered or already-cancelled loads cannot be cancelled,
  // and a cancel the broker did not take (policy said anything but block) is reported, not hidden.
  LOAD_NOT_CANCELLABLE: { status: 409, message: 'This load can no longer be cancelled' },
  BOOKING_NOT_CANCELLED: { status: 409, message: 'The broker did not take the cancellation. Message them from the chat.' },
  POSTING_TAKEN:     { status: 409, message: 'This posting has already been booked' },
  POSTING_EXPIRED:   { status: 410, message: 'This posting has expired' },
  DRIVER_HAS_ACTIVE_LOAD: { status: 409, message: 'Driver already has an active load' },
  LOAD_ID_UNAVAILABLE:    { status: 409, message: 'Load ID unavailable, try again' },
  DRIVER_NOT_AVAILABLE:   { status: 409, message: 'No available driver for this load' },
  APPLICANT_NOT_FOUND:    { status: 404, message: 'Applicant not found' },
  APPLICANT_EXPIRED:      { status: 410, message: 'This applicant is no longer available' },
  APPLICANT_ALREADY_HIRED:{ status: 409, message: 'This applicant has already been hired' },
  DRIVER_EMAIL_TAKEN:     { status: 409, message: 'A driver with this email already exists' },
  UNKNOWN_CITY:           { status: 400, message: 'City not found in the system' },
  LANE_SEARCH_EMPTY:      { status: 400, message: 'Enter an origin or a destination to search' },
  LISTING_NOT_FOUND:      { status: 404, message: 'Truck listing not found' },
  LISTING_ALREADY_BOUGHT: { status: 409, message: 'This listing has already been purchased' },
  LISTING_EXPIRED:        { status: 410, message: 'This listing has expired' },
  TRUCK_HAS_DRIVER:       { status: 409, message: 'This truck already has a driver assigned' },
  // Returned by truckListings.repository.js's assignDriver since the day it
  // was written -- and missing from this catalog until 2026-09-30, so the
  // AppError constructor threw "Unknown AppError code" and the person
  // assigning a truck got a 500 instead of this sentence. The frontend
  // (AssignDriverPanel.jsx) had a message ready for it the whole time.
  // test/errorCodes.test.js now reads every code the source throws.
  TRUCK_NOT_IDLE:         { status: 409, message: 'This truck is not idle — it is working or in the shop' },
  DRIVER_HAS_TRUCK:       { status: 409, message: 'This driver already has a truck assigned' },
  DRIVER_HAS_NO_TRUCK:    { status: 409, message: 'This driver has no truck to unassign' },
  TRUCK_HAS_ACTIVE_LOAD:  { status: 409, message: 'This truck is on a load — it can be unassigned once the load is delivered' },
  NOT_AGREED_YET:         { status: 409, message: 'No agreement on file — agree on a rate first' },
  ALREADY_BOOKED:         { status: 409, message: 'This rate confirmation has already been accepted' },
  // The MC the dispatcher gave the broker is missing or is not ours: no agreement
  // and no signed paper (the broker's own sentence rides in details.message).
  CARRIER_NOT_VERIFIED:   { status: 409, message: 'The broker will not send a rate confirmation until your MC checks out' },
  RATE_CON_NOT_ARRIVED:   { status: 409, message: 'The broker has not sent the rate confirmation yet' },
  BROKER_NOT_FOUND:       { status: 404, message: 'No carrier record found for that MC number' },
  TICK_NOT_CONFIGURED:    { status: 503, message: 'OPS_TICK_SECRET is not set on this deployment' },
  LOAD_NOT_CANCELLABLE:   { status: 409, message: 'This load has already been delivered' },
  INSUFFICIENT_FUNDS:     { status: 409, message: 'Not enough cash, even on the credit line' },
  LOAD_NOT_DISPATCHABLE:  { status: 409, message: 'This load is not waiting to be dispatched' },
  DRIVER_UNAVAILABLE:     { status: 409, message: 'That driver is not available' },
  DRIVER_HAS_NO_TRUCK:    { status: 409, message: 'That driver has no truck assigned' },
  // Not a validation failure and not a bug. The driver is owed money and
  // has stopped accepting work. The dispatch button is deliberately NOT
  // disabled -- this project's rule is consequence over blocking, and a
  // greyed-out button would teach the student that the simulator will stop
  // them from making the mistake. The real message is the driver's own,
  // delivered in chat; this is what the API says while that happens.
  DRIVER_REFUSED_WORK:    { status: 409, message: 'The driver is not accepting work right now' },
  // The driver left. Irreversible, the way a resignation is.
  DRIVER_QUIT:            { status: 409, message: 'That driver no longer works here' },
  // The lender has stopped advancing. Not a validation failure and not
  // the program protecting the student from a choice -- a fact about the
  // facility they agreed to. Details ship in production (see
  // CODES_WITH_PUBLIC_DETAILS) because "declined" without the numbers is
  // a decision with its reason removed.
  CREDIT_LINE_EXHAUSTED:  { status: 409, message: 'The credit line is used up' },
  // Liabilities exceed assets. The balance-sheet test, not a threshold.
  COMPANY_INSOLVENT:      { status: 409, message: 'The company is insolvent' },
  EVENT_NOT_FOUND:        { status: 404, message: 'That road event is no longer open' },
  EVENT_OPTION_INVALID:   { status: 400, message: 'That is not one of the options for this event' },
  // Compliance > Unassigned HOS: the record was already assigned or
  // annotated, so a second review would rewrite a decision already made.
  // 409, not 404: the record exists and the conflict is with that review.
  EVENT_ALREADY_REVIEWED: { status: 409, message: 'This record has already been reviewed' },
  // POST /fleet/maintenance/:id/complete targeted an id that doesn't exist.
  SERVICE_NOT_FOUND:      { status: 404, message: 'Service record not found' },
  // ...or one that is already 'done'. 409, not 404: the record exists and
  // the conflict is with a decision already made -- and billed.
  SERVICE_ALREADY_DONE:   { status: 409, message: 'This service is already completed' },
  // GET /loads/:id/bol.pdf before dispatch: no driver, no truck, no
  // paperwork. The document certifies an event that has not happened.
  LOAD_NOT_DISPATCHED:    { status: 409, message: 'This load has not been dispatched yet' },
  // GET /loads/:id/pod.pdf before delivery: there is nothing to prove yet.
  LOAD_NOT_DELIVERED:     { status: 409, message: 'This load has not been delivered yet' },
  // GET /tracking/route: OSRM (router.project-osrm.org) timed out, refused
  // the connection, or answered with code !== 'Ok'. A shared public demo
  // server, not this app's own outage -- src/modules/routing/osrm.js never
  // swallows this into a null/empty route, it always throws.
  ROUTE_UNAVAILABLE:       { status: 503, message: 'Could not fetch a route right now' },
  // The Telegram bridge switch is off on this deployment (no bot token in
  // .env). A settings panel asking for a link code is told the fact rather
  // than getting a code that could never work.
  TELEGRAM_DISABLED:   { status: 409, message: 'The Telegram bridge is not configured on this deployment' },
  // 048 seeds the carrier row; its absence means an un-migrated database,
  // not a company that chose to have no name.
  CARRIER_NOT_SET:     { status: 500, message: 'The carrier row is missing — run the migrations' },
  // POST /auth/password: 400 (not 401) because the web client signs the user out on any authenticated 401.
  CURRENT_PASSWORD_WRONG: { status: 400, message: 'Current password is incorrect' },
  PASSWORD_UNCHANGED:     { status: 400, message: 'New password must be different from the current one' },
  CANNOT_RESET_OWN_PASSWORD: { status: 409, message: 'Use Settings to change your own password' },
  // Invoice send / reminder (finance).
  INVOICE_NOT_DELIVERED:  { status: 409, message: 'This load has not been delivered yet' },
  INVOICE_NOT_SENT:       { status: 409, message: 'Send the invoice first' },
  INVOICE_NOT_OVERDUE:    { status: 409, message: 'This invoice is not past due' },
  INVOICE_REMINDED_RECENTLY: { status: 409, message: 'A reminder already went out today' },
  TELEGRAM_NOT_LINKED: { status: 404, message: 'No Telegram chat is linked to this account' },
}

export class AppError extends Error {
  constructor(code, details) {
    const entry = ERROR_CODES[code]
    if (!entry) {
      throw new Error(`Unknown AppError code: ${code}`)
    }
    super(entry.message)
    this.name = 'AppError'
    this.code = code
    this.status = entry.status
    this.details = details
  }
}
