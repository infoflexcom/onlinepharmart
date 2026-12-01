import { describe, expect, it } from 'vitest'
import { getCurrency } from '@shared/currency/catalog'
import { defaultDisplayOptions } from '@shared/currency/money'
import { defaultPermissions } from '@shared/auth/policy'
import type { InfoflexBridge } from '@shared/bridge'
import type { AssignableRole, UserPermissions } from '@shared/auth/types'
import { createPreviewBridge } from './preview-bridge'

/**
 * The browser preview is a second implementation of the same product, and nothing compares the two. So a gate that the
 * licensed host asks for and the preview forgets is not a hypothetical: it is a demo that offers an act the shop would
 * be refused, and the demo is what a prospective shop is shown first.
 *
 * These are the two families that had drifted. The licensed host gates every cashier-shift, cash-drawer and
 * report-export channel through `requireReportsAccess`, which asks the policy table for the `reports` page; the preview
 * asked only whether anybody was signed in. A USER — who may not read a report at all — could open a shift and export a
 * day's summary in the preview. The approval lists and the shop settings were further out still: the host asks for a
 * session, and the preview asked for nothing, so they answered with no user signed in whatsoever.
 *
 * The refusals asserted here are the host's own sentences, character for character. Two hosts that refuse the same act
 * in different words teach a person that one of them is broken.
 */

const CURRENCY = getCurrency('NGN')!
const DISPLAY = defaultDisplayOptions(CURRENCY)
const PASSWORD = 'Preview#Pass1'

/** What `UserService.requirePageAccess` throws, and what the preview's own page gates already threw. */
const PAGE_REFUSAL = 'You do not have permission to open this page.'
/** What the host's `requireSignedIn` throws, and what the preview's `getActiveUser` already threw. */
const SESSION_REFUSAL = 'Your session has expired. Sign in again.'

const DAY = { period: 'DAY', date: '2026-11-17' } as const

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
    { role: 'SUPERVISOR', username: 'sade', fullName: 'Supervisor Sade' },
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

/**
 * The four acts the host gates on the `reports` page. Each is called with an id or a section that cannot succeed, so
 * what comes back is whichever gate fired first: a role refusal proves the gate is there, and any other refusal proves
 * the role got past it.
 */
function reportActs(bridge: InfoflexBridge) {
  return {
    openShift: () => bridge.openCashierShift({ openingFloat: '0' }),
    closeShift: () => bridge.closeCashierShift({ shiftId: 'shift-that-is-not-there', countedCash: '0' }),
    drawerEvent: () => bridge.recordCashDrawerEvent({ shiftId: 'shift-that-is-not-there', type: 'PAID_IN', amount: '0', note: '' }),
    exportSummary: () => bridge.exportReportCsv({ ...DAY, section: 'summary' }),
  }
}

describe('the reports page in the browser preview', () => {
  it('refuses a role the licensed host refuses, on every act that page carries', async () => {
    const bridge = await shopWithEveryRole()
    // A USER may not read a report and a SUPERVISOR holds no `view_reports`, so neither may open the page — and every
    // act behind it is refused for that reason, before the act is looked at.
    for (const username of ['chidi', 'sade']) {
      await signInAs(bridge, username)
      const acts = reportActs(bridge)
      for (const [name, act] of Object.entries(acts)) {
        await expect(act(), `${username} / ${name}`).rejects.toThrow(PAGE_REFUSAL)
      }
    }
  })

  it('lets an Account through the same gate, and stops it later for a reason that is not the role', async () => {
    const bridge = await shopWithEveryRole()
    await signInAs(bridge, 'bola')
    const acts = reportActs(bridge)
    // The Account holds `view_reports`, so it passes the page and reaches the act. Each of these refusals is about the
    // shift that does not exist, which is the proof that the role was not what stopped it.
    await expect(acts.closeShift()).rejects.toThrow('This cashier shift is no longer open.')
    await expect(acts.drawerEvent()).rejects.toThrow('Drawer events can be recorded only on an open shift.')
    // And the summary export, which needs nothing but the page, simply succeeds.
    await expect(acts.exportSummary()).resolves.toMatch(/Store/u)
  })

  it('refuses a cashier shift to a USER before the edition does, so the two refusals never get confused', async () => {
    const bridge = await shopWithEveryRole()
    await signInAs(bridge, 'chidi')
    // The preview runs in the PHARMACY edition, where shifts do not exist at all. The host still answers the role
    // question first — `requireReportsAccess` runs before the service — so the preview must too. A USER told "shifts are
    // a Supermarket thing" would learn the wrong reason for the refusal.
    await expect(reportActs(bridge).openShift()).rejects.toThrow(PAGE_REFUSAL)
    // The Account, who may open the page, is the one who hears about the edition.
    await signInAs(bridge, 'bola')
    await expect(reportActs(bridge).openShift()).rejects.toThrow('Cashier shifts are available only in a Supermarket edition.')
  })

  it('keeps the day close behind the same two layers the host puts it behind', async () => {
    const bridge = await shopWithEveryRole()
    await signInAs(bridge, 'chidi')
    // The host gates the channel on the reports page and the service gates the act on the Admin, so a USER hears about
    // the page and an Account hears about the Admin. Both are refusals; only the reason differs, and the reason is the
    // thing a person acts on.
    await expect(bridge.closeReportingDay({ businessDate: '2026-11-17', countedCash: '0' })).rejects.toThrow(PAGE_REFUSAL)
    await signInAs(bridge, 'bola')
    await expect(bridge.closeReportingDay({ businessDate: '2026-11-17', countedCash: '0' })).rejects.toThrow('This action is restricted to the Admin.')
  })
})

describe('a preview with nobody signed in', () => {
  it('answers the approval lists with a session refusal instead of the queue', async () => {
    // A fresh bridge has never had a user. The host's three approval channels all begin with `requireSignedIn`, so the
    // preview's must too: an approval queue is money somebody asked to spend.
    const bridge = createPreviewBridge()
    await expect(bridge.listPendingApprovals()).rejects.toThrow(SESSION_REFUSAL)
    await expect(bridge.listRecentApprovals()).rejects.toThrow(SESSION_REFUSAL)
    await expect(bridge.pendingApprovalCount()).rejects.toThrow(SESSION_REFUSAL)
  })

  it('answers the shop settings with a session refusal instead of the settings', async () => {
    // The host asks for a session before it hands over the shop's own details — its name, its address, its currency and
    // the supervisor setting that decides what a Supervisor is shown.
    const bridge = createPreviewBridge()
    await expect(bridge.getShopSettings()).rejects.toThrow(SESSION_REFUSAL)
  })

  it('still hands the settings to somebody who is signed in', async () => {
    const bridge = await shopWithEveryRole()
    await signInAs(bridge, 'sade')
    // The gate is a session, not a role: every signed-in person can read the shop's own profile, as in the host.
    await expect(bridge.getShopSettings()).resolves.toMatchObject({ profile: { name: 'Harbor Health' } })
  })
})
