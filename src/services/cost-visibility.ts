import type Database from 'better-sqlite3'
import { maySeeCost } from '../../packages/core/src/capabilities'
import { resolveRole } from '../../packages/core/src/roles'

/**
 * Whether the shop has enabled cost for its Supervisor, and whether this actor may therefore be sent a cost.
 *
 * The rule itself is `maySeeCost` in the package that owns the capabilities; what lives here is the *read* of the
 * setting, so that the SQL and the column name are written once. Two services decide this — the inventory service,
 * which sends product and purchase costs, and the report service, which sends cost of sales and gross profit — and
 * when each spelled the whole question as `actor.role === 'ADMIN'` the setting was read by neither. It was stored by
 * migration 017, written by the seats service, shown as a ticked box that said "Saved.", and changed nothing.
 *
 * Read at the time of the read rather than cached on a session: the Admin can turn it off while a Supervisor is
 * signed in, and the next query must obey.
 */
export function supervisorSeesCost(database: Database.Database): boolean {
  const row = database.prepare('SELECT supervisor_sees_cost FROM settings WHERE id = 1')
    .get() as { supervisor_sees_cost: number } | undefined
  return row?.supervisor_sees_cost === 1
}

/**
 * Whether this actor may be sent cost figures.
 *
 * The actor's role is whatever the caller was handed — a service's actor type carries the stored vocabulary, so a
 * legacy `CASHIER` row arrives as `'CASHIER'` — and is resolved here, once, rather than at each of the dozen places
 * a cost is decided. An unrecognised value resolves to `null` and is refused.
 */
export function actorMaySeeCost(database: Database.Database, actor: { role: unknown }): boolean {
  return maySeeCost(resolveRole(actor.role), supervisorSeesCost(database))
}
