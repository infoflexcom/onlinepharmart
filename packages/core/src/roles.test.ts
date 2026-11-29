import { describe, expect, it } from 'vitest'
import { LEGACY_ROLE_ALIASES, ROLES, ROLE_LABELS, STORED_ROLES, isRole, resolveRole, roleLabel } from './roles'

/**
 * The role vocabulary, tested where it lives.
 *
 * `vitest.config.ts` includes this package's test files because it is meant to be loadable by anything,
 * including a client that never sees this repo's `src/` — but until now nothing tested it directly, and every role rule
 * in it was pinned only through a consumer. That is why the same rule kept getting written out again beside each use:
 * there was no test to point at when somebody asked whether the alias resolution was already handled somewhere.
 *
 * Two things are asserted here. `resolveRole`, which the whole product now reads roles through, including the answer for
 * a value nobody recognises. And the *name* of each role, which seven places were spelling for themselves — the shell's
 * sidebar called a signed-in Account "Cashier", the demo panel called every non-Supervisor "Cashier", the phone called a
 * User "Cashier" while the desktop's seats screen called the same person "User", and two message builders fell through
 * to a name for a role they had not been given, one of them "Admin".
 */

describe('resolveRole', () => {
  it('passes the four roles through unchanged', () => {
    for (const role of ROLES) {
      expect(resolveRole(role), role).toBe(role)
      expect(isRole(role), role).toBe(true)
    }
  })

  it('resolves every deprecated stored value to the role it became', () => {
    for (const [alias, role] of Object.entries(LEGACY_ROLE_ALIASES)) {
      expect(resolveRole(alias), alias).toBe(role)
      // And the alias is not itself a role: it may be stored by an old shop, but nothing may be sized, labelled or
      // granted a capability under it.
      expect(isRole(alias), alias).toBe(false)
    }
  })

  it('answers for every value the users.role column can hold', () => {
    // The column's CHECK and this list are the same five values. Written out rather than derived from STORED_ROLES, so
    // a role added to the column without being added here fails this test instead of passing silently.
    expect([...STORED_ROLES].sort()).toEqual(['ACCOUNT', 'ADMIN', 'CASHIER', 'SUPERVISOR', 'USER'])
    for (const stored of STORED_ROLES) expect(resolveRole(stored), stored).not.toBeNull()
  })

  it('answers null for a value nobody recognises, rather than guessing one', () => {
    // This is the whole point of the function's contract: a caller must decide what an unknown role means. Anything
    // returned instead would be a privilege the value was never granted — including the least privileged role, which
    // would let an unrecognised value sign in on a client PC and see a till.
    for (const value of ['MANAGER', '', 'admin', 'Admin', 'OWNER', 'user ', 'CASHIERS', null, undefined, 3, {}, []]) {
      expect(resolveRole(value), String(value)).toBeNull()
    }
  })

  it('is case-sensitive, because the column stores upper-case values', () => {
    expect(resolveRole('admin')).toBeNull()
    expect(resolveRole('ADMIN')).toBe('ADMIN')
  })
})

describe('the name each role is shown as', () => {
  it('has exactly one name per role, and none for anything else', () => {
    // A role added to the vocabulary without a name fails the compiler (the record is keyed by Role) and this test, so
    // the next role this product adds cannot reach a screen unnamed.
    expect(Object.keys(ROLE_LABELS).sort()).toEqual([...ROLES].sort())
    for (const role of ROLES) {
      expect(ROLE_LABELS[role], role).toBeTruthy()
      expect(roleLabel(role), role).toBe(ROLE_LABELS[role])
    }
  })

  it('names no two roles the same, so a screen cannot show a role that is not the one held', () => {
    const labels = ROLES.map((role) => ROLE_LABELS[role])
    expect(new Set(labels).size, labels.join(', ')).toBe(labels.length)
  })

  it('does not name a live role by the word the vocabulary retired', () => {
    // "Cashier" was the pre-split name for the person at the till. It became two roles, ACCOUNT and USER, so it is no
    // longer the name of either. It survives in the product as an ordinary English word — the receipt and audit tables
    // have a "Cashier" column meaning whoever rang the sale up — and that is not a role label and is not touched here.
    for (const role of ROLES) {
      expect(ROLE_LABELS[role], role).not.toMatch(/cashier/ui)
    }
  })

  it('names the four roles as the seats screen and the setup wizard already did', () => {
    // Written out, not derived: these four words are what the screens that were already right show, and what the three
    // that were wrong now agree with.
    expect(ROLE_LABELS).toEqual({ ADMIN: 'Admin', ACCOUNT: 'Account', USER: 'User', SUPERVISOR: 'Supervisor' })
  })

  it('names a legacy stored value as the role it resolves to', () => {
    expect(roleLabel('CASHIER')).toBe(ROLE_LABELS.USER)
    expect(roleLabel('CASHIER'), 'and never the retired word').toBe('User')
  })

  it('refuses to name a value that is not a role, instead of inventing a name for it', () => {
    // Two of the seven spellings this replaced did invent one: a message builder in the seats screen fell through to
    // "Admin" and one in the seats service to "Supervisor", so a role neither had been given was reported as a role it
    // was not. There is no honest name for a value nobody recognises, and saying so is the same decision
    // `TeamService.toSeat` makes about a seat: a screen may leave a person out, it may not make one up.
    for (const value of ['MANAGER', '', 'cashier', null, undefined]) {
      expect(() => roleLabel(value), String(value)).toThrow(/no name/u)
    }
  })
})
