// @vitest-environment jsdom
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getCurrency } from '@shared/currency/catalog'
import { defaultDisplayOptions } from '@shared/currency/money'
import { DEFAULT_OPERATIONAL_SETTINGS } from '@shared/shop/types'
import type { BootstrapData } from '@shared/shop/types'
import type { InfoflexBridge } from '@shared/bridge'
import type { AppPage, NavigationItem, PublicUser } from '@shared/auth/types'
import type { InventoryOverview } from '@shared/inventory/types'
import { pagesForRole } from '@shared/auth/policy'
import { can } from '../../../../packages/core/src/capabilities'
import { resolveRole } from '../../../../packages/core/src/roles'
import { ROLES, ROLE_LABELS, STORED_ROLES } from '../../../../packages/core/src/roles'
import { AppShell } from './AppShell'

/**
 * The shell every screen hangs from.
 *
 * The shell decides very little — the host hands it the navigation, and each page decides its own controls. What it does
 * decide is what it *says about the person signed in*, and one of those sayings was wrong. A note reading "This role
 * cannot access sales transactions" was gated on a hand-written list:
 *
 *     user.role === 'ADMIN' || user.role === 'SUPERVISOR' || user.role === 'CASHIER'
 *
 * That list is wrong in both directions, and it is not vestigial: there is no dashboard component, so the placeholder
 * this note lives in *is* the landing page for every role, and it is also what a dozen delivered-later pages fall
 * through to. USER and ACCOUNT — the two roles that run a till, whose navigation includes `pos` and for whom the shell
 * renders the till with no role condition at all — were told they cannot access sales transactions. SUPERVISOR, the one
 * role with no `pos` page in any edition, was not told. And CASHIER is the deprecated stored value, listed while the
 * two live roles it became were not.
 *
 * So the note is now derived from the same capability set the Server enforces, and the tests below assert both the
 * derivation and the absolutes, because a derived assertion alone would stay green if the capability set moved with the
 * screen.
 */

const CURRENCY = getCurrency('NGN')!
const DISPLAY = defaultDisplayOptions(CURRENCY)

interface Bridge extends Pick<InfoflexBridge,
  'getNavigation' | 'openPage' | 'listPendingMobileApprovals' | 'approveMobileDevice' | 'rejectMobileDevice'
  | 'getInventoryOverview' | 'listPosCustomers' | 'listHeldPosCarts' | 'listRecentPosSales' | 'quotePosSale'> {}

function permissions(overrides: Partial<PublicUser['permissions']> = {}): PublicUser['permissions'] {
  return {
    allowWholesale: false, maxDiscountBasisPoints: 0, allowCreditSales: false, returnLimitMinor: 0n,
    ...overrides,
  }
}

function user(role: PublicUser['role'], id = `user-${role.toLowerCase()}`): PublicUser {
  return { id, fullName: `${role} Person`, username: id, role, isActive: true, isLocked: false, permissions: permissions() }
}

/**
 * The pages the host would hand this role, built the way the host builds them: its label table, filtered to the pages
 * the role may open, in the table's order (desktop-host-controller.ts:97 `PAGE_LABELS` and :294 `getNavigation`, which
 * filters it through `canAccessPage`). Mirrored rather than imported — the renderer must not pull in the host — so the
 * labels are the host's real ones, including `pos` being 'POS' and not the 'Point of Sale' the shell's own `pageLabel`
 * uses for the placeholder heading.
 */
const HOST_PAGE_LABELS: readonly NavigationItem[] = [
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'pos', label: 'POS' },
  { id: 'products', label: 'Products' },
  { id: 'stock', label: 'Stock / Purchases' },
  { id: 'returns', label: 'Returns' },
  { id: 'customers', label: 'Customers' },
  { id: 'reports', label: 'Reports' },
  { id: 'audit', label: 'Daily Audit' },
  { id: 'users', label: 'Users' },
  { id: 'mobile', label: 'Mobile Access' },
  { id: 'settings', label: 'Settings' },
  { id: 'departments', label: 'Departments' },
  { id: 'promotions', label: 'Promotions' },
  { id: 'loyalty', label: 'Loyalty' },
  { id: 'shifts', label: 'Shifts' },
  { id: 'batches', label: 'Batches / Expiry' },
  { id: 'approvals', label: 'Approvals' },
  { id: 'orders', label: 'Orders' },
]

function navigationFor(role: PublicUser['role'], edition: 'PHARMACY' | 'SUPERMARKET' | 'BOTH' = 'BOTH'): NavigationItem[] {
  const resolved = resolveRole(role) ?? 'USER'
  const allowed = new Set(pagesForRole(resolved, edition))
  return HOST_PAGE_LABELS.filter(({ id }) => allowed.has(id))
}

function bootstrapFor(who: PublicUser, edition: 'PHARMACY' | 'SUPERMARKET' | 'BOTH' = 'BOTH'): BootstrapData {
  return {
    settings: {
      profile: { name: 'Harbor Health', address: '12 Dock Road, Lagos', phone: '+234 1 555 0100' },
      currency: CURRENCY, display: DISPLAY, setupComplete: true, currencyConfirmed: true, currencyLocked: false,
      operational: { ...DEFAULT_OPERATIONAL_SETTINGS },
    },
    appInfo: { productName: 'Infoflex', appVersion: '0.1.0', runtime: 'desktop' },
    setupContext: { edition },
    currentUser: who,
  } as unknown as BootstrapData
}

function bridgeDouble(who: PublicUser, overrides: Partial<Bridge> = {}): Bridge {
  return {
    getNavigation: vi.fn(async () => navigationFor(who.role)),
    openPage: vi.fn(async (page: AppPage) => ({ page })),
    listPendingMobileApprovals: vi.fn(async () => []),
    approveMobileDevice: vi.fn(async () => []),
    rejectMobileDevice: vi.fn(async () => []),
    getInventoryOverview: vi.fn(async () => ({ products: [] } as unknown as InventoryOverview)),
    listPosCustomers: vi.fn(async () => []),
    listHeldPosCarts: vi.fn(async () => []),
    listRecentPosSales: vi.fn(async () => []),
    quotePosSale: vi.fn(async () => { throw new Error('nothing in the basket to price') }),
    ...overrides,
  } as Bridge
}

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>

async function mountShell(who: PublicUser, overrides: Partial<Bridge> = {}): Promise<{ container: HTMLDivElement; bridge: Bridge }> {
  const bridge = bridgeDouble(who, overrides)
  await act(async () => {
    root.render(<AppShell
      bridge={bridge as unknown as InfoflexBridge}
      bootstrap={bootstrapFor(who)}
      onLogout={() => {}}
      onSettingsUpdated={() => {}}
    />)
  })
  await settle()
  return { container, bridge }
}

async function settle(): Promise<void> {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
}

function textOf(scope: ParentNode): string {
  return (scope.textContent ?? '').replace(/\s+/gu, ' ')
}

const SALES_NOTE = 'This role cannot access sales transactions.'

function navButtons(scope: ParentNode): HTMLButtonElement[] {
  return [...scope.querySelectorAll<HTMLButtonElement>('nav[aria-label="Main navigation"] button')]
}

/**
 * The button's own label. Each button also renders a `NavGlyph`, which is itself a span, so neither the button's text
 * nor its first span is the label — it is the span that is not the glyph.
 */
function navLabel(button: HTMLButtonElement): string {
  return [...button.querySelectorAll('span')].filter((span) => !span.classList.contains('nav-glyph'))
    .map((span) => span.textContent ?? '').join('')
}

function navLabels(scope: ParentNode): string[] {
  return navButtons(scope).map(navLabel)
}

/**
 * Force the shell onto a page the host would have refused, by answering a different page than was asked for.
 *
 * `openPage` in the host calls `requirePageAccess`, so in the product a non-Admin can never reach the users, settings or
 * mobile screens at all. The shell gates them a second time, and this is how that second gate is tested: make the
 * transport lie and see whether the shell still refuses to render the screen. The assertion is the negative one — the
 * gated screens never mount for a role that may not open them, so none of their bridge methods are needed.
 */
async function forcePage(shell: HTMLDivElement, bridge: Bridge, page: AppPage): Promise<void> {
  const openPage = bridge.openPage as ReturnType<typeof vi.fn>
  const getNavigation = bridge.getNavigation as ReturnType<typeof vi.fn>
  openPage.mockImplementation(async () => ({ page }))
  // Lying about the navigation too is not optional. The shell re-reads it whenever the page changes and, if the page it
  // is on is not among the items offered, resets to the first one — so a transport that returns a page the navigation
  // does not list is corrected by the shell before anything renders, and the gate would never be exercised. Handing it
  // the Admin's navigation keeps the forced page on screen, which is the only way to see what the shell does with it.
  getNavigation.mockImplementation(async () => navigationFor('ADMIN'))
  // Click any button: `openPage` answers the forced page whatever was asked for. The button for the forced page cannot
  // be clicked — the shell is still showing this role's navigation, and the override only takes effect on the fetch the
  // page change triggers.
  const button = navButtons(shell)[0]
  if (!button) throw new Error('the shell offered no navigation at all')
  act(() => { button.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
  await settle()
}

async function goTo(shell: HTMLDivElement, bridge: Bridge, role: PublicUser['role'], page: AppPage): Promise<void> {
  const label = navigationFor(role).find((item) => item.id === page)?.label
  if (!label) throw new Error(`the host would not offer ${page} to a ${role}`)
  const button = navButtons(shell).find((element) => navLabel(element) === label)
  if (!button) throw new Error(`the shell offered no button labelled ${label}`)
  act(() => { button.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
  await settle()
  expect(bridge.openPage).toHaveBeenCalledWith(page)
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

describe('what the shell says about the person signed in', () => {
  it('does not tell a till operator they cannot sell', async () => {
    // The regression, in both directions. USER and ACCOUNT are the roles that run a till: `pos` is in their navigation
    // and the shell renders PosWorkspace for them with no role condition at all.
    for (const role of ['USER', 'ACCOUNT'] as const) {
      const { container: shell } = await mountShell(user(role))
      expect(textOf(shell), `${role} lands on the dashboard`).toContain('Dashboard')
      expect(textOf(shell), `${role} is not told they cannot sell`).not.toContain(SALES_NOTE)
      expect(navLabels(shell), `${role} is offered the till`).toContain('POS')
    }
  })

  it('tells a Supervisor they cannot sell, which is the one role that cannot', async () => {
    const { container: shell } = await mountShell(user('SUPERVISOR'))
    expect(textOf(shell)).toContain(SALES_NOTE)
    expect(navLabels(shell), 'and is not offered the till').not.toContain('POS')
  })

  it('does not tell an Admin they cannot sell', async () => {
    const { container: shell } = await mountShell(user('ADMIN'))
    expect(textOf(shell)).not.toContain(SALES_NOTE)
  })

  it('reads the note off the capability set, for every role the database can hold', async () => {
    // Derived, so the shell and the Server cannot drift; asserted as absolutes above, so the derivation cannot drift
    // with the screen and take the tests along.
    for (const stored of STORED_ROLES) {
      const role = resolveRole(stored)
      const maySell = role !== null && can(role, 'build_order')
      const { container: shell } = await mountShell(user(stored, `user-${stored.toLowerCase()}`))
      expect(textOf(shell).includes(SALES_NOTE), `${stored} is told it cannot sell`).toBe(!maySell)
    }
  })

  it('treats a deprecated CASHIER row as the role it became', async () => {
    // `users.role` may still hold CASHIER. It became USER, which sells, so the note must not appear — and `can` throws
    // on a role it has never heard of, so a shell that passed the stored value straight in would not render at all.
    const { container: shell } = await mountShell(user('CASHIER', 'user-legacy'))
    expect(textOf(shell)).not.toContain(SALES_NOTE)
    expect(shell.querySelector('[role="alert"]'), 'no refusal, no crash').toBeNull()
    expect(navButtons(shell).length, 'and it still gets a navigation').toBeGreaterThan(0)
  })

  it('says the mobile app is unavailable to every role but the Admin', async () => {
    // Correct today, and pinned because it is the same kind of claim as the one that was wrong: a sentence about what a
    // role may reach, written in the shell rather than read from the map that decides it.
    for (const stored of STORED_ROLES) {
      const { container: shell } = await mountShell(user(stored, `user-${stored.toLowerCase()}`))
      const note = 'Mobile app: not available for this role.'
      expect(textOf(shell).includes(note), `${stored}`).toBe(stored !== 'ADMIN')
    }
    for (const edition of ['PHARMACY', 'SUPERMARKET', 'BOTH'] as const) {
      const withMobile = STORED_ROLES.filter((role) => role !== 'CASHIER').filter((role) => pagesForRole(role, edition).includes('mobile'))
      expect(withMobile, `${edition} edition`).toEqual(['ADMIN'])
    }
  })

  it('names the signed-in person as the role they hold, in both places the shell says it', async () => {
    // The sidebar and the top bar each name the role, and both must say the same word the seats screen, the setup
    // wizard and the Admin's phone say — one table in `packages/core/src/roles.ts` supplies it to all of them.
    for (const role of ROLES) {
      const { container: shell } = await mountShell(user(role))
      expect(shell.querySelector('.sidebar-role')?.textContent, `${role} in the sidebar`).toBe(ROLE_LABELS[role])
      expect(shell.querySelector('.shell-user-menu small')?.textContent, `${role} in the top bar`).toBe(ROLE_LABELS[role])
    }
  })

  it('does not call an Account a Cashier, which is what the sidebar said', async () => {
    // The shell's own table was `if ADMIN ... if SUPERVISOR ... return 'Cashier'`, so every role that was neither was
    // named by the word the vocabulary retired when CASHIER split into ACCOUNT and USER. An Account was told they were
    // a cashier on the desktop while the Admin sized them as an "Account" two screens away, and the phone — after an
    // earlier fix — named them "Account" too. Three screens, one person, two names.
    const { container: shell } = await mountShell(user('ACCOUNT'))
    expect(shell.querySelector('.sidebar-role')?.textContent).toBe('Account')
    expect(textOf(shell), 'and the retired word is nowhere in the shell').not.toContain('Cashier')
  })

  it('names a legacy CASHIER row as the User it resolves to', async () => {
    // `users.role` may still hold the deprecated value. The name shown is the name of the role it resolves to, which is
    // what the door, the pages and the till have always treated it as.
    const { container: shell } = await mountShell(user('CASHIER', 'user-legacy'))
    expect(shell.querySelector('.sidebar-role')?.textContent).toBe(ROLE_LABELS.USER)
  })
})

describe('the shell and the pages it renders', () => {
  it('offers exactly the pages the host returned, and invents none', async () => {
    const who = user('USER')
    const { container: shell, bridge } = await mountShell(who)
    expect(bridge.getNavigation).toHaveBeenCalled()
    expect(navLabels(shell)).toEqual(navigationFor('USER').map((item) => item.label))
  })

  it('renders the till for the pos page, not a placeholder promising it later', async () => {
    // This is what makes the placeholder's own `page === 'pos'` branch unreachable: `activePage === 'pos'` is answered
    // before the fallback, for every role the shell offers the page to.
    const who = user('ACCOUNT')
    const { container: shell, bridge } = await mountShell(who)
    await goTo(shell, bridge, 'ACCOUNT', 'pos')
    // 'Point of Sale' would prove nothing: it is PosWorkspace's h2 and also `pageLabel('pos')`, so the placeholder
    // heading contains it too. The eyebrow and the catalogue card are the till's alone.
    expect(textOf(shell), 'the till is on screen').toContain('DESKTOP SALES TERMINAL')
    expect(textOf(shell)).toContain('Search or scan')
    expect(textOf(shell), 'not a promise about a later phase').not.toContain('delivered in their later product phase')
    expect(bridge.getInventoryOverview, 'and it read the catalogue').toHaveBeenCalled()
  })

  it('renders the returns page for a role that may open it', async () => {
    const who = user('ACCOUNT')
    const { container: shell, bridge } = await mountShell(who)
    await goTo(shell, bridge, 'ACCOUNT', 'returns')
    expect(textOf(shell)).toContain('Returns and credit notes')
    expect(textOf(shell)).not.toContain('delivered in their later product phase')
  })

  it('polls for phone approvals only for the Admin', async () => {
    // The watcher is mounted once, above the page chain, and gated on `user.role === 'ADMIN'`. Left ungated it would
    // poll on an interval for every signed-in role, asking the host for something it refuses them — and the watcher
    // swallows that refusal, so the only symptom would be a request every few seconds that can never succeed.
    for (const stored of STORED_ROLES) {
      const who = user(stored, `user-${stored.toLowerCase()}`)
      const { bridge } = await mountShell(who)
      expect(bridge.listPendingMobileApprovals, `${stored}`).toHaveBeenCalledTimes(stored === 'ADMIN' ? 1 : 0)
    }
  })

  it('does not render an Admin-only screen for a role that may not open it, even when the transport lies', async () => {
    // Three gates in the page chain are `activePage === X && user.role === 'ADMIN'`. Drop any one of them and a
    // non-Admin whose transport returns that page gets the screen. The host refuses first, so this is defence in depth —
    // which is exactly the kind of gate that is deleted as redundant and then missed.
    const gated: Array<{ page: AppPage; marker: string; copy: string }> = [
      { page: 'users', marker: '#counts-heading', copy: 'A seat is one person' },
      { page: 'settings', marker: '.settings-stack', copy: 'ADMIN SETTINGS' },
      { page: 'mobile', marker: '#mobile-access-title', copy: 'SECURE ADMIN ACCESS' },
    ]
    for (const role of ['ACCOUNT', 'USER', 'SUPERVISOR'] as const) {
      for (const { page, marker, copy } of gated) {
        const { container: shell, bridge } = await mountShell(user(role))
        await forcePage(shell, bridge, page)
        expect(shell.querySelector(marker), `${role} forced onto ${page} must not get the screen`).toBeNull()
        expect(textOf(shell), `${role} forced onto ${page} must not get its copy`).not.toContain(copy)
        expect(textOf(shell), `${role} forced onto ${page} gets the fallback instead`).toContain('delivered in their later product phase')
      }
    }
  })

  it('agrees with the navigation about who may sell, in every edition', () => {
    // The note is derived from `build_order`; the sidebar comes from the page map. Two sources describing one fact, so
    // the relationship is asserted rather than assumed: the day an edition drops the till but keeps the capability, or
    // the reverse, this fails before a person reads a sentence that contradicts their own sidebar.
    for (const edition of ['PHARMACY', 'SUPERMARKET', 'BOTH'] as const) {
      for (const role of ['ADMIN', 'ACCOUNT', 'SUPERVISOR', 'USER'] as const) {
        expect(can(role, 'build_order'), `${role} in the ${edition} edition`)
          .toBe(pagesForRole(role, edition).includes('pos'))
      }
    }
  })
})
