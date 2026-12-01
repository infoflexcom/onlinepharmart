import { describe, expect, it } from 'vitest'
import { canAccessPageForRole, pagesForRole, maySellWholesale, PAGE_CAPABILITY } from './policy'
import { rolesWith } from '../../../packages/core/src/capabilities'
import { STORED_ROLES, resolveRole } from '../../../packages/core/src/roles'
import type { PublicUser, UserRole } from './types'
import type { AppPage } from './types'

/**
 * The page gate: who may open which screen in which edition.
 *
 * Everything the shell's sidebar, the host's `getNavigation`, the phone's page checks and a dozen tests are built on is
 * `canAccessPageForRole`, and `pagesForRole` is only a loop over it. So the way it handles a role it does not recognise
 * is not a corner — it is the answer the whole product gives.
 *
 * It used to spell the legacy mapping inline and cast the result to `Role`:
 *
 *     const role = user.role === 'CASHIER' ? 'USER' : user.role
 *     return can(role as Role, capability)
 *
 * `can` looks a role up in a table of capability sets and calls `.has()` on what it finds. For a value that table has
 * never heard of, what it finds is `undefined`, so the call is `undefined.has()` — a `TypeError` thrown out of a
 * function whose entire contract is to answer true or false, and out of `pagesForRole` with it. The cast is what hid
 * it: `as Role` tells the compiler the value is one of the four, and nothing at runtime ever checks.
 *
 * Nothing can store such a value today — the column's CHECK admits five — but the CHECK has been widened before, by
 * migration 016, to add two roles. The day it is widened again, every screen's navigation would throw instead of
 * refusing, for the one role the change was about. `roles.ts` states the rule for exactly this: an unrecognised role
 * "must never fall through to a default that happens to be permissive". Here it fell through to a crash, which is
 * louder but no more an answer.
 */

const PERMISSIONS = { allowWholesale: false, maxDiscountBasisPoints: 0, allowCreditSales: false, returnLimitMinor: 0n }

function person(role: string, overrides: Partial<PublicUser> = {}): PublicUser {
  return {
    id: 'user-1', fullName: 'Test Person', username: 'tester', role: role as UserRole,
    isActive: true, isLocked: false, permissions: PERMISSIONS, ...overrides,
  } as PublicUser
}

const EDITIONS = ['PHARMACY', 'SUPERMARKET', 'BOTH'] as const

describe('a role nobody recognises', () => {
  it('is refused a page rather than throwing', () => {
    for (const value of ['MANAGER', '', 'admin', 'Administrator', 'USER ', '42']) {
      for (const edition of EDITIONS) {
        // Not `toBe(false)` alone: the point is that the call returns at all, so the throwing is asserted against too.
        expect(() => canAccessPageForRole(person(value), 'pos', edition), `${value || '(empty)'}`).not.toThrow()
        expect(canAccessPageForRole(person(value), 'pos', edition), `${value || '(empty)'} gets no page`).toBe(false)
        expect(canAccessPageForRole(person(value), 'dashboard', edition), `not even the landing page`).toBe(false)
      }
    }
  })

  it('is refused by pagesForRole too, which is only a loop over the same answer', () => {
    for (const value of ['MANAGER', '']) {
      for (const edition of EDITIONS) {
        expect(() => pagesForRole(value as UserRole, edition), value || '(empty)').not.toThrow()
        expect(pagesForRole(value as UserRole, edition), `${value || '(empty)'} has no navigation`).toEqual([])
      }
    }
  })

  it('answers for every value the users.role column can hold', () => {
    // The invariant the CHECK widening would break. STORED_ROLES is the column's own list, read from the module that
    // owns it rather than written out here, so widening the column widens this test.
    for (const role of STORED_ROLES) {
      for (const edition of EDITIONS) {
        expect(() => canAccessPageForRole(person(role), 'pos', edition), `${role} in ${edition}`).not.toThrow()
        expect(() => pagesForRole(role, edition), `${role} in ${edition}`).not.toThrow()
      }
    }
  })
})

describe('the legacy row that can be stored', () => {
  it('gets the pages of the USER it resolves to, and is never its own role', () => {
    for (const edition of EDITIONS) {
      expect(pagesForRole('CASHIER', edition)).toEqual(pagesForRole('USER', edition))
      expect(canAccessPageForRole(person('CASHIER'), 'pos', edition))
        .toBe(canAccessPageForRole(person('USER'), 'pos', edition))
    }
    // And the mapping it depends on is the product's one alias rule, not a spelling local to this module.
    expect(resolveRole('CASHIER')).toBe('USER')
  })
})

describe('who the gate refuses, whatever their role', () => {
  it('refuses a person who is not there, not active, or locked', () => {
    expect(canAccessPageForRole(null, 'pos', 'BOTH')).toBe(false)
    expect(canAccessPageForRole(person('ADMIN', { isActive: false }), 'pos', 'BOTH')).toBe(false)
    expect(canAccessPageForRole(person('ADMIN', { isLocked: true }), 'pos', 'BOTH')).toBe(false)
  })

  it('refuses everything when the edition is unknown', () => {
    // A host that has not finished setup has no edition yet; the answer is no page, not every page.
    expect(canAccessPageForRole(person('ADMIN'), 'pos', null)).toBe(false)
    expect(pagesForRole('ADMIN', 'BOTH').length).toBeGreaterThan(0)
  })

  it('refuses a page the table has never heard of', () => {
    expect(canAccessPageForRole(person('ADMIN'), 'not-a-page' as AppPage, 'BOTH')).toBe(false)
  })

  it('gives an Admin-only page to the Admin and to nobody else', () => {
    /**
     * `settings` used to carry no capability, and the gate answered it from the role directly — `if (capability ===
     * null) return role === 'ADMIN'`, the one branch in the function that decided a permission without asking the table.
     * The page now names `manage_settings`, so this is an ordinary row and the branch is gone. Every page the brief
     * reserves to the Admin is checked here, because "Admin only" is now only ever a claim about a capability.
     */
    for (const page of ['settings', 'users', 'mobile'] as AppPage[]) {
      for (const edition of EDITIONS) {
        expect(canAccessPageForRole(person('ADMIN'), page, edition), `Admin on ${page} in ${edition}`).toBe(true)
        for (const role of ['ACCOUNT', 'USER', 'SUPERVISOR', 'CASHIER'] as const) {
          expect(canAccessPageForRole(person(role), page, edition), `${role} on ${page} in ${edition}`).toBe(false)
        }
      }
    }
  })

  it('says "Admin only" by naming a capability only the Admin holds, never by leaving one out', () => {
    // The rule this pins: the page table cannot grant or withhold a page by omission. A row that named a capability some
    // other role holds would be a different product; a row that named nothing would be the old `null` branch back again.
    for (const page of ['settings', 'users', 'mobile'] as AppPage[]) {
      expect(rolesWith(PAGE_CAPABILITY[page]), `${page} is the Admin's`).toEqual(['ADMIN'])
    }
  })

  /**
   * The whole mapping, written out. Everything else here is derived — from `rolesWith`, from `can`, from the table's own
   * keys — and a derived assertion cannot tell a page pointed at the wrong capability when the wrong capability happens
   * to have the same holders. `reports` is the case that proves it: re-pointing it from `view_reports` to
   * `take_payment` answers identically for all four roles, because those two capabilities are held by exactly the same
   * pair, and every derived test above stayed green. The two mean different things — one is "may read a report", the
   * other "may take money at a till" — and the day the brief gives a Supervisor the first, the page must follow the
   * capability it was pointed at, not the one that happened to match.
   */
  it('points every page at the capability the brief means by it', () => {
    expect(PAGE_CAPABILITY).toEqual({
      dashboard: 'view_dashboard',
      pos: 'build_order',
      orders: 'build_order',
      products: 'edit_products',
      stock: 'view_stock',
      batches: 'view_stock_detail',
      returns: 'process_returns',
      customers: 'take_payment',
      reports: 'view_reports',
      users: 'manage_users',
      mobile: 'manage_clients',
      settings: 'manage_settings',
      approvals: 'approve_money',
      audit: 'view_audit',
      departments: 'edit_products',
      promotions: 'edit_products',
      loyalty: 'edit_products',
      shifts: 'do_cash_count',
    })
  })

  it('names a capability for every page the product has, and for no page it does not', () => {
    // Written out, because the table is the thing under test: deriving this list from the table would stay green if the
    // table gained a page nobody can open, which is exactly what it had gained six of.
    const pages: AppPage[] = [
      'dashboard', 'pos', 'orders', 'products', 'stock', 'returns', 'customers', 'reports', 'audit', 'users', 'mobile',
      'settings', 'departments', 'promotions', 'loyalty', 'shifts', 'batches', 'approvals',
    ]
    expect(Object.keys(PAGE_CAPABILITY).sort()).toEqual([...pages].sort())
    for (const page of pages) {
      expect(typeof PAGE_CAPABILITY[page], `${page} names a capability`).toBe('string')
    }
  })

  /**
   * The page table is keyed by `AppPage`, and `AppPage` is the only vocabulary the product has for a screen: the shell
   * renders a chain of `activePage === ...` over it, the host's `PAGE_LABELS` is typed `NavigationItem[]` whose `id` is
   * one of them, and the phone's page checks take one. So a key in `PAGE_CAPABILITY` that is not an `AppPage` names a
   * screen that cannot be opened, cannot be labelled, and cannot be rendered.
   *
   * There were six: `expenses`, `purchases`, `suppliers`, `license`, `backup` and `license_activation`. Nothing in the
   * product passes any of them — `purchases` survives as a *report section* id in `ReportsWorkspace.tsx`, which is a
   * different list with an overlapping word. They were invisible to the compiler because the literal ended in
   * `as Partial<Record<AppPage, Capability | null>>`, and a cast on an object literal turns off the excess-property
   * check that would have named all six. They were not invisible to `pagesForRole`, which returns `Object.keys` of the
   * table cast to `AppPage[]` — so the function every menu test compares against has been handing back six pages that
   * do not exist.
   *
   * Written out rather than derived from the table, because the table is the thing under test.
   */
  it('offers an Admin only pages that exist', () => {
    expect(pagesForRole('ADMIN', 'BOTH')).toEqual([
      'approvals', 'audit', 'batches', 'customers', 'dashboard', 'departments', 'loyalty', 'mobile', 'orders', 'pos',
      'products', 'promotions', 'reports', 'returns', 'settings', 'shifts', 'stock', 'users',
    ])
  })

  it('keeps the pages the brief names for each role', () => {
    // Written out, because everything above is derived: a derived assertion alone would stay green if the table moved.
    expect(pagesForRole('USER', 'PHARMACY')).toEqual(['dashboard', 'orders', 'pos', 'stock'])
    expect(pagesForRole('SUPERVISOR', 'PHARMACY')).toEqual(['audit', 'batches', 'dashboard', 'stock'])
    expect(pagesForRole('ACCOUNT', 'PHARMACY')).toContain('returns')
    expect(pagesForRole('USER', 'PHARMACY'), 'a User gets no returns page').not.toContain('returns')
  })
})

describe('who may sell at wholesale prices', () => {
  /**
   * One rule, and it was written out five times: `UserService.canMakeWholesaleSale`, the till's own `canWholesale` in
   * `PosWorkspace.tsx`, and three places in the browser preview — the question it answers, and the two sales calls that
   * enforce it. All five said `user.role === 'ADMIN' || user.permissions.allowWholesale`, so all five agreed, which is
   * the only reason it survived: five copies of a rule is five chances to change four of them, and the copies that
   * enforce it are in a different process from the copy that answers it.
   *
   * The rule is not a capability. There is no "may sell wholesale" in the table, because the brief makes it a per-person
   * switch the Admin sets — and the Admin's own row cannot limit the Admin, for the reason `actorDiscountBasisPoints`
   * gives: the row is the Admin's decision about somebody else.
   */
  const ROW = { allowWholesale: false, maxDiscountBasisPoints: 0, allowCreditSales: false, returnLimitMinor: 0n }
  const withRow = (role: string, allowWholesale: boolean) =>
    person(role, { permissions: { ...ROW, allowWholesale } }) as PublicUser

  it('lets the Admin sell wholesale whatever their own row says', () => {
    expect(maySellWholesale(withRow('ADMIN', false)), 'the row is a decision about somebody else').toBe(true)
    expect(maySellWholesale(withRow('ADMIN', true))).toBe(true)
  })

  it('answers everybody else from their row', () => {
    for (const role of ['ACCOUNT', 'USER', 'SUPERVISOR'] as const) {
      expect(maySellWholesale(withRow(role, true)), `${role} with the switch on`).toBe(true)
      expect(maySellWholesale(withRow(role, false)), `${role} with the switch off`).toBe(false)
    }
  })

  it('resolves the legacy alias before it answers', () => {
    expect(maySellWholesale(withRow('CASHIER', true)), 'a stored CASHIER is a USER').toBe(true)
    expect(maySellWholesale(withRow('CASHIER', false))).toBe(false)
  })

  it('refuses a role nobody recognises, even with the switch on', () => {
    // All five spellings answered this one from the row: `'OWNER' === 'ADMIN'` is false, so `|| allowWholesale` decided
    // it, and a row saying yes meant yes. Nothing can store such a role today, and `roles.ts` says why that is not the
    // end of the question — the column's CHECK was widened once already, by migration 016, and an unrecognised role
    // must never fall through to an answer that happens to be permissive.
    expect(maySellWholesale(withRow('OWNER', true))).toBe(false)
    expect(maySellWholesale(withRow('', true))).toBe(false)
  })
})
