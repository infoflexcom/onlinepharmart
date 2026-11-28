import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { migrateDatabase } from '../db/migrate'
import { SQLiteShopRepository } from '../db/sqlite-shop-repository'
import { SQLiteUserRepository } from '../db/sqlite-user-repository'
import { UserService } from './user-service'
import { defaultPermissions, MAX_SQLITE_MINOR_UNITS } from '../shared/auth/policy'
import { ASSIGNABLE_ROLES, isAssignableRole } from '../shared/auth/types'
import type { CreateUserInput, PublicUser, UpdateUserInput, UserRole } from '../shared/auth/types'
import type { Role } from '../../packages/core/src/roles'

/**
 * Which roles an account may be *created* with, and which may only be *read*.
 *
 * `CASHIER` is a deprecated stored value. Three places in the product say so in terms: `packages/core/src/roles.ts`
 * calls the alias "Read-only: never written by new code", migration 016's own comment on the column's CHECK says "new
 * rows never write it", and `ASSIGNABLE_ROLES` exists so the creation form cannot offer it. The service that validates a
 * role on the way in exempted it anyway — with a comment explaining the exemption as a way for "an existing shop to
 * re-save an untouched account", which is an *update* concern — and `validateRoleForEdition` is called from both
 * `createUser` and `updateUser`. So the one place that could have stopped a new deprecated row was the one place that
 * allowed it.
 *
 * These tests hold the two halves apart: creation refuses the alias, and an existing row that still holds it can be
 * re-saved and upgraded, because the migration deliberately left upgraded shops' rows alone and stranding the person
 * behind one is not an option.
 */

const ADMIN: PublicUser = {
  id: 'user-admin', fullName: 'Tunde Bakare', username: 'admin', role: 'ADMIN', isActive: true, isLocked: false,
  permissions: defaultPermissions('ADMIN'),
}

const EDITION = 'BOTH'

function fixture() {
  const database = new Database(':memory:')
  migrateDatabase(database)
  const shop = new SQLiteShopRepository(database, false)
  const users = new SQLiteUserRepository(database)
  const service = new UserService(users, shop)
  /** A row the way an un-upgraded shop left it: the alias in the column, written by SQL because no service will. */
  const insertLegacy = (id: string, username: string): void => {
    database.prepare('INSERT INTO users (id, username, password_hash, role, full_name, is_active) VALUES (?, ?, ?, ?, ?, 1)')
      .run(id, username, 'not-a-real-hash', 'CASHIER', username.toUpperCase())
  }
  const rolesInDatabase = (): string[] =>
    (database.prepare('SELECT role FROM users ORDER BY username').all() as Array<{ role: string }>).map((row) => row.role)
  return { database, shop, users, service, insertLegacy, rolesInDatabase, close: () => database.close() }
}

function createInput(role: UserRole, username = 'amaka'): CreateUserInput {
  return {
    fullName: 'Amaka Obi', username, password: 'harbour-light-7', confirmPassword: 'harbour-light-7',
    role, permissions: defaultPermissions(role === 'CASHIER' ? 'USER' : role),
  }
}

function updateInput(role: UserRole, username = 'amaka'): UpdateUserInput {
  return {
    fullName: 'Amaka Obi', username, role, permissions: defaultPermissions(role === 'CASHIER' ? 'USER' : role),
    isActive: true,
  }
}

describe('creating an account', () => {
  it('refuses the deprecated CASHIER role, and writes nothing', async () => {
    const h = fixture()
    try {
      await expect(h.service.createUser(ADMIN, createInput('CASHIER'), EDITION))
        .rejects.toThrow('Choose a valid user role.')
      // Refused means not written: a validation that throws after the insert would leave the row it was meant to stop.
      expect(h.rolesInDatabase()).toEqual([])
    } finally {
      h.close()
    }
  })

  it('creates each of the four roles the form offers', async () => {
    const h = fixture()
    try {
      for (const [index, role] of ASSIGNABLE_ROLES.entries()) {
        const created = await h.service.createUser(ADMIN, createInput(role, `person${index}`), EDITION)
        expect(created.role, role).toBe(role)
      }
      expect(h.rolesInDatabase().sort()).toEqual([...ASSIGNABLE_ROLES].sort())
      expect(h.rolesInDatabase(), 'no deprecated value anywhere').not.toContain('CASHIER')
    } finally {
      h.close()
    }
  })

  it('refuses a role nobody recognises rather than defaulting it', async () => {
    const h = fixture()
    try {
      // Not reachable from the form, which reads ASSIGNABLE_ROLES, and not reachable from SQL, which the column's CHECK
      // stops. It is reachable from a caller that builds its own input object, which is what the service is for.
      await expect(h.service.createUser(ADMIN, createInput('MANAGER' as UserRole), EDITION))
        .rejects.toThrow('Choose a valid user role.')
      expect(h.rolesInDatabase()).toEqual([])
    } finally {
      h.close()
    }
  })
})

describe('an account that already holds the deprecated role', () => {
  it('can be re-saved untouched, which is what the exemption is for', () => {
    const h = fixture()
    try {
      h.insertLegacy('user-legacy', 'amaka')
      // An upgraded shop keeps working: saving the person's name or permissions must not force a role change on them,
      // because the migration chose not to rewrite these rows.
      const saved = h.service.updateUser(ADMIN, 'user-legacy', updateInput('CASHIER'), EDITION)
      expect(saved.role).toBe('CASHIER')
      expect(saved.fullName).toBe('Amaka Obi')
    } finally {
      h.close()
    }
  })

  it('can be upgraded to the role it resolves to', () => {
    const h = fixture()
    try {
      h.insertLegacy('user-legacy', 'amaka')
      const upgraded = h.service.updateUser(ADMIN, 'user-legacy', updateInput('USER'), EDITION)
      expect(upgraded.role).toBe('USER')
      expect(h.rolesInDatabase(), 'and the alias is gone from the column').toEqual(['USER'])
    } finally {
      h.close()
    }
  })

  it('cannot be moved to a role nobody recognises', () => {
    const h = fixture()
    try {
      h.insertLegacy('user-legacy', 'amaka')
      expect(() => h.service.updateUser(ADMIN, 'user-legacy', updateInput('MANAGER' as UserRole), EDITION))
        .toThrow('Choose a valid user role.')
      expect(h.rolesInDatabase(), 'and the row is left as it was').toEqual(['CASHIER'])
    } finally {
      h.close()
    }
  })
})

describe('the permissions a new account starts with', () => {
  it('gives the Admin everything and everybody else nothing until it is granted', () => {
    expect(defaultPermissions('ADMIN')).toEqual({
      allowWholesale: true, maxDiscountBasisPoints: 10_000, allowCreditSales: true,
      returnLimitMinor: MAX_SQLITE_MINOR_UNITS,
    })
    // Written out per role rather than looped from one expected object: the loop below is the derived half, and a
    // derived assertion alone would stay green if the defaults moved with the test.
    expect(defaultPermissions('SUPERVISOR')).toEqual({ allowWholesale: false, maxDiscountBasisPoints: 0, allowCreditSales: false, returnLimitMinor: 0n })
    expect(defaultPermissions('ACCOUNT')).toEqual({ allowWholesale: false, maxDiscountBasisPoints: 0, allowCreditSales: false, returnLimitMinor: 0n })
    expect(defaultPermissions('USER')).toEqual({ allowWholesale: false, maxDiscountBasisPoints: 0, allowCreditSales: false, returnLimitMinor: 0n })
  })

  it('gives no role a perk for being named something', () => {
    // `defaultPermissions` used to answer `allowWholesale: role === 'CASHIER'`, so the deprecated alias was the one
    // non-Admin role that started out able to sell wholesale — a perk belonging to a role no screen can create, and
    // absent from the USER it resolves to. Every non-Admin default is now the same conservative set, so a permission
    // can only arrive by being granted, and the parameter no longer accepts the alias at all.
    const nonAdmin = (['SUPERVISOR', 'ACCOUNT', 'USER'] as const).map((role) => defaultPermissions(role))
    // All three are the same set, so nothing is keyed off the name of the role.
    for (const permissions of nonAdmin) expect(permissions).toEqual(nonAdmin[0])
    for (const permissions of nonAdmin) {
      expect(permissions.allowWholesale).toBe(false)
      expect(permissions.allowCreditSales).toBe(false)
      expect(permissions.maxDiscountBasisPoints).toBe(0)
      expect(permissions.returnLimitMinor).toBe(0n)
    }

    // The deprecated alias is what the three assertions above would otherwise quietly skip: `allowWholesale` used to be
    // `role === 'CASHIER'`, so the one non-Admin role that started out able to sell wholesale was the role no screen can
    // create — and the USER it resolves to could not. The parameter no longer accepts the alias, which is the real
    // guard, so reaching it takes a cast; this asserts what a legacy value would be handed if anything still produced
    // one, and that it is no different from the role it became.
    expect(defaultPermissions('CASHIER' as unknown as Role)).toEqual(defaultPermissions('USER'))
  })
})

describe('the two checks agree about what may be stored', () => {
  it('the creation form offers exactly what the service will create', () => {
    // `isAssignableRole` is what the user screens read to build the form, and `validateRoleForEdition` is what the
    // service enforces on the way in. Two copies of one rule: if they disagree, the form offers a role the service
    // refuses, or the service accepts a role the form hides — which is how the alias survived this long.
    for (const role of ASSIGNABLE_ROLES) expect(isAssignableRole(role), role).toBe(true)
    expect(isAssignableRole('CASHIER'), 'the alias is not assignable').toBe(false)
    expect(isAssignableRole('MANAGER'), 'and nothing invented is either').toBe(false)
  })
})
