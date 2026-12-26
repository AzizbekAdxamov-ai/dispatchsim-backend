// Every statement the weekly sheet runs. Exported as strings so
// scripts/sql-check.js PREPAREs them against the real schema.
//
// Ownership is ONE join: load_postings.booked_by_user_id, found through
// booked_load_id = loads.id. A load with no posting belongs to nobody and is
// not on the sheet; a cancelled load is not on it either.

// Weeks are ordinary calendar weeks, Monday 00:00 to Sunday 24:00 in this
// zone (the owner's decision), whatever the database session's zone is.
export const WEEK_TIME_ZONE = 'Asia/Tashkent'

// The Monday of the week a moment falls in. AT TIME ZONE turns the moment into
// that zone's wall clock before date_trunc sees it.
const weekOf = (moment) => `date_trunc('week', ${moment} AT TIME ZONE '${WEEK_TIME_ZONE}')::date`

// A load belongs to the week it was BOOKED.
const BOOKED_WEEK = weekOf('p.booked_at')

const OWNED_LOADS = `
  FROM load_postings p
  JOIN loads l ON l.id = p.booked_load_id
 WHERE p.booked_by_user_id IS NOT NULL
   AND l.status <> 'cancelled'`

// $1 = the moment to call "now", or NULL for the database's clock.
export const CURRENT_WEEK_SQL = `
  SELECT to_char(${weekOf('coalesce($1::timestamptz, now())')}, 'YYYY-MM-DD') AS start`

// One row per owned load of the week ($1 = Monday), with the costs finance
// ties to that load. A cost with no record stays NULL, never 0. Ledger
// amounts are negative for money out, so cost = -sum. Driver pay is read from
// the settlement (earned, paid or not); the ledger's own 'settlement' rows
// are the same money and are not added again.
export const WEEK_LOADS_SQL = `
  SELECT p.booked_by_user_id AS "dispatcherId",
         l.id,
         l.origin_city AS "originCity", l.origin_state AS "originState",
         l.destination_city AS "destinationCity", l.destination_state AS "destinationState",
         (l.rate_usd + coalesce((SELECT sum((a->>'amountUsd')::numeric)
                                   FROM jsonb_array_elements(l.accessorials) a), 0))::float8 AS gross,
         l.distance_mi AS miles,
         l.delivered_at IS NOT NULL AS delivered,
         l.driver_id AS "driverId",
         d.name AS "driverName",
         (SELECT -sum(c.amount_usd)
            FROM cash_ledger c
           WHERE c.kind = 'fuel'
             AND ((c.ref_type = 'load' AND c.ref_id = l.id)
               OR (c.ref_type = 'stop_visit' AND c.ref_id IN
                    (SELECT sv.id::text FROM stop_visits sv WHERE sv.load_id = l.id))))::int AS "fuelUsd",
         (SELECT s.net_usd FROM driver_settlements s WHERE s.load_id = l.id) AS "driverPayUsd",
         (SELECT -sum(c.amount_usd)
            FROM cash_ledger c
           WHERE c.kind = 'road_event' AND c.ref_type = 'load_event'
             AND c.ref_id IN (SELECT e.id::text FROM load_events e WHERE e.load_id = l.id))::int AS "roadEventsUsd"
    FROM load_postings p
    JOIN loads l ON l.id = p.booked_load_id
    LEFT JOIN drivers d ON d.id = l.driver_id
   WHERE p.booked_by_user_id IS NOT NULL
     AND l.status <> 'cancelled'
     AND ${BOOKED_WEEK} = $1::date
   ORDER BY p.booked_at, l.id`

// Weeks worth choosing: ones with booked loads or with a correction on file.
export const WEEKS_SQL = `
  SELECT to_char(w.week, 'YYYY-MM-DD') AS start, sum(w.loads)::int AS loads
    FROM (
      SELECT ${BOOKED_WEEK} AS week, 1 AS loads ${OWNED_LOADS}
      UNION ALL
      SELECT week_start, 0 FROM weekly_sheet_overrides
    ) w
   WHERE w.week IS NOT NULL
   GROUP BY w.week
   ORDER BY w.week DESC`

// Name only -- the email column is never selected anywhere in this module.
// $1 = ids that own loads or corrections this week, on top of every dispatcher.
export const DISPATCHERS_SQL = `
  SELECT u.id, u.name
    FROM users u
   WHERE u.id = ANY($1::uuid[])
      OR EXISTS (SELECT 1 FROM user_roles r WHERE r.user_id = u.id AND r.role = 'dispatcher')`

export const OVERRIDES_SQL = `
  SELECT o.dispatcher_id AS "dispatcherId", o.field, o.value,
         o.updated_at AS "updatedAt", u.name AS "updatedByName"
    FROM weekly_sheet_overrides o
    LEFT JOIN users u ON u.id = o.updated_by
   WHERE o.week_start = $1::date`

// Held until the transaction ends: two people editing one cell take turns, so
// each history row's old value is what was really there.
export const LOCK_CELL_SQL = `
  SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))`

export const UPSERT_OVERRIDE_SQL = `
  INSERT INTO weekly_sheet_overrides (week_start, dispatcher_id, field, value, updated_by, updated_at)
  VALUES ($1::date, $2::uuid, $3::text, $4::int, $5::uuid, clock_timestamp())
  ON CONFLICT (week_start, dispatcher_id, field)
  DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`

export const DELETE_OVERRIDE_SQL = `
  DELETE FROM weekly_sheet_overrides
   WHERE week_start = $1::date AND dispatcher_id = $2::uuid AND field = $3::text`

// clock_timestamp(), not now(): now() is when the transaction began, which for
// an edit that waited on the lock is before the change it waited for.
export const INSERT_EDIT_SQL = `
  INSERT INTO weekly_sheet_edits (week_start, dispatcher_id, field, action, old_value, new_value, changed_by, changed_at)
  VALUES ($1::date, $2::uuid, $3::text, $4::text, $5::numeric, $6::numeric, $7::uuid, clock_timestamp())`

// Newest first by id: the order the changes were written. $2 NULL = all of it.
export const HISTORY_SQL = `
  SELECT e.id::int AS id, e.dispatcher_id AS "dispatcherId", d.name AS "dispatcherName",
         e.field, e.action, e.old_value::float8 AS "oldValue", e.new_value::float8 AS "newValue",
         c.name AS "changedBy", e.changed_at AS "changedAt"
    FROM weekly_sheet_edits e
    LEFT JOIN users d ON d.id = e.dispatcher_id
    LEFT JOIN users c ON c.id = e.changed_by
   WHERE e.week_start = $1::date
   ORDER BY e.id DESC
   LIMIT $2::int`
