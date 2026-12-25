// A small company for the weekly-sheet tests, written through one client that
// the caller rolls back. Two dispatchers ("Alex", "Adam"), an admin with no
// dispatcher role, an HR user, and loads booked in a week long before the
// database's real data, so the only loads on that week are these.

import { randomUUID } from 'node:crypto'

// A Wednesday noon in Tashkent, and the Monday of its week.
const BOOKED_AT = '2005-03-09T12:00:00+05:00'
export const FIXTURE_WEEK = '2005-03-07'

export async function weeklyFixture(client) {
  const q = async (text, params) => (await client.query(text, params)).rows
  const tag = randomUUID().slice(0, 8)

  const user = async (name, { role = null, admin = false } = {}) => {
    const [row] = await q(
      `INSERT INTO users (email, password_hash, name, active_role, is_admin)
       VALUES ($1, 'x', $2, NULL, $3) RETURNING id`,
      [`ws-${tag}-${randomUUID().slice(0, 8)}@example.test`, name, admin],
    )
    if (role) await q('INSERT INTO user_roles (user_id, role) VALUES ($1, $2)', [row.id, role])
    return row.id
  }

  const alex = await user('Alex Fixture', { role: 'dispatcher' })
  const adam = await user('Adam Fixture', { role: 'dispatcher' })
  const boss = await user('Boss Fixture', { admin: true })
  const hr = await user('Hr Fixture', { role: 'hr' })
  // Registered with an address as the name.
  const zed = await user(`zed.${tag}@example.test`, { role: 'dispatcher' })

  const driver = async (name) => {
    const [{ n }] = await q(
      `SELECT n FROM generate_series(9999, 9000, -1) n
        WHERE NOT EXISTS (SELECT 1 FROM drivers d WHERE d.id = 'd' || n) LIMIT 1`,
    )
    const id = `d${n}`
    await q(
      `INSERT INTO drivers (id, name, email, phone, cdl_number, license_expires_on, home_base_city,
                            home_base_state, duty_status, pay_model, pay_percent_bp)
       VALUES ($1, $2, $3, '555-0100', $4, '2030-01-01', 'Dallas', 'TX', 'off', 'percent', 2700)`,
      [id, name, `ws-${tag}-${id}@example.test`, `WS-${tag}-${id}`],
    )
    return id
  }
  const rosa = await driver('Rosa Fixture')
  const boris = await driver('Boris Fixture')

  const at = new Date(BOOKED_AT)

  const load = async ({ rate, miles, driverId = null, status = 'done', owner = null, extra = [], bookedAt = at }) => {
    const [{ n }] = await q(
      `SELECT n::text AS n FROM generate_series(999999, 990000, -1) n
        WHERE NOT EXISTS (SELECT 1 FROM loads l WHERE l.id = n::text) LIMIT 1`,
    )
    const later = new Date(bookedAt.getTime() + 60_000)
    const latest = new Date(bookedAt.getTime() + 120_000)
    await q(
      `INSERT INTO loads (id, origin_city, origin_state, destination_city, destination_state, broker,
                          rate_usd, distance_mi, weight_lbs, equipment_type, equipment_length_ft, status,
                          driver_id, booked_at, pickup_at, delivery_at, delivered_at, cancelled_at, accessorials)
       VALUES ($1, 'Dallas', 'TX', 'Atlanta', 'GA', 'Fixture Freight', $2, $3, 20000, 'dry-van', 53, $4,
               $5, $6, $7, $8, $9, $10, $11::jsonb)`,
      [n, rate, miles, status, driverId, bookedAt, later, latest,
        status === 'done' ? latest : null, status === 'cancelled' ? latest : null, JSON.stringify(extra)],
    )
    if (owner) {
      await q(
        `INSERT INTO load_postings (origin_lat, origin_lon, destination_lat, destination_lon, origin_city,
                                    origin_state, destination_city, destination_state, broker, commodity,
                                    rate_usd, distance_mi, weight_lbs, equipment_type, equipment_length_ft,
                                    posted_at, expires_at, pickup_at, delivery_at, status,
                                    booked_load_id, booked_by_user_id, booked_at)
         VALUES (32.7, -96.8, 33.7, -84.4, 'Dallas', 'TX', 'Atlanta', 'GA', 'Fixture Freight', 'Parts',
                 $1, $2, 20000, 'dry-van', 53, $3, $4, $4, $5, 'booked', $6, $7, $3)`,
        [rate, miles, bookedAt, later, latest, n, owner],
      )
    }
    return n
  }

  const ledger = (kind, amount, refType, refId) => q(
    `INSERT INTO cash_ledger (kind, amount_usd, description, ref_type, ref_id)
     VALUES ($1, $2, 'fixture', $3, $4)`,
    [kind, amount, refType, String(refId)],
  )
  const settle = (driverId, loadId, net) => q(
    `INSERT INTO driver_settlements (driver_id, load_id, gross_usd, deductions_usd, net_usd, earned_at, due_at)
     VALUES ($1, $2, $3, 0, $3, now(), now())`,
    [driverId, loadId, net],
  )

  // Alex: A1 delivered with every kind of cost, A2 still on the road with none.
  const a1 = await load({ rate: 2000, miles: 600, driverId: rosa, owner: alex, extra: [{ label: 'Detention', amountUsd: 100 }] })
  const a2 = await load({ rate: 1200, miles: 400, driverId: boris, status: 'ontime', owner: alex })
  // Adam: B1 delivered, only driver pay recorded. B2 cancelled.
  const b1 = await load({ rate: 1500, miles: 500, driverId: rosa, owner: adam })
  const b2 = await load({ rate: 9000, miles: 3000, status: 'cancelled', owner: adam })
  // A load nobody booked through the board.
  const orphan = await load({ rate: 3000, miles: 1000, driverId: rosa })

  await ledger('fuel', -200, 'load', a1)
  const [facility] = await q('SELECT id FROM facilities ORDER BY id LIMIT 1')
  const [truck] = await q(
    `INSERT INTO trucks (id, make, model, year, odometer_mi, status, fuel_pct, fuel_gallons, tire_front_pct, tire_rear_pct)
     VALUES ('ZZ-9999-ZZ', 'Volvo', 'VNL', 2022, 1000, 'idle', 50, 100, 80, 80) RETURNING id`,
  )
  const [visit] = await q(
    `INSERT INTO stop_visits (load_id, truck_id, driver_id, facility_id, reason, route_offset_mi,
                              arrived_at, departed_at, gallons, cost_usd)
     VALUES ($1, $2, $3, $4, 'fuel', 100, now(), now() + interval '1 minute', 30, 100) RETURNING id::text AS id`,
    [a1, truck.id, rosa, facility.id],
  )
  await ledger('fuel', -100, 'stop_visit', visit.id)
  const [event] = await q(
    `INSERT INTO load_events (load_id, event_type, place) VALUES ($1, 'flat-tire', 'Jackson, MS') RETURNING id::text AS id`,
    [a1],
  )
  await ledger('road_event', -50, 'load_event', event.id)
  await settle(rosa, a1, 500)
  // The ledger's own copy of a paid settlement must not be counted twice.
  await ledger('settlement', -500, 'load', a1)
  await settle(rosa, b1, 700)

  // One more load for Alex, booked at any moment, in no state that costs.
  const bookAt = (moment) => load({ rate: 1000, miles: 400, owner: alex, bookedAt: new Date(moment) })

  return { tag, week: FIXTURE_WEEK, alex, adam, boss, hr, zed, rosa, boris, a1, a2, b1, b2, orphan, bookAt }
}
