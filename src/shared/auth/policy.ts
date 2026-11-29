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
 * `null` in the capability column means "Admin only", for pages where no named staff capability applies — users,
 * settings, licence, backup, mobile access, approvals.
 */
const PAGE_CAPABILITY: Partial<Record<AppPage, Capability | null>> = {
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
  suppliers: 'edit_products',
  reports: 'view_reports',
  users: null,
  mobile: null,
  settings: null,
  license: null,
  backup: null,
  license_activation: null,
  approvals: 'approve_money',
  audit: 'view_audit',
  expenses: 'edit_stock',
  purchases: 'edit_stock',
  departments: 'edit_products',
  promotions: 'edit_products',
  loyalty: 'edit_products',
  shifts: 'do_cash_count',
} as Partial<Record<AppPage, Capability | null>>

/**
 * Whether a role may open a page, derived from the same capability sets the server enforces.
 *
 * A page with no row in `PAGE_CAPABILITY` is refused rather than allowed, for the same reason an IPC channel with no
 * policy row is refused: a new page must be given a capability deliberately.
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
  const capability = PAGE_CAPABILITY[page]
  if (capability === null || capability === undefined) return role === 'ADMIN'
  return can(role, capability)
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
