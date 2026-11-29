// @vitest-environment jsdom
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getCurrency } from '@shared/currency/catalog'
import { defaultDisplayOptions } from '@shared/currency/money'
import { DEFAULT_OPERATIONAL_SETTINGS } from '@shared/shop/types'
import type { SetupContext, ShopSettings } from '@shared/shop/types'
import type { InfoflexBridge } from '@shared/bridge'
import { ROLE_LABELS } from '../../../../packages/core/src/roles'
import { SetupScreen } from './SetupScreen'

/**
 * The setup wizard's team-size steppers, mounted into a real DOM.
 *
 * This is the first screen a customer meets, and it is where they decide how many of each role to buy seats for — so the
 * three names on it are the three names the product will be judged by. They were written out here by hand, under a
 * comment claiming they came from `SIZED_ROLES`, a list in the seats *service* that this file never imported. They now
 * come from `roleLabel`, the table the shell, the seats screen, the demo panel and the Admin's phone read too, and these
 * tests exist so the derivation cannot be quietly undone: a stepper that named all three roles the same, or that named
 * one of them by the word the vocabulary retired, would be visible to a customer on day one and to no other test.
 */

const CURRENCY = getCurrency('NGN')!
const DISPLAY = defaultDisplayOptions(CURRENCY)

const SETTINGS: ShopSettings = {
  profile: { name: 'Harbor Health', address: '12 Dock Road, Lagos', phone: '+234 1 555 0100' },
  currency: CURRENCY, display: DISPLAY, setupComplete: false, currencyConfirmed: false, currencyLocked: false,
  operational: { ...DEFAULT_OPERATIONAL_SETTINGS },
} as unknown as ShopSettings

function context(overrides: Partial<SetupContext> = {}): SetupContext {
  return {
    licenseActivated: true, edition: 'PHARMACY', installerCurrencyCode: 'NGN', licenseDefaultCurrencyCode: 'NGN',
    currencyLocked: false, vendorCurrencyLocked: false, initialCurrency: CURRENCY, productName: 'Infoflex',
    seatCaps: { account: 2, user: null, supervisor: 0 },
    seatDefaults: { account: 1, user: 1, supervisor: 0 },
    ...overrides,
  }
}

function bridge(): InfoflexBridge {
  return { completeFirstRun: vi.fn(async () => {}) } as unknown as InfoflexBridge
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

async function mount(overrides: Partial<SetupContext> = {}): Promise<void> {
  const root = createRoot(container)
  roots.push(root)
  await act(async () => {
    root.render(<SetupScreen
      bridge={bridge()}
      settings={SETTINGS}
      context={context(overrides)}
      productName="Infoflex"
      onComplete={() => {}}
    />)
  })
}

/** The heading of each stepper, in the order the screen lists them. */
function stepperNames(): string[] {
  return [...container.querySelectorAll<HTMLElement>('.seat-stepper__heading strong')].map((node) => node.textContent ?? '')
}

describe('the team-size steppers name the roles they size', () => {
  it('names all three, and names each one differently', async () => {
    await mount()
    expect(stepperNames()).toEqual(['Account', 'User', 'Supervisor'])
    // Derived from the table too, so this screen and the shell cannot drift: the same three words, from the same place.
    expect(stepperNames()).toEqual([ROLE_LABELS.ACCOUNT, ROLE_LABELS.USER, ROLE_LABELS.SUPERVISOR])
  })

  it('names the buttons and the number field after the role, not after a role it was not given', async () => {
    await mount()
    // A screen-reader user hears these instead of the heading. They used to be built from the same hand-written label,
    // and a mutation that named every stepper the same would make "One more Account" mean three different rows.
    const labels = [...container.querySelectorAll<HTMLElement>('.seat-stepper__controls button, .seat-stepper__controls input')]
      .map((node) => node.getAttribute('aria-label') ?? '')
    expect(labels).toEqual([
      'One fewer Account', 'Number of Account seats', 'One more Account',
      'One fewer User', 'Number of User seats', 'One more User',
      'One fewer Supervisor', 'Number of Supervisor seats', 'One more Supervisor',
    ])
  })

  it('never calls a role by the word the vocabulary retired', async () => {
    await mount()
    expect(container.textContent ?? '', 'the steppers and their notes').not.toMatch(/cashier/ui)
  })

  it('says a cap of zero is not on the licence, which is different from no cap at all', async () => {
    await mount()
    const caps = [...container.querySelectorAll<HTMLElement>('.seat-cap')].map((node) => node.textContent ?? '')
    // The fixture caps Account at 2, leaves User uncapped and puts Supervisor at zero: three different meanings, three
    // different sentences, and none of them a number the customer has to interpret.
    expect(caps).toEqual(['Up to 2', 'Not on this licence'])
  })
})
