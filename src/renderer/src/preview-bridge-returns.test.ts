import { describe, expect, it } from 'vitest'
import { getCurrency } from '@shared/currency/catalog'
import { defaultDisplayOptions } from '@shared/currency/money'
import { DEFAULT_OPERATIONAL_SETTINGS } from '@shared/shop/types'
import type { ProductDraft } from '@shared/inventory/types'
import type { InfoflexBridge } from '@shared/bridge'
import type { PublicUser } from '@shared/auth/types'
import { createPreviewBridge } from './preview-bridge'

/**
 * Deciding a return in the browser preview.
 *
 * The licensed host refuses everybody but the Admin — `ReturnService.resolveApproval` throws "Only the Admin can
 * approve a return above the requester's limit", and the service's own comment says why the check is repeated there
 * rather than left to the transport: a second caller added later would otherwise inherit the old behaviour silently.
 *
 * The preview is that second caller, and it did inherit it. It admitted a Supervisor, which is the behaviour from
 * before the role became audit-only, so the demo showed a person deciding a return the product refuses. Both hosts now
 * refuse the same roles.
 *
 * Only an Admin and an Account can open the Returns page in any edition, so the Account is the role that actually
 * reaches the decision in either host; a Supervisor is refused one layer earlier, at the page. Both are asserted, since
 * "refused" is not the same fact at two different layers and a reader deserves to know which one they are looking at.
 */

const CURRENCY = getCurrency('NGN')!
const DISPLAY = defaultDisplayOptions(CURRENCY)
const PASSWORD = 'Preview#Pass1'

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
 * A shop with one sold unit and one return waiting above the requester's limit.
 *
 * The Account's return limit is 0, so any return at all is above it and has to be decided by somebody else — which is
 * the situation the guard exists for.
 */
async function shopWithAPendingReturn(): Promise<{ bridge: InfoflexBridge; returnId: number }> {
  const bridge = createPreviewBridge()
  await bridge.completeFirstRun({
    admin: { fullName: 'Ada Admin', username: 'admin', password: PASSWORD, confirmPassword: PASSWORD },
    profile: { name: 'Harbor Health', address: '12 Dock Road, Lagos', phone: '+234 1 555 0100' },
    currency: CURRENCY, display: DISPLAY, currencyConfirmed: true,
  })
  await bridge.login({ username: 'admin', password: PASSWORD })
  const product = await bridge.saveProduct(productDraft())
  await bridge.adjustStock({
    productId: product.id, expectedProductVersion: product.rowVersion, expectedStockVersion: product.stockVersion,
    direction: 'increase', quantity: '10', reason: 'Opening stock', batchNumber: 'B-1',
    // Computed a year out rather than written down: the preview sells nothing from an expired batch.
    expiryDate: new Date(Date.now() + 365 * 86_400_000).toISOString().slice(0, 10),
  })
  for (const [username, role, limit] of [['bola', 'ACCOUNT', 0n], ['sade', 'SUPERVISOR', 0n]] as Array<[string, PublicUser['role'], bigint]>) {
    await bridge.createUser({
      fullName: `${username} Person`, username, password: PASSWORD, confirmPassword: PASSWORD, role,
      permissions: { allowWholesale: false, maxDiscountBasisPoints: 0, allowCreditSales: false, returnLimitMinor: limit },
    })
  }
  await bridge.updateOperationalSettings({ ...DEFAULT_OPERATIONAL_SETTINGS })

  // Sell one unit, then return it. Both as the Account, so the person who raised the return is not the person who
  // decides it.
  await bridge.login({ username: 'bola', password: PASSWORD })
  const sold = await bridge.completePosSale({
    idempotencyKey: 'preview-return-sale-1', saleType: 'RETAIL',
    items: [{ productId: product.id, quantity: '1' }],
    payments: [{ method: 'CASH', amount: '200' }], customerId: null,
  })
  const found = await bridge.findSaleForReturn(sold.receipt.receiptNumber)
  const returned = await bridge.createReturn({
    receiptNumber: sold.receipt.receiptNumber, reason: 'CUSTOMER_CHANGED_MIND', type: 'REFUND', refundMethod: 'CASH',
    items: [{ saleItemId: found.items[0]!.saleItemId, quantity: '1', condition: 'RESELLABLE' }],
  })
  return { bridge, returnId: returned.id }
}

describe('deciding a return in the browser preview', () => {
  it('holds an above-limit return with nothing applied to stock', async () => {
    const { bridge } = await shopWithAPendingReturn()
    const waiting = (await bridge.listReturns()).find((record) => record.status === 'PENDING')
    expect(waiting, 'the return is waiting rather than completed').toBeTruthy()
    expect(waiting!.approvalRequestId, 'and there is a request to decide').toBeTruthy()
    // Nine units were left after the sale; a return that had already restocked would show ten. Read as the Admin:
    // the Account that raised the return cannot open the stock page.
    await bridge.login({ username: 'admin', password: PASSWORD })
    const overview = await bridge.getInventoryOverview()
    expect(overview.products[0]!.quantityMilli, 'no stock moved while it waits').toBe(9_000n)
  })

  it('refuses an Account, naming the Admin and nobody else', async () => {
    const { bridge, returnId } = await shopWithAPendingReturn()
    // The Account can open the Returns page, so this is the refusal that is actually reachable in either host.
    await expect(bridge.resolveReturnApproval(returnId, 'APPROVE')).rejects.toThrow(/Only the Admin can approve/u)
    const waiting = (await bridge.listReturns()).find((record) => record.id === returnId)
    expect(waiting!.status, 'a refused decision decides nothing').toBe('PENDING')
  })

  it('refuses a Supervisor at the page, before there is any decision to make', async () => {
    const { bridge, returnId } = await shopWithAPendingReturn()
    await bridge.login({ username: 'sade', password: PASSWORD })
    // A different layer and a different sentence: the role cannot open Returns at all, so it never reaches the decision.
    await expect(bridge.resolveReturnApproval(returnId, 'APPROVE')).rejects.toThrow(/Returns page/u)
  })

  it('lets the Admin decide, and applies the return only then', async () => {
    const { bridge, returnId } = await shopWithAPendingReturn()
    await bridge.login({ username: 'admin', password: PASSWORD })
    const decided = await bridge.resolveReturnApproval(returnId, 'APPROVE')
    expect(decided.decision).toBe('APPROVE')
    expect(decided.returnRecord.status).toBe('COMPLETED')
    expect(decided.returnRecord.approvedBy).toBe('Ada Admin')
    const overview = await bridge.getInventoryOverview()
    expect(overview.products[0]!.quantityMilli, 'the resellable unit is back on the shelf').toBe(10_000n)
  })

  it('will not let the person who raised a return decide it', async () => {
    const bridge = createPreviewBridge()
    await bridge.completeFirstRun({
      admin: { fullName: 'Ada Admin', username: 'admin', password: PASSWORD, confirmPassword: PASSWORD },
      profile: { name: 'Harbor Health', address: '12 Dock Road, Lagos', phone: '+234 1 555 0100' },
      currency: CURRENCY, display: DISPLAY, currencyConfirmed: true,
    })
    await bridge.login({ username: 'admin', password: PASSWORD })
    const product = await bridge.saveProduct(productDraft())
    await bridge.adjustStock({
      productId: product.id, expectedProductVersion: product.rowVersion, expectedStockVersion: product.stockVersion,
      direction: 'increase', quantity: '10', reason: 'Opening stock', batchNumber: 'B-1',
      expiryDate: new Date(Date.now() + 365 * 86_400_000).toISOString().slice(0, 10),
    })
    // A second Admin, with a return limit of 0: the one created at first run holds an effectively unlimited limit, so a
    // return they raised would complete at once and there would be nothing to decide. This one raises a return that
    // only somebody else could decide — and nobody else may, which is the point: it waits rather than being
    // self-approved.
    await bridge.createUser({
      fullName: 'Ada Two', username: 'ada2', password: PASSWORD, confirmPassword: PASSWORD, role: 'ADMIN',
      permissions: { allowWholesale: false, maxDiscountBasisPoints: 0, allowCreditSales: false, returnLimitMinor: 0n },
    })
    await bridge.updateOperationalSettings({ ...DEFAULT_OPERATIONAL_SETTINGS })
    await bridge.login({ username: 'ada2', password: PASSWORD })
    const sold = await bridge.completePosSale({
      idempotencyKey: 'preview-return-own-1', saleType: 'RETAIL', items: [{ productId: product.id, quantity: '1' }],
      payments: [{ method: 'CASH', amount: '200' }], customerId: null,
    })
    const found = await bridge.findSaleForReturn(sold.receipt.receiptNumber)
    const returned = await bridge.createReturn({
      receiptNumber: sold.receipt.receiptNumber, reason: 'DAMAGED', type: 'REFUND', refundMethod: 'CASH',
      items: [{ saleItemId: found.items[0]!.saleItemId, quantity: '1', condition: 'RESELLABLE' }],
    })
    expect(returned.status, 'this Admin has no return allowance, so it waits').toBe('PENDING')
    await expect(bridge.resolveReturnApproval(returned.id, 'APPROVE')).rejects.toThrow(/their own return request/u)
  })
})
