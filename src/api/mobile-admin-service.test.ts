import Database from 'better-sqlite3'
import { describe, expect, it } from 'vitest'
import { migrateDatabase } from '../db/migrate'
import { SQLiteShopRepository } from '../db/sqlite-shop-repository'
import { ShopService } from '../services/shop-service'
import { SQLiteUserRepository } from '../db/sqlite-user-repository'
import { getCurrency } from '../currency/catalog'
import { toMinor } from '../currency/parse'
import { defaultDisplayOptions } from '../currency/money'
import { ProductInventoryService } from '../services/product-inventory-service'
import { PointOfSaleService } from '../services/point-of-sale-service'
import { UserService } from '../services/user-service'
import { AccountingReportService } from '../services/accounting-report-service'
import { ApprovalQueueService } from '../services/approval-queue-service'
import { ReturnService } from '../services/return-service'
import { DailyAuditService } from '../services/daily-audit-service'
import { createMobileAdminSurface } from './mobile-admin-surface'
import { MobileAdminService, MobileStaleVersionError } from './mobile-admin-service'
import type { MobileAdminHost } from './mobile-admin-service'
import type { AuthenticatedPrincipal } from '../services/permissions'
import type { LicenseSummary } from '../shared/license/types'
import type { ProductDraft } from '../shared/inventory/types'
import type { UserRole } from '../shared/auth/types'
import type { MobileCashierPermissionRow } from '../shared/mobile/admin-types'
import { MOBILE_CASHIER_ROLES } from '../shared/mobile/admin-types'
import { rolesWith } from '../../packages/core/src/index'
import { pagesForRole } from '../shared/auth/policy'

/**
 * These tests drive the Admin phone's service layer against a real SQLite database and the real desktop
 * services, then assert the rules the brief makes non-negotiable: Admin-only, prices confirmed with the
 * password, stock changes explained and never applied twice, and a stale screen refused instead of
 * overwriting newer data.
 */

const ADMIN_ID = 'user-admin'
const CASHIER_ID = 'user-cashier'
const ACCOUNT_ID = 'user-account'
const USER_ID = 'user-user'
const SUPERVISOR_ID = 'user-supervisor'

/** The approvals queue takes a full user row, so the requests are raised as the cashier the queue knows. */
const CASHIER_USER = {
  id: CASHIER_ID, fullName: 'Amaka Obi', username: 'amaka', role: 'CASHIER' as const,
  isActive: true, isLocked: false,
  permissions: { allowWholesale: true, maxDiscountBasisPoints: 1000, allowCreditSales: false, returnLimitMinor: 0n },
}

function license(overrides: Partial<LicenseSummary> = {}): LicenseSummary {
  return {
    status: 'active', canUse: true, licenseId: 'lic-1', source: 'online', edition: 'BOTH',
    startsAt: '2026-01-01', endsAt: '2027-01-01', defaultCurrencyCode: null, lockCurrency: false,
    features: { mobileLan: true, mobileInternet: false }, adminPhoneLimit: 2, graceDays: 7,
    ...overrides,
  } as LicenseSummary
}

interface Harness {
  surface: ReturnType<typeof createMobileAdminSurface>
  database: Database.Database
  inventory: ProductInventoryService
  pointOfSale: PointOfSaleService
  approvals: ApprovalQueueService
  admin: AuthenticatedPrincipal
  cashier: AuthenticatedPrincipal
  /**
   * Put a person on the shop with a role of the test's choosing, straight into the database.
   *
   * The route reads people through the real UserService, so what matters is the stored row. No `user_permissions` row
   * is written, which is deliberate: the repository's own `COALESCE` defaults then decide the permissions, so a test
   * cannot pass by inventing a permission shape the repository does not produce.
   */
  addUser(id: string, username: string, role: UserRole): void
  createProduct(overrides?: Partial<ProductDraft>): string
  close(): void
}

async function createHarness(currencyCode = 'NGN', snapshot = license()): Promise<Harness> {
  const database = new Database(':memory:')
  migrateDatabase(database)
  const repository = new SQLiteShopRepository(database, false)
  // The real ShopService, exactly as main/index.ts passes it, so this test cannot pass on a looser contract.
  const shop = new ShopService(repository, { deviceName: 'SHOP-PC', ipAddress: null })
  const currency = getCurrency(currencyCode)!
  repository.saveSettings({
    ...repository.readSettings(),
    profile: { name: 'Harbor Health Pharmacy', address: '14 Marina Road', phone: '+234 800 111 2222' },
    currency,
    display: defaultDisplayOptions(currency),
    setupComplete: true,
    currencyConfirmed: true,
  })
  // A real bcrypt hash so the password re-entry path is exercised for real, not stubbed.
  const bcrypt = await import('bcryptjs')
  const adminHash = await bcrypt.hash('correct-horse-battery', 4)
  const insertUser = database.prepare('INSERT INTO users (id, username, password_hash, role, full_name, is_active) VALUES (?, ?, ?, ?, ?, 1)')
  insertUser.run(ADMIN_ID, 'admin', adminHash, 'ADMIN', 'Tunde Bakare')
  insertUser.run(CASHIER_ID, 'amaka', 'not-a-real-hash', 'CASHIER', 'Amaka Obi')
  const addUser = (id: string, username: string, role: UserRole): void => {
    insertUser.run(id, username, 'not-a-real-hash', role, username.toUpperCase())
  }

  const inventory = new ProductInventoryService(database, repository, { deviceName: 'SHOP-PC' })
  const approvals = new ApprovalQueueService(database)
  const users = new UserService(new SQLiteUserRepository(database), repository)
  const reports = new AccountingReportService(database, repository)
  const returns = new ReturnService(database, repository, { workstation: 'SHOP-PC' })
  const pos = new PointOfSaleService(database, repository, { workstation: 'SHOP-PC' })

  const surface = createMobileAdminSurface({
    database,
    shop,
    license: {
      getSnapshot: () => snapshot,
    } as never,
    inventory,
    pointOfSale: pos,
    users,
    reports,
    // A real audit service, not a stub: the dashboard's audit block is built from it, and a stub would let a wiring
    // mistake pass here and only show up on a phone paired to a real shop.
    audit: new DailyAuditService(database, repository, reports),
    approvals,
    returns,
    countConnectedDevices: () => 1,
    listPairedDevices: () => [
      { id: 'dev-1', name: 'Ada\u2019s iPhone', platform: 'iPhone (Safari)', lastSeen: '2026-11-17T09:00:00.000Z', lastIp: '192.168.1.24', createdAt: '2026-11-01T08:00:00.000Z', connected: true },
    ],
    revokePairedDevice: () => undefined,
  })

  const createProduct = (overrides: Partial<ProductDraft> = {}): string => {
    const draft: ProductDraft = {
      sku: 'PARA-500', name: 'Paracetamol 500mg', brand: 'Emzor', description: '', barcode: '6001234567890',
      additionalBarcodes: [], category: 'Analgesics', subCategory: '', department: '', shelfLocation: 'A1',
      unit: 'pack', packSizeUnits: 1, cost: '120.00', retailPrice: '250.00', wholesalePrice: '220.00',
      wholesaleMinimumQuantity: '1', reorderLevel: '10', genericName: 'Paracetamol',
      prescriptionRequired: false, weighedItem: false, pluCode: '', pricePerKg: '', expiryTracking: true,
      variants: [], isActive: true, ...overrides,
    }
    return inventory.createProduct(draft, { id: ADMIN_ID, username: 'admin', role: 'ADMIN' }, 'BOTH').id
  }

  return {
    surface,
    database,
    inventory,
    // Handed out so a test can put a real sale on a real business day. A day owing an audit is derived from sales, day
    // closes and shifts, so receiving stock is not enough to create one and a test that only received stock would be
    // asserting on an empty shop.
    pointOfSale: pos,
    approvals,
    admin: { userId: ADMIN_ID, username: 'admin', role: 'ADMIN' },
    cashier: { userId: CASHIER_ID, username: 'amaka', role: 'CASHIER' },
    addUser,
    createProduct,
    close: () => database.close(),
  }
}

describe('the Admin phone surface', () => {
  it('refuses every route for a Cashier or Supervisor, with the one generic sentence', async () => {
    const h = await createHarness()
    try {
      expect(() => h.surface.service.dashboard(h.cashier)).toThrow('This account cannot use the mobile app')
      expect(() => h.surface.service.searchProducts(h.cashier, 'para')).toThrow('This account cannot use the mobile app')
      expect(() => h.surface.service.approvals(h.cashier)).toThrow('This account cannot use the mobile app')
      expect(() => h.surface.service.cashierPermissions(h.cashier)).toThrow('This account cannot use the mobile app')
      expect(() => h.surface.service.sales(h.cashier, '')).toThrow('This account cannot use the mobile app')
      const supervisor = { userId: 'user-sup', username: 'sup', role: 'SUPERVISOR' as const }
      expect(() => h.surface.service.dashboard(supervisor)).toThrow('This account cannot use the mobile app')
      // No Supermarket-only escape hatch: a Supervisor is a non-Admin on the phone, full stop.
    } finally {
      h.close()
    }
  })

  it('cuts the phone off the moment the Admin is demoted, without waiting for a token to expire', async () => {
    const h = await createHarness()
    try {
      expect(h.surface.service.dashboard(h.admin).today.transactions).toBe(0)
      h.database.prepare('UPDATE users SET role = ? WHERE id = ?').run('CASHIER', ADMIN_ID)
      expect(() => h.surface.service.dashboard(h.admin)).toThrow('This account cannot use the mobile app')
      h.database.prepare('UPDATE users SET role = ? WHERE id = ?').run('ADMIN', ADMIN_ID)
      h.database.prepare('UPDATE users SET is_active = 0 WHERE id = ?').run(ADMIN_ID)
      expect(() => h.surface.service.dashboard(h.admin)).toThrow('This account cannot use the mobile app')
    } finally {
      h.close()
    }
  })

  it('reports an expired licence to the phone instead of data', async () => {
    const h = await createHarness('NGN', license({ canUse: false, status: 'expired' }))
    try {
      expect(() => h.surface.service.dashboard(h.admin)).toThrow(/licence has expired or been suspended/iu)
    } finally {
      h.close()
    }
  })

  it('sends the customer store name and the shop currency, never a hard-coded symbol', async () => {
    const h = await createHarness()
    try {
      const dashboard = h.surface.service.dashboard(h.admin)
      expect(dashboard.header.storeName).toBe('Harbor Health Pharmacy')
      expect(dashboard.header.currency.code).toBe('NGN')
      // Amounts cross the wire as integer strings; the phone formats them.
      expect(dashboard.today.totalSalesMinor).toMatch(/^\d+$/u)
      expect(typeof dashboard.today.totalSalesMinor).toBe('string')
    } finally {
      h.close()
    }
  })

  it('finds a product by barcode and opens it, with batches and stock history attached', async () => {
    const h = await createHarness()
    try {
      const productId = h.createProduct()
      const found = h.surface.service.searchProducts(h.admin, '6001234567890')
      expect(found.products).toHaveLength(1)
      expect(found.exactMatchProductId).toBe(productId)

      const detail = h.surface.service.productDetail(h.admin, productId)
      expect(detail.product.name).toBe('Paracetamol 500mg')
      expect(detail.product.retailPriceMinor).toBe('25000')
      expect(Array.isArray(detail.batches)).toBe(true)
    } finally {
      h.close()
    }
  })

  it('changes a price only with the Admin password, and reports a stale screen instead of overwriting', async () => {
    const h = await createHarness()
    try {
      const productId = h.createProduct()
      const before = h.surface.service.productDetail(h.admin, productId).product

      await expect(h.surface.service.updateProduct(h.admin, {
        productId, expectedRowVersion: before.rowVersion, adminPassword: 'wrong-password',
        name: before.name, brand: before.brand, category: before.category, unit: before.unit,
        barcode: before.barcode, reorderLevel: '10', retailPrice: '300.00', wholesalePrice: '220.00', cost: '120.00',
      })).rejects.toThrow(/Admin password is not correct/iu)

      const saved = await h.surface.service.updateProduct(h.admin, {
        productId, expectedRowVersion: before.rowVersion, adminPassword: 'correct-horse-battery',
        name: before.name, brand: before.brand, category: before.category, unit: before.unit,
        barcode: before.barcode, reorderLevel: '10', retailPrice: '300.00', wholesalePrice: '220.00', cost: '120.00',
      })
      expect(saved.product.retailPriceMinor).toBe('30000')

      // The same screen is now one version behind: it must be told to reload, not allowed to overwrite.
      await expect(h.surface.service.updateProduct(h.admin, {
        productId, expectedRowVersion: before.rowVersion, adminPassword: 'correct-horse-battery',
        name: before.name, brand: before.brand, category: before.category, unit: before.unit,
        barcode: before.barcode, reorderLevel: '10', retailPrice: '999.00', wholesalePrice: '220.00', cost: '120.00',
      })).rejects.toBeInstanceOf(MobileStaleVersionError)
      expect(h.surface.service.productDetail(h.admin, productId).product.retailPriceMinor).toBe('30000')
    } finally {
      h.close()
    }
  })

  it('requires a reason for a stock adjustment and applies it once per idempotency key', async () => {
    const h = await createHarness()
    try {
      const productId = h.createProduct()
      const detail = h.surface.service.productDetail(h.admin, productId)
      const base = {
        productId,
        expectedProductVersion: detail.product.rowVersion,
        expectedStockVersion: detail.product.stockVersion,
        direction: 'increase' as const,
        quantity: '5',
        reason: '',
        // Expiry-tracked stock needs a batch and expiry, exactly as the desktop form does.
        batchNumber: 'LOT-7781',
        expiryDate: '2028-03-31',
        idempotencyKey: `mobile-adjust:${productId}:key-1`,
      }
      expect(() => h.surface.service.adjustStock(h.admin, base)).toThrow(/why the stock is changing/iu)
      const applied = h.surface.service.adjustStock(h.admin, { ...base, reason: 'Found a full carton in the store room' })
      expect(applied.product.quantityMilli).toBe('5000')
      // Same key again (a retried request): the quantity must not move twice.
      const replay = h.surface.service.adjustStock(h.admin, { ...base, reason: 'Found a full carton in the store room' })
      expect(replay.product.quantityMilli).toBe('5000')
    } finally {
      h.close()
    }
  })

  it('lets the Admin switch a cashier’s wholesale permission, with the password and nothing else', async () => {
    const h = await createHarness()
    try {
      const before = h.surface.service.cashierPermissions(h.admin)
      expect(before.cashiers).toHaveLength(1)
      expect(before.cashiers[0]!.role).toBe('USER')

      await expect(h.surface.service.setCashierWholesale(h.admin, {
        userId: CASHIER_ID, allowWholesale: false, adminPassword: '',
      })).rejects.toThrow(/Admin password/iu)

      const after = await h.surface.service.setCashierWholesale(h.admin, {
        userId: CASHIER_ID, allowWholesale: false, adminPassword: 'correct-horse-battery',
      })
      expect(after.cashiers[0]!.allowWholesale).toBe(false)
      // Every other permission is untouched.
      expect(after.cashiers[0]!.allowCreditSales).toBe(before.cashiers[0]!.allowCreditSales)
      expect(after.cashiers[0]!.maxDiscountBasisPoints).toBe(before.cashiers[0]!.maxDiscountBasisPoints)

      // An Admin cannot be edited through this phone route, and nobody can be promoted from it.
      await expect(h.surface.service.setCashierWholesale(h.admin, {
        userId: ADMIN_ID, allowWholesale: false, adminPassword: 'correct-horse-battery',
      })).rejects.toThrow(/Only a Cashier/iu)
    } finally {
      h.close()
    }
  })

  /**
   * The cashier list used to be `user.role === 'CASHIER' || user.role === 'SUPERVISOR'`.
   *
   * CASHIER is a deprecated stored value that no screen can create — `ASSIGNABLE_ROLES` omits it, and migration 016's
   * own comment says "new rows never write it" — so every shop set up after the client/server split stores its till
   * staff as USER and ACCOUNT, and the Admin's phone listed none of them. The screen then read "No cashier accounts on
   * this shop yet. Add them on the desktop." to a person who had just done exactly that, and toggling one was refused
   * with "Only a Cashier's wholesale permission can be changed from the phone."
   *
   * These tests put the roles a real shop has into a real database and assert who the phone shows and who it will
   * edit. The list is derived from the capability that decides who can sell, so it cannot drift from the till.
   */
  it('lists exactly the roles that can sell at a till, minus the Admin holding the phone', () => {
    // `MOBILE_CASHIER_ROLES` is written out so the wire type stays exact. This is what stops the written-out set from
    // becoming a second, drifting copy of the rule: it must equal the roles the capability module says can build an
    // order, less the Admin — who holds the phone and whom `setCashierWholesale` refuses to edit. Give a new role the
    // till and this fails until the phone is told about it; take the till away from one and it fails the same way.
    expect([...MOBILE_CASHIER_ROLES]).toEqual(rolesWith('build_order').filter((role) => role !== 'ADMIN'))
    // And the two agree with the pages the till actually appears on, in every edition.
    for (const edition of ['PHARMACY', 'SUPERMARKET', 'BOTH'] as const) {
      for (const role of MOBILE_CASHIER_ROLES) {
        expect(pagesForRole(role, edition), `${role} in the ${edition} edition`).toContain('pos')
      }
      expect(pagesForRole('SUPERVISOR', edition), `a Supervisor in the ${edition} edition`).not.toContain('pos')
    }
  })

  it('lists the till roles a new shop actually has, not only the deprecated alias', async () => {
    const h = await createHarness()
    try {
      h.addUser(ACCOUNT_ID, 'bisi', 'ACCOUNT')
      h.addUser(USER_ID, 'chidi', 'USER')
      h.addUser(SUPERVISOR_ID, 'sade', 'SUPERVISOR')

      const rows = h.surface.service.cashierPermissions(h.admin).cashiers
      const ids = rows.map((row) => row.id).sort()

      // The two roles that run a till below the Admin, plus the harness's legacy row.
      expect(ids).toEqual([ACCOUNT_ID, CASHIER_ID, USER_ID].sort())
      // The Admin is not offered a toggle the route would refuse, and a Supervisor cannot open the till in any
      // edition, so there is no wholesale permission of theirs to turn on or off.
      expect(ids, 'no Admin').not.toContain(ADMIN_ID)
      expect(ids, 'no Supervisor').not.toContain(SUPERVISOR_ID)
      expect(rows.find((row) => row.id === ACCOUNT_ID)!.role).toBe('ACCOUNT')
      expect(rows.find((row) => row.id === USER_ID)!.role).toBe('USER')
    } finally {
      h.close()
    }
  })

  it('reads a legacy CASHIER row as the USER it resolves to, and still edits it', async () => {
    const h = await createHarness()
    try {
      // Migration 016 deliberately left upgraded shops' CASHIER rows alone, so the phone has to read one rather than
      // strand the person. The wire carries the resolved role: the deprecated value is not sent to a phone at all.
      const before = h.surface.service.cashierPermissions(h.admin).cashiers
      expect(before).toHaveLength(1)
      expect(before[0]!.id).toBe(CASHIER_ID)
      expect(before[0]!.role).toBe('USER')

      const after = await h.surface.service.setCashierWholesale(h.admin, {
        userId: CASHIER_ID, allowWholesale: false, adminPassword: 'correct-horse-battery',
      })
      expect(after.cashiers[0]!.allowWholesale).toBe(false)
    } finally {
      h.close()
    }
  })

  it('lets the Admin turn wholesale on and off for an Account, the role the brief makes the till role', async () => {
    const h = await createHarness()
    try {
      h.addUser(ACCOUNT_ID, 'bisi', 'ACCOUNT')
      // Found by id, not by position: the harness's own cashier is on the list too and the order is the database's.
      const rowOf = (list: ReturnType<typeof h.surface.service.cashierPermissions>): MobileCashierPermissionRow => {
        const row = list.cashiers.find((candidate) => candidate.id === ACCOUNT_ID)
        if (!row) throw new Error('the phone did not list the Account at all')
        return row
      }
      // The repository's own default for a person with no permissions row.
      expect(rowOf(h.surface.service.cashierPermissions(h.admin)).allowWholesale).toBe(true)

      const off = await h.surface.service.setCashierWholesale(h.admin, {
        userId: ACCOUNT_ID, allowWholesale: false, adminPassword: 'correct-horse-battery',
      })
      expect(rowOf(off).allowWholesale).toBe(false)

      // And back again, so the toggle is not a one-way latch that only ever looks broken.
      const on = await h.surface.service.setCashierWholesale(h.admin, {
        userId: ACCOUNT_ID, allowWholesale: true, adminPassword: 'correct-horse-battery',
      })
      expect(rowOf(on).allowWholesale).toBe(true)
      expect(rowOf(on).role).toBe('ACCOUNT')
      // The other person on the list is untouched by somebody else's toggle.
      expect(on.cashiers.find((row) => row.id === CASHIER_ID)!.allowWholesale).toBe(true)
    } finally {
      h.close()
    }
  })

  it('refuses a Supervisor, who cannot open the till, and does not list them', async () => {
    const h = await createHarness()
    try {
      h.addUser(SUPERVISOR_ID, 'sade', 'SUPERVISOR')
      expect(h.surface.service.cashierPermissions(h.admin).cashiers.map((row) => row.id)).not.toContain(SUPERVISOR_ID)
      await expect(h.surface.service.setCashierWholesale(h.admin, {
        userId: SUPERVISOR_ID, allowWholesale: true, adminPassword: 'correct-horse-battery',
      })).rejects.toThrow(/wholesale permission can be changed from the phone/iu)
    } finally {
      h.close()
    }
  })

  it('shows the approval raised at the desktop and decides it exactly once', async () => {
    const h = await createHarness()
    try {
      const request = h.approvals.raise({
        kind: 'DISCOUNT',
        actor: CASHIER_USER,
        currencyCode: 'NGN',
        amountMinor: 150_000n,
        payload: { reason: 'Bulk order for a school' },
      })
      const pending = h.surface.service.approvals(h.admin)
      expect(pending.pendingCount).toBe(1)
      expect(pending.pending[0]!.label).toBe('Discount above the shop limit')

      const decided = h.surface.service.resolveApproval(h.admin, request.id, 'APPROVE')
      expect(decided.pendingCount).toBe(0)
      expect(decided.recent[0]!.status).toBe('APPROVED')

      // A second tap on a stale screen reports "already decided" rather than approving twice.
      expect(() => h.surface.service.resolveApproval(h.admin, request.id, 'REJECT')).toThrow(/already decided/iu)
    } finally {
      h.close()
    }
  })

  it('keeps credit requests Admin-only even when a Supervisor token is somehow presented', async () => {
    const h = await createHarness()
    try {
      const request = h.approvals.raise({
        kind: 'CREDIT',
        actor: CASHIER_USER,
        currencyCode: 'NGN', amountMinor: 50_000n, payload: {},
      })
      const supervisor = { userId: 'user-sup', username: 'sup', role: 'SUPERVISOR' as const }
      expect(() => h.surface.service.resolveApproval(supervisor, request.id, 'APPROVE'))
        .toThrow('This account cannot use the mobile app')
      expect(h.surface.service.approvals(h.admin).pendingCount).toBe(1)
    } finally {
      h.close()
    }
  })

  it('formats the same amounts in a 0-decimal currency without inventing decimals', async () => {
    const h = await createHarness('UGX')
    try {
      const dashboard = h.surface.service.dashboard(h.admin)
      expect(dashboard.header.currency.decimalPlaces).toBe(0)
      expect(dashboard.today.totalSalesMinor).toBe('0')

      // The same product entry works in a whole-unit currency: a whole amount is stored whole,
      // and a fraction the shop cannot charge is refused rather than rounded silently.
      const productId = h.createProduct({ retailPrice: '2500', wholesalePrice: '2200', cost: '1200' })
      const detail = h.surface.service.productDetail(h.admin, productId).product
      expect(detail.retailPriceMinor).toBe('2500')
      const amount = toMinor('2500', h.surface.service.dashboard(h.admin).header.currency)
      expect(amount).toBe(2500n)
      expect(detail.retailPriceMinor).toBe(amount.toString())
      let refusal = ''
      try {
        await h.surface.service.updateProduct(h.admin, {
          productId, expectedRowVersion: detail.rowVersion, adminPassword: 'correct-horse-battery',
          name: detail.name, brand: detail.brand, category: detail.category, unit: detail.unit,
          barcode: detail.barcode, reorderLevel: '10', retailPrice: '2500.50', wholesalePrice: '2200', cost: '1200',
        })
      } catch (error) {
        refusal = (error as Error).message
      }
      // The host's own rule, not a second one invented on the phone.
      expect(refusal).toContain('0 decimal places')
    } finally {
      h.close()
    }
  })

  it('adds a product scanned on the shelf, priced the same way the desktop prices it', async () => {
    const h = await createHarness()
    try {
      const detail = h.surface.service.createProduct(h.admin, {
        sku: '', name: 'Vitamin C 1000mg', barcode: '6009876543210', unit: 'pack', category: 'Vitamins',
        retailPrice: '1500.00', wholesalePrice: '1200.00', cost: '900.00', reorderLevel: '5',
        expiryTracking: true, prescriptionRequired: false,
      })
      expect(detail.product.name).toBe('Vitamin C 1000mg')
      expect(detail.product.barcode).toBe('6009876543210')
      // Money is integer minor units, rounded the same way as every other entry point.
      expect(detail.product.retailPriceMinor).toBe('150000')
      expect(detail.product.wholesalePriceMinor).toBe('120000')
      expect(detail.product.expiryTracking).toBe(true)
      // A zero-decimal shop rounds the same amount to a whole unit rather than storing a fraction.
      const found = h.surface.service.searchProducts(h.admin, '6009876543210')
      expect(found.exactMatchProductId).toBe(detail.product.id)
    } finally {
      h.close()
    }
  })

  it('lists the paired phones and revokes one only with the Admin password', async () => {
    const h = await createHarness()
    try {
      const before = h.surface.service.devices(h.admin)
      expect(before.devices).toHaveLength(1)
      expect(before.devices[0].platform).toBe('iPhone (Safari)')

      await expect(h.surface.service.revokeDevice(h.admin, 'dev-1', 'nope')).rejects.toThrow(/not correct/iu)
      const after = await h.surface.service.revokeDevice(h.admin, 'dev-1', 'correct-horse-battery')
      expect(after.devices[0].id).toBe('dev-1')
    } finally {
      h.close()
    }
  })

  it('refuses the Devices screen to anyone who is not an Admin', async () => {
    const h = await createHarness()
    try {
      expect(() => h.surface.service.devices(h.cashier)).toThrow(/cannot use the mobile app/iu)
    } finally {
      h.close()
    }
  })

  it('pages a read-only list of sales and never exposes a way to create one', async () => {
    const h = await createHarness()
    try {
      const list = h.surface.service.sales(h.admin, '')
      expect(list.sales).toEqual([])
      // The surface has no sale-creating method at all: the phone is view-only for sales, by construction.
      const names = Object.getOwnPropertyNames(Object.getPrototypeOf(h.surface.service))
      expect(names.some((name) => /completeSale|quoteSale|createSale/iu.test(name))).toBe(false)
    } finally {
      h.close()
    }
  })
})

describe('the dashboard survives a Server that has no audit to show', () => {
  /**
   * `getAuditSummary` is the one optional method on the host, and optional means three different shapes reach this
   * service in the field: a host written before this phase has no such property at all; a host whose audit service was
   * never wired answers with something that is not a summary; and a real Server answers properly. The first two must
   * both produce `audit: null` - which is how the phone learns to say "This Server has no audit service" - and neither
   * may take the rest of the dashboard down with it, because the day's sales, the stock alerts and the pending approvals
   * are all still true when the audit block cannot be built.
   *
   * Only the one method varies. Everything else stays the real host this Server wired, so these tests cannot pass on a
   * looser contract than production runs on.
   */
  function hostWith(surfaceHost: MobileAdminHost, getAuditSummary: unknown): MobileAdminHost {
    return { ...surfaceHost, getAuditSummary } as MobileAdminHost
  }

  const broken: Array<[string, unknown]> = [
    ['a host written before this phase, which has no such method', undefined],
    ['a host that answers with an empty array instead of a summary', []],
    ['a host that answers with null', null],
    ['a host that answers with a summary missing its flags', { unauditedDays: [], auditedDays: [] }],
  ]

  it.each(broken)('reports no audit service for %s, and still returns the day', async (_label, answer) => {
    const h = await createHarness()
    try {
      const service = new MobileAdminService(hostWith(h.surface.host, answer))
      const dashboard = service.dashboard(h.admin)
      expect(dashboard.audit, 'null tells the phone this Server has no audit service').toBeNull()
      // The rest of the dashboard is the point of the assertion above: a block that could not be built must not empty
      // the screen around it.
      expect(dashboard.header.storeName).toBe('Harbor Health Pharmacy')
      expect(dashboard.header.currency.code).toBe('NGN')
      expect(dashboard.counts).toMatchObject({ pendingApprovals: 0, connectedDevices: 1 })
      expect(Array.isArray(dashboard.salesByCashierToday)).toBe(true)
    } finally {
      h.close()
    }
  })

  it('returns the block when the Server really has an audit service, so the guard cannot pass by always refusing', async () => {
    const h = await createHarness()
    try {
      // The harness wires a real DailyAuditService, so this is the production shape and not a double.
      const dashboard = h.surface.service.dashboard(h.admin)
      expect(dashboard.audit).not.toBeNull()
      expect(Object.keys(dashboard.audit!).sort()).toEqual(['auditedDays', 'openFlags', 'unauditedDays'])
      // An empty shop has nothing to audit yet, and empty is not the same answer as null: empty means every day with
      // activity has been audited, null means there is no audit service to ask.
      expect(dashboard.audit!.unauditedDays).toEqual([])
      expect(dashboard.audit!.openFlags).toEqual([])
      expect(dashboard.audit!.auditedDays).toBe(0)
    } finally {
      h.close()
    }
  })

  it('lists the days a real Server has not audited yet, through the same service the desktop asks', async () => {
    const h = await createHarness()
    try {
      // A product, stock for it, and a real sale - because a day owing an audit is derived from sales, day closes and
      // shifts, so stock on the shelf is not a day anybody has to audit.
      const admin = {
        id: ADMIN_ID, fullName: 'Tunde Bakare', username: 'admin', role: 'ADMIN' as const, isActive: true, isLocked: false,
        permissions: { allowWholesale: true, maxDiscountBasisPoints: 10_000, allowCreditSales: true, returnLimitMinor: 0n },
      }
      const productId = h.createProduct()
      // Read back through the public list rather than a private getter, and rather than with SQL: the versions are the
      // service's own bookkeeping, so the test should ask the service what they are the way a caller would.
      const created = h.inventory.listProducts(admin, 'BOTH').find((row) => row.id === productId)
      expect(created, 'the product just created is in the list').toBeDefined()
      h.inventory.receiveStock({
        productId, expectedProductVersion: created!.rowVersion, expectedStockVersion: created!.stockVersion,
        quantity: '5', quantityUnit: 'pack', unitCost: '120.00', supplierName: 'Coastal Medical Supplies',
        supplierReference: 'INV-1', note: '', batchNumber: 'LOT-1', expiryDate: '2028-12-31',
      }, admin, 'BOTH')
      const receipt = h.pointOfSale.completeSale({
        idempotencyKey: 'mobile-dashboard-audit-day',
        saleType: 'RETAIL',
        items: [{ productId, quantity: '1' }],
        payments: [{ method: 'CASH', amount: '250.00' }],
      }, admin, 'BOTH').receipt
      expect(receipt.receiptNumber).not.toBe('')
      const before = h.surface.service.dashboard(h.admin)
      expect(before.audit).not.toBeNull()
      expect(before.audit!.unauditedDays.length, 'a day with a sale on it is a day owing an audit').toBeGreaterThan(0)
      const day = before.audit!.unauditedDays[0]!
      // Money crosses to the phone as text, because a bigint that survived JSON as a number would be a figure whose
      // decimals the phone has to guess.
      expect(typeof day.salesMinor).toBe('string')
      expect(day.currencyCode).toBe('NGN')
      expect(day.transactions).toBeGreaterThan(0)
    } finally {
      h.close()
    }
  })
})
