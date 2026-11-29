import { describe, expect, it } from 'vitest'
import { canAccessPageForRole, pagesForRole } from './policy'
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
    // `settings` carries no capability: the gate answers from the role directly. That branch has to be right too, and
    // it is the one place in the function that does not go through `can`.
    for (const edition of EDITIONS) {
      expect(canAccessPageForRole(person('ADMIN'), 'settings', edition), `Admin in ${edition}`).toBe(true)
      for (const role of ['ACCOUNT', 'USER', 'SUPERVISOR', 'CASHIER'] as const) {
        expect(canAccessPageForRole(person(role), 'settings', edition), `${role} in ${edition}`).toBe(false)
      }
    }
  })

  it('keeps the pages the brief names for each role', () => {
    // Written out, because everything above is derived: a derived assertion alone would stay green if the table moved.
    expect(pagesForRole('USER', 'PHARMACY')).toEqual(['dashboard', 'orders', 'pos', 'stock'])
    expect(pagesForRole('SUPERVISOR', 'PHARMACY')).toEqual(['audit', 'batches', 'dashboard', 'stock'])
    expect(pagesForRole('ACCOUNT', 'PHARMACY')).toContain('returns')
    expect(pagesForRole('USER', 'PHARMACY'), 'a User gets no returns page').not.toContain('returns')
  })
})
