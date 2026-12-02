import { describe, expect, it } from 'vitest'
import { getCurrency } from '@shared/currency/catalog'
import { defaultDisplayOptions } from '@shared/currency/money'
import { defaultPermissions } from '@shared/auth/policy'
import { rolesWith } from '../../../packages/core/src/index'
import type { InfoflexBridge } from '@shared/bridge'
import { createPreviewBridge } from './preview-bridge'

/**
 * Who the day's audit offers as an account.
 *
 * The audit screen's account dropdown is the list of people whose till the Admin can select, and on the installed
 * product that list is derived from **activity**: `DailyAuditService.readAccountOptions` unions the day's completed
 * sales, the day's cashier shifts and the day's debtor payments, and returns the people those rows name. No role is
 * consulted, because none needs to be — the three activities that can put a person in that union are `take_payment`,
 * `do_cash_count` and `record_debtor_payment`, and all three are held by exactly two roles.
 *
 * The preview has no per-day activity to derive from, so it builds the same list from its own users instead, and it
 * filtered them by role to stand in for the activity. The filter it chose named three roles: Admin, Account and
 * Supervisor. A Supervisor is not one of the two that hold any of those three capabilities, so the demo offered an
 * account the installed product can never list — a Supervisor with zero transactions and zero sales, selectable as
 * though they had run a till that day. This is the dangerous direction for a demo to be wrong in: it shows a shop
 * something the product would refuse to show them.
 *
 * So the filter now asks the table for the three capabilities the host's union depends on, rather than naming roles.
 * These tests assert both halves: that a Supervisor is not offered, and that the people who can be are.
 */

const CURRENCY = getCurrency('NGN')!
const DISPLAY = defaultDisplayOptions(CURRENCY)
const PASSWORD = 'Audit#Pass1'

/** A shop with one person in each of the four roles, signed in as the Admin who audits the day. */
async function shopWithOneOfEachRole(): Promise<InfoflexBridge> {
  const bridge = createPreviewBridge()
  await bridge.completeFirstRun({
    admin: { fullName: 'Ada Admin', username: 'admin', password: PASSWORD, confirmPassword: PASSWORD },
    profile: { name: 'Harbor Health', address: '12 Dock Road, Lagos', phone: '+234 1 555 0100' },
    currency: CURRENCY,
    display: DISPLAY,
    currencyConfirmed: true,
  })
  await bridge.login({ username: 'admin', password: PASSWORD })
  for (const [username, role] of [
    ['sade', 'SUPERVISOR'],
    ['bisi', 'ACCOUNT'],
    ['amaka', 'USER'],
  ] as Array<[string, 'SUPERVISOR' | 'ACCOUNT' | 'USER']>) {
    await bridge.createUser({
      fullName: `${username} Test`, username, password: PASSWORD, confirmPassword: PASSWORD, role,
      permissions: defaultPermissions(role),
    })
  }
  return bridge
}

describe('the accounts the day audit offers', () => {
  it('offers the people who can run a till, and not the one role that cannot', async () => {
    const bridge = await shopWithOneOfEachRole()
    const report = await bridge.getDayAudit({ businessDate: '2026-03-04' })

    const usernames = report.accounts.map((account) => account.username).sort()
    // The Admin and the Account. Not `sade`, who audits the day but cannot appear in it, and not `amaka`, who may
    // build an order and may not take the money, count a drawer or receive a debtor payment.
    expect(usernames, 'the audit offers an account the installed product could never list').toEqual(['admin', 'bisi'])
  })

  it('asks the table which roles can appear, rather than keeping its own list of them', async () => {
    const bridge = await shopWithOneOfEachRole()
    const report = await bridge.getDayAudit({ businessDate: '2026-03-04' })

    // The three activities the installed product's union depends on, asked of the table here as well as there. The
    // literal `['admin', 'bisi']` above is what the answer is today; this is why it is that answer, and it moves if a
    // role ever gains one of the three — which is the whole reason the filter asks instead of naming.
    const usernameOf = { ADMIN: 'admin', SUPERVISOR: 'sade', ACCOUNT: 'bisi', USER: 'amaka' } as const
    const mayAppear = new Set([
      ...rolesWith('take_payment'),
      ...rolesWith('do_cash_count'),
      ...rolesWith('record_debtor_payment'),
    ])
    const expected = [...mayAppear].map((role) => usernameOf[role]).sort()
    expect(report.accounts.map((account) => account.username).sort()).toEqual(expected)
  })

  it('still offers an account that did nothing that day, which is what makes the list selectable', async () => {
    const bridge = await shopWithOneOfEachRole()
    const report = await bridge.getDayAudit({ businessDate: '2026-03-04' })

    const bisi = report.accounts.find((account) => account.username === 'bisi')
    // The preview has no activity for this date, so the counts are zero. The person is still offered: an Admin
    // choosing a till to look at must be able to choose one that took nothing, and see that it took nothing.
    expect(bisi, 'an Account who did nothing is still an account').toBeDefined()
    expect(bisi!.transactions).toBe(0)
    expect(bisi!.salesMinor).toBe(0n)
  })

  it('refuses the audit itself to a role that may not open it, before any list is built', async () => {
    const bridge = await shopWithOneOfEachRole()
    await bridge.login({ username: 'amaka', password: PASSWORD })
    // A USER holds no `view_audit`, so the screen is refused rather than shown an empty list. Paired with the two
    // above so that "no Supervisor in the accounts" cannot pass by the whole report being refused.
    await expect(bridge.getDayAudit({ businessDate: '2026-03-04' })).rejects.toThrow(/permission to audit/u)
  })
})
