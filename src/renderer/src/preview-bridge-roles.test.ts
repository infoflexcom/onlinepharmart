import { describe, expect, it } from 'vitest'
import { getCurrency } from '@shared/currency/catalog'
import { defaultDisplayOptions } from '@shared/currency/money'
import { defaultPermissions } from '@shared/auth/policy'
import type { InfoflexBridge } from '@shared/bridge'
import type { AssignableRole, UserPermissions } from '@shared/auth/types'
import { isAssignableRole } from '@shared/auth/types'
import { createPreviewBridge } from './preview-bridge'

/**
 * Two role gates in the browser preview that were written out rather than read from the rule that owns them.
 *
 * The preview is a second implementation of the product — it exists so a person can use the screens without a Windows
 * machine — and a second implementation is a second chance to state a rule wrongly. Both of these stated one wrongly,
 * and both named the deprecated `CASHIER` alias while doing it, which is how they came to disagree with the host.
 *
 * `resolveApproval` refused only a `CASHIER` and let an ACCOUNT, a USER and a SUPERVISOR through, while its own refusal
 * said "Only an Admin can decide this request." The host makes every kind of request Admin-only. This is the sibling of
 * the returns decision the preview also got wrong, and it was missed when that one was fixed.
 *
 * `recordPosReceiptPrint` restated the print gate as `ADMIN || ACCOUNT || CASHIER`. That happens to refuse the right
 * people for the three roles a shop can create, but it is a copy of `print_documents` — held by the Admin and an Account
 * and nobody else — and the copy admits an alias the real gate resolves away, so a legacy `CASHIER` row would print in
 * the preview and be refused by the installed product.
 *
 * Both are now derived, and both are asserted per role rather than for one convenient role.
 */

const CURRENCY = getCurrency('NGN')!
const DISPLAY = defaultDisplayOptions(CURRENCY)
const PASSWORD = 'Preview#Pass1'

const ADMIN_ONLY = 'Only an Admin can decide this request.'

/** A shop with the Admin who set it up and one person in each of the other three roles. */
async function shopWithEveryRole(): Promise<InfoflexBridge> {
  const bridge = createPreviewBridge()
  await bridge.completeFirstRun({
    admin: { fullName: 'Ada Admin', username: 'admin', password: PASSWORD, confirmPassword: PASSWORD },
    profile: { name: 'Harbor Health', address: '12 Dock Road, Lagos', phone: '+234 1 555 0100' },
    currency: CURRENCY, display: DISPLAY, currencyConfirmed: true,
  })
  await bridge.login({ username: 'admin', password: PASSWORD })
  const people: Array<{ role: AssignableRole; username: string; fullName: string }> = [
    { role: 'ACCOUNT', username: 'bola', fullName: 'Bola Account' },
    { role: 'USER', username: 'chidi', fullName: 'Chidi User' },
    { role: 'SUPERVISOR', username: 'sade', fullName: 'Sade Supervisor' },
  ]
  for (const person of people) {
    await bridge.createUser({
      fullName: person.fullName, username: person.username, password: PASSWORD, confirmPassword: PASSWORD,
      role: person.role, permissions: defaultPermissions(person.role) as UserPermissions,
    })
  }
  return bridge
}

async function signInAs(bridge: InfoflexBridge, username: string): Promise<void> {
  await bridge.login({ username, password: PASSWORD })
}

describe('deciding an approval request in the browser preview', () => {
  it('refuses every role but the Admin, before it looks at the request', async () => {
    const bridge = await shopWithEveryRole()
    for (const username of ['bola', 'chidi', 'sade']) {
      await signInAs(bridge, username)
      // The role is answered first, so a refusal here is about the person and not about the request being missing.
      // Nothing in the preview ever raises a request, so this is the only way the gate can be reached at all — and the
      // reason it matters anyway: the moment the preview learns to raise one, the gate is already right.
      await expect(bridge.resolveApproval('apr-1', 'APPROVE')).rejects.toThrow(ADMIN_ONLY)
    }
  })

  it('lets the Admin through the role gate, and refuses them on the request instead', async () => {
    const bridge = await shopWithEveryRole()
    await signInAs(bridge, 'admin')
    // Not the role refusal: the Admin is past the gate and is told the truth about the request. Asserting the *other*
    // message is what proves the gate opened rather than that something threw.
    await expect(bridge.resolveApproval('apr-1', 'APPROVE')).rejects.not.toThrow(ADMIN_ONLY)
    await expect(bridge.resolveApproval('apr-1', 'APPROVE')).rejects.toThrow('This request was already decided.')
  })

  it('tells somebody who has signed out that their session is gone, not that they may not decide', async () => {
    // `getActiveUser` throws before any role is asked about, so a signed-out person gets the session message. Worth
    // pinning because the gate used to test `!user` as well, a branch that could not run: the refusal a signed-out
    // person saw was "Only an Admin can decide this request.", which is a different fact from "you are not signed in".
    const bridge = createPreviewBridge()
    await bridge.completeFirstRun({
      admin: { fullName: 'Ada Admin', username: 'admin', password: PASSWORD, confirmPassword: PASSWORD },
      profile: { name: 'Harbor Health', address: '12 Dock Road, Lagos', phone: '+234 1 555 0100' },
      currency: CURRENCY, display: DISPLAY, currencyConfirmed: true,
    })
    await bridge.logout()
    await expect(bridge.resolveApproval('apr-1', 'APPROVE')).rejects.toThrow(/session has expired/iu)
  })
})

describe('creating an account in the browser preview', () => {
  it('refuses the deprecated alias with the sentence the host uses', async () => {
    const bridge = await shopWithEveryRole()
    await signInAs(bridge, 'admin')
    await expect(bridge.createUser({
      fullName: 'Legacy Person', username: 'legacy', password: PASSWORD, confirmPassword: PASSWORD,
      role: 'CASHIER' as AssignableRole, permissions: defaultPermissions('USER') as UserPermissions,
    })).rejects.toThrow('Choose a valid user role.')
    // Refused means not created: the preview keeps its own account map, so a validation that threw after storing the
    // person would leave the row it was meant to stop.
    const people = await bridge.listUsers()
    expect(people.map((person) => person.username)).not.toContain('legacy')
  })

  it('refuses a role nobody recognises rather than storing it', async () => {
    const bridge = await shopWithEveryRole()
    await signInAs(bridge, 'admin')
    await expect(bridge.createUser({
      fullName: 'Nobody At All', username: 'nobody', password: PASSWORD, confirmPassword: PASSWORD,
      role: 'MANAGER' as AssignableRole, permissions: defaultPermissions('USER') as UserPermissions,
    })).rejects.toThrow('Choose a valid user role.')
    expect((await bridge.listUsers()).map((person) => person.username)).not.toContain('nobody')
  })

  it('holds nobody the preview cannot have created', async () => {
    // What makes the print gate's alias branch unreachable rather than merely unlikely: every account in the preview
    // arrived through `createUser`, and it now refuses the alias, so no row in the demo can hold a role the installed
    // product would resolve away.
    const bridge = await shopWithEveryRole()
    await signInAs(bridge, 'admin')
    const roles = (await bridge.listUsers()).map((person) => person.role)
    expect(roles).not.toContain('CASHIER')
    for (const role of roles) expect(isAssignableRole(role), String(role)).toBe(true)
  })
})

describe('printing from the browser preview', () => {
  it('refuses a User, who holds no print capability', async () => {
    const bridge = await shopWithEveryRole()
    await signInAs(bridge, 'chidi')
    // A bogus id is enough: the role is answered before the receipt is looked for, so what comes back is about the role.
    await expect(bridge.recordPosReceiptPrint('999', 'THERMAL_80')).rejects.toThrow(/cannot print documents/iu)
  })

  it('lets an Account past the role gate, which is the only role besides the Admin that can print', async () => {
    const bridge = await shopWithEveryRole()
    await signInAs(bridge, 'bola')
    await expect(bridge.recordPosReceiptPrint('999', 'THERMAL_80')).rejects.not.toThrow(/cannot print documents/iu)
    // Past the gate and refused on the receipt, which does not exist. This is the proof the gate opened.
    await expect(bridge.recordPosReceiptPrint('999', 'THERMAL_80')).rejects.toThrow(/could not be found/iu)
  })

  it('refuses a Supervisor one layer earlier, at the till page they cannot open', async () => {
    const bridge = await shopWithEveryRole()
    await signInAs(bridge, 'sade')
    // A Supervisor has no `pos` page in any edition, so the page gate answers first and the role gate is never reached.
    // Two different refusals for two different reasons, and a reader deserves to know which one they are looking at.
    await expect(bridge.recordPosReceiptPrint('999', 'THERMAL_80')).rejects.not.toThrow(/cannot print documents/iu)
  })

  it('lets the Admin print', async () => {
    const bridge = await shopWithEveryRole()
    await signInAs(bridge, 'admin')
    await expect(bridge.recordPosReceiptPrint('999', 'THERMAL_80')).rejects.not.toThrow(/cannot print documents/iu)
  })
})
