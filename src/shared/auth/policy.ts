import type { AppPage, PublicUser, UserPermissions, UserRole } from './types'
import type { Edition } from '../../editions'
import { can, type Capability } from '../../../packages/core/src/capabilities'
import { resolveRole, type Role } from '../../../packages/core/src/roles'

export const MAX_SQLITE_MINOR_UNITS = 9_223_372_036_854_775_807n

/**
 * Which pages each page requires a capability for.
 *
 * This table is what makes the menus and the server agree. It was previously a hand-written list of pages per role,
 * and it had drifted from the brief in both directions: a SUPERVISOR could open almost every page, and a USER could
 * open Returns and Reports even though a USER may not process a return or read a report. Now each page names the
 * capability that unlocks it, and the roles come from the same capability sets the policy table uses.
 *
 * Every page names a capability, including the Admin's own. There used to be a `null` in this column meaning "Admin
 * only", for the pages where no staff capability seemed to apply — users, settings, mobile access — and the gate had a
 * second branch to answer it: `if (capability === null) return role === 'ADMIN'`. That branch was the only place in the
 * function that decided a permission without asking the table, and it was wrong in the quietest possible way: it was
 * right today, and it would have stayed right after any change to `ADMIN_ONLY_CAPABILITIES` that the branch never read.
 *
 * The capabilities were already there. `manage_users`, `manage_settings` and `manage_clients` name exactly those pages,
 * and `ADMIN_ONLY_CAPABILITIES` already says who holds them, so `null` was a third spelling of a rule the table owned.
 * Naming them retires the branch, and it makes the type honest: the table is a `Record<AppPage, Capability>`, so the
 * compiler now requires a capability for every page and refuses a row for a page that does not exist.
 *
 * Which capability unlocks which page. Exported because the tests that compare the menus with the table read it, and
 * because a page gate that cannot be inspected cannot be argued with.
 *
 * `Record<AppPage, Capability>` is the point. It is not `Partial`, so a page with no row is a compile error rather than
 * a refusal discovered in production; it carries no `| null`, so "Admin only" can only be said by naming a capability
 * that only the Admin holds; and with no cast on the literal, a row for a page that is not an `AppPage` is a compile
 * error too. Six such rows were here — `expenses`, `purchases`, `suppliers`, `license`, `backup`, `license_activation` —
 * naming screens that cannot be opened, labelled or rendered, and the cast that ended the literal was what hid them.
 * Backup lives inside the settings page and the licence screen is a start-up screen, so neither is a page at all.
 */
export const PAGE_CAPABILITY: Record<AppPage, Capability> = {
  dashboard: 'view_dashboard',
  pos: 'build_order',
  // The order-to-receipt workflow. The same capability as the till, because picking goods is the first half of
  // selling them: a USER builds the order, an ACCOUNT takes payment on the same screen and sees the queue.
  orders: 'build_order',
  products: 'edit_products',
  stock: 'view_stock',
  batches: 'view_stock_detail',
  returns: 'process_returns',
  customers: 'take_payment',
  reports: 'view_reports',
  users: 'manage_users',
  // Client PCs and the phones paired to them: the brief's "approve/revoke client PCs".
  mobile: 'manage_clients',
  settings: 'manage_settings',
  approvals: 'approve_money',
  audit: 'view_audit',
  departments: 'edit_products',
  promotions: 'edit_products',
  loyalty: 'edit_products',
  shifts: 'do_cash_count',
}

/**
 * Whether a role may open a page, derived from the same capability sets the server enforces.
 *
 * A page with no row in `PAGE_CAPABILITY` is refused rather than allowed, for the same reason an IPC channel with no
 * policy row is refused: a new page must be given a capability deliberately. The type now insists on the row at compile
 * time, so the runtime check below is only for a caller that ignored the type — a string from a URL, or a page added to
 * the union in one place and not the other.
 */
export function canAccessPageForRole(user: PublicUser | null, page: AppPage, edition: Edition | null): boolean {
  if (!user || !user.isActive || user.isLocked || !edition || !isEnabledInEdition(page, edition)) return false
  if (!Object.prototype.hasOwnProperty.call(PAGE_CAPABILITY, page)) return false
  /**
   * One alias rule, and one answer for a value that is not a role at all.
   *
   * This used to spell the mapping inline and cast the result — `can((user.role === 'CASHIER' ? 'USER' : user.role) as
   * Role, capability)`. `can` looks a role up in a table of capability sets and calls `.has()` on what it finds, so a
   * value the table has never heard of made that `undefined.has()`: a `TypeError` out of a function whose whole contract
   * is to answer true or false, and out of `pagesForRole` with it, which is only a loop over this. The cast is what hid
   * it, because `as Role` asserts to the compiler what nothing at runtime ever checked.
   *
   * `resolveRole` answers `null` instead, and `null` means no page. That is what `roles.ts` asks for: an unrecognised
   * role "must never fall through to a default that happens to be permissive". Nothing can store one today, but the
   * column's CHECK was widened once already, by migration 016, to add two roles — and the day it is widened again, this
   * is the function that decides what the new role can open.
   */
  const role = resolveRole(user.role)
  if (role === null) return false
  // One question, one answer, from the table. The `hasOwnProperty` check above is what keeps an unknown page out of
  // this lookup: the type says every `AppPage` has a capability, and nothing at runtime can promise the caller obeyed
  // the type.
  return can(role, PAGE_CAPABILITY[page])
}

/** Every page a role may open in an edition, for the navigation and for the tests that compare the two. */
export function pagesForRole(role: UserRole, edition: Edition): AppPage[] {
  return (Object.keys(PAGE_CAPABILITY) as AppPage[])
    .filter((page) => canAccessPageForRole({ role, isActive: true, isLocked: false } as PublicUser, page, edition))
    .sort()
}

function isEnabledInEdition(page: AppPage, edition: Edition): boolean {
  if (['departments', 'promotions', 'loyalty', 'shifts'].includes(page)) return edition === 'SUPERMARKET' || edition === 'BOTH'
  if (page === 'batches') return edition === 'PHARMACY' || edition === 'BOTH'
  return true
}

/**
 * Whether a person may sell at wholesale prices.
 *
 * One rule that was written out five times before it lived here: `UserService.canMakeWholesaleSale`, the till's own
 * `canWholesale`, and three places in the browser preview — the question it answers and the two sales calls that enforce
 * it. All five agreed, which is the only reason it survived; the copies that *enforce* it run in a different process
 * from the copy that *answers* it, so a change to one would have looked like a bug in the other.
 *
 * This is not a capability. The table has no "may sell wholesale" because the brief makes it a per-person switch the
 * Admin sets, and the Admin's own row cannot limit the Admin — the row is the Admin's decision about somebody else,
 * which is the same reason `actorDiscountBasisPoints` gives the Admin the whole price.
 *
 * A role nobody recognises is refused rather than answered from the row. Every one of the five spellings did the
 * second: `role === 'ADMIN'` is false for a value the product has never heard of, so `|| allowWholesale` decided it and
 * a row saying yes meant yes. `roles.ts` states the rule for exactly this — an unrecognised role must never fall through
 * to a default that happens to be permissive.
 */
export function maySellWholesale(user: { role: UserRole; permissions: Pick<UserPermissions, 'allowWholesale'> }): boolean {
  const role = resolveRole(user.role)
  if (role === null) return false
  return role === 'ADMIN' || user.permissions.allowWholesale === true
}

/**
 * What a newly created account starts with: everything for the Admin, nothing for anybody else until it is granted.
 *
 * The parameter is a `Role`, not any value the `users.role` column can hold, so the deprecated `CASHIER` alias cannot be
 * asked about at all. That is deliberate. `allowWholesale` used to be `role === 'CASHIER'`, which made the alias the one
 * non-Admin role that started out able to sell wholesale — a perk belonging to a role no screen can create, and missing
 * from the `USER` it resolves to, so two people doing the same job started with different rights depending on whether
 * their row had been upgraded. Nothing keys off a role's name here now, and every non-Admin default is the same
 * conservative set.
 */
export function defaultPermissions(role: Role): UserPermissions {
  if (role === 'ADMIN') {
    return {
      allowWholesale: true,
      maxDiscountBasisPoints: 10_000,
      allowCreditSales: true,
      returnLimitMinor: MAX_SQLITE_MINOR_UNITS,
    }
  }
  return {
    allowWholesale: false,
    maxDiscountBasisPoints: 0,
    allowCreditSales: false,
    returnLimitMinor: 0n,
  }
}
