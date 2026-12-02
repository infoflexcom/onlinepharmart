import { describe, expect, it } from 'vitest'
import { getCurrency } from '@shared/currency/catalog'
import { defaultDisplayOptions } from '@shared/currency/money'
import { defaultPermissions } from '@shared/auth/policy'
import type { InfoflexBridge } from '@shared/bridge'
import type { AssignableRole, UserPermissions } from '@shared/auth/types'
import type { ProductDraft } from '@shared/inventory/types'
import { isAssignableRole } from '@shared/auth/types'
import { ROLES } from '../../../packages/core/src/index'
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

function productDraft(): ProductDraft {
  return {
    sku: 'VC-500', name: 'Vitamin C 500mg', brand: 'Harbor', description: '', barcode: '5001',
    additionalBarcodes: [], category: 'Vitamins', subCategory: '', department: '', shelfLocation: 'A1',
    unit: 'pack', packSizeUnits: 1, cost: '120', retailPrice: '200', wholesalePrice: '180',
    wholesaleMinimumQuantity: '5', reorderLevel: '10', genericName: 'Ascorbic acid', prescriptionRequired: false,
    weighedItem: false, pluCode: '', pricePerKg: '', expiryTracking: false, variants: [], isActive: true,
  }
}

/**
 * A shop with stock on the shelf and two people who pick orders.
 *
 * Two pickers, because the questions these tests ask are about *whose* order it is: a User sees their own and an Account
 * sees everybody's, and telling those apart needs a second person's order to look at.
 */
async function shopWithTwoPickers(): Promise<{ bridge: InfoflexBridge; productId: string }> {
  const bridge = await shopWithEveryRole()
  await signInAs(bridge, 'admin')
  await bridge.createUser({
    fullName: 'Efe Picker', username: 'efe', password: PASSWORD, confirmPassword: PASSWORD,
    role: 'USER', permissions: defaultPermissions('USER') as UserPermissions,
  })
  const product = await bridge.saveProduct(productDraft())
  await bridge.adjustStock({
    productId: product.id, expectedProductVersion: product.rowVersion, expectedStockVersion: product.stockVersion,
    direction: 'increase', quantity: '10', reason: 'Opening stock', batchNumber: 'B-1',
    // A year out rather than written down: the preview sells nothing from an expired batch, and the sandbox clock is
    // not the clock the tests run against.
    expiryDate: new Date(Date.now() + 365 * 86_400_000).toISOString().slice(0, 10),
  })
  return { bridge, productId: product.id }
}

async function orderFor(bridge: InfoflexBridge, username: string, productId: string): Promise<string> {
  await signInAs(bridge, username)
  const order = await bridge.createOrder({ saleType: 'RETAIL', items: [{ productId, quantity: '1' }] })
  return order.id
}

describe('whose orders the preview shows', () => {
  it('shows a User their own and an Account everybody’s', async () => {
    const { bridge, productId } = await shopWithTwoPickers()
    const chidi = await orderFor(bridge, 'chidi', productId)
    const efe = await orderFor(bridge, 'efe', productId)

    await signInAs(bridge, 'efe')
    const own = await bridge.listMyOrders()
    expect(own.map((order) => order.id)).toEqual([efe])
    expect(own.map((order) => order.id), 'and not the other picker’s').not.toContain(chidi)

    // `take_payment` is what opens the whole queue, and an Account holds it.
    await signInAs(bridge, 'bola')
    expect((await bridge.listMyOrders()).map((order) => order.id).sort()).toEqual([chidi, efe].sort())

    await signInAs(bridge, 'admin')
    expect((await bridge.listMyOrders()).map((order) => order.id).sort()).toEqual([chidi, efe].sort())
  })

  it('refuses a User another picker’s order by id, and gives it to an Account', async () => {
    const { bridge, productId } = await shopWithTwoPickers()
    const chidi = await orderFor(bridge, 'chidi', productId)

    await signInAs(bridge, 'efe')
    await expect(bridge.getOrder(chidi)).rejects.toThrow(/another picker/u)
    // Their own is not refused, so the message above is about ownership and not about the role.
    const efeOwn = await orderFor(bridge, 'efe', productId)
    await signInAs(bridge, 'efe')
    await expect(bridge.getOrder(efeOwn)).resolves.toMatchObject({ id: efeOwn })

    await signInAs(bridge, 'bola')
    await expect(bridge.getOrder(chidi)).resolves.toMatchObject({ id: chidi })
  })

  it('refuses a User the cancelling of another picker’s order', async () => {
    const { bridge, productId } = await shopWithTwoPickers()
    const chidi = await orderFor(bridge, 'chidi', productId)
    await signInAs(bridge, 'efe')
    await expect(bridge.cancelOrder(chidi, 'ordered twice')).rejects.toThrow(/another picker/u)
    // And the order is still there, uncancelled: a refusal that had already released the stock would be worse than the
    // refusal.
    await signInAs(bridge, 'bola')
    await expect(bridge.getOrder(chidi)).resolves.toMatchObject({ status: 'PENDING' })
  })

  it('refuses a User the three order actions that need take_payment, on their own order too', async () => {
    const { bridge, productId } = await shopWithTwoPickers()
    const orderId = await orderFor(bridge, 'chidi', productId)
    await signInAs(bridge, 'chidi')
    // Their own order, and still refused: what is missing is the capability, not the ownership. A User may build an
    // order and see it, and may not queue it, change it or take payment on it.
    await expect(bridge.listOrderQueue()).rejects.toThrow('Your role cannot see the order queue.')
    await expect(bridge.adjustOrderLine(orderId, 'line-1', '2')).rejects.toThrow('Your role cannot adjust an order.')
    await expect(bridge.finalizeOrder(orderId, {
      payments: [{ method: 'CASH', amount: '200' }], idempotencyKey: 'finalize-key-1',
    })).rejects.toThrow('Your role cannot finalize an order and take payment.')

    // The role that holds the capability is let through the same gate, so the refusals above are about the role.
    await signInAs(bridge, 'bola')
    await expect(bridge.listOrderQueue()).resolves.toBeInstanceOf(Array)
  })

  it('opens the print log to an Account and closes it to a User', async () => {
    const { bridge } = await shopWithTwoPickers()
    await signInAs(bridge, 'chidi')
    await expect(bridge.listPrintLog()).rejects.toThrow('Your role cannot read the print log.')
    // An Account holds `print_documents`; reading the log is not printing, but either capability opens it.
    await signInAs(bridge, 'bola')
    await expect(bridge.listPrintLog()).resolves.toEqual([])
    await signInAs(bridge, 'admin')
    await expect(bridge.listPrintLog()).resolves.toEqual([])
  })

  it('shows every seat as the role it holds, and none as a value the seats table cannot size', async () => {
    const { bridge } = await shopWithTwoPickers()
    await signInAs(bridge, 'admin')
    const snapshot = await bridge.getTeamSnapshot()
    const byUsername = new Map(snapshot.seats.map((seat) => [seat.username, seat.role]))
    expect(byUsername.get('admin')).toBe('ADMIN')
    expect(byUsername.get('bola')).toBe('ACCOUNT')
    expect(byUsername.get('chidi')).toBe('USER')
    expect(byUsername.get('efe')).toBe('USER')
    expect(byUsername.get('sade')).toBe('SUPERVISOR')
    // The screen sizes seats per role, so a role outside the assignable four would have nothing to be sized against.
    for (const seat of snapshot.seats) expect(isAssignableRole(seat.role), String(seat.role)).toBe(true)
  })

  /**
   * The counts name all four roles, because that is what the installed product returns: migration 016 seeds
   * `role_seats` with a row for every role, `('ADMIN', 1)` among them, and `TeamService.readCounts` returns every row
   * it finds, in the order the seed wrote them. The screen displays three — `SIZED_ROLES`, the ones the Admin may
   * change — but the snapshot is the product's shape, and the Admin's seat is part of it. A preview that returned only
   * the three sized roles would be answering a different question from the one the host answers.
   */
  it('counts a seat for every role, including the Admin nobody may size', async () => {
    const { bridge } = await shopWithTwoPickers()
    await signInAs(bridge, 'admin')
    const snapshot = await bridge.getTeamSnapshot()

    expect(snapshot.counts.map((entry) => entry.role)).toEqual([...ROLES])
    const admin = snapshot.counts.find((entry) => entry.role === 'ADMIN')
    expect(admin?.seats, 'the one Admin the brief says exists by default').toBe(1)
    expect(admin?.activeAccounts, 'and that Admin is the one signed in').toBe(1)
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

/**
 * Stock and cost in the browser preview.
 *
 * The preview is a second implementation of the same product: the shell, the screens and the pages are the real ones,
 * and the data layer stands in for the host. That makes it a place where a rule the host got right can be quietly wrong,
 * and nothing compares the two. It was, twice, in the one screen this round is about.
 *
 * The host gates `getInventoryOverview` on the **stock** page, with a comment saying why: gating it on `products` means
 * "may edit products", which withholds stock from the roles that exist to look at it (`desktop-host-controller.ts:413`).
 * The preview still gated it on `products`, so an Account, a User and a Supervisor — all three offered the Stock page by
 * the same policy the preview reads — were refused the only call that screen makes, and a prospective customer clicking
 * through the demo was told three of the four roles cannot see stock.
 *
 * And cost: the preview decided it with `user.role === 'ADMIN'`, the spelling this round replaces everywhere else, so the
 * shop's "Supervisor can see cost" toggle — which the preview stores, serves on its team snapshot and lets the Admin
 * tick — changed nothing there either.
 */
describe('stock in the preview, for every role the shipped app lets look at it', () => {
  async function shopWithOneProduct(): Promise<InfoflexBridge> {
    const bridge = await shopWithEveryRole()
    await signInAs(bridge, 'admin')
    await bridge.saveProduct(productDraft())
    return bridge
  }

  async function costSeenBy(bridge: InfoflexBridge, username: string): Promise<bigint | null> {
    await signInAs(bridge, username)
    const overview = await bridge.getInventoryOverview()
    return overview.products[0]?.costMinor ?? null
  }

  it('loads the stock screen for every role the host loads it for', async () => {
    const bridge = await shopWithOneProduct()
    // Mirrored from the host rather than imported: the renderer must not pull in the host, and a test that derived this
    // from the preview would pass whatever the preview did. The host's page for this call is `stock`, so the roles that
    // may load it are the roles the policy gives `stock` to — which is all four.
    for (const username of ['admin', 'bola', 'chidi', 'sade']) {
      await signInAs(bridge, username)
      const overview = await bridge.getInventoryOverview()
      expect(overview.products, username).toHaveLength(1)
      expect(overview.products[0]?.sku, username).toBe('VC-500')
    }
  })

  it('sends the cost to the Admin and to nobody else, while the setting is off', async () => {
    const bridge = await shopWithOneProduct()
    expect(await costSeenBy(bridge, 'admin')).toBe(12_000n)
    // The brief: an Account "can view stock quantities (no cost)", a User "CANNOT ... see cost".
    expect(await costSeenBy(bridge, 'bola'), 'an Account').toBeNull()
    expect(await costSeenBy(bridge, 'chidi'), 'a User').toBeNull()
    expect(await costSeenBy(bridge, 'sade'), 'a Supervisor, until the Admin says otherwise').toBeNull()
  })

  it('sends a Supervisor the cost once the Admin enables it, and nobody else', async () => {
    const bridge = await shopWithOneProduct()
    await signInAs(bridge, 'admin')
    await bridge.updateTeamSettings({ supervisorSeesCost: true })

    expect(await costSeenBy(bridge, 'sade'), 'the role the setting names').toBe(12_000n)
    // The setting is not a switch for "everybody who is not the Admin".
    expect(await costSeenBy(bridge, 'bola'), 'an Account').toBeNull()
    expect(await costSeenBy(bridge, 'chidi'), 'a User').toBeNull()

    // And turning it off again takes the figure away on the next read, without anybody signing out: the setting is read
    // when the question is asked, not when the session starts.
    await signInAs(bridge, 'admin')
    await bridge.updateTeamSettings({ supervisorSeesCost: false })
    expect(await costSeenBy(bridge, 'sade')).toBeNull()
  })
})
