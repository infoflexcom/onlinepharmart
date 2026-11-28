// @vitest-environment jsdom
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getCurrency } from '@shared/currency/catalog'
import { defaultDisplayOptions, formatMoney } from '@shared/currency/money'
import { DEFAULT_OPERATIONAL_SETTINGS } from '@shared/shop/types'
import type { BootstrapData } from '@shared/shop/types'
import type { InfoflexBridge } from '@shared/bridge'
import type { PublicUser } from '@shared/auth/types'
import type { ApprovalRequestView } from '@shared/approvals/types'
import type {
  RequestReturnInput,
  ResolveReturnApprovalResult,
  ReturnApprovalDecision,
  ReturnRecord,
  ReturnSaleRecord,
} from '@shared/returns/types'
import { can } from '../../../../packages/core/src/capabilities'
import { authorize } from '../../../../packages/core/src/policy'
import { resolveRole } from '../../../../packages/core/src/roles'
import { STORED_ROLES } from '../../../../packages/core/src/roles'
import { pagesForRole } from '@shared/auth/policy'
import { ReturnsWorkspace } from './ReturnsWorkspace'

/**
 * The returns screen, mounted into a real DOM.
 *
 * The money and the stock are tested where they live — `return-service.test.ts` for what a return does and who may
 * decide one, `approval-queue-service.test.ts` for the queue, `permission-matrix.test.ts` for who may reach the page.
 * What this file adds is the half none of those can see: **what the screen offers, and what it tells the person
 * standing at it**.
 *
 * That half is where this screen was wrong. `ReturnService.resolveApproval` refuses everybody but the Admin — "Only the
 * Admin can approve a return above the requester's limit" — and the IPC policy row agrees, and the queue's own resolver
 * table agrees. The screen did not: it handed a Supervisor a whole approval section with live Approve and Reject
 * buttons, told the cashier who raised a return to wait for "an Admin or Supervisor", and described the queue as
 * decided by "an Admin or Supervisor" in one sentence and Admin-only in the next. The Supervisor role became audit-only
 * when the product split into Server and clients; the screen kept the older answer.
 *
 * So the first group of tests here asks one question of every role the database can hold: does this screen offer a
 * control the Server would refuse? The expectation is derived from the capability set and the policy row the host
 * enforces, and also written out for the role that regressed, because a derived expectation alone would stay green if
 * both the screen and the rule moved together.
 */

const CURRENCY = getCurrency('NGN')!
const DISPLAY = defaultDisplayOptions(CURRENCY)
const STORE = { name: 'Harbor Health', address: '12 Dock Road, Lagos', phone: '+234 1 555 0100' }
const CREATED = '2026-11-17T09:00:00.000Z'

interface Bridge extends Pick<InfoflexBridge,
  'listReturns' | 'findSaleForReturn' | 'createReturn' | 'getReturnDocument' | 'recordReturnPrint'
  | 'resolveReturnApproval' | 'listPendingApprovals' | 'listRecentApprovals' | 'resolveApproval'> {}

function bootstrap(): BootstrapData {
  return {
    settings: {
      profile: STORE, currency: CURRENCY, display: DISPLAY, setupComplete: true, currencyConfirmed: true,
      currencyLocked: false, operational: { ...DEFAULT_OPERATIONAL_SETTINGS },
    },
    appInfo: { productName: 'Infoflex', appVersion: '0.1.0', runtime: 'desktop' },
    setupContext: { edition: 'BOTH' },
  } as unknown as BootstrapData
}

function permissions(overrides: Partial<PublicUser['permissions']> = {}): PublicUser['permissions'] {
  return {
    allowWholesale: false, maxDiscountBasisPoints: 0, allowCreditSales: false, returnLimitMinor: 5_000n,
    ...overrides,
  }
}

function user(role: PublicUser['role'], id = `user-${role.toLowerCase()}`): PublicUser {
  return { id, fullName: `${role} Person`, username: id, role, isActive: true, isLocked: false, permissions: permissions() }
}

function saleItem(overrides: Partial<ReturnSaleRecord['items'][number]> = {}): ReturnSaleRecord['items'][number] {
  return {
    saleItemId: 'si-1', productId: 'p-1', sku: 'VC-500', description: 'Vitamin C 500mg', unit: 'pack',
    quantityMilli: 2_000n, returnedQuantityMilli: 0n, returnableQuantityMilli: 2_000n, unitPriceMinor: 20_000n,
    grossTotalMinor: 40_000n, manualDiscountMinor: 0n, promotionDiscountMinor: 0n, loyaltyDiscountMinor: 0n,
    lineTotalMinor: 40_000n, expiryTracked: false, batches: [],
    ...overrides,
  }
}

function sale(overrides: Partial<ReturnSaleRecord> = {}): ReturnSaleRecord {
  return {
    saleId: 900, receiptNumber: 'R-0000000900', createdAt: CREATED, cashier: 'Ada Cashier', currency: CURRENCY,
    display: DISPLAY, store: STORE, customer: null, totalMinor: 40_000n, promotionDiscountMinor: 0n,
    loyaltyDiscountMinor: 0n, loyaltyPointsEarned: 0, loyaltyPointsRedeemed: 0, items: [saleItem()],
    returnWindowDays: 7, withinReturnWindow: true, remainingWindowMilliseconds: 86_400_000,
    ...overrides,
  }
}

function returnRecord(overrides: Partial<ReturnRecord> = {}): ReturnRecord {
  return {
    id: 71, returnNumber: 'RT-00000071', saleId: 900, receiptNumber: 'R-0000000900', status: 'PENDING',
    reason: 'CUSTOMER_CHANGED_MIND', reasonNote: '', type: 'REFUND', refundMethod: 'CASH', paymentReference: '',
    // Raised by somebody else: a return the signed-in person raised has its decision buttons held, which is its own
    // test below and must not be the default state of every fixture.
    createdAt: CREATED, cashierId: 'user-user', cashier: 'Ada Cashier', approverId: null, approvedBy: '',
    approvedAt: null, approvalChannel: null, approvalRequestId: 'apr-1', returnWindowDays: 7,
    returnWindowOverride: false, returnWindowOverrideReason: '', currency: CURRENCY, display: DISPLAY, store: STORE,
    customer: null, subtotalMinor: 20_000n, totalMinor: 20_000n, promotionAmountReversedMinor: 0n,
    loyaltyDiscountReversedMinor: 0n, loyaltyPointsReversed: 0, loyaltyPointsRestored: 0, items: [], credit: null,
    duplicate: false, printCount: 0,
    ...overrides,
  }
}

function approvalRequest(overrides: Partial<ApprovalRequestView> = {}): ApprovalRequestView {
  return {
    id: 'apr-1', kind: 'RETURN', label: 'Return above the cashier’s limit', status: 'PENDING',
    requester: 'Ada Cashier', requestedBy: 'user-admin', resolvedBy: null, amountMinor: '20000',
    currencyCode: 'NGN', createdAt: CREATED, resolvedAt: null, payload: { returnId: 71 },
    ...overrides,
  }
}

function bridgeDouble(overrides: Partial<Bridge> = {}): Bridge {
  return {
    listReturns: vi.fn(async () => [returnRecord()]),
    findSaleForReturn: vi.fn(async () => sale()),
    createReturn: vi.fn(async () => returnRecord({ status: 'COMPLETED' })),
    getReturnDocument: vi.fn(async () => returnRecord({ status: 'COMPLETED' })),
    recordReturnPrint: vi.fn(async () => returnRecord({ status: 'COMPLETED', printCount: 1 })),
    resolveReturnApproval: vi.fn(async (_returnId: string | number, decision: ReturnApprovalDecision): Promise<ResolveReturnApprovalResult> => ({
      decision,
      returnRecord: returnRecord({ status: decision === 'APPROVE' ? 'COMPLETED' : 'REJECTED' }),
    })),
    listPendingApprovals: vi.fn(async () => [approvalRequest()]),
    listRecentApprovals: vi.fn(async () => []),
    resolveApproval: vi.fn(async (id: string) => approvalRequest({ id, status: 'APPROVED' })),
    ...overrides,
  } as Bridge
}

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>

async function mount(who: PublicUser, overrides: Partial<Bridge> = {}): Promise<{ container: HTMLDivElement; bridge: Bridge }> {
  const bridge = bridgeDouble(overrides)
  await act(async () => {
    root.render(<ReturnsWorkspace bridge={bridge as unknown as InfoflexBridge} bootstrap={bootstrap()} user={who} />)
  })
  await settle()
  return { container, bridge }
}

/** The screen's lookups are awaited, not debounced; this lets the queued effects and promises land. */
async function settle(): Promise<void> {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
}

function textOf(scope: ParentNode): string {
  return (scope.textContent ?? '').replace(/\s+/gu, ' ')
}

function buttons(scope: ParentNode, label: RegExp): HTMLButtonElement[] {
  return [...scope.querySelectorAll('button')].filter((button) => label.test(button.textContent ?? ''))
}

function press(element: HTMLElement | null | undefined): void {
  if (!element) throw new Error('there was no such control to press')
  act(() => { element.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
}

/** React tracks input values, so writing `.value` alone is swallowed; set it the way a browser would. */
function type(field: HTMLInputElement | HTMLTextAreaElement | null, value: string): void {
  if (!field) throw new Error('there was no such field to type into')
  // By tag name rather than `instanceof`: under jsdom the element can come from another realm, where `instanceof`
  // against this window's prototypes is false and the wrong setter is fetched.
  const prototype = field.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set
  act(() => {
    setter?.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
    field.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

function submitForm(form: HTMLFormElement | null): void {
  if (!form) throw new Error('there was no form to submit')
  act(() => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
}

/**
 * The returns approval section, found by its own heading rather than by searching sections for its text: the screen's
 * root is a `<section>` too, and it contains everything, so a text search matches the whole page first.
 */
/**
 * What a bridge method was called with. The double is typed as a `Pick` of the real bridge so its shape is checked
 * against the interface it stands in for, which is also why `.mock` has to be reached for rather than declared.
 */
function callsOf(method: unknown): Array<unknown[]> {
  return (method as { mock: { calls: Array<unknown[]> } }).mock.calls
}

function approvalSection(scope: ParentNode): HTMLElement | null {
  const heading = [...scope.querySelectorAll('h3')].find((element) => textOf(element).includes('Returns awaiting approval'))
  return heading ? heading.closest('section') : null
}

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
  vi.restoreAllMocks()
})

describe('who the returns screen lets decide', () => {
  it('offers the approval queue to an Admin, with working Approve and Reject controls', async () => {
    const { container: screen, bridge } = await mount(user('ADMIN'))
    const section = approvalSection(screen)
    expect(section, 'an Admin decides returns, so the Admin sees the queue').not.toBeNull()
    expect(buttons(section!, /^Approve$/u)).toHaveLength(1)
    expect(buttons(section!, /^Reject$/u)).toHaveLength(1)

    press(buttons(section!, /^Approve$/u)[0])
    await settle()
    expect(bridge.resolveReturnApproval).toHaveBeenCalledWith(71, 'APPROVE')
    expect(textOf(screen.querySelector('[role="status"]')!), 'the decision is reported').toContain('RT-00000071 approved and completed.')
  })

  it('does not offer a Supervisor anything to decide', async () => {
    // The regression. The Supervisor became audit-only — it reviews, signs off and flags, and holds no operational
    // authority — but this screen still rendered the whole approval section for the role, so a Supervisor was handed
    // Approve and Reject buttons that the Server refuses with "Only the Admin can approve a return above the
    // requester's limit". A control that cannot work teaches the person pressing it that the refusal is a fault.
    const { container: screen, bridge } = await mount(user('SUPERVISOR'))
    expect(approvalSection(screen), 'no queue offered to a role that cannot decide it').toBeNull()
    expect(buttons(screen, /^Approve$/u)).toHaveLength(0)
    expect(buttons(screen, /^Reject$/u)).toHaveLength(0)
    expect(bridge.resolveReturnApproval).not.toHaveBeenCalled()
    // Reviewing is the whole of the role, so the request is still on screen — in the approvals queue, which is the
    // read-only half of the same fact. The history list below it shows decided returns, not waiting ones.
    const queue = textOf(screen)
    expect(queue, 'the Supervisor can still see what is waiting').toContain('Return above the cashier')
    expect(queue, 'and is told who decides it').toContain('Waiting for the Admin')
  })

  it.each([['ACCOUNT'], ['USER']] as Array<['ACCOUNT' | 'USER']>)(
    'offers %s nothing to decide either',
    async (role) => {
      const { container: screen } = await mount(user(role))
      expect(approvalSection(screen)).toBeNull()
      expect(buttons(screen, /^Approve$/u)).toHaveLength(0)
    },
  )

  it('mounts a deprecated CASHIER row without offering it anything, and without throwing', async () => {
    // `users.role` may still hold CASHIER, which `resolveRole` maps to USER. `can` knows only the live roles and throws
    // on one it has never heard of, so a screen that passes the stored value straight in would not merely offer the
    // wrong controls — it would not render at all for that person.
    const { container: screen, bridge } = await mount(user('CASHIER', 'user-legacy'))
    expect(bridge.listReturns, 'the screen still reads its history').toHaveBeenCalled()
    expect(approvalSection(screen), 'and a deprecated role decides nothing').toBeNull()
    expect(screen.querySelector('[role="alert"]'), 'no refusal, no crash').toBeNull()
    expect(textOf(screen)).toContain('Returns and credit notes')
  })

  it('agrees with the capability set and the policy row the host enforces, for every stored role', () => {
    // Derived rather than written out, so the screen, the capability set and the IPC policy cannot drift apart
    // silently. Written out above as well, for the role that did drift: a derived assertion alone would have stayed
    // green had the capability set moved with the screen.
    for (const stored of STORED_ROLES) {
      const role = resolveRole(stored)
      const mayDecide = role !== null && can(role, 'approve_money')
      const policy = authorize('ipc:returns:resolve-approval', role, true)
      expect(mayDecide, `${stored} may decide a return approval`).toBe(policy.allowed)
      expect(mayDecide, `${stored} holds approve_money`).toBe(stored === 'ADMIN')
    }
  })

  it('is a page only an Admin and an Account can open, which is what makes the cases above defensive', () => {
    // Worth stating next to the tests that mount a Supervisor and a USER: neither can reach this screen through
    // navigation, so the control they are not offered was not being offered to anybody in the shipped app. What they
    // did see was the screen's *sentences* — an Account raises above-limit returns and reads who decides them — and
    // those named a role that has not been able to decide anything since the Supervisor became audit-only.
    //
    // Asserted so that widening the page gate fails here first: the moment a Supervisor can open Returns, the derived
    // offer below stops being defensive and starts being the only thing keeping a dead control off the screen.
    for (const edition of ['PHARMACY', 'SUPERMARKET', 'BOTH'] as const) {
      const mayOpen = STORED_ROLES.filter((role) => role !== 'CASHIER').filter((role) => pagesForRole(role, edition).includes('returns'))
      expect(mayOpen, `${edition} edition`).toEqual(['ADMIN', 'ACCOUNT'])
    }
  })

  it('tells the person waiting that an Admin decides, and names nobody else', async () => {
    const { container: screen } = await mount(user('USER'))
    const waiting = screen.querySelector('.approvals__waiting')
    expect(waiting, 'a cashier sees who is dealing with it').not.toBeNull()
    expect(textOf(waiting!)).toContain('Admin')
    expect(textOf(waiting!), 'a Supervisor cannot decide this, so the screen must not send anybody to one')
      .not.toMatch(/Supervisor/u)
  })

  it('describes the queue without promising a Supervisor, and without contradicting itself', async () => {
    const { container: screen } = await mount(user('ADMIN'))
    const section = approvalSection(screen)!
    const description = textOf(section)
    expect(description).toContain('Returns awaiting approval')
    // It used to read "until an Admin or Supervisor approves them. Mobile approvals are Admin-only." — two sentences
    // apart, one promising a Supervisor and the next saying only an Admin can.
    expect(description).not.toMatch(/or Supervisor/u)
    expect(description).not.toMatch(/Admin\/Supervisor/u)
  })

  it('says an above-limit return is waiting on the Admin, not on a Supervisor', async () => {
    const { container: screen, bridge } = await mount(user('USER'), {
      createReturn: vi.fn(async () => returnRecord({ status: 'PENDING', cashierId: 'user-user', cashier: 'USER Person' })),
    })
    await findReceiptAndSubmit(screen)
    expect(bridge.createReturn).toHaveBeenCalled()
    const status = textOf(screen.querySelector('[role="status"]')!)
    expect(status, 'the return number is reported').toContain('RT-00000071')
    // The substance, not one word for it: the return is waiting, on the one role that can decide it, and nothing has
    // happened to the money or the stock meanwhile. That last part is the reassurance a cashier needs to give the
    // customer, so it is asserted rather than left to chance.
    expect(status, 'and that it is waiting, not refused').toMatch(/waiting|pending/u)
    expect(status, 'naming the one role that can decide it').toContain('Admin')
    expect(status).not.toMatch(/Supervisor/u)
    expect(status, 'and saying nothing has happened yet').toContain('No refund or stock change has been applied yet.')
  })
})

describe('what the returns screen offers and sends', () => {
  it('reads the history on mount and states the limit this person holds', async () => {
    const { container: screen, bridge } = await mount(user('USER', 'user-user'))
    expect(bridge.listReturns).toHaveBeenCalled()
    expect(textOf(screen), 'the limit is stated, not discovered at submit').toContain('Your return limit')
    expect(textOf(screen)).toContain(formatMoney(5_000n, CURRENCY, DISPLAY))
  })

  it('shows a refused history as a refusal rather than an empty screen', async () => {
    const { container: screen } = await mount(user('USER'), {
      listReturns: vi.fn(async () => { throw new Error('The Server is not reachable.') }),
    })
    expect(textOf(screen.querySelector('[role="alert"]')!)).toContain('The Server is not reachable.')
  })

  it('looks a receipt up and shows the sale it found', async () => {
    const { container: screen, bridge } = await mount(user('USER'))
    const field = screen.querySelector<HTMLInputElement>('input[placeholder="R-0000000001"]')
    type(field, 'r-0000000900')
    expect(field?.value, 'the screen upper-cases a receipt number as it is typed').toBe('R-0000000900')
    submitForm(screen.querySelector('form.returns-search-form'))
    await settle()
    expect(bridge.findSaleForReturn).toHaveBeenCalledWith('R-0000000900')
    expect(textOf(screen)).toContain('ORIGINAL SALE')
    expect(textOf(screen)).toContain(formatMoney(40_000n, CURRENCY, DISPLAY))
  })

  it('shows a receipt it cannot find as a refusal', async () => {
    const { container: screen } = await mount(user('USER'), {
      findSaleForReturn: vi.fn(async () => { throw new Error('No completed sale has that receipt number.') }),
    })
    type(screen.querySelector('input[placeholder="R-0000000001"]') as HTMLInputElement, 'R-1')
    submitForm(screen.querySelector('form.returns-search-form'))
    await settle()
    expect(textOf(screen.querySelector('[role="alert"]')!)).toContain('No completed sale has that receipt number.')
  })

  it('sends only the lines given a quantity, with the condition chosen for each', async () => {
    const { container: screen, bridge } = await mount(user('USER'), {
      findSaleForReturn: vi.fn(async () => sale({
        items: [saleItem(), saleItem({ saleItemId: 'si-2', description: 'Vitamin D 1000IU', returnableQuantityMilli: 1_000n })],
      })),
    })
    await findReceipt(screen)
    const quantities = screen.querySelectorAll<HTMLInputElement>('.return-line input[inputmode="decimal"]')
    expect(quantities).toHaveLength(2)
    type(quantities[1]!, '1')
    const conditions = screen.querySelectorAll<HTMLSelectElement>('.return-line select')
    act(() => {
      conditions[1]!.value = 'OPENED'
      conditions[1]!.dispatchEvent(new Event('change', { bubbles: true }))
    })
    submitForm(screen.querySelector('form.return-request-form'))
    await settle()

    const input = callsOf(bridge.createReturn)[0]![0] as RequestReturnInput
    expect(input.items, 'a line with no quantity is not returned').toEqual([
      { saleItemId: 'si-2', quantity: '1', condition: 'OPENED' },
    ])
    expect(input.receiptNumber).toBe('R-0000000900')
    expect(input.idempotencyKey, 'a retry of this submit must be safe').toBeTruthy()
  })

  it('holds the submit until something is actually being returned', async () => {
    const { container: screen, bridge } = await mount(user('USER'))
    await findReceipt(screen)
    submitForm(screen.querySelector('form.return-request-form'))
    await settle()
    expect(bridge.createReturn).not.toHaveBeenCalled()
    expect(textOf(screen.querySelector('[role="alert"]')!)).toContain('Enter a return quantity for at least one item.')
  })

  it('will not let a line be returned twice', async () => {
    const { container: screen } = await mount(user('USER'), {
      findSaleForReturn: vi.fn(async () => sale({
        items: [saleItem({ returnableQuantityMilli: 0n, returnedQuantityMilli: 2_000n })],
      })),
    })
    await findReceipt(screen)
    const quantity = screen.querySelector<HTMLInputElement>('.return-line input[inputmode="decimal"]')!
    expect(quantity.disabled, 'nothing is left to return on this line').toBe(true)
  })

  it('holds an out-of-window return for everybody but an Admin, and tells them why', async () => {
    const closed = { findSaleForReturn: vi.fn(async () => sale({ withinReturnWindow: false })) }
    const asUser = await mount(user('USER'), closed)
    await findReceipt(asUser.container)
    expect(textOf(asUser.container)).toContain('This sale is outside the configured return window. Only an Admin can proceed with a written override reason.')
    expect(asUser.container.querySelector('.return-override'), 'no override is offered to a role that cannot use one').toBeNull()
    type(asUser.container.querySelector<HTMLInputElement>('.return-line input[inputmode="decimal"]')!, '1')
    expect(buttons(asUser.container, /Submit return/u)[0]!.disabled, 'the submit is held').toBe(true)

    const asAdmin = await mount(user('ADMIN'), closed)
    await findReceipt(asAdmin.container)
    expect(asAdmin.container.querySelector('.return-override'), 'an Admin is offered the override').not.toBeNull()
    type(asAdmin.container.querySelector<HTMLInputElement>('.return-line input[inputmode="decimal"]')!, '1')
    expect(buttons(asAdmin.container, /Submit return/u)[0]!.disabled, 'but not until the reason is written').toBe(true)
  })

  it('lets an Admin override the window only with a written reason', async () => {
    const { container: screen, bridge } = await mount(user('ADMIN'), {
      findSaleForReturn: vi.fn(async () => sale({ withinReturnWindow: false })),
    })
    await findReceipt(screen)
    type(screen.querySelector<HTMLInputElement>('.return-line input[inputmode="decimal"]')!, '1')
    const override = screen.querySelector<HTMLInputElement>('.return-override input[type="checkbox"]')!
    act(() => { override.click() })
    type(screen.querySelector<HTMLInputElement>('.return-override input:not([type="checkbox"])'), 'Customer was abroad; agreed with the Admin by phone.')
    submitForm(screen.querySelector('form.return-request-form'))
    await settle()
    const input = callsOf(bridge.createReturn)[0]![0] as RequestReturnInput
    expect(input.overrideReturnWindow).toBe(true)
    expect(input.windowOverrideReason).toContain('Customer was abroad')
  })

  it('will not let anybody decide a return they raised themselves', async () => {
    const { container: screen } = await mount(user('ADMIN', 'user-admin'), {
      listReturns: vi.fn(async () => [returnRecord({ cashierId: 'user-admin' })]),
    })
    const section = approvalSection(screen)!
    // The Server refuses it too — "A user cannot approve their own return request" — so the button is held rather than
    // left to produce a refusal.
    expect(buttons(section, /^Approve$/u)[0]!.disabled).toBe(true)
    expect(buttons(section, /^Reject$/u)[0]!.disabled).toBe(true)
  })

  it('reports a rejected return as releasing what it held', async () => {
    const { container: screen, bridge } = await mount(user('ADMIN'))
    press(buttons(approvalSection(screen)!, /^Reject$/u)[0])
    await settle()
    expect(bridge.resolveReturnApproval).toHaveBeenCalledWith(71, 'REJECT')
    expect(textOf(screen.querySelector('[role="status"]')!)).toContain('rejected; its reserved quantity is available again.')
  })

  it('shows a refusal to decide as a refusal, and keeps the queue on screen', async () => {
    const { container: screen } = await mount(user('ADMIN'), {
      resolveReturnApproval: vi.fn(async () => { throw new Error('Only the Admin can approve a return above the requester’s limit.') }),
    })
    press(buttons(approvalSection(screen)!, /^Approve$/u)[0])
    await settle()
    expect(textOf(screen.querySelector('[role="alert"]')!)).toContain('Only the Admin can approve')
    expect(approvalSection(screen), 'the queue is still there to try again').not.toBeNull()
  })
})

async function findReceipt(screen: HTMLElement): Promise<void> {
  type(screen.querySelector('input[placeholder="R-0000000001"]') as HTMLInputElement, 'R-0000000900')
  submitForm(screen.querySelector('form.returns-search-form'))
  await settle()
}

async function findReceiptAndSubmit(screen: HTMLElement): Promise<void> {
  await findReceipt(screen)
  type(screen.querySelector<HTMLInputElement>('.return-line input[inputmode="decimal"]')!, '1')
  submitForm(screen.querySelector('form.return-request-form'))
  await settle()
}
