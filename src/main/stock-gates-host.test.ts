import Database from 'better-sqlite3'
import { describe, expect, it } from 'vitest'
import { getCurrency } from '../currency/catalog'
import { defaultDisplayOptions } from '../currency/money'
import { migrateDatabase } from '../db/migrate'
import { SQLiteShopRepository } from '../db/sqlite-shop-repository'
import { SQLiteUserRepository } from '../db/sqlite-user-repository'
import { defaultPermissions } from '../shared/auth/policy'
import type { FirstRunInput } from '../shared/shop/types'
import type { ReceiveStockInput, StockAdjustmentInput, StocktakeInput } from '../shared/inventory/types'
import { AuthService } from '../services/auth-service'
import { ShopService } from '../services/shop-service'
import { UserService } from '../services/user-service'
import { SetupService } from '../services/setup-service'
import { ProductInventoryService } from '../services/product-inventory-service'
import { DesktopHostController } from './desktop-host-controller'

/**
 * The three stock mutations, at the layer a double-click reaches.
 *
 * Receiving, adjusting and counting stock are the acts the capability table names `edit_stock`, and
 * `ADMIN_ONLY_CAPABILITIES` reserves that to the Admin. The channel gate in front of them is the `stock` *page*, which
 * the table keys to `view_stock` — a capability a USER and a SUPERVISOR both hold, because both may look at quantities.
 * So the page answers a different question from the act, and the act needs its own check.
 *
 * That check was a hand-written `actor.role !== 'ADMIN'` in each of the three methods: right for every role a shop can
 * hold, and the only spelling of the rule nowhere near the table that owns it. It now asks `edit_stock`, which is also
 * what makes the capability something the product asks rather than something it merely grants.
 */

const PASSWORD = 'Harbor-Admin-Pass-9'
const USER_PASSWORD = 'Harbor-User-Pass-9'
const NOW = Date.parse('2026-11-17T12:00:00.000Z')

function firstRun(): FirstRunInput {
  const currency = getCurrency('NGN')!
  return {
    admin: { fullName: 'Ada Obi', username: 'shopadmin', password: PASSWORD, confirmPassword: PASSWORD },
    profile: { name: 'Harbor Health', address: '12 Dock Road, Lagos', phone: '+234 1 555 0100' },
    currency, display: defaultDisplayOptions(currency), currencyConfirmed: true,
  }
}

async function createHost() {
  const database = new Database(':memory:')
  migrateDatabase(database)
  const repository = new SQLiteShopRepository(database, false)
  const userRepository = new SQLiteUserRepository(database)
  const license = { getVerifiedPolicy: () => ({ licenseId: 'gates', edition: 'BOTH' as const, defaultCurrencyCode: null, lockCurrency: false }) }
  let ids = 0
  const setup = new SetupService(repository, userRepository, repository, license, () => new Date(NOW), () => `gate-user-${++ids}`)
  // A client PC, because these tests sign in a USER: a server install correctly refuses one, and the role is declared
  // here rather than the sign-in rule being relaxed.
  const auth = new AuthService(userRepository, repository, { deviceName: 'GATE-PC', ipAddress: null }, () => new Date(NOW), () => NOW,
    { app: 'client', allowAdminOnClients: () => true })
  const shopService = new ShopService(repository, { deviceName: 'GATE-PC', ipAddress: null }, () => new Date(NOW), () => `gate-audit-${++ids}`)
  const userService = new UserService(userRepository, repository, () => new Date(NOW), () => `gate-managed-${++ids}`)
  const inventory = new ProductInventoryService(database, repository, { deviceName: 'GATE-PC', now: () => NOW, newId: () => `gate-inv-${++ids}` })
  const host = new DesktopHostController(
    repository, userRepository, setup, auth, userService, shopService, () => NOW, '0.1.0',
    undefined, inventory,
  )
  await host.initialize()
  await host.completeFirstRun(firstRun())
  await host.login(1, { username: 'shopadmin', password: PASSWORD })
  await host.createUser(1, {
    fullName: 'Chidi Picker', username: 'chidi', password: USER_PASSWORD, confirmPassword: USER_PASSWORD, role: 'USER',
    permissions: defaultPermissions('USER'),
  })
  await host.login(2, { username: 'chidi', password: USER_PASSWORD })
  return { host, database, close: () => database.close() }
}

/** Inputs that cannot succeed: the product does not exist. Whatever comes back is whichever gate fired first. */
const RECEIVE: ReceiveStockInput = {
  productId: 'no-such-product', expectedProductVersion: 1, expectedStockVersion: 1, quantity: '5', quantityUnit: 'unit',
  unitCost: '10.00', supplierName: 'Supplier', supplierReference: 'REF-1', note: '', batchNumber: 'B-1', expiryDate: '',
}
const ADJUST: StockAdjustmentInput = {
  productId: 'no-such-product', expectedProductVersion: 1, expectedStockVersion: 1, direction: 'increase',
  quantity: '5', reason: 'Damaged', batchNumber: 'B-1', expiryDate: '',
}
const STOCKTAKE: StocktakeInput = {
  productId: 'no-such-product', expectedProductVersion: 1, expectedStockVersion: 1, countedQuantity: '5',
  reason: 'Counted', batchNumber: 'B-1', expiryDate: '',
}

/** Runs an act and reports the refusal it produced, or null if it somehow succeeded. */
async function refusalOf(act: () => unknown): Promise<string | null> {
  try {
    await act()
    return null
  } catch (error) {
    return (error as Error).message
  }
}

describe('stock mutations at the host controller', () => {
  it('refuses a USER all three, though the USER may open the page they live on', async () => {
    const fixture = await createHost()
    try {
      // The point of the two gates: the page is `view_stock`, so the picker is offered the screen, and the mutation is
      // `edit_stock`, so the picker is refused on it. A test that only asserted the refusal would pass against a host
      // that had locked the page too, and would not be describing the rule that is actually there.
      expect(fixture.host.getNavigation(2).map((item) => item.id), 'a USER may open the stock page').toContain('stock')

      expect(await refusalOf(() => fixture.host.receiveStock(2, RECEIVE))).toBe(
        'Only the Admin can receive stock because receiving records include supplier costs.')
      expect(await refusalOf(() => fixture.host.adjustStock(2, ADJUST))).toBe('Only the Admin can adjust stock.')
      expect(await refusalOf(() => fixture.host.recordStocktake(2, STOCKTAKE))).toBe('Only the Admin can complete a stocktake.')
    } finally {
      fixture.close()
    }
  })

  it('lets the Admin past the role gate, and stops at the product instead', async () => {
    const fixture = await createHost()
    try {
      // Not the role sentence, and not a success: the product does not exist, so the service is what refuses. That is
      // the evidence the gate let the Admin through, rather than a gate that refuses everybody and looks correct from
      // the USER's side of it.
      for (const [name, act] of [
        ['receiveStock', () => fixture.host.receiveStock(1, RECEIVE)],
        ['adjustStock', () => fixture.host.adjustStock(1, ADJUST)],
        ['recordStocktake', () => fixture.host.recordStocktake(1, STOCKTAKE)],
      ] as const) {
        const refusal = await refusalOf(act)
        expect(refusal, `${name} should have refused something`).not.toBeNull()
        expect(refusal, `${name} must not refuse the Admin for the role`).not.toMatch(/Only the Admin/u)
      }
    } finally {
      fixture.close()
    }
  })
})
