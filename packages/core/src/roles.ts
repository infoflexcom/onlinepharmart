/**
 * The four roles the product now recognises.
 *
 * The vocabulary changed with the move from a single-PC point of sale to a client/server shop system:
 *
 * - `ADMIN` is unchanged in authority. It is the only role with an approval PIN, and the only role that may
 *   open the server's settings, manage users, or act on the licence.
 * - `ACCOUNT` and `USER` together replace the old `CASHIER`. A cashier in the old design was one thing: a person
 *   at the till who could ring up a sale. In a client/server shop those separate into "a login that may exist"
 *   and "a person who may take an order and a payment", so the old role is deliberately split in two rather
 *   than renamed. **Both inherit the till capabilities the old `CASHIER` had** — the split does not take
 *   anything away from anyone — and the difference between them is organisational: `ACCOUNT` is a named login
 *   that may be signed in, `USER` is a person who may take orders and payments.
 * - `SUPERVISOR` is now **audit-only**. It may read the audit trail, sign off a session, and raise a flag. It
 *   holds no authority over money, stock, returns, discounts or voids; those powers were removed on purpose and
 *   are not merely hidden in the interface.
 *
 * `CASHIER` still exists as a **deprecated alias** and is resolved to `USER` wherever a role is read. A shop that
 * upgrades keeps every account and nobody is reclassified by surprise. New rows never store it.
 */
export const ROLES = ['ADMIN', 'SUPERVISOR', 'ACCOUNT', 'USER'] as const

export type Role = (typeof ROLES)[number]

/** Stored in the database by shops that have not yet upgraded. Read-only: never written by new code. */
export const LEGACY_ROLE_ALIASES = { CASHIER: 'USER' } as const

export type LegacyRole = keyof typeof LEGACY_ROLE_ALIASES

/** Every value the `users.role` column may legally hold, including the deprecated one. */
export const STORED_ROLES = ['ADMIN', 'SUPERVISOR', 'ACCOUNT', 'USER', 'CASHIER'] as const

export type StoredRole = (typeof STORED_ROLES)[number]

/**
 * The roles whose seat count the Admin may set. `ADMIN` is deliberately absent: the brief says one Admin exists by
 * default, and `TeamService.setSeatCount` refuses to size the role.
 *
 * This belongs here rather than in the seats service because the screen that offers the counts runs in the renderer,
 * which cannot import a service that pulls in `node:crypto`, `bcryptjs` and `better-sqlite3`. That screen declared its
 * own copy of both this list and this type instead, and nothing said the two had to agree — so the list the service
 * enforces and the list the screen offers were two facts that happened to match, and a role added to one would have
 * been silently missing from the other.
 */
export const SIZED_ROLES = ['ACCOUNT', 'USER', 'SUPERVISOR'] as const

export type SizedRole = (typeof SIZED_ROLES)[number]

export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && (ROLES as readonly string[]).includes(value)
}

/**
 * Resolve anything the database or an old client may hand us into one of the four real roles.
 *
 * Returns `null` for a role nobody recognises, so a caller must decide what an unknown role means rather than
 * silently receiving the least or most privileged one. Refusing is the only safe answer: an unrecognised role
 * must never fall through to a default that happens to be permissive.
 */
export function resolveRole(value: unknown): Role | null {
  if (isRole(value)) return value
  if (typeof value === 'string') {
    const alias = (LEGACY_ROLE_ALIASES as Record<string, Role>)[value]
    if (alias) return alias
  }
  return null
}

/**
 * The name each role is shown as, everywhere the product shows one.
 *
 * Seven places were spelling these words for themselves: the shell's sidebar, the seats screen's rows, the seats
 * screen's confirmation message, the seats *service*'s refusal messages, the setup wizard's steppers, the demo panel's
 * list of sample logins and the Admin's phone. They did not agree. The shell named every role that was not the Admin or
 * the Supervisor "Cashier", so a signed-in Account was called a cashier on the desktop while the Admin sized them as an
 * "Account" two screens away; the phone said "Cashier" for a User the seats screen called "User"; the demo panel called
 * a promoted Admin a cashier; and two message builders ended in a name for a role they had not been given, one of them
 * "Admin" — the one role the screen cannot size at all.
 *
 * "Cashier" is not one of these names. It was the pre-split word for the person at the till, and `CASHIER` became two
 * roles, so it is no longer the name of either. It survives in the product as ordinary English — the receipt, audit and
 * report tables have a "Cashier" column meaning whoever rang that sale up — and that is a column heading about a person
 * who did a thing, not a role label, and is deliberately not touched.
 */
export const ROLE_LABELS: Readonly<Record<Role, string>> = {
  ADMIN: 'Admin',
  ACCOUNT: 'Account',
  USER: 'User',
  SUPERVISOR: 'Supervisor',
}

/**
 * The name to show for a role, resolved first so a legacy `CASHIER` row is named as the `USER` it became.
 *
 * Refuses, rather than falling back, for a value that is not a role. There is no honest name for one, and every
 * fallback tried here named a role the person does not hold — which on a screen is worse than no name, because the
 * Admin then acts on it: they size seats against a role, or read a refusal as being about somebody else. The same
 * reasoning as `TeamService.toSeat`, which refuses to report a seat under a role it cannot place.
 *
 * Nothing reachable can hand this an unknown value: the `users.role` column's CHECK admits five and all five resolve,
 * and the door refuses sign-in to anything else. It is refused out loud because the alternative is a guess.
 */
export function roleLabel(value: unknown): string {
  const role = resolveRole(value)
  if (role === null) throw new Error(`There is no name for the role "${String(value)}".`)
  return ROLE_LABELS[role]
}

/** True for the audit-only role. Sign-off and review, never a money movement. */
export function isAuditRole(role: Role): boolean {
  return role === 'SUPERVISOR'
}
