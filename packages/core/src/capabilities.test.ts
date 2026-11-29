import { describe, expect, it } from 'vitest'
import { ADMIN_ONLY_CAPABILITIES, can, maySeeCost, rolesWith } from './capabilities'
import { ROLES, resolveRole } from './roles'

/**
 * Who may be sent a cost figure.
 *
 * The brief words this per role, and the three sentences do not say the same thing:
 *
 * - ACCOUNT: "can view stock quantities **(no cost)**."
 * - USER: "CANNOT print anything, take payment, process returns, **see cost**, edit stock or prices, or see reports."
 * - SUPERVISOR: "views ALL stock available (quantities, batches, expiry, reorder level, reserved quantity; **cost only
 *   if the Admin enables it**)".
 *
 * So cost is not one rule but two: a capability, and a shop setting that is an explicit exception to it for one role.
 * The setting is the "Supervisor can see cost" toggle on the Users and Seats screen, stored as `supervisor_sees_cost`
 * and off by default. Before this existed as a function, six places in the inventory service and six in the report
 * service spelled the whole rule as `actor.role === 'ADMIN'` — which answered the Admin half correctly, answered the
 * Account and User halves correctly by accident, and never read the setting at all, so the toggle saved, round-tripped
 * to the screen, and changed nothing.
 */

describe('who may be sent a cost figure', () => {
  it('is the Admin, and only the Admin, while the setting is off', () => {
    // Off is the default the migration ships and the screen states, so this is the answer every shop starts with.
    for (const role of ROLES) {
      expect(maySeeCost(role, false), role).toBe(role === 'ADMIN')
    }
  })

  it('adds the Supervisor when the Admin enables it, and nobody else', () => {
    expect(maySeeCost('SUPERVISOR', true), 'the role the brief names').toBe(true)
    expect(maySeeCost('ADMIN', true)).toBe(true)
    // The toggle is named after one role. An Account is told "no cost" outright and a User "CANNOT see cost", so a
    // setting about Supervisors must not become a setting about everybody who is not the Admin.
    expect(maySeeCost('ACCOUNT', true), 'an Account is never sent a cost').toBe(false)
    expect(maySeeCost('USER', true), 'a User is never sent a cost').toBe(false)
  })

  it('is exactly the see_cost capability with the setting off, so the two cannot drift', () => {
    // Derived: the exception is additive and only the exception. If `see_cost` were ever granted to another role, this
    // would follow it rather than leaving a second, hand-kept list of who may see a cost.
    for (const role of ROLES) {
      expect(maySeeCost(role, false), role).toBe(can(role, 'see_cost'))
    }
  })

  it('leaves see_cost Admin-only in the capability table, which is what the setting is an exception to', () => {
    // The setting is a shop-level grant on top of the table, deliberately not a capability: giving SUPERVISOR
    // `see_cost` would make cost unconditional for the role and contradict "only if the Admin enables it", and
    // `permission-matrix.test.ts` proves the Admin-only set is still the Admin-only set.
    expect(rolesWith('see_cost')).toEqual(['ADMIN'])
    expect(ADMIN_ONLY_CAPABILITIES).toContain('see_cost')
  })

  it('answers no for a role nobody recognises, whatever the setting says', () => {
    // `resolveRole` answers null for a value that is not a role, and null holds nothing — including a cost figure. A
    // permissive default here would send buying prices to a role the product has never heard of.
    expect(maySeeCost(null, false)).toBe(false)
    expect(maySeeCost(null, true)).toBe(false)
  })

  it('never treats the deprecated stored value as the role the setting names', () => {
    // A legacy CASHIER row resolves to USER, which the brief says cannot see cost. It must not be mistaken for the
    // other non-Admin role, the one the setting is about.
    expect(resolveRole('CASHIER')).toBe('USER')
    expect(maySeeCost(resolveRole('CASHIER'), true)).toBe(false)
  })
})
