import { describe, expect, it } from 'vitest'
import { authorize, ipcKey, resolveRole, type Role } from '../../../packages/core/src/index'
import { getCurrency } from '@shared/currency/catalog'
import { defaultDisplayOptions } from '@shared/currency/money'
import { defaultPermissions } from '@shared/auth/policy'
import type { InfoflexBridge } from '@shared/bridge'
import type { AssignableRole, UserPermissions } from '@shared/auth/types'
import { createPreviewBridge } from './preview-bridge'

/**
 * The browser preview is a second implementation of the product, and until now nothing compared the two. Each round
 * that looked found something: an inventory call gated on the wrong page, five report acts with no page gate at all,
 * four methods that answered with nobody signed in. Every one of those was found by reading two files side by side,
 * which is a thing a person does once and then stops doing.
 *
 * This is the same comparison as a test, and it does not read either file. It asks the table the licensed host's IPC
 * layer actually asks — `authorize(ipcKey(channel), role, signedIn)`, the very call `src/main/ipc.ts` makes before it
 * invokes a handler — and then drives the preview as that role and compares. Adding a channel gate on the host and
 * forgetting the demo now fails here, and so does the reverse.
 *
 * Both directions are asserted on purpose. A demo that offers an act the shop would be refused is the dangerous one,
 * and it is what this found: a USER completing a sale, which `ipc:pos:complete-sale` gates on `take_payment` with the
 * note "Finalising takes money, which a USER may not do. This is the phase's sharpest rule." A demo that refuses an act
 * the shop allows is the safe direction but still a lie about the product, so it is reported too.
 *
 * One thing this cannot see, and the reason it covers channels rather than claiming to cover the product: the host has
 * a *third* gate behind the controller, in the service. `ipc:users:list` permits an Admin and a Supervisor, but
 * `UserService.listUsers` calls `requireActiveAdmin`, so the effective answer is Admin-only and the preview's
 * `requireAdmin()` is right. Where the two halves of the host disagree, this test follows the channel, which is the
 * half the demo can be compared against without importing the host.
 */

const CURRENCY = getCurrency('NGN')!
const DISPLAY = defaultDisplayOptions(CURRENCY)
const PASSWORD = 'Preview#Pass1'
const DAY = { period: 'DAY', date: '2026-11-17' } as const

/**
 * What a *gate* says, as distinct from what an *act* says. Three wordings are in use — the flat channel refusal the
 * host's IPC layer gives every channel so a caller cannot learn which role it would take, the page sentence, and the
 * expired session — and each host has its own variant of the second ("this page", "the Returns page", "Reports").
 * Matching the shared part of all of them keeps this from having to be updated every time a sentence is worded better.
 */
const GATE_REFUSAL = /(permission to open|permission to audit|restricted to the Admin|session has expired)/u

const PEOPLE: ReadonlyArray<{ role: Role; username: string }> = [
  { role: 'ADMIN', username: 'admin' },
  { role: 'ACCOUNT', username: 'bola' },
  { role: 'USER', username: 'chidi' },
  { role: 'SUPERVISOR', username: 'sade' },
]

/**
 * The channels under comparison. Every call is chosen to fail *after* the gate and *before* it can change anything —
 * a product that does not exist, a shift that is not open, a read-only question — so that the four roles can share one
 * shop in one test without the first of them leaving the rest something different to find.
 */
const CHANNELS: ReadonlyArray<{ channel: string; call: (bridge: InfoflexBridge, role: Role) => Promise<unknown> }> = [
  // The ones this round found the demo offering to people the product refuses.
  { channel: 'pos:complete-sale', call: (bridge, role) => bridge.completePosSale({
    idempotencyKey: `agreement-${role}`, saleType: 'RETAIL',
    items: [{ productId: 'no-such-product', quantity: '1' }], payments: [],
  }) },
  { channel: 'inventory:consume-fefo', call: (bridge) => bridge.consumeStockFEFO({
    productId: 'no-such-product', expectedProductVersion: 1, expectedStockVersion: 1, quantity: '1', reference: 'agreement',
  }) },
  { channel: 'inventory:stocktake-report', call: (bridge) => bridge.getStocktakeVarianceReport() },
  { channel: 'license:check-in-now', call: (bridge) => bridge.checkInLicense() },
  { channel: 'pos:can-make-wholesale-sale', call: (bridge) => bridge.canMakeWholesaleSale() },
  { channel: 'approvals:list-pending', call: (bridge) => bridge.listPendingApprovals() },
  { channel: 'approvals:list-recent', call: (bridge) => bridge.listRecentApprovals() },
  { channel: 'approvals:pending-count', call: (bridge) => bridge.pendingApprovalCount() },
  // Controls: gates earlier rounds put right. If this test only covered the defects it would not notice a regression.
  { channel: 'inventory:get-overview', call: (bridge) => bridge.getInventoryOverview('') },
  { channel: 'reports:get-accounting', call: (bridge) => bridge.getAccountingReport(DAY) },
  { channel: 'reports:export-csv', call: (bridge) => bridge.exportReportCsv({ ...DAY, section: 'summary' }) },
  { channel: 'reports:open-cashier-shift', call: (bridge) => bridge.openCashierShift({ openingFloat: '0' }) },
]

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

describe('the demo and the licensed host answer one channel the same way', () => {
  for (const { channel, call } of CHANNELS) {
    it(`agrees about ipc:${channel}, for every role`, async () => {
      const bridge = await shopWithEveryRole()
      for (const { role, username } of PEOPLE) {
        await bridge.login({ username, password: PASSWORD })
        // The host's own question, from the host's own table, with the role resolved the way the IPC layer resolves it.
        const host = authorize(ipcKey(channel), resolveRole(role), true)
        let refusal: string | null = null
        try {
          await call(bridge, role)
        } catch (error) {
          refusal = (error as Error).message
        }
        const demoGated = refusal !== null && GATE_REFUSAL.test(refusal)
        expect(demoGated,
          `${role} on ipc:${channel}: the host ${host.allowed ? 'allows' : `refuses (${host.reason})`}, `
          + `the demo ${refusal === null ? 'allowed it' : `said "${refusal}"`}`).toBe(!host.allowed)
      }
    })
  }

  it('covers every role the product has, so the sweep cannot pass by omission', () => {
    expect(PEOPLE.map((person) => person.role).sort()).toEqual(['ACCOUNT', 'ADMIN', 'SUPERVISOR', 'USER'])
    // And the comparison is not vacuous: some channel must be refused to somebody, or the test above proves nothing.
    const refused = CHANNELS.filter(({ channel }) => PEOPLE.some(({ role }) => !authorize(ipcKey(channel), role, true).allowed))
    expect(refused.length, 'no channel in the list refuses anybody').toBeGreaterThan(CHANNELS.length / 2)
  })
})
