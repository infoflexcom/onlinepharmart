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
import type { InventoryOverview, ProductRecord } from '@shared/inventory/types'
import { InventoryWorkspace } from './InventoryWorkspace'

/**
 * The stock screen's cost column, mounted into a real DOM.
 *
 * The screen used to decide for itself who may see a cost — `const isAdmin = user.role === 'ADMIN'` — and hid the column
 * behind it, while the *service* decided separately, with its own `actor.role === 'ADMIN'`, whether to send one. Two
 * decisions about one question, in two processes, with nothing tying them together. That is why the shop setting the
 * Admin could tick ("Supervisor can see cost", which the brief words as *cost only if the Admin enables it*) could be
 * made to work in the service and still show nothing: the screen would have kept hiding a column it was sent.
 *
 * So the screen now renders what it was given. There is no role in these tests on purpose — the same payload shows the
 * column whoever is signed in, and a payload with no cost in it does not, because a column of em-dashes under a heading
 * reading "Cost" tells a person the figure exists and is being withheld from them.
 */

const CURRENCY = getCurrency('NGN')!
const DISPLAY = defaultDisplayOptions(CURRENCY)

const PERMISSIONS = {
  allowWholesale: false, maxDiscountBasisPoints: 0, allowCreditSales: false, returnLimitMinor: 0n,
}

/** A Supervisor: the one role whose cost visibility the Admin decides, and who can open this page in every edition. */
const SUPERVISOR: PublicUser = {
  id: 'user-supervisor', fullName: 'Sade Balogun', username: 'sade', role: 'SUPERVISOR',
  isActive: true, isLocked: false, permissions: PERMISSIONS,
}

function product(costMinor: bigint | null): ProductRecord {
  return {
    id: 'product-1', sku: 'MED-001', name: 'Vitamin C 500mg', brand: 'Harbor', description: '',
    barcode: '1234567890123', additionalBarcodes: [], category: 'Vitamins', subCategory: 'Supplements',
    department: '', shelfLocation: 'A-01', unit: 'tablet', packSizeUnits: 10,
    costMinor, retailPriceMinor: 2000n, wholesalePriceMinor: 1800n, wholesaleMinimumQuantityMilli: 5000n,
    reorderLevelMilli: 2000n, quantityMilli: 40_000n, reservedMilli: 0n, rowVersion: 1, stockVersion: 1,
    genericName: 'Ascorbic acid', prescriptionRequired: false, weighedItem: false, pluCode: '',
    pricePerKgMinor: null, expiryTracking: false, isActive: true, variants: [],
  }
}

/** The overview as the service sends it: cost present, or cost withheld as a null. */
function overview(costMinor: bigint | null): InventoryOverview {
  return { edition: 'PHARMACY', products: [product(costMinor)], alerts: [], suppliers: [], categories: [], departments: [] }
}

function bridge(costMinor: bigint | null): InfoflexBridge {
  return {
    getInventoryOverview: vi.fn(async () => overview(costMinor)),
  } as unknown as InfoflexBridge
}

function bootstrap(): BootstrapData {
  return {
    settings: {
      profile: { name: 'Harbor Health', address: '12 Dock Road, Lagos', phone: '+234 1 555 0100' },
      currency: CURRENCY, display: DISPLAY, setupComplete: true, currencyConfirmed: true, currencyLocked: false,
      operational: { ...DEFAULT_OPERATIONAL_SETTINGS },
    },
    appInfo: { productName: 'Infoflex', appVersion: '0.1.0', runtime: 'desktop' },
    setupContext: { edition: 'PHARMACY' },
    currentUser: SUPERVISOR,
  } as unknown as BootstrapData
}

let container: HTMLDivElement
const roots: Array<{ unmount: () => void }> = []

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
})

afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks()
})

async function mount(costMinor: bigint | null, user: PublicUser = SUPERVISOR): Promise<void> {
  const root = createRoot(container)
  roots.push(root)
  await act(async () => {
    root.render(<InventoryWorkspace
      bridge={bridge(costMinor)}
      bootstrap={bootstrap()}
      user={user}
      mode="products"
      onNavigate={() => {}}
    />)
  })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
}

function headers(): string[] {
  return [...container.querySelectorAll<HTMLElement>('.inventory-table thead th')].map((node) => node.textContent ?? '')
}

function costCells(): string[] {
  const column = headers().indexOf('Cost')
  if (column < 0) return []
  return [...container.querySelectorAll<HTMLTableRowElement>('.inventory-table tbody tr')]
    .map((row) => row.querySelectorAll('td')[column]?.textContent ?? '')
}

describe('the cost column follows what the service sent', () => {
  it('shows the cost it was sent, to a role that used to be refused it', async () => {
    // A Supervisor with the shop setting on. The service sends the figure, so the screen shows it — this is the half of
    // the setting that never worked, and the reason the column cannot be gated on the signed-in role any more.
    await mount(1000n)
    expect(headers()).toContain('Cost')
    expect(costCells()).toEqual([formatMoney(1000n, CURRENCY, DISPLAY)])
  })

  it('shows no cost column at all when the service withheld it', async () => {
    // Not a column of em-dashes: the heading promises a figure, and an empty one under it reads as withheld rather than
    // as not set. The screen has no way to tell those apart, so it shows only what arrived.
    await mount(null)
    expect(headers()).not.toContain('Cost')
    expect(costCells()).toEqual([])
    // And the rest of the row is untouched — quantities and prices are the reason this role has the page at all.
    expect(headers()).toContain('On hand')
    expect(headers()).toContain('Retail price')
  })

  // One mount per test: a second `mount()` into the same container would leave the first root attached and the two
  // states would be read as one screen's text.
  it('says in words that costs are hidden, while it is hiding them', async () => {
    await mount(null)
    expect(container.textContent).toContain('Costs are hidden')
  })

  it('does not promise costs are hidden beside a column of them', async () => {
    await mount(1000n)
    expect(container.textContent).not.toContain('Costs are hidden')
    // Still true for a Supervisor, and the reason the sentence can stay as it was written: they may read a cost, they
    // may not set one.
    expect(container.textContent).toContain('Product prices and costs are Admin-managed')
  })
})
