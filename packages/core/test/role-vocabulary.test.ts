import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { LEGACY_ROLE_ALIASES, ROLES, SIZED_ROLES, STORED_ROLES, type StoredRole } from '../src/index'
import { ASSIGNABLE_ROLES, type UserRole } from '../../../src/shared/auth/types'

/**
 * How many places write out a list of role names, and what each one owns.
 *
 * The role vocabulary is four names, and the product asks questions about them in a table — `capabilities.ts` says what
 * each role may do and `policy.ts` says who may use each channel and route. A list of role names written anywhere else
 * is a second answer to a question the table already answers, and the copies are what drift: `preview-audit.ts` listed
 * the roles that could appear in a day's audit as Admin, Account and Supervisor, when the three activities that can put
 * a person in the installed product's list are all held by Admin and Account alone. The demo offered a Supervisor as an
 * account the product could never list. That copy is gone; it asked the table instead.
 *
 * So this file does two things. It states the relationships between the lists that remain — which is what stops two of
 * them meaning different things by the same names — and it **counts the places a list is written out at all**, so that a
 * new copy fails here and names the file, rather than waiting to be found by somebody reading two files side by side.
 *
 * The census covers source, not tests. A test that writes out `['ADMIN', 'ACCOUNT']` is doing the right thing: a derived
 * assertion cannot catch a mapping that is wrong but equivalent, so the expectations here and elsewhere are literals on
 * purpose. What must not be written out is a list the product then *obeys*.
 */

/** Every directory that holds build output or dependencies, where a copy would not be a copy of anything. */
const SKIP_DIRECTORIES = new Set([
  'node_modules', '.git', 'build', 'dist', 'out', '.next', '.turbo', 'coverage', '.output', '.nuxt',
])

const ROLE_NAME = String.raw`(?:ADMIN|SUPERVISOR|ACCOUNT|USER|CASHIER)`

/** The three shapes a hand-written list of roles takes: an array, a union type, and a chain of comparisons. */
const LIST_SHAPES: ReadonlyArray<RegExp> = [
  new RegExp(String.raw`\[\s*'${ROLE_NAME}'\s*(?:,\s*'${ROLE_NAME}'\s*)+\]`, 'u'),
  new RegExp(String.raw`'${ROLE_NAME}'\s*(?:\|\s*'${ROLE_NAME}'\s*)+`, 'u'),
  new RegExp(String.raw`role === '${ROLE_NAME}'\s*\|\|[^)\n]*role === '${ROLE_NAME}'`, 'u'),
]

/** The declaration a hit belongs to, so a copy is named rather than merely located. */
const DECLARATION = /(?:export\s+)?(?:declare\s+)?(?:const|type|interface|let|var)\s+([A-Za-z0-9_]+)/u

/**
 * The nine places allowed to write role names out, and what each one is.
 *
 * A tenth is a defect until somebody writes here what it owns. The two sets inside `policy.ts` are written out on
 * purpose and are not copies of `ROLES`: `EVERYONE` happening to name all four today is a fact about the table, and
 * deriving it would mean a fifth role silently received every `EVERYONE` row without anybody deciding that it should.
 */
const ALLOWED: Readonly<Record<string, string>> = {
  'packages/core/src/roles.ts#ROLES': 'the vocabulary itself',
  'packages/core/src/roles.ts#STORED_ROLES': 'the vocabulary plus the deprecated alias the column still admits',
  'packages/core/src/roles.ts#SIZED_ROLES': 'the seats list, moved here so the screen and the service share it',
  'packages/core/src/policy.ts#ADMIN_SUPERVISOR': 'a named row set; a new role must be given it deliberately',
  'packages/core/src/policy.ts#EVERYONE': 'a named row set; a new role must not receive it silently',
  'src/shared/auth/types.ts#UserRole': 'the shared wire type, pinned to StoredRole below',
  'src/shared/auth/types.ts#ASSIGNABLE_ROLES': 'the creation form, pinned to ROLES below',
  'src/shared/mobile/admin-types.ts#MobileCashierRole': 'the phone wire type, pinned in mobile-admin-service.test.ts',
  'src/shared/mobile/admin-types.ts#MOBILE_CASHIER_ROLES': 'the phone list, pinned in mobile-admin-service.test.ts',
}

function sourceFiles(directory: string): string[] {
  const found: string[] = []
  for (const entry of readdirSync(directory)) {
    const path = join(directory, entry)
    if (statSync(path).isDirectory()) {
      if (!SKIP_DIRECTORIES.has(entry)) found.push(...sourceFiles(path))
      continue
    }
    if (!entry.endsWith('.ts') && !entry.endsWith('.tsx')) continue
    if (entry.includes('.test.')) continue
    found.push(path)
  }
  return found
}

/** Every hand-written list of role names in the product's own source, as `path#declaration`. */
function writtenOutLists(): Array<{ key: string; where: string; line: string }> {
  const hits: Array<{ key: string; where: string; line: string }> = []
  for (const path of sourceFiles('.')) {
    // `./src/…` -> `src/…`, so a key reads the way an import does.
    const relative = path.startsWith('./') ? path.slice(2) : path
    const lines = readFileSync(path, 'utf8').split('\n')
    lines.forEach((text, index) => {
      const trimmed = text.trim()
      // A comment may name the roles it is talking about; that is prose, not a list the product obeys.
      if (trimmed.startsWith('*') || trimmed.startsWith('//') || trimmed.startsWith('/*')) return
      if (!LIST_SHAPES.some((shape) => shape.test(text))) return
      const declared = DECLARATION.exec(text)?.[1] ?? '(written inline)'
      hits.push({ key: `${relative}#${declared}`, where: `${relative}:${index + 1}`, line: trimmed.slice(0, 120) })
    })
  }
  return hits
}

describe('the role vocabulary is written out only where it is owned', () => {
  it('finds no copy of a list the vocabulary already owns', () => {
    const hits = writtenOutLists()
    const unexplained = hits.filter((hit) => !(hit.key in ALLOWED))
    expect(
      unexplained.map((hit) => `${hit.where} ${hit.key} — ${hit.line}`),
      'a list of role names written outside the nine places that own one; ask the table, or say here what this owns',
    ).toEqual([])
    // And the nine are all still there: an allowlist that silently stops matching would pass the assertion above by
    // finding nothing at all, which is the vacuous pass this census exists to avoid.
    expect(hits.length, 'the census stopped finding the lists it is meant to be counting').toBe(Object.keys(ALLOWED).length)
    expect(new Set(hits.map((hit) => hit.key)).size, 'two of the nine are in the same declaration').toBe(Object.keys(ALLOWED).length)
  })

  it('sizes every role but the Admin, which is the rule the seats service enforces', () => {
    // Sorted, because the order is the screen's — the order the Admin reads the counts in — and not part of the rule.
    expect([...SIZED_ROLES].sort()).toEqual(ROLES.filter((role) => role !== 'ADMIN').sort())
    expect(SIZED_ROLES, 'the Admin exists by default and is not sized').not.toContain('ADMIN')
  })

  it('stores the four roles plus the deprecated aliases, and assigns neither alias to a new account', () => {
    const aliases = Object.keys(LEGACY_ROLE_ALIASES)
    expect([...STORED_ROLES].sort()).toEqual([...ROLES, ...aliases].sort())
    // `ASSIGNABLE_ROLES` and `ROLES` name the same four today. They are not the same fact — one is "the roles there
    // are" and the other is "the roles the creation form may offer" — so the pin is that the form offers nothing the
    // vocabulary has not heard of and never offers an alias, not that the two lists are equal forever.
    for (const role of ASSIGNABLE_ROLES) {
      expect(ROLES as readonly string[], `the creation form offers ${role}`).toContain(role)
      expect(aliases, `the creation form offers the deprecated ${role}`).not.toContain(role)
    }
    expect(aliases.length, 'an alias with no stored role would be unreachable anyway').toBeGreaterThan(0)
  })

  it('means the same five values by UserRole as by StoredRole', () => {
    // Both directions, at compile time and with no list written out: if either type gained a member the other did not
    // know, one of these two lines would stop compiling, which is the point.
    const storedIsAssignable: UserRole[] = [...STORED_ROLES]
    const assignableIsStored = (role: UserRole): StoredRole => role
    expect(storedIsAssignable.length).toBe(STORED_ROLES.length)
    expect(assignableIsStored('CASHIER')).toBe('CASHIER')
  })
})
