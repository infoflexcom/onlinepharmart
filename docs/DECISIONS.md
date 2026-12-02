# Architecture, licensing, and security decisions

**Product:** Infoflex Pharm and Infoflex Mart.

**Current phase:** Phase 11 — Vendor Cloud, building on host-enforced licensing, Product/Inventory, POS, Returns, accounting/reporting, settings and backup/restore, the Admin-only LAN PWA (Phase 9) and the Admin phone app (Phase 10). The Electron main process owns authorization and SQLite writes; mobile requests use the same shared report/return services, Admin identity, migration chain, and audit log. Phase 11 adds the vendor-side licence server and phone-friendly portal, the optional internet relay with the desktop's outbound client, and the deployment/privacy/relay-limit documents. Every claim in this file is backed by an automated test or is listed in `docs/PHASES.md` as something this environment could not test.

Packaging note: `better-sqlite3` is pinned to v13, which moved to N-API and ships ABI-stable prebuilt binaries (including `win32-x64`) inside the package. Electron-builder therefore packages the prebuilt binary instead of running `node-gyp` (`build.npmRebuild` is `false`, and `**/*.node` is unpacked from the asar archive). This removed the earlier blocker where the Windows build required cross-compiling a native module for Electron 45's ABI. `src/main/native-packaging.test.ts` guards the contract.

Phase 7 is closed on software scope; see `docs/PHASES.md`. Three hardware gates are owed and carried as release-time tasks, each tagged "needs manual check on real hardware", with step-by-step instructions in `docs/RELEASE-CHECKLIST.md`: (1) Windows x64 graphical installer plus DPAPI `safeStorage` in the packaged app, (2) physical iOS/Android certificate fingerprint check, root-CA trust, Add to Home Screen and update-after-rebuild, (3) live LAN Wi-Fi/router/firewall behaviour confirming LAN-only access with no port forwarding.

## Product and customer-operation rules

- Each installed shop is a single-shop database. The store name is entered by the customer and is never hard-coded. Sales/returns and shared business entries preserve store name, address, and phone snapshots for historical documents.
- NGN is the default currency. Built-in catalog options cover the requested codes; validated custom currencies are supported. Amounts are integer minor units, represented as SQLite `INTEGER` and JavaScript `bigint`. Half-up ties round away from zero. Display and user-input parsing follow the selected currency's precision and separator/symbol preferences.
- There is no foreign-currency payment handling, currency conversion, or live exchange-rate feed. These remain future work.
- Product price/cost entry is parsed against the selected currency's exact 0–4 decimal precision into integer minor units; excess decimals are rejected rather than rounded. Quantities and weights are integer milli-units. Product CSV/XLSX imports provide per-row errors; exports restrict costs to Admins and protect CSV formula prefixes.
- Admins manage products and prices/costs, import catalogs, receive/adjust/count stock, and manage supermarket purchase orders. Other authorized roles can view product/stock information with costs hidden; host authorization is authoritative even when the UI hides controls. The preview bridge is a memory-only demonstration.
- Batch-tracked products use FEFO stock consumption and expiry alerts. Desktop checkout performs its own all-or-nothing sale, payment, stock, batch-allocation, audit, and receipt-snapshot transaction; the separate inventory consume operation remains a stock primitive, not a replacement for checkout. Supermarket weighed-item prices use integer arithmetic and explicit half-up rounding.
- Desktop POS covers retail/wholesale checkout, split tender and customer credit, promotion/manual/loyalty discounts, prescription acknowledgement, FEFO batch snapshots, held carts, retry-safe sale keys, and immutable receipt/reprint history. Tax amounts are currently zero; tax rules and tax reporting are not implemented.
- Desktop Returns links requests to completed receipts, reserves quantities while over-limit approvals are pending, and allows at most one unresolved approval per receipt line to preserve exact value allocation. It completes stock/payment/ledger/loyalty/audit effects atomically. The Admin-configurable return window defaults to seven days (1–365); only Admins can override it with a reason. Sealed eligible Pharmacy items return to their original unexpired batch; non-resellable or expired stock is written off. Refunds, store credit, exchanges, and original sale currency/store document snapshots are recorded.
- The shop currency is locked by the first completed sale, purchase, return, or stock valuation. Draft/pending records alone do not lock it. Day close persists its own currency code but is not a lock trigger. Vendor/license currency policy has a separate schema lock source. License renewal never writes a replacement currency into shop settings; an existing transaction lock takes precedence over later license defaults.
- Every customer or vendor operation—building, installation, activation, currency selection, pairing, updates, and renewals—must have a graphical window or web page. The Build Studio policy page and desktop activation screens are graphical. No customer/vendor operation should require a terminal.

## License authority and lifecycle

- `src/license/license-manager.ts` is the host authority. Renderer navigation is presentation only. `DesktopHostController` checks license state on protected operations; first-run setup and login are refused unless `LicenseManager` returns a currently usable, verified policy. Packaged builds have no development-license bypass.
- The desktop checks the locally stored signed token and policy at startup and on protected calls. A background check-in starts at launch, repeats daily while the license is usable, and retries at the shorter expired/suspended interval. A manual check-in is available in the activation/recovery screen. The renderer refreshes the displayed state periodically; it is not the enforcement mechanism.
- License end dates are exclusive midnight-UTC instants. A license ending today is expired at 00:00 UTC that day. The host handles not-yet-valid, active, grace, expired, suspended, revoked, machine-mismatch, clock-rollback, invalid, and tampered states. A clock-rollback state cannot be cleared by replacing/renewing the license; the operator must correct the clock first.
- A lock does not delete, rewrite, encrypt, or otherwise damage shop data. The activation screen offers recovery options, and the active/grace expiry banner tells operators to finish any in-progress sale before expiry. Host checks prevent a new protected checkout or return from committing under an unusable license; held carts and completed records remain saved. Real Windows validation of interruption/recovery behavior is still required.
- The current license and full license-event history are stored locally in SQLite. Important activation, check-in, failed-attempt, recovery, and policy-import events are audited; activation keys and entered master-password values are not included in audit metadata. Rate-limiting delays for repeated password/key failures increase from 250 ms up to 30 seconds.

## Tokens, policy, secrets, and machine binding

- Online activation responses and imported `.lic` files must be Ed25519-signed by a key trusted by the installation. Only public Ed25519 keys are stored in the vendor policy. No vendor signing private key is included in this repository, app, mock response, or installer. If Build Studio pins a license-service URL, the host requires an exact normalized match before sending an activation key. The client refuses HTTP redirects so credentials cannot be forwarded to a different host. When the policy leaves the URL blank, the first successful activation endpoint is saved for subsequent check-ins; a separate secure endpoint-migration workflow is future work.
- Offline on-site license tokens use HMAC-SHA256 with a per-installation secret held by Electron `safeStorage` (Windows OS-protected storage in the intended deployment). The secret is not stored in SQLite. Current license fields and vendor policy have local HMAC integrity tags; missing, copied, or changed local state fails closed. If the local authenticator is unavailable, recovery by policy import requires the same vendor master-password hash; only current license-authentication state is reset, while license history and shop data remain. If the authenticator is intact but the machine ID differs, the vendor master password can directly issue a replacement bound to the current machine without reimporting or resetting the policy.
- The vendor master password is entered in Build Studio and in the on-site activation screen, but only a salted PBKDF2-SHA256 hash (310,000 iterations) is exported/stored. The password is not written to the policy file, SQLite, audit logs, cloud, mobile, installer, or source as a literal. Build Studio derives the hash in-browser, clears the password fields after export, and makes no network or browser-storage calls.
- `buildstudio/policy.html` exports an `.iflpolicy` containing the salted hash, optional maximum on-site term, license-service URL, and public keys. A blank term means **no configured cap**. The host enforces a configured cap; the supported configuration range is 1–50 years, with 50 years used as an operator sanity limit rather than a default cap. The policy file is schema-validated but is **not digitally signed** in this phase. Distribute it through a controlled vendor channel; future scope is a vendor-signed policy format and protected signing workflow.
- The machine binding is SHA-256 over the OS installation ID supplied by `node-machine-id`, namespaced for Infoflex. It is stable across launches but is **not hardware-backed**: cloned Windows images or privileged OS manipulation can duplicate/change the identifier. This prevents ordinary file-copy reuse but is not proof of physical hardware identity.
- Local HMAC integrity detects accidental/offline database edits and many copy/tamper cases, but a local Windows administrator who can patch the executable, alter OS state, or control the running account is outside this protection boundary. Hardware-backed identity/attestation and a stronger anti-tamper design are future security work.

## Check-ins, reporting, cloud, and privacy

- A check-in sends license ID, machine ID, app version, platform, check-in time, source, online state, and (for an on-site license) the signed-policy/report details needed for vendor reporting: edition, dates, status, default currency code/lock, selected mobile features, Admin-phone limit, and grace days. It never sends shop name, sales, stock, customers, users, transactions, or currency amounts.
- Renewal, edition/feature/status changes, and grace terms are accepted only from a verified signed response. A remote service cannot suspend an offline-only on-site license before the host's first report: the mock creates its server-side record on the first check-in.
- `cloud/mock/server.ts` is a local development harness, not a production service. License/device metadata is kept in process memory only. Its Ed25519 keypair is generated per process and its key ID is random; it does not persist customer licenses across server restarts. The development desktop may trust a public key advertised by a loopback mock only when unpackaged. Do not use this trust mechanism or mock key in production.
- The mock console exercises online activation, first on-site reporting, extension, and suspension/resume. A production cloud must use vendor-managed durable license metadata, protected keys, authentication, authorization, monitoring, and deployment review; it must never become a shop-data store.

## Host, persistence, and shared rules

- Electron main owns `better-sqlite3` at `<app.getPath('userData')>/infoflex.sqlite`. The renderer has no Node/database access and communicates through the narrow typed preload bridge.
- Database opening enables WAL, foreign keys, a busy timeout, and ordered transactional migrations. Migration compatibility imports the previous single `shop_settings` record while preserving existing business and audit rows.
- First-run setup is shown only when the verified license policy is active and no users exist. One immediate SQLite transaction creates the Admin (bcrypt hash), saves the full store/receipt profile, currency and display preferences, applies vendor lock state, and writes audit events. Store name is required. The successful flow returns to login rather than signing in automatically.
- `INFOFLEX_INSTALLER_CURRENCY` is a non-secret installer-to-host preselection setting for supported built-in currencies. A verified license currency takes precedence when there is no transaction lock; a vendor lock is rendered read-only and rechecked by the host.
- Role policy is edition-aware: Cashier and Admin accounts are available in all editions; Supervisor accounts are available only to Supermarket and BOTH licenses. Supervisors cannot manage users, use mobile access, or change Admin settings. Cashier wholesale, maximum discount, credit-sale, and return-limit permissions are stored per user.
- Authentication, account lockout, idle expiry, Admin-only user/password management, edition checks, role-page checks, and protected settings operations run in the host for each IPC request. Sessions store only a user ID and are rehydrated from SQLite on each request. The browser-only preview bridge is in-memory demonstration code, not an authority or production security boundary.
- `ShopService` and `ProductInventoryService` are shared host-side business logic. Desktop IPC calls them only after host license/session/page/role checks; future API adapters must reuse the service/permission layer rather than reimplementing currency or inventory rules in renderer/mobile code. Current Fastify scaffolding does not expose inventory routes.
- `createHostApi()` remains a factory; the Electron `MobileAccessService` explicitly starts it only after a signed-in Admin enables Mobile Access. It uses a private-address SAN leaf certificate signed by a root CA whose private key is encrypted by Electron `safeStorage`. The PWA and API share that HTTPS origin; the Electron server enforces private socket addresses even if a license also has an Internet entitlement. It does not trust forwarded headers or enable CORS. The API stays off by default and shuts down on app quit, LAN entitlement loss, or private-address changes.
- Pairing is a five-minute, one-use eight-digit code rate-limited by socket IP. The Admin-phone limit is rechecked inside the immediate SQLite registration transaction. Access tokens are opaque, high-entropy, 15-minute bearer secrets stored as hashes in `devices`; 90-day refresh tokens are hashed, bound to devices, rotated transactionally, and reuse revokes the device. Explicit logout, Admin revocation, password reset/deactivation/role removal, account invalidation, stale refresh expiry, and detected refresh reuse revoke device sessions. License capacity is freed by revocation.
- The PWA offers only Admin accounting summaries/PDF and pending return approval/rejection. It does not expose POS, stock mutation, customer records, or user management. The service worker caches static assets only; private API data is not cached offline. Each phone must install and fingerprint-check the exported root certificate. Phone trust installation is a manual OS step and is not detectable/enforceable by the desktop.
- Non-Admin, unauthenticated, feature-denied, and inactive-license requests receive generic denials and are audited. Automated tests cover pairing/session lifecycle, certificate generation, the HTTPS listener, local-network restrictions, PWA serving, and shared report/return routes. No physical-phone, real Windows DPAPI, Wi-Fi/firewall, or installer validation is claimed; a security and real-device release check remains required. Do not port-forward or expose the LAN listener to the Internet.
- Database triggers reinforce the currency lock and completed-record rules; stock movements and business entries are append-only. Product CRUD, stock receipt, reasoned adjustments, stocktake variance, purchase-order goods receipt, FEFO inventory consumption, weighed-price calculation, atomic POS sale/payment/receipt, and transactional Returns workflows are implemented host workflows. Tax calculation, payment-processor integration, and redemption of store-credit balances against a later checkout are not implemented; the FEFO consume operation is not a substitute for the POS transaction boundary.
- Sync scaffolding records local cursors and operation receipts with hashes/idempotency references only; it does not store replication payloads or authorize cloud transfer of shop data.

## Schema decisions

- The schema lives in ordered migrations under `src/db/migrations/`; its table reference is `/docs/SCHEMA.md`.
- Money fields use integer minor units only. Quantity/stock/weight fields use integer milli-units. Migration 8 adds product pack/reorder/wholesale fields, primary barcode ordering, purchase-order versions/receipt details, and stock immutability/negative-quantity guards. Product, stock, batch, and purchase-order writes compare optimistic versions in the service.
- Sales use an autoincrement sequence to produce a stored, unique, sequential receipt number. Completed sales cannot be changed or deleted by ordinary writes. Corrections must use a future audited reversal/void workflow, not rewrite history.
- Sales and returns store currency and store identity snapshots; purchases, stock valuation, payments, day close, cashier shifts, cash drawer events, and the shared business ledger also carry currency codes.
- Pharmacy- and supermarket-specific fields coexist in the shared products model; generic/prescription and batch/expiry tracking plus supermarket department, shelf, weighed-item, PLU, variants, and price-per-kg support are edition-aware. Verified edition claims gate service features, and a BOTH license follows the combined rules. Product costs remain Admin-only.
- `user_permissions` contains business permissions and deliberately has no mobile-access toggle. Admin-only mobile access is a host-side role assertion. Cashiers use desktop only.
- Device access credentials and rotating refresh credentials are stored as hashes only. The PWA keeps its bearer/refresh values in phone-browser IndexedDB; desktop TLS CA/server private keys are protected by OS safe storage and never shipped in the PWA. Passwords remain hashes only. License history stores license tokens/claims; no license private key or vendor master password belongs in the app, database, logs, installer, cloud, Build Studio, or mobile assets.

## Phase 8 decisions (settings, backup/restore, hardening)

- **Settings are split into identity and operation.** `ShopProfile` keeps what prints on customer documents (name, address, phone, email, licence number, tax number, logo, footer, thank-you note). A new `OperationalSettings` object holds receipt paper size, the "Powered by Infoflex" toggle, optional VAT, the shop-wide discount ceiling, printer, accepted payment methods, expiry-alert days, loyalty rate, supervisor PIN rules, and scale settings. Both live in the single `settings` row and are saved through `ShopService.updateOperationalSettings`, which validates with `normalizeOperationalSettings`, writes in one transaction with an audit event, and never touches a stored amount.
- **Amounts stay integer minor units; rates stay integer basis points.** VAT rate, discount ceiling, and loyalty rate are stored as basis points (0–10 000) so no percentage is ever a float. The VAT preview computes `total × rate / 10 000` in `BigInt`.
- **Payment methods and the discount ceiling are enforced at the till, not only displayed.** `PointOfSaleService.calculateTender` refuses a tender whose method the shop switched off, and `calculateSale` applies the stricter of the cashier's permission and the shop-wide ceiling. A setting that cannot change behaviour is a lie to the operator, so both are covered by tests. The credit/permission rules are unchanged.
- **Display preferences remain display-only.** "Symbol or code", position, and separators are still editable after the currency locks, and they change formatting only. Every display change is audited (`currency.display.updated`).
- **The currency lock explains itself.** The guard now distinguishes a vendor lock from a transaction lock, using one shared wording module (`src/shared/currency/lock-messages.ts`) so the host message and the Settings panel never disagree. Previously both cases reported "a transaction has been recorded", which was wrong for vendor-locked installs.
- **Backup is a single-file SQLite snapshot plus a JSON manifest.** `VACUUM INTO` produces one consistent copy (write-ahead log folded in) while the app runs, unlike copying the database and its `-wal` at two different moments. The manifest records format, version, timestamp, app version, currency code, store name, byte size, SHA-256, and per-table row counts.
- **Restore validates before it deletes.** Order of checks: Admin confirmation → manifest present and self-consistent → file hash matches the manifest → currency compatible → no newer rows would be lost → copy passes `PRAGMA integrity_check` and row counts on a staging file → only then swap. Every failure leaves the live database untouched, and each message says "Nothing was restored".
- **Restore never rewinds licence state or the paired-device list.** The staging copy has the licence tables (`license_state`, `license_history`, `license_runtime`, `license_vendor_config`), `devices`, `refresh_tokens`, and `backup_log` replaced by the running install's contents; the audit journal is the union of both. Backups never contain or restore credentials from another machine's licence.
- **Currency after restore.** A backup whose currency differs is refused when the live shop has transactions (mixing currencies would silently corrupt reports). On an empty install the restored shop adopts the backup currency and locks it, because the restored books are already kept in it. Restored data with transactions always ends up locked.
- **A restore replaces the database file, so the app restarts.** Older service instances in the same process would be reading a deleted file. The main process reopens the shop repository for the restore's own bookkeeping and then relaunches the app; the customer still only pressed a button. A safety copy of the replaced database is written next to the live database before the swap.
- **Automatic backups are daily and local.** The main process runs a check at start-up and every six hours; the service makes at most one automatic backup per calendar day into the app-data `backups` folder and keeps the thirty newest. A shop with no backup, or one older than seven days, sees a warning in Settings. No command line is required for any backup or restore step.
- **Restore operations are path-confined.** The folder is trimmed and length-capped, the file name is reduced with `basename()` and must match the Infoflex backup naming pattern, and only manifest-verified pairs are restored, so a crafted file name cannot reach outside the chosen folder.
- **Security review is machine-checked.** `src/main/security-review.test.ts` asserts that every IPC channel maps to a specifically guarded host method (with an explicit, reasoned list of the pre-sign-in exceptions), that the IPC registrar rejects sub-frame senders, that preload and main agree on the channel list, that settings/backup methods are Admin-only, that every mobile API route has an authorising pre-handler, that replies are fixed messages rather than raw errors, that no SQL statement interpolates a bound value, that no secret reaches a console call, and that the master password is stored only as a salted PBKDF2-SHA256 hash. New channels or endpoints that skip a check fail the build.

## Phase 10 decisions (the Admin's phone app)

- **Pairing no longer mints a session.** The old flow exchanged the eight-digit code for an access token, which meant possession of a code was the whole of authentication. Now the code only creates a **PENDING** device plus a request token held by the phone; the device has `token_hash = NULL`, so it can reach nothing but the pairing page. The Admin approves on the PC, which activates the phone's request token as its device token, and only then can the phone log in. Approval is not sign-in.
- **Three-step pairing, each step independently useless.** (1) `POST /api/v1/mobile/pair` → `202` with `{requestId, requestToken}` and no credential. (2) `GET /api/v1/mobile/pair/status` long-polls and returns only a status word. (3) `POST /api/v1/mobile/session/login` needs Admin username + password + the device token (+ authenticator code off-LAN). A stolen code gives an attacker nothing; a stolen device token gives an attacker nothing; only the admin's password completes a session.
- **Admin-only is enforced in the host, not by the client or a setting.** `assessMobileEligibility` rejects every non-`ADMIN` role as a first-class reason, `MobileDeviceService.login` always runs bcrypt (a dummy hash for unknown users) so timing does not reveal existence or role, and every failure throws the single constant `MOBILE_LOGIN_DENIED`. `authenticateBearer` re-reads the user row on **every** request, so demotion, deactivation or a lock cuts the phone off on the next call rather than at token expiry. `/api/v1/mobile/session/logout` is Admin-gated too, so there is no mobile route a non-Admin credential can cause to act at all.
- **Lockouts are per device as well as per IP.** Five wrong passwords lock that phone for fifteen minutes even from one address, because the realistic attack on a counter phone is a person holding the unlocked phone. The per-IP budget (5/minute) still sits in front of it, and non-Admin attempts count toward both, so trying a staff account is as expensive as guessing a password.
- **The QR codes are drawn by our own encoder, and checked by someone else's decoder.** The pairing card and the authenticator set-up show a QR image so a normal camera app can open the page without anyone typing `192.168.1.20:43871`. Rather than add a runtime dependency to the desktop bundle, `src/shared/qr/qr-code.ts` implements byte-mode QR with level-M error correction for versions 1–10 (about 213 bytes, far more than any address or `otpauth` URI here). The tests assert structure (finders, timing, dark module, version/alignment placement, determinism, a refusal rather than a truncated code when the payload cannot fit), and the matrices were additionally round-tripped through the independent `jsQR` decoder — `npm install --no-save jsqr && npx tsx scripts/verify-qr-code.ts` covers five LAN/`.local` addresses plus two authenticator URIs, which need versions 7 and 9. That script is deliberately outside `npm test` and outside the dependency list, so the shipped bundle carries no decoder. The image carries the **address only** — never the pairing code, never the password — so a photograph of the screen does not shorten the three-step pairing, and the caption says the code is typed separately.
- **The authenticator secret is sealed by the OS.** `users.totp_secret_ciphertext` holds the secret encrypted with Electron `safeStorage` (DPAPI on Windows); there is no plaintext column and no plaintext log line. Verification accepts ±1 time step and stores `totp_last_step`, so a shoulder-surfed code cannot be replayed. Off-LAN logins always require a code; on-LAN they do not unless the Admin asks for it, which is the balance between the threat (remote attacker) and the friction (owner standing at the till).
- **The four-digit approval code is compared by a human, not by the server.** The phone displays it, the desktop pop-up shows it, and the Admin decides whether they match. It is stored in the audit metadata rather than a plaintext column, and it never authenticates anything by itself.
- **Licence problems get their own message, everything else gets a generic one.** `GET /api/v1/licence` is deliberately public and returns only `{usable, status, message}`; protected routes answer a lapsed licence with a licence-specific sentence so the phone can say "ask the Admin to renew", while role and credential failures stay indistinguishable. The security review's route allowlist names this endpoint explicitly with its reason.
- **`devices` was rebuilt, not altered.** A pending device has no access token, so `token_hash` had to become nullable; SQLite cannot drop `NOT NULL` in place, so migration 14 follows the documented create/copy/drop/rename procedure inside the migration transaction with `foreign_keys` paused and verified with `PRAGMA foreign_key_check` afterwards. Existing pairs keep their token hash and are treated as approved, so an upgrading shop does not re-pair.
- **Only approved phones consume a licence slot.** `LicenseManager.assertAdminPhoneCapacityForUser` counts `approved_at IS NOT NULL`, so a pending request can never block the approval that would let the shop use its licensed phone.
- **An approved phone is not expired just because it has never signed in.** `expireExpiredSessions` skips devices with no refresh token at all; approval is the trusted state and a *session* is what expires. Without this, opening the Mobile Access screen revoked a freshly approved phone — a bug the new tests caught. Abandoned pairing requests are revoked after a day instead.
- **Firewall changes are narrow and explicit.** One inbound TCP rule, one port, **Private profile only**, created only when the Admin presses "Repair firewall rule". Detection reads `Get-NetFirewallRule`/`Get-NetFirewallPortFilter`; a rule scoped to the Public profile counts as blocking because the shop LAN is private. A failed query never claims the port is blocked (that would send the owner chasing the wrong problem).
- **The host keeps running from a tray icon.** Closing the window hides instead of quitting while mobile access is on; "Start Infoflex when Windows starts" uses the normal login-item mechanism with a `--hidden` argument, never a scheduled task or registry edit. A `powerSaveBlocker` is held only while a phone is actually connected and is released the moment it disconnects, so the PC is never left permanently awake.
- **Bluetooth is deliberately not used for mobile access.** iPhone web apps cannot use it (no Web Bluetooth in Safari on iOS), and even where it exists the throughput and reliability are far below Wi-Fi for an approval flow. Bluetooth printers and scanners on the PC are unaffected because they are a desktop concern. This is documented on the screen as well so an owner is not left wondering.
- **One approvals queue for four kinds of request.** `approval_requests.request_type` now carries `RETURN`, `DISCOUNT`, `CREDIT`, and `VOID`, read through a single `ApprovalQueueService` that issues conditional `UPDATE ... WHERE status = 'PENDING'` writes so two Admins pressing Approve cannot both succeed. Every kind is Admin-only. (Returns, discounts and voids were Admin *or Supervisor* when this queue was built; the
  Supervisor became audit-only in the client/server split — see `docs/ARCH_CHANGE_CLIENT_SERVER.md` — and `RESOLVERS` now
  names the Admin for all four. The screens and the preview took longer to agree; see "A role that lost its authority
  keeps its sentences".) The same rows feed the desktop panel and the phone, and every created or resolved request is broadcast on the existing `/api/v1/admin/events` WebSocket; the panel also polls, so a dropped socket degrades to a few seconds' delay rather than a blank screen.
- **Stock changes are idempotent, and the existing table was reused.** `IdempotencyGuard` writes into the `idempotency_keys` table from migration 1 (`route` = scope, `request_hash` = body fingerprint, `response_json` = the original answer) rather than adding a second ledger. The claim and the work share one IMMEDIATE transaction, so a concurrent retry sees the claim and is told to wait; a failure rolls the claim back so a genuine retry can proceed; reusing a key for a *different* body is refused. Optimistic locking (`row_version`/`stock_version` with `UPDATE ... WHERE row_version = ?`) already guarded concurrent *different* edits and is unchanged.
- **Amounts on the phone are formatted on the phone.** The API returns integer minor units as strings plus the currency definition; `mobile/src/main.ts` renders them, so changing the display preferences never requires a server change and no symbol is hard-coded in the shell.

- **The phone's shell is plain DOM, not React.** The Admin PWA ships as one small entry bundle built with `document.createElement` helpers (`mobile/src/admin-screens.ts`) rather than a React runtime. The desktop is React, but the phone is opened on a mid-range Android over a weak shop Wi-Fi: the React runtime and a component tree would add ~45 kB gzipped and a hydration cost before the first screen appears, and none of the phone's screens need component state beyond what a re-render of the whole screen already gives. The screens remain split into pure builders, so they are unit-tested without a browser.
- **Admin-only is enforced in the host, and in four places.** The login refuses every non-Admin with the same generic sentence after the same bcrypt work (`mobile-login-policy.ts`); every phone API call re-reads the user row so a demotion, deactivation or lock bites on the next request rather than at token expiry (`MobileAdminService.requireAdmin`); pairing only ever attaches a device to an Admin; and demoting or deleting an Admin revokes their devices immediately. The phone has no cashier mode and no selling screen at all, so even a hypothetical role confusion has nothing to reach.
- **The phone renders money, and only the currency table spells a symbol.** The API sends integer minor units as strings plus the shop's `CurrencyDefinition` and display options. `mobile/src/money.ts` calls the desktop's own `formatMoney`, so a 0-decimal shop shows `USh 255,000` and a comma-decimal shop shows `1.000,00 €`. The build test asserts that each currency glyph appears in the built shell exactly as many times as the currency table spells it — one changed formatter would break the test rather than ship a second set of rules.
- **Price boxes on the phone accept what the shop's currency accepts.** A price input prefills in the shop's decimal places and separator (`250`, `250,5`), refuses more decimals than the currency allows with the host's own words ("This currency allows at most 0 decimal places"), and then sends a plain decimal that the host parses and validates again. The phone therefore never rounds silently and never invents a second validation rule.
- **A product scanned but never stocked is added from the phone.** The host insists on an SKU; a carton at the shelf has a barcode but no SKU. The phone derives the SKU from the barcode (with a numeric suffix if that SKU is already taken) rather than inventing a new host rule or making the Admin walk to the PC. Everything else — prices, edition rules, the audit trail — goes through the same `ProductInventoryService` the desktop uses.
- **Web Push is deliberately not shipped in this phase; in-app badges are.** A real push implementation needs a VAPID key pair stored by the host, a subscription store, and an iOS-installed-app delivery path that cannot be exercised without a physical iPhone — and the brief lists push as optional with a badge fallback. What ships is the in-app badge (the approvals tab count and the dashboard tiles), which is honest, always current, and needs no key material that this environment could neither test nor keep secure. The decision is recorded here rather than left implied.
- **A screen that was overtaken says "changed, reload" instead of overwriting.** Every stock and product write carries the `rowVersion`/`stockVersion` the screen was built from; a mismatch is a 409 with `reloadRequired: true` and `code: 'STALE_VERSION'`. Stock adjustments also carry an idempotency key generated once per submission, so a retried request after a dropped connection cannot move stock twice.

## Phase 11 — Vendor Cloud (licence server, portal and internet relay)

- **Two builds, one contract.** The licence server ships twice: `cloud/src` (Node, Fastify, SQLite, includes the relay) and `cloud/php` (dependency-free PHP 8.1 + MySQL, no relay). Both speak the identical four-call API that `src/license/server-client.ts` already used, and both sign the same Ed25519 envelope that `src/license/crypto.ts` verifies. That is why the desktop needed no new wire format for Phase 11: a portal-created licence reaches an existing till unchanged. The PHP build is not a second, simpler licensing model — it is the same rules in a language a shared host can run, and its 32-check suite proves the token is byte-identical to the Node build's.
- **The cloud stores licence and contact data only, and refuses the rest.** `ALLOWED_COLUMNS` (Node) and `ifx_allowed_columns()` (PHP) enumerate every column, and a schema test fails on anything not listed; the public API answers `400 business_data_not_permitted` for twenty shop-data keys. Currency travels as a **code** plus a lock flag, never a symbol, rate or amount. This is a construction, not a policy: there is no column that could hold a sale.
- **The vendor's private key is a file, never a value in the tree.** The signing key is loaded from a path (`INFOFLEX_CLOUD_SIGNING_KEY_FILE`, `signing_key_path`) and the cloud refuses to start without it; `secrets.test.ts` walks the repository for PEM bodies and password hashes and fails the build if one appears. The vendor master password never reaches the cloud at all — Build Studio keeps only the PBKDF2 hash.
- **The relay is a documented trusted pass-through, not a claim of end-to-end encryption.** The shop PC dials out (`src/main/relay-client.ts`), the cloud turns HTTP into frames (`cloud/src/relay/server.ts`), and the phone's request is answered by the shop's own listener. The relay terminates TLS and can therefore read what it forwards; libsodium and Noise are not available in this environment and a handshake that only ever ran in a unit test would be a lie. `cloud/docs/RELAY-LIMITS.md` says so plainly, the portal repeats it, and the screen where the Admin ticks the option repeats it again.
- **The phone's link is minted by the shop, from a per-shop key.** After a verified `hello`, the relay sends a `welcome` frame carrying a grant key derived as `HMAC(master secret, shop address)`. A shop can therefore mint links for itself and for no other shop, and it never holds the vendor's secret. The link is an HMAC over `{shopId, machineId, expiresAt}` in `src/shared/relay/protocol.ts` — one copy of that rule, shared by the minting client and the verifying relay, so the two cannot disagree. A link lasts ten minutes and is re-minted every time the screen draws a QR code.
- **A relayed request is an internet request, and the marker that says so is honoured from loopback alone.** The relay client connects to the shop's listener from `127.0.0.1`, which the listener would otherwise classify as the shop's own network — the exact shortcut the design must prevent. So the client adds `x-infoflex-relay: 1`, the listener accepts it **only from a loopback peer** (`arrivalFor`), and a relayed request then requires the `mobileInternet` entitlement and cannot skip the authenticator. A phone on the shop's Wi-Fi adding that header changes nothing, and a public address adding it is still refused. Two tests in `src/api/server.test.ts` are the boundary.
- **The host's rules are untouched by the relay.** The relay cannot approve a device, mint a session or skip TOTP, because it copies bytes into the shop's own API, where `MobileAdminService` and `MobileDeviceService` still require Admin-only identity, device approval and (over the internet) an authenticator code. A cashier is refused over the relay exactly as on the LAN — proved end to end in `src/main/relay-client.test.ts`, where a real cloud relay, the real `RelayClient` and the real listener all run.
- **A frame may name a path, never a destination.** `RelayClient.localTarget()` is fixed by the host; a frame cannot make the shop's computer fetch an arbitrary URL, and with no listener the client answers with its own refusal rather than going elsewhere. Both are asserted.
- **The relay's address is published by the licence server, never typed.** `/api/license/config` carries `relayUrl` when the deployment runs a relay; the desktop stores it (`license_vendor_config.relay_url`) after activation and refreshes it on check-in, accepting only a `wss://` host with a real domain name. A shop cannot be pointed at somebody else's relay by a typo or a phishing e-mail, and switching the relay on later needs no visit to the shop.
- **Internet access is off by default and needs three separate things to be true.** The signed licence must carry `mobileInternet`; the Admin must press the switch on the Mobile Access screen (persisted in `settings.mobile_internet_enabled`, which existed unused since migration 1 and is now wired); and the PC must be running with local mobile access on, because every relayed request is served by that listener. Any one of them false, and the phone falls back to the shop network.
- **Suspension bites immediately.** `RelayHub.disconnectShop` drops an open tunnel and `RelayVerifier.forget` clears the cached decision, so a vendor suspending a licence from a phone disconnects the shop's tunnel rather than waiting for the next reconnect. On the desktop, `applyLicenseChange()` runs whenever the licence summary is read after a check-in, so the screen tells the truth instead of showing a socket that is about to be refused.
- **Deployment is click-first, and the honest exceptions are named.** `cloud/docs/DEPLOYMENT.md` is written for somebody with a hosting panel and no terminal; the two things that genuinely cannot be clicked — generating an Ed25519 key and installing Docker on a bare VPS — are called out with the exact command to forward to support, rather than hidden behind a fake web page (an earlier draft of that guide pointed at a "generate your secrets" URL that did not exist, which was removed).
- **The privacy notice is a template the software already keeps.** `cloud/docs/PRIVACY-NOTICE.md` cites the Nigeria Data Protection Act 2023, names the lawful bases, the retention periods and the NDPC complaint route, and states the relay's limit in the customer's own terms. Every promise in it is either asserted by a test or listed in a short checklist for the vendor.
- **`docs/PHASES.md` records what could not be tested here.** No browser and no phone exist in this environment: the portal is proved through `server.inject` (real routing, real HTML) rather than a screenshot, and the phone's half of the relay is an HTTP request rather than a physical handset. The PHP build's MySQL-specific DDL runs against SQLite because no MySQL server is reachable. Those are stated as gaps, not glossed.

## Phase 12 — Polish, demonstration data and the full test sweep

- **The demonstration dataset is data, not a mode.** Loading it writes ordinary products, batches, promotions and users through the same tables a real shop uses; there is no `demo_mode` flag anywhere and nothing in the sale, report or licence path knows the difference. That is deliberate: a demo that took a different code path would prove nothing about the real one, and a flag would have to be honoured by every query in the system for the rest of its life.
- **Loading demo data is not a transaction.** The brief allows either reading, and this build takes the safer one: a demo load creates no sale, return or purchase, so `isCurrencyLocked()` stays false and an Admin who tries the demo before opening for business can still switch currency afterwards. Only real trading locks what the shop sells in. The one place this required new machinery is stock: `receiveStock` and purchase receipts write a business entry, which the currency-lock guard (correctly) treats as trading. So demonstration opening stock is written by a private `seedOpeningStock()` as `reference_type = 'DEMO_SEED'` movements with a null `created_by` — real enough to be counted, sold and reported, and unmistakably not a purchase.
- **Immutable stock movements got one narrow, explicit exception rather than a weakened trigger.** Migration 15 re-creates `stock_movements_are_immutable_delete` with `WHEN OLD.reference_type <> 'DEMO_SEED'`. Every real movement is still undeletable, and the exception is a single string that the seeding code is the only writer of. The alternative — dropping the trigger for the duration of a removal — would have made the immutability guarantee conditional on a caller's good behaviour.
- **Removal refuses rather than cascade-deletes.** `findRealUsage()` looks for a sale item, a return item, a purchase item, a non-`demo-` movement, or a sale rung up by a demonstration cashier. If it finds any, removal stops and says so in plain words; if it finds none, the dataset is removed cleanly and the catalogue is empty again. A cascade would have been easier and would have been the one path in this application that can delete a completed sale.
- **The currency lock was tested as an attacker would test it.** `src/api/locked-currency-channels.test.ts` invokes the real `settings:change-currency` IPC handler with whatever a hostile renderer would send, calls the host controller beneath it directly, and then throws seven plausible phone routes at the API and asserts each is 404/405. The phone has no currency route today; the point of the test is that adding one later fails here.
- **Every built-in currency is swept, not sampled.** Testing NGN, USD, JPY and KWD proves four rows out of fifty-four. `src/currency/currency.test.ts` now formats, parses, re-parses, negates and rounds an amount in all of them, through each currency's own separators and symbol side. **That sweep found a real bug**: `formatMoney` writes negatives with a true minus sign (U+2212) outside the symbol, and `parseMoney` could not read its own output back. Fixed in `stripCurrencyToken` by lifting the sign, stripping the currency token, and putting the sign back.
- **One palette, checked as a fact.** The Phase 12 brief names navy `#1F3F73`, gold `#C9A24B` and off-white. The desktop stylesheet already used them; the phone app and the mobile-access stylesheet had drifted to `#17345F` and `#C6A45D`. Those literals are now replaced, so a designer comparing a phone screenshot to a desktop screenshot sees the same two colours.
- **Empty states, loading states and confirmation dialogs already existed and were left alone.** Every destructive action in the UI (currency change, user deactivation, revoking a phone, turning off mobile access, regenerating a certificate, removing demo data, discarding a held cart) goes through `window.confirm`; every list has an explicit empty message. Rather than rewriting working components to look more modern, the panel this phase added was given the same treatment and tested that it does it.

- **Money leaves the host as a decimal string, converted in exactly one place.** `JSON.stringify` throws on a BigInt, and the host computes in `bigint` minor units, so every successful phone response has to be converted. Phase 12 found that only one route did it: the reports route answered 500 the first time it was loaded with money in the shop. The fix is not a per-route reminder — it is a single `serializeBigInts` in the route wrapper, so a route added tomorrow is correct by construction. A rule that has to be remembered at every call site is a rule that will be forgotten at one, and this one was.
- **The phone's price parser accepts what the phone's own display prints.** `formatMobileMoney` renders `₦1,234.56`; `parseMoneyInput` refused the symbol, so copying an amount off the dashboard into a price field was rejected. The desktop's parser already tolerated the token, so the phone now does the same. The two parsers still differ deliberately on one point: the phone refuses a negative price outright, because no price is negative and the host would reject it a layer later with a less useful message.

- **A test matrix is re-audited by opening the files, not by reading it.** Phase 12's matrix was wrong once — it claimed phone money coverage in four currencies when the route layer had no successful-response test at all. After fixing that, every remaining row was checked by opening the cited file and locating the claimed scenario. That exercise is cheap and it is the only thing that makes the table worth reading; a matrix nobody re-reads decays into marketing copy. It found one further gap (the phone-API row had only ever run the Both edition), now closed, and confirmed the rest.
- **Test data obeys the same edition rules as the product.** The new per-edition tests initially failed on a Pharmacy licence because the draft set a department and a shelf location — supermarket-only fields — and then because Pharmacy stock arrives as an expiry-tracked lot. That is the service working correctly. The fix belongs in the test data, never in a relaxation of the rule, and both facts are now written into the fixture so the next reader learns them from the code rather than from a failing build.

## Phase 13 — the graphical installer

- **NSIS, driven by electron-builder, rather than Inno Setup.** Both can satisfy the brief. electron-builder already drives NSIS, so the installer and the app it installs come from one build, one version number and one icon set; Inno Setup would be a second toolchain to keep in step with the product. The trade was accepted knowingly: NSIS has no crypto and a weak macro language, and rather than lean on either, the crypto is a separate tested helper and **every rule lives in TypeScript** under `installer/src/`.
- **No business rule is written in NSIS.** The `.nsi` draws pages and does file I/O. The password gate's five-attempt limit, the currency table and its example line, what counts as a green tick or a red cross, which URL may be downloaded and what happens when verification fails — all of it is pure functions with tests. This is not tidiness: `makensis` cannot run in this build environment, so a rule written in NSIS would ship completely unexamined, whereas a rule written in TypeScript is proved by `npm test` before the build machine ever sees it.
- **There is no function that downloads to a URL.** `resolveDownload(id)` takes an allowlist *id* and nothing else, so a caller cannot express "fetch this address instead" even by mistake. The URL is re-validated (HTTPS, allowlisted host) after lookup, which is redundant while the table is the only source — and worth keeping precisely because it still holds if somebody later adds an entry with a typo.
- **An unpinned checksum fails rather than guessing.** `download-allowlist.ts` ships an all-zero SHA-256 for the prerequisite, so a build whose checksum has not been pinned cannot install that prerequisite instead of installing an unverified one. The failure points in the safe direction, and the release step that fixes it is written down in `installer/README.md`.
- **The password gate refuses to live in NSIS.** NSIS can only compare strings, and anything it *can* compute from the password would be trivially reversible from an installer binary that ships to every customer. So the installer shells out to a small bundled helper that does PBKDF2-SHA256 with the same 310,000 iterations and the same hash format the application already uses — one rule, one format, one place to rotate the password. A missing helper fails closed.
- **The installer writes exactly one file for the app, and it holds no secret.** `%ProgramData%\Infoflex\install-config.json` answers one question — which currency — and contains no licence, password, database path or user. The update and repair paths may not write it; only a fresh install may. A corrupt or hand-edited file is treated as "no choice" rather than as an error at startup, because a shop with an unreadable installer setting must still be able to open the app and pick its currency.
- **A custom currency from the installer had to be registered, and was not.** The installer offers "Custom currency...", but `setInstallerCurrencyCode` accepted only built-in ISO codes, so a shop that chose its own money would have had the choice silently dropped at first run and been given the default. Found by the integration test that joins the installer's file to the setup screen, and fixed by letting the repository register the custom definition through the same validation the setup screen uses.
- **The installer's rules are checked by a hand-written static checker.** Since the script cannot be compiled here, `check-nsis-script.ts` catches the errors a person actually makes in NSIS — a `Call` to a function that was never declared (the first mistake made while writing it), unbalanced `${If}`/`${Loop}`/`Function` blocks, a page macro defined but never inserted so the page silently vanishes, a define redefined with a different value. It does not pretend to prove the script compiles, and `docs/PHASES.md` says so.
- **The three-button fallback appears only after a failure, and Retry withdraws itself.** The rules for when each button is honest live in `downloadFailureOptions` and are tested: Retry while attempts remain, Browse always (a file the customer already has is still checksum-verified before it runs, so browsing is never a way round the publisher check), and the offline pointer only when an offline build exists. After the third failure Retry is disabled and the message stops suggesting it, because a fourth attempt on a connection that has failed three times wastes a shopkeeper's afternoon.
- **A checksum mismatch stops offering Retry entirely.** A flaky line produces a short or failed file; a file that arrives complete with the wrong digest is a different event — the wrong file arrived. Retrying would fetch the same wrong file, so the page jumps straight to Browse or the offline installer and says the file was deleted and not run.
- **"Use the Offline installer instead" explains, and then closes.** An online installer that cannot download its own prerequisite is in no position to fetch a 400 MB offline build, so the honest action is to name the alternative and leave the computer untouched rather than pretend to fix itself.

- **The live example is proved for all fifty-four currencies, twice.** An earlier test asserted the three examples the brief prints and then looped over the rest checking only that the output contained its own symbol — which is a sample with a formality attached, and the shopkeeper whose currency was never looked at is the one who finds the error. The page's example is now pinned for every currency in a transcribed table, and independently re-derived in the test from the currency's decimals, separators and symbol position by code that shares nothing with `formatMoney`. The table catches a regression in the formatter; the second renderer catches the two of them agreeing on something wrong.

- **The installer's JSON is written by hand, and therefore tested like code.** NSIS has no JSON writer, so `EscapeJson` in `json-escaping.nsh` implements JSON's escaping. The risk is obvious in hindsight: nothing parsed the emitted file, and it was invalid JSON for every currency — unescaped separators, and a malformed conditional writing `installerKind` twice. `install-config-writer.test.ts` now reconstructs the file from the script's own `FileWrite` lines and parses it with the app's reader, so the two writers cannot drift unnoticed again.
- **A custom currency that cannot be written safely is refused at the point of entry, not corrupted at the point of writing.** A letter outside ASCII would need `\uXXXX`, which needs a code point NSIS cannot get without a plugin; passing the raw character through would depend on the encoding a Unicode NSIS build chooses, which cannot be tested in this environment. Rather than guess and ship a silently corrupt file, `customCurrencyRecordingProblem` refuses the value while the customer is still looking at the field, with a sentence that says to re-enter it. Refusing early and in plain words is better than accepting the input and losing it later.

## Phase boundaries and verification

Phase 11 adds the vendor cloud: the licence server and portal in two builds (Node with the relay, PHP without it), the desktop's relay client, the Admin's switch for internet access, and the deployment, privacy and relay-limit documents under `cloud/docs/`. The current delivery includes migrations through 14; product/catalog and inventory workflows; POS and returns; accounting/reporting; the Admin LAN PWA with pairing, TLS, refresh/revocation, and shared mobile report/approval services; Phase 8 settings, local backup/restore and the security review; the Phase 9 Admin-only mobile host with approval, two-factor login, firewall repair, tray keep-running and the shared approvals queue; and the Phase 10 Admin phone app (dashboard, stock, sales, approvals, reports, devices) served as a plain-DOM PWA. Vendor signing-key rotation without a redeploy, signed Build Studio policy files, hardware attestation, later store-credit redemption, and verified Windows installation/DPAPI behavior remain future work. Tax/VAT is now configurable and printed, but the tax rules of a specific jurisdiction (multiple rates, exemptions, tax-authority filing formats) are not implemented. Existing shop databases apply pending migrations at host startup; take a backup and verify the recorded migration version before deployment. Tests here use in-memory databases and do not establish the migration status of any external shop database.

Run `npm run check:phase11` for typecheck, the full automated suite (including the cloud and PHP suites), web/PWA builds, and Electron bundle build. `npm run check:phase10` and earlier remain available. `check:phase9`, `check:phase8`, `check:phase7` and earlier remain available; licensing checks remain `npm run check:license` / `npm run check:phase4`. Manual release checks are still needed for real iOS/Android certificate trust and PWA installation (including the installed-app splash, a real camera scan, the share sheet and print at the counter), real-phone pairing and authenticator apps, Wi-Fi/firewall behavior, tray/minimise-to-tray and start-with-Windows on a clean Windows machine, Windows safeStorage/DPAPI and installer contents, actual `.lic` import, privacy inspection of outgoing license check-ins, and customer/vendor GUI flow. Automated local TLS tests do not replace these physical-device and Windows checks.

The full npm audit currently reports the new GHSA-fc5q-39xc-vjpf / CVE-2026-112366 advisory for `picomatch <= 4.0.7` through Vite/Vitest/Electron build tooling. On 2026-11-17 the registry has no patched release; the upstream repository has not shipped a fix. The affected packages are dev/build-only (`npm audit --omit=dev --audit-level=low` reports no production dependency vulnerabilities). Do not apply the suggested force-downgrade; recheck the advisory and upstream release before the next release build.

## Phase 15 — packaging, documentation and release

- **Three installer defects were found by trying to build, and none of them by the test suite.** `installer:check` passed before and after every one of them. Two were electron-builder schema violations (`"//"` comment keys, and `defines`, which is not an NSIS option) that made both configs invalid, so **neither installer could ever have been built**; the third was worse and quieter — `installer.nsi` was written as a standalone script and was never wired in as `nsis.include`, so electron-builder would have compiled its own stock wizard, our password gate and currency page would not have existed in the shipped `.exe`, and the script in any case created desktop and Start Menu shortcuts and a firewall rule without ever installing the application. The lesson is specific: a static checker proves properties *of the file it reads*, and none of these three were properties of that file. The config side now has its own test (`perMachine`, `allowElevation`, `include`, and the absence of `script`), and the checker gained a rule against `Section "Install"` colliding with electron-builder's own.
- **`nsis.include` with `custom*` macros, not `nsis.script`.** `script` *replaces* electron-builder's entire installer template — including `installApplicationFiles`, the registry writes, the shortcuts and the uninstaller. Using it is how the standalone-script defect happened. `include` adds our pages and hooks to a template that still does the installing. The offline build needs `INFOPLEX_OFFLINE 1` and `include` takes one file, so `offline-include.nsh` is a two-line wrapper that defines it and includes the real script: one set of pages, two builds, no drift.
- **The silent `/CURRENCY=` check is generated from the currency catalogue, not written by hand.** It was a chain of nine `${If}`s for nine popular currencies while the app knows 54, so `Infoflex Setup.exe /S /CURRENCY=UGX` aborted a legitimate silent install with "not a built-in currency". It is now one generated branch per catalogue entry, pinned by a test that asserts a branch exists for every currency the app knows. An unknown or empty code still **aborts with exit code 2** rather than falling back to the default: a shop silently installed in the wrong money is worse than an install that stops and says why.
- **The secret scan proves itself before it reports.** Writing `release-scan.ts` produced four bugs, each of which made a broken scan look like a clean one: the assembled password had a stray separator (`6433-Handywife-0013346`, which matches nothing), dotfiles were skipped, the text-file extension list excluded `.pem`, and the wrapped-key threshold missed bodies broken at 64 columns. It now plants both a password and a key in a temporary folder and refuses to report unless it finds them, and ten tests pin each leak form it claims to detect and each legitimate base64 it must not flag.
- **The scan searches encoded forms, because a leak that `grep` misses is the leak that ships.** Plain text, base64, hex, and the punctuation-stripped string, plus private keys with and without their PEM header. The punctuation-stripped form is reported only when it appears as a whole quoted value — otherwise the fragments used to assemble the real password elsewhere in the tree trip it.
- **Nothing in the repository may contain the password as a literal, including the scanner and its test.** Each assembles it from fragments and checks the result's length and hyphen count, because a mistaken assembly is indistinguishable from a clean scan.
- **The release folder reports what it could not build instead of quietly omitting it.** `assemble-release.ts` collects every deliverable, hashes what exists, and writes the reason for each absence into `release/MANIFEST.json`, a build artefact rather than a committed file. On a Linux build agent the three `.exe` files cannot be produced, because electron-builder downloads the Electron runtime from `objects.githubusercontent.com`, which this environment cannot reach — and a release folder that silently lacked two installers would be far worse than one that names them. (The manifest once also blamed `makensis`, which was true then and is not now; it is built from source here and the stubs are cross-compiled, so the stated reason was narrowed to the one that still holds. A reason that has quietly stopped being true is worse than no reason.)
- **Build Studio's compiled bundle and the installer's NSIS sources ship inside the release folders.** If the `.exe` cannot be produced here, the next best thing is everything needed to produce it elsewhere: the bundle runs under Node without packaging, and six files in `release/installer-sources/` are enough to rebuild both installers without the rest of the repository.
- **The documentation states the licence system's real limit rather than implying it has none.** An on-site licence is verified on the customer's own machine, so the master password is known to whoever issues those licences, and the build profile's maximum on-site period is the actual control on what a leaked password is worth. `VENDOR_GUIDE.md` says this plainly and recommends the lowest cap the customers will tolerate, because that number is the difference between a leak costing a year or costing ten.
- **The receipt's ISO-code fallback is documented as the answer to a missing glyph, not as a workaround.** Thermal printers commonly lack ₦, GH₵, KSh and the CFA franc, and Settings already allows the code to be shown instead of the symbol. It is a display preference that stays editable after the currency locks, because it changes how amounts are *written*, not what they *are*.
- **Documentation claims were checked against the code, and three were wrong.** The vendor guide initially said an unknown `/CURRENCY` falls back to the default (it aborts); the customer guide's backup retention of thirty was verified at `backup-service.ts`; the licence grace period of up to thirty days was verified in `license-manager.ts`. Where a claim could not be checked here it is marked as depending on configuration rather than stated flatly.

## Phase 15 (continued) — the installer finally compiled, and it did not

`installer.nsi` had never been through `makensis`. Every previous phase said so and moved on, because the sandbox has
no `makensis` and no root to install one. That was true when it was written and it is no longer true: NSIS can be
built from source with the gcc that was here all along, and `scripts/compile-check-installer.ts` now does exactly
that — zlib from source, SCons from PyPI, `scons SKIPSTUBS=all` for the compiler alone, then both builds compiled.

**Six defects came out of the first successful compile, and every one of them was a hard failure.** The installer
could not have been built at all had anyone run the build:

1. `${NSD_LB_SetCurSel}` — not an nsDialogs macro. The real one is `NSD_LB_SetSelectionIndex`.
2. `${NSD_LB_GetCurSel}` — likewise; `NSD_LB_GetSelectionIndex`.
3. `${NSD_DisableWindow}` — exists nowhere. It is now the `WM_ENABLE` message that such a macro would have sent.
4. `${ElseIfNot} ${RunningX64}` — `RunningX64` comes from `x64.nsh`, which was never included.
5. `${AtLeastWin10}` — `WinVer.nsh` defines `AtLeastWin8` and `AtLeastWin11` and never `AtLeastWin10`, because
   Windows 10 and 11 both report major version 10. It is now defined in the installer against build 10240.
6. `${GetFileSize}` — not a FileFunc macro; the real one is `GetSize`, with a different signature.

- **The static checker was the reason none of this was caught, and the cause was its own allowlist.** `installer:check`
  carries a list of macro names it accepts without a definition. That list had been written from memory and contained
  `NSD_LB_GetCurSel`, `NSD_LB_SetCurSel`, `NSD_DisableWindow` and `GetFileSize` — the exact four names that do not
  exist. It therefore blessed the precise calls that would fail, and a checker that agrees with a mistake is worse than
  no checker, because it is evidence. The list now holds names verified against the headers, and a test asserts that
  every macro the installer uses is in it, that the four invented names are gone from both, and that `x64.nsh` is
  included and `AtLeastWin10` defined.
- **A comment ending in a backslash silently deleted the next line.** `json-escaping.nsh` had `; \ becomes \\` above
  `StrCmp $1 '\'`, and a trailing backslash escapes the newline in NSIS — so the entire backslash-doubling branch was
  discarded (warning 6050). Any Windows path written into `install-config.json` would have produced invalid JSON. The
  comment is reworded, and a test now fails on any comment line ending in a backslash.
- **A check that cannot fail is not a check, and this script was one three times before it worked.** It first reported
  success while `makensis` was failing at start-up, because (a) the error went to stderr and only stdout was read,
  (b) `makensis` exits 0 on script errors unless `-V2` is passed, so the throw never happened, and (c) the regex that
  patched MUI's `ChangeUI` lines lacked the `m` flag, so it silently matched nothing and the build failed on a MUI
  error instead. Each of those made a broken run look clean. The script now requires a produced file and reads its
  header — see the next entry — rather than inferring success from output text.
- **The harness inserts the page hooks, because without them four functions are never compiled.** `customPageAfterChangeDir`
  registers the four custom `Page` commands; a harness that omits it leaves those functions unreferenced, NSIS emits
  "warning 6010 ... zeroing code", and their bodies — the currency page's entire read-back logic — are thrown away
  unexamined. A planted `${NSD_LB_BogusMacro}` on the currency page went undetected until the hooks were inserted at
  the same points electron-builder uses (assistedInstaller.nsh lines 9, 43, 48).
- **The stubs are real, so the check produces an actual installer instead of stopping short of one.** NSIS does not
  ship Windows stubs for POSIX and its own build treats them as a Windows-only artefact, which is why the previous
  phase could only get as far as "every macro resolved, then the final byte-write failed on the placeholder". They are
  now cross-compiled from NSIS's own `Source/exehead` by `scripts/nsis-stub-builder.ts`, using Zig — which is on PyPI
  as a plain wheel and is a complete clang+lld cross-compiler — driven through `i686-w64-mingw32-*` shims so NSIS's
  SConstruct builds unmodified. `npm run installer:compile` now writes a ~111 KB i386 PE for each build.
- **The produced file is inspected, not assumed.** `installer/src/pe-artifact.ts` reads the DOS magic, the PE
  signature at `e_lfanew`, the machine, the optional-header size, the section count and the subsystem, and the build
  fails if any of them is wrong. This has already earned its keep: dropping `-Wl,--subsystem,windows` from the stub
  link produced a *console* binary — a valid-looking PE that would flash a terminal window at the vendor — and the
  subsystem check is what caught it. NSIS was perfectly happy with that build.
- **Warning 6010 is treated as a failure unless the omission is expected.** "Zeroing code" means NSIS threw a function
  body away unexamined. That is legitimate for the download page in the offline build, and it is exactly how four
  custom pages were silently lost before the harness inserted the right hook. `EXPECTED_UNREFERENCED` names the
  functions each build may drop; anything else, and any listed omission that no longer happens, fails the build.
  Removing `customPageAfterChangeDir` now reports eight discarded page functions by name.
- **Two things are stubbed, and only two.** MUI2's `ChangeUI` and `InstProgressFlags` open the installer's own UI
  `.exe` and rewrite its dialog resources, which needs a Windows resource compiler — a real limitation, not a
  placeholder. They are commented out in a private copy of the NSIS tree with a marker at each site; nothing in the
  repository is touched. Re-tested with the real stubs: restoring `ChangeUI` still fails with
  `Can't find IDD_LICENSE (102) in the custom UI`, so the patch is not a stand-in for a missing stub.
- **The build was missing electron-builder's `-WX`, so the check was easier than the real thing.** electron-builder runs
  makensis with "warnings as errors" unless the config says otherwise, and this project does not say otherwise. The
  compile check did not pass `-WX`, so both builds passed here while `npm run build` would have stopped on the first
  warning. That is the worst shape of a check: it agrees with the harness and not with the build it stands in for. The
  check now passes `-WX`, and `installer.nsi` disables the three codes it provokes on purpose — 6020 (this file is an
  `include`; the template calls `WriteUninstaller`), 6010 (documented per-build omissions) and 6001 (variables the
  template owns) — **by number, never `disable all`**, so any other warning is still fatal. The harness then re-enables
  6010, because that warning is the only signal NSIS gives that it discarded a function body, and silence there is how
  four custom pages went missing once already. A test pins all four of those facts.
- **The hooks now match electron-builder's real template, read from `node_modules`.** Every hook is inserted behind
  `!ifmacrodef`, so a misspelled macro name is not an error — the hook is skipped, the installer builds, and the
  password page or the currency write simply never happens, with nothing in any log to say so. The harness cannot catch
  that by construction: it defines the same macros, so if both are wrong both agree.
  `installer/src/electron-builder-template.test.ts` therefore checks against the shipped template itself: every macro we define is one the template calls (catching a
  typo on our side), every hook we rely on still exists, the four page hooks keep their page order, `customInstall` still
  runs after the payload and shortcuts, and `customUnInstall` still runs before the files are deleted. Renaming
  `customInstall` to `customInstal` now fails two tests by name.
- **`oneClick` is now pinned, because one boolean deletes the password gate.** electron-builder picks between two page
  templates: `assistedInstaller.nsh` when `oneClick` is false, `oneClick.nsh` when it is true. Only the first calls
  `customWelcomePage`, `customPageAfterChangeDir` or `customFinishPage` — `oneClick.nsh` is eighteen lines and calls none
  of them. Setting `oneClick: true` therefore removes the vendor password gate and the Region and Currency page from the
  installer, and the build still succeeds with no warning anywhere: the hooks are defined, they are simply never
  inserted. Nothing in the compile check would have noticed either, because the harness inserts the hooks itself. A
  test now asserts `oneClick: false` and re-derives from electron-builder's templates why that matters, so if a future
  version teaches `oneClick.nsh` to call the hooks the test says so instead of the requirement silently becoming stale.
- **The offline wrapper is compiled, which it never was.** The shipping offline build does not include `installer.nsi`:
  it includes `offline-include.nsh`, which sets `INFOPLEX_OFFLINE` and includes `installer.nsi`. The compile check had
  been building "the offline build" by passing `-DINFOPLEX_OFFLINE=1` directly, so this wrapper was compiled by nothing
  at all. It is now a third build in the check, and a typo in its `!include` fails the run. Making it compile also
  needed two honest fixes rather than test scaffolding: the wrapper's `!define` is now guarded, because NSIS treats a
  redefinition as a hard error, and the harness no longer pre-defines `INFOPLEX_OFFLINE` — `installer.nsi` already
  defaults it, so the value now always comes from the file under test rather than from a harness that agreed with
  itself. The wrapper's output is byte-identical to the offline build's, which is the point of it.
- **The prerequisite was executed without being verified, and the safety measure guarded the wrong path.** The online
  download page checks the redistributable's SHA-256 and publisher, and "Browse for the file myself" checks the digest
  too. `InstallPrerequisites` — the function that actually runs the file — checked nothing and called `ExecWait` on it.
  Because the shipped digest is all zeros until a release pins it, the verified paths *refused every download* while
  the unverified path was the one that still ran the binary. A guard on everything except the dangerous step is worse
  than no guard, because it reads as diligence. The execution path now compares `${VCREDIST_SHA256}` with the same
  bundled helper before `ExecWait`, deletes a mismatch, says so, and continues the install without that component rather
  than running it. Six tests hold every `ExecWait` in the script to having a digest check earlier in its own function.
- **The offline build could not compile, and the harness was why nobody knew.** `installer.nsi`'s offline branch does
  `File ... "${PREREQUISITE_VCREDIST}"`, and nothing in the real build defined `PREREQUISITE_VCREDIST` — only the
  harness did, with a path to a placeholder. So `npm run installer:offline` would have stopped at
  `File: "${PREREQUISITE_VCREDIST}" -> no files found` on line 786, while the compile check built happily. This is the
  same shape as the `-WX` gap: the harness supplying a value the build lacked made the harness agree with itself. The
  command is now `!ifdef`-guarded, so a build without the file still produces an installer; the harness no longer
  defines the variable at all; and a test pins the harness's list of defines so it cannot quietly grow a new
  substitute for a value the real build is missing. The release checklist now says plainly that the checklist item is
  to **supply** that file, not merely to pin its checksum.
- **Every shortcut was built from a guessed executable name.** `CreateShortCut`, the finish page's "Run now" box and the
  autostart registry value all pointed at `"${PRODUCT_NAME}.exe"`. electron-builder writes the executable as
  `"${PRODUCT_FILENAME}.exe"`, and those two differ whenever the product name contains a character Windows forbids in a
  file name: `productName: "Infoflex:Pharmart"` yields `InfoflexPharmart.exe`. The installer would then report success
  while creating a finish-page Run target and an autostart entry that both pointed at nothing. It is correct today only
  because the product name happens to have no such character, which is exactly the sort of assumption that survives
  until somebody renames the product. Both surviving sites now use electron-builder's own `APP_EXECUTABLE_FILENAME`, with
  a `!ifndef` fallback for a standalone compile; verified by compiling the fallback in both configurations and reading
  back `InfoflexPharmart.exe` and `Infoflex.exe`. Tests forbid rebuilding an executable path from `${PRODUCT_NAME}`.
- **Fixing that made two shortcuts correct when they should not have existed.** The two `CreateShortCut` calls were
  writing `"$SMPROGRAMS\${PRODUCT_NAME}.lnk"` and `"$DESKTOP\${PRODUCT_NAME}.lnk"` from inside `customInstall`. But
  electron-builder's install section creates both shortcuts *before* it inserts `customInstall`, at
  `"$SMPROGRAMS\${SHORTCUT_NAME}.lnk"` and `"$DESKTOP\${SHORTCUT_NAME}.lnk"` — and `SHORTCUT_NAME` defaults to the
  sanitised product name, which is the same `"Infoflex"`. So the two pairs were the same two files. electron-builder
  stamps each with `WinShell::SetLnkAUMI` right after creating it; `CreateShortCut` replaces a `.lnk` wholesale, so our
  call wrote an identical shortcut minus the AppUserModelID that Windows grouping, the taskbar jump list and pinning
  depend on. It was also inconsistent in a way that hid the cause: `customInstall` only runs on a fresh install, so a
  *repair* kept electron-builder's correct link and only a fresh install lost it. Both calls are gone — the file has one
  owner — and a test forbids `CreateShortCut` returning to this script.
- **The static checker called a correct `!ifdef`/`!else` pair a redefinition.** Its duplicate-`!define` rule compared
  every definition in the file without noticing that only one arm of a conditional is ever compiled, so the guarded
  fallback this phase added was reported as an error. The rule now tracks the branch path — every enclosing conditional
  and which side of its `!else` — so two defines conflict only when they could actually be compiled together. Three
  tests hold both directions: different values in the two arms are allowed, and two different values in the *same* arm
  are still an error. The dangerous fix here would have been to delete the guard from the script to satisfy the
  checker; narrowing the rule is what keeps the guard.
- **What this still does not prove, and the docs say so.** It produces a real `.exe`, and it still does not prove
  electron-builder's template agrees with us — page order, where `customInstall` runs, whether the payload lands in the
  right place. It does not prove anything runs correctly on Windows: the file has never been executed, because there
  is no Windows and no Wine here. The real `npm run build` still cannot run here — electron-builder downloads its own
  NSIS distribution from GitHub at build time, and the plugin DLLs it needs do not exist in this sandbox — so the
  hook contract is checked by reading its template rather than by running it. `installer:check` no longer
  claims that compiling "needs Windows or Wine", because that stopped being true.

## The uninstaller, which had never been compiled

Phase 15 closed with the installer compiling in three shapes and nothing ever compiling the *uninstaller*. That gap was
not cosmetic. `electron-builder` builds the installer twice: the second makensis run defines `BUILD_UNINSTALLER`, and
only that pass includes `uninstaller.nsh` — the file that owns `!insertmacro customUnInstall` and the uninstaller's own
`Function un.onInit`. Every harness shape was an installer pass, so the uninstaller was, in the only sense that matters
here, unbuilt. Compiling it took one afternoon and found three defects, two of which would have shipped.

**1. The uninstaller could not build at all.** This script defined `Function un.onInit`. So does electron-builder's
`uninstaller.nsh`, and — this is the part that makes it fatal rather than merely redundant — this script is layered
into that same compile via `nsis.include`, not substituted for the template. NSIS rejects the second definition outright:

```
Error: Function named "un.onInit" already exists.
```

The installer half of the build was unaffected, which is exactly why nobody had seen it. The supported hook is
`customUnInit`, which the template inserts *inside* its own `un.onInit`. That placement is not incidental: it is what
runs after `initMultiUser`, and `initMultiUser` is what gives the hook the right shell variable context (defect 2). A
working `un.onInit` of our own would have had to reimplement that setup, and would have silently skipped the UAC
outer/inner-instance handling that `initMultiUser` performs for the per-machine case.

**2. "Remove my data" deleted the wrong folder and said otherwise.** The hook that honours the keep-data question ran
`RMDir /r "$APPDATA\Infoflex"`. This installer is `perMachine: true`, and `initMultiUser` →
`setInstallModePerAllUsers` → `SetShellVarContext all` runs before it, so `$APPDATA` at that moment is
`C:\ProgramData` — not the user's roaming AppData, and `$LOCALAPPDATA` is `C:\ProgramData` too. The two deletions pointed
at folders that have never held the database. A customer who answered "remove everything" would have kept the database,
the licence and the paired phones, been told it was all gone, and — worse — a subsequent reinstall would have adopted the
old data as though it were new. The fix switches to `SetShellVarContext current` around the deletions. electron-builder's
own delete-app-data code does the same thing for the same reason (`uninstaller.nsh`), which is the strongest available
evidence that the reasoning is right.

**3. `install-config.json` survived every uninstall.** The installer writes it into `%ProgramData%\Infoflex\` so the
setup screen can arrive with the shop's currency preselected. Nothing removed it. It is not the shop's data — every
fresh install rewrites it, and once the program is gone nothing reads it — so the correct answer is to delete it
unconditionally rather than tie it to the keep-data answer.

**Why the missing compile pass is the real finding.** Each of the three defects is individually small. What made them
survive is that a whole build step had no coverage, and the three shapes of the harness looked like thorough coverage of
the installer. A harness that compiles the thing you ship, and never compiles the second thing you ship, reports success
about half the artefact. The fourth build shape (`uninstaller-pass`) exists to close that, and it reproduces the
template's own `un.onInit` precisely so that defect 1 is a build failure rather than an assertion — confirmed by
mutation: restoring `Function un.onInit` makes `npm run installer:compile` fail with electron-builder's real error
message.

**What this still does not prove.** The new build compiles our hooks in the layering electron-builder uses; it does not
execute the uninstaller, because there is no Windows and no Wine here. It does not prove the firewall rule is actually
removed on a real machine, that `netsh` succeeds, that the registry value is the one the app set, or that
`SetShellVarContext current` resolves to the right user when the uninstaller is launched by an administrator whose
account differs from the one that ran the app. Those remain release-time checks, and they are listed as such in
`docs/RELEASE-CHECKLIST.md` — described as **compiled and inspected**, never as **run**.

## Silence is a mode, not an absent window

The uninstaller work above left the keep-my-data question sitting in `customUnInit`. That hook also runs during every
**upgrade**: electron-builder executes the previous version's uninstaller before installing the new one, with
`ExecWait '"$uninstallerFileNameTemp" /S /KEEP_APP_DATA $0'` where `$0` carries `--updated` — silently, from inside the
new installer, with no window of its own. Asking the question there was wrong five ways, and only the first is obvious.

**A `MessageBox` is not suppressed by silent mode unless it says so.** NSIS's runtime decides (`Source/exehead/util.c`):

```
if (g_exec_flags.silent && type >> 21)
  return type >> 21;
// no silent or no default, just show
```

`type >> 21` is the `/SD <button>` value, set at compile time from bit 21 of the command's flags. With no `/SD`, the
shift yields 0, the condition fails, and the box is shown **even in a fully silent run**. Thirteen `MessageBox` commands
in this script had no `/SD` — including the two `.onInit` validation errors, the VC++ digest-mismatch warning, the
install-failed notice, and the "too many password attempts" message. Under `/S` each of those would have appeared and
waited for a click that nobody was there to make: an unattended deployment, a support script or an upgrade would hang.
Every one now names its default, and the choice of default is the safe answer rather than the dismissable one.

**The upgrade question could have destroyed the shop's database.** Answering "No" to the prompt deletes the database,
the licence and the paired phones. During an upgrade that prompt appeared *before* the new installer had done anything,
and its answer silently overrode what the caller had already decided: `--updated` means keep the data, and
`--delete-app-data` is the only documented way to ask for the opposite. Two mechanisms were live and disagreeing about
the same folder, and the one the customer saw was the one that could lose their data. `customUnInit` now reads
`--updated` first and returns before prompting or deleting.

**Why the order of those two things matters more than either.** The check has to precede the prompt, because a check
after a blocking dialog cannot prevent it. The test that pins this compares string offsets (`--updated` must appear
before `MessageBox`, with a `Return` between them), and a mutation that moves the check below the prompt fails it — a
mutation that merely deleted the check would have passed a weaker test.

**Pinning it.** The `/SD` rule went into the static checker rather than only into a test, because it is a property of a
single line, which is what a checker is for. Running it against the real script found the thirteen; running it against
a script with one `/SD` removed fails `installer:check` on its own, without any test runner involved. The trade-off is
stated in the rule: it cannot tell whether a given box is reachable in silent mode, so it is unconditional. A
conditional rule would need control-flow modelling the checker does not have, and the safe answer is the same for every
box anyway.

**Not proven.** Whether these dialogs appear, and in what order, is a runtime property. Nothing here executed an
installer or an uninstaller — there is still no Windows and no Wine — so the claim is that every `MessageBox` now
carries a silent default in the compiled script, verified by reading NSIS's own runtime logic and by compiling. The
upgrade sequence itself is read from `installUtil.nsh`, not observed.

## The tests kept reading their own commentary

Three separate times this phase, a test failed on a *comment* rather than on code. The pattern is worth naming because
each instance was caught by a mutation rather than by the suite going red on its own:

1. `blockOf` in `uninstaller-contract.test.ts` matched `SetShellVarContext current` inside the explanatory comment above
   the line it was supposed to find. Deleting the actual instruction passed the test.
2. The `/SD` rule counted the phrase "MessageBox ... `/SD`" in a comment as a compliant command.
3. `prerequisite-verification.test.ts` scanned the raw script for `ExecWait`, and a comment quoting electron-builder's
   `ExecWait '"$uninstallerFileNameTemp" /S /KEEP_APP_DATA $0'` was reported as an unverified launch in a function that
   has nothing to do with it.

The cause is the same each time: the assertion was written against source text, and prose in a source file is still
source text. The fix is mechanical — strip comment lines before scanning, in every helper that reads the script — and it
is now done in all three. The generalisation is the part worth keeping: **a test over a file's text must decide whether
it is testing the text or the program**, and if the latter, comments have to go before the match. Case 3 is the most
instructive, because the file was *right* and the comment was *new*: that test had been passing for two commits and only
broke when a new comment explained something the test was already checking. A suite whose correctness depends on nobody
writing prose is not a suite.

Two things that did not come out of this, and are recorded so they are not claimed as wins: no test caught these on its
own, and the docs-accuracy failure alongside them was real — `installUtil.nsh` was named in prose as a file, and that
suite requires each such name to exist or to be listed with a reason. It was listed.

## The vendor password could be skipped with one flag

The gate lives in `PasswordPageLeave`. A page callback runs when the page is left, and a silent install draws no pages at
all — so `${Silent}` skipped the gate. `Infoflex Setup.exe /S` installed without the vendor password and let the caller
name the currency on the command line. The gate was real for the person who double-clicked the file and absent for the
person who typed a flag, and the code that would have noticed was the same code that was not running.

What the gate protects is worth being precise about, because it has been over-stated before. It is not a licensing
control: activation, machine binding and entitlement are enforced by the host application and the licence server, and
none of them depend on the installer. It also does not stop someone determined — anyone holding the installer can attach
a debugger, or simply run the app after installing it however they managed to. What it protects is the wizard's own
decisions: that the first-run setup is driven by an authorised person rather than whoever passes by the machine, and in
particular that the shop's currency is chosen by someone with the password rather than by a command-line argument.

**The fix, and the trade-off in it.** The silent branch now requires `/PASSWORD=`, verifies it with the same PBKDF2
helper at the same 310,000 iterations, and aborts the install on failure — the same fail-closed behaviour as the page,
including when the helper itself is missing. A silent install without the flag fails, because the alternative is
exactly the bypass. Two consequences are stated rather than hidden:

- **The password appears in the process's command line** for the duration of the install, which a local administrator
  could read or log. An environment variable is not better — it is equally readable and additionally leaks to child
  processes — and stdin is not available from a double-clicked installer. This is a real reduction in secrecy for the
  silent path, and it is the cost of having a silent path that checks anything at all. Interactive installs are
  unaffected.
- **There is no attempt counter on the silent path.** The five-attempt limit exists to slow a human at a keyboard, and
  its counter is displayed on a page that does not exist here. A script with the wrong password gains nothing from being
  told how many tries remain, and adding a counter would only make an unattended run hang. The helper's cost per attempt
  is unchanged, so guessing is still expensive.

**How the gap was found, and how the next one gets caught.** It was found by reading the pages list and noticing the
gate was only on one of them. That is not a method. The check is now a rule in the static checker: a script with a
password page must have a `.onInit` whose silent branch both reads `/PASSWORD=` and *invokes* the checker. The second
half of that rule matters — the first version accepted `File /oname=...password-check.exe`, which stages the helper and
checks nothing, so a script that copied the binary and never ran it passed. The obvious way to write the rule is not the
way that catches the defect.

**And the rule was itself dead for two runs.** Its page-detection regex was anchored `^Page`, but the page is inserted
from inside a macro, so the line is indented. The rule never ran; a mutation deleting the entire silent password check
was reported clean; the checker said "consistent". The anchor is now `^\s*Page`, the reasoning is in the code, and the
test that would have caught it (a script with the page and no silent check, expected to be reported) is in the suite.
That is the second time this phase a check was written against the shape the author had in mind rather than the shape
the file has — the first was a test matching its own comments. Both were found by mutating, not by reading.

**Not proven.** No silent install has been run. The flag parsing, the helper invocation and the abort paths are
compiled and inspected, and the logic is the same helper the interactive path already uses, but "required" here means
"the script says so and the checker enforces the script", not "observed on Windows". `docs/RELEASE-CHECKLIST.md` §1.5
lists a silent install with a wrong password, with no password, and with the right one, each to be recorded.

**The same hole was in the system check.** `ChecksPageLeave` refuses to leave the page on anything older than Windows 10
or on 32-bit Windows — and it, too, is a Leave callback, so `/S` skipped it. A silent install on a 32-bit machine
installed a 64-bit Electron application that cannot start, and every tool reported success. The silent branch now
re-checks both and refuses with `SetErrorLevel 3`. The two gates are now stated twice, once as an explanation for a
person looking at a window and once as a refusal for a script, which is the price of a wizard that also has to work
unattended.

**The general shape, since it cost two findings in one file.** A page callback is not a gate; it is a gate *for an
interactive install*. Any refusal written only into a `PageLeave` function is optional for `/S`. The rule in the checker
is therefore stated over the class rather than over the two instances: any Leave callback that can `Abort` must have its
gate re-stated in `.onInit`'s silent branch. `ComponentsPageLeave` is exempt because it only records checkbox values and
cannot Abort, which is the distinction that keeps the rule from demanding duplication everywhere.

**A checker bug that had to be fixed to see any of this.** `stripComments` cut each line at the first `;` regardless of
quoting. NSIS comments do begin at `;`, but a `;` inside a quoted string is data, and several messages here contain one.
The practical effect: a `MessageBox` ending in `/SD IDOK` was reported as having no `/SD`, because the `/SD` sat after a
semicolon inside the sentence. The stripper now tracks quotes and requires whitespace before a `;`, which is NSIS's own
rule. Two tests hold both directions — a message with a semicolon is not truncated, and a real trailing comment is still
stripped (so `; /SD IDOK` in a comment does not satisfy the rule).

## The prerequisite was skipped, not just unchecked

`$NeedsVcRuntime` was computed inside `ChecksPageCreate` — a page callback, so a silent install left it at `"0"` and
`InstallPrerequisites` returned at its first line. The interactive path installed the Visual C++ runtime; the unattended
path silently did not. Two builds of the same installer disagreed about what they do, and only the one a person clicks
was correct.

**And the offline build's promise was never connected to its behaviour.** The offline components page says "every
prerequisite is included in this installer". A build whose payload is missing installed anyway, because the code that
was supposed to catch that (`$DownloadFailed`, set by the download page) belongs to a page the offline build `!if`-s
out entirely. The offline arm now refuses with `SetErrorLevel 4`; the online arm still carries on, because online the
app asks for the runtime on first use and the download has already had its three attempts.

**One probe, three callers.** The registry lookups (`...\VC\Runtimes\x64\Version` under both `SOFTWARE` and
`SOFTWARE\WOW6432Node`) are now a `DetectVcRuntime` macro called by the page, by `.onInit`'s silent branch, and
available to the upgrade path. Keeping one copy is what stops the two paths drifting, which is exactly how they came to
disagree. The macro is genuinely internal, not a hook, and the test that requires every `!macro` here to be a name
electron-builder calls now has a reasoned `INTERNAL_MACROS` list rather than being loosened.

**Three bugs in the checker, in one sitting, all found by mutating.** This is worth recording as a pattern rather than
three incidents:

1. The gate rule tested `leaveGates.join(',')` for a *variable* name (`NeedsVcRuntime`), but that list holds *function*
   names — so the condition could never be true and the rule did nothing. A mutation walked straight past it.
2. A `.onInit` search used `findIndex` over an array that had already been sliced, so the index it returned was local
   while being used as global, and the wrong lines were examined.
3. The `DetectVcRuntime` macro was placed after its first use, which NSIS rejects — found by compiling, not by reading.

The first two are the same mistake: a rule that *looks* like it checks something because the expressions are
plausible. Neither was reachable by reading the code; both were found by deleting the thing the rule was meant to
protect and seeing the check stay green. That is now the standing practice for any new checker rule in this repository:
break it on purpose first, and only then trust it.

**Not proven.** No silent install has been run, and no offline installer has been pointed at a deliberately incomplete
payload. The claims here are that the compiled script computes the prerequisite on both paths, refuses in the offline
arm, and that the checker rejects the old shape — all verified by compiling and by reading NSIS's own template and
runtime, not by execution.

## The install log did not exist

Three things the customer sees name `$INSTDIR\install.log`: the finish page's "Open install log" button, the
finish-page text ("The install log is beside the app in the folder you chose"), and the failure message ("Nothing on
this computer was changed beyond what the log records. The log is $INSTDIR\install.log"). Nothing wrote it. Clicking
the button opened a Windows "cannot find the file" error at the one moment the customer was looking for help.

**The obvious fix does not exist in this build.** NSIS's `LogSet on` is compiled in only when NSIS was built with
`NSIS_CONFIG_LOG`, and it was not — a direct probe fails with `LogSet specified, NSIS_CONFIG_LOG not defined`.
electron-builder wraps it in `${LogSet}`, which expands to nothing unless the project sets
`customNsisBinary.debugLogging`; this project does not, and doing so would mean shipping a custom NSIS binary to get a
log. So the log is written with `FileWrite`, which needs no build-time feature at all.

**Where it lives, and why the ordering is the interesting part.** `$INSTDIR` does not exist when `.onInit` runs, and on
an upgrade it is the *old* directory. The log is therefore opened in `$PLUGINSDIR` — always writable — written as the
install proceeds, closed, and only then copied into `$INSTDIR`. That ordering is what makes the log survive the case it
is most needed for: an install that fails before `$INSTDIR` is usable. `FinishLog` calls `CreateDirectory $INSTDIR`
first so the copy lands even in that case.

`.onInstSuccess` and `.onInstFailed` both close the handle and copy the file. Every write goes through one guarded
macro, because an unguarded `FileWrite` on a handle that failed to open aborts the installer with an NSIS error —
turning "the log could not be written" into "the install failed", which would be a spectacular own goal.

**Two more checker bugs, both mine, both found by mutating.** The rule I added for this class — a `.log` the script
advertises must actually be written to that path — was wrong twice:

1. The advertisement regex used `\\` where the script has a single backslash. It matched nothing, so the rule had no
   inputs and could never fire. Caught by testing the rule against a three-line script that obviously should trip it;
   the rule said "clean". A rule that cannot fail is indistinguishable from a rule that always passes until you try to
   make it fail.
2. The satisfaction test looked for the file *name anywhere* on a `FileWrite` line. The log's own header string contains
   the words "install log", so deleting both the `FileOpen` and the `CopyFiles` still passed — the header satisfied the
   check. It now requires the *destination*: a handle opened on `$INSTDIR\...` or a `CopyFiles` whose target is that
   path. Consequence, and it is the right one: a log written only to `$PLUGINSDIR` and never moved does **not** satisfy
   the rule, because the customer cannot reach that path.

That is now four checker rules this phase that were written, looked plausible, and did nothing. The standing practice —
break the rule on purpose before trusting it — is not superstition; it is the only thing that has caught any of them.

**Not proven.** Whether the file appears, what it contains, and whether WordPad opens it are runtime facts. Nothing here
executed an installer. The claims are that the compiled script opens, writes, closes and copies the log, verified by
compiling and reading NSIS's verbose log of the directives emitted; and that the checker rejects a script that
advertises the file without producing it.

## The finish page launched the application elevated

`MUI_FINISHPAGE_RUN "$INSTDIR\${APP_EXECUTABLE_FILENAME}"` was the whole of the "Launch now" wiring. It reads like the
documented way to offer the button and it is the wrong way, for this installer specifically.

MUI only routes that value through a function when a second define is present. From `Contrib/Modern UI
2/Pages/Finish.nsh:482-486`, the fallback branch is `!ifndef MUI_FINISHPAGE_RUN_FUNCTION` → `Exec "$\"${MUI_FINISHPAGE_RUN}$\""`.
`Exec` is `CreateProcess` (`Source/exehead/util.c:87-92`, `myCreateProcess`), which does not change security context —
it inherits the caller's token. This installer is `perMachine` and therefore elevated by the time the finish page
draws. So "Launch now" started the shop application **as Administrator**, every install, on the button most customers
click.

That is not cosmetic. The application's data directory and its DPAPI-protected settings would be created under the
Administrator identity: a different user's `%APPDATA%`, a different key owner, and a running app whose files a later
non-elevated launch cannot read. The first thing a storekeeper does after installing is click that checkbox.

**The fix.** `MUI_FINISHPAGE_RUN` must be *defined* (MUI only draws the checkbox when the define exists) and must be
*empty*; the launch moves into `MUI_FINISHPAGE_RUN_FUNCTION "LaunchAsUser"`, which calls
`${StdUtils.ExecShellAsUser}` — electron-builder's own assisted template does exactly this
(`assistedInstaller.nsh:52-61`). `ExecShellAsUser` starts the process through the shell so it runs as the logged-on
user.

**Why there is a fallback, and why it is labelled a defect.** `StdUtils` is a plugin (`StdUtils.dll`), and it ships with
electron-builder's NSIS distribution, not with the makensis this sandbox builds from source — that build has only
NSISdl, System, nsDialogs and nsExec. Compiling the call there fails outright (`Plugin not found, cannot call
StdUtils::ExecShellAsUser`). The tempting fix is to delete the `ExecShellAsUser` call so the compile check goes green,
which would ship the elevated launch to customers to make a test pass. Instead the call is guarded with
`!if /FileExists "${NSISDIR}\Plugins\x86-unicode\StdUtils.dll"` and the `!else` branch is a plain `Exec` with a comment
saying it is the defect. In the shipping build the plugin is present and the first branch is taken.

Both branches were exercised separately (not merely "it compiles"): with a dummy `StdUtils.dll` present the compiler
selects the `ExecShellAsUser` branch and fails only because the dummy is not a real plugin; with it absent the fallback
compiles and all four harness builds are green.

**Not proven.** That the launched process is genuinely non-elevated. That needs an installed build on Windows and a
look at Task Manager's "Elevated" column, and it is a line in `docs/RELEASE-CHECKLIST.md` rather than something this
environment can assert.

## The download page showed a progress bar that could not move

The page created a `${NSD_CreateProgressBar}` and no code ever called `NSD_ProgressBar_SetPos` on it. The obvious
reading is "forgotten to wire it up". The real reason is that it cannot be wired up.

`NSISdl::download` owns the download and takes no progress callback. It paints an overlay on the wizard's *stock*
progress control, which it finds positionally:

- `Contrib/NSISdl/nsisdl.cpp:61-66` — `childwnd = FindWindowEx(lParam, NULL, "#32770", NULL)`, then
  `GetDlgItem(childwnd, 1004)` and `GetDlgItem(childwnd, 1006)`, and the painting block runs only `if (childwnd &&
  hwndP && hwndS)`.
- Those IDs are the InstallFiles page's: `Contrib/UIs/resource.h` defines `IDC_PROGRESS 1004`, `IDC_INTROTEXT 1006`.
- An nsDialogs page is not that dialog. `nsDialogs::Create 1018` shows the `IDC_CHILDRECT` placeholder, and nsDialogs
  creates its own controls as children of it with IDs `1200 + id` (`Contrib/nsDialogs/nsDialogs.c:394`).

So both `GetDlgItem` calls return `NULL`, the block is skipped, `g_file_size` is never set (`nsisdl.cpp:469-471`), and
`progress_callback` returns without doing anything (`nsisdl.cpp:213-228`). The bar sat at zero for the whole download.
The bar is gone; the status label stays.

**The related half of the same finding.** NSISdl also never pumps messages: there is no `PeekMessage`,
`DispatchMessage`, `UpdateWindow` or `InvalidateRect` anywhere in `nsisdl.cpp`. So even the *label* cannot repaint
while the download runs — `${NSD_SetText} $DownloadStatus "Downloading…"` was invisible, replaced by the result at the
moment the download ended. The fix sets the text and then calls
`System::Call 'user32::UpdateWindow(p $HWNDPARENT)'` to force one repaint before blocking. That is a real improvement
and it is still a poor progress indicator; the honest answer is that this page cannot show progress, which is why it
no longer pretends to.

**Not proven.** That the repaint looks right. `UpdateWindow` sends `WM_PAINT` if the update region is non-empty; whether
the static control has queued an invalidation from `SetWindowText` at that instant is a runtime detail. The claim
pinned by the test is the ordering — text, then repaint, then block — not the visual result.

## The Components page offered an install folder it did not use

`${NSD_CreateDirRequest} 0 112u 70% 12u "$INSTDIR"` → `Pop $0`, and `$0` was never read. A customer could type any
folder, press Next, and `$INSTDIR` was whatever had been chosen earlier.

The earlier page is the real owner: electron-builder inserts `MUI_PAGE_DIRECTORY` because
`allowToChangeInstallationDirectory` is true (`assistedInstaller.nsh:22-26`), and its `instFilesPre` appends the
`${APP_FILENAME}` sub-folder. `$INSTDIR` is therefore already final when this page draws.

The box is now a label showing `$INSTDIR`, captioned "change it on the previous page". Two controls for one variable is
the same shape of mistake as the two owners of the shortcut file, described above.

**Not proven.** How the page reads with a long install path — a `NSD_CreateLabel` wraps and the layout was not adjusted
for a two-line path.

## Four dead variables, and the rule that now catches them

`Var CompLaunch`, `Var CompDesktop`, `Var LaunchWanted`, `Var DesktopWanted` — the first two were referenced nowhere
at all, and the latter two were assigned `"1"` on every run in `.onInit` and never read. They are the residue of a
Components page that used to offer "launch at the end" and "create a desktop shortcut"; both options went away and the
variables did not, which is how a reader comes to believe the wizard still honours them.

All four are deleted. The static checker now reports any `Var` in `installer.nsi` whose `$name` appears nowhere, and any
nsDialogs control whose value is popped into a register that is never read back (with an exception for a control that
is then disabled, which states a fact rather than collecting an answer, and for values read by `NSD_GetText`/
`NSD_GetState`).

**A bug in that rule, found by mutating it.** The first version counted uses in the raw script text, comments included —
and the comment explaining the rule names `$DownloadProgress`. Restoring the deleted progress bar therefore still
looked "used" and the mutation passed when it should have failed. The rule now counts in the comment-stripped text.
This is the second rule in this file defeated by reading comments as code; both were caught by mutation, neither by
inspection.

## A refusal that fired after the application was already on disk

The offline build refuses to install when the VC++ runtime it was built to carry is missing. Correct decision: an
installer that exists to be carried to a machine with no internet must not quietly leave behind the prerequisite it
promises. The *message* was wrong, and so was everything that came after it.

It said **"Nothing was installed."** That is false, and it was false before the customer finished reading it.

electron-builder's install section does this, in this order (`installSection.nsh`):

| line | action |
| --- | --- |
| 52-58 | `uninstallOldVersion` — remove any previous version |
| 67 | `installApplicationFiles` — **copy the payload into `$INSTDIR`** |
| 68 | `registryAddInstallInfo` — write the Apps & features entry |
| 69-70 | `addStartMenuLink` / `addDesktopLink` |
| 82 | `!insertmacro customInstall` — **our hook, where the refusal lives** |

So at the moment of refusal the application was installed, the Start Menu and desktop shortcuts existed, and the app was
listed in Apps & features with an `UninstallString`. `Abort` stops the script (`flowcontrol.but`: "Cancels the install,
stops execution of script") but it does not undo any of that. The customer was told the machine was untouched while
looking at a Start Menu entry for the thing that was "not installed", and a second run of the installer could not clear
it because the first run never created a working uninstaller.

**The fix: `RollBackPartialInstall`.** The refusal now removes what had been created and says so honestly ("will be
removed again") instead of claiming nothing happened. It deletes:

- `$newStartMenuLink` and `$newDesktopLink` — the paths `setLinkVars` computed (`common.nsh:85-110`), *not* a
  reconstruction from `${SHORTCUT_NAME}`. That macro is the only place that knows about `MENU_FILENAME` (a Start Menu
  folder), so a hand-built `$SMPROGRAMS\<name>.lnk` would miss the shortcut on any build that sets it.
- `$oldStartMenuLink` / `$oldDesktopLink` — the previous version's links, already removed by `uninstallOldVersion` on an
  upgrade, and identical to the new ones on a fresh install. Harmless, and it covers the case where they differ.
- **Both** registry keys. This is where I made the bug myself: `${INSTALL_REGISTRY_KEY}` is `Software\<APP_GUID>`
  (`multiUser.nsh:8`), electron-builder's own bookkeeping; the Apps & features entry the customer sees is
  `${UNINSTALL_REGISTRY_KEY}`, `Software\Microsoft\Windows\CurrentVersion\Uninstall\<UNINSTALL_APP_KEY>`
  (`multiUser.nsh:9`). My first draft deleted only the first — which would have removed the bookkeeping and left the
  dead application listed with an `UninstallString` pointing into a folder that no longer exists. A test now asserts both
  and was mutation-verified by deleting the `UNINSTALL_REGISTRY_KEY` line.
- `HKLM\Software\Infoflex` — `InstallApplication` writes `InstallDir`, `CurrencyCode` and `KeepInTray` there before
  `InstallPrerequisites` runs. Left behind, the next install of a different edition finds a stale `InstallDir` pointing
  at a folder that does not exist.
- `install-config.json` and its folder — written on a fresh install only (`$WasInstalled == "0"`), which is exactly the
  case this refusal happens in. `customUnInstall` deletes the same two paths for the same reason.
- `$INSTDIR` itself, and nothing above it.

It deliberately does **not** touch the firewall rule: `ConfigureFirewall` runs *after* `InstallPrerequisites`, so no rule
exists yet. A `netsh delete` there would look thorough and would be code that can never do anything; a test asserts it is
absent.

**Not proven.** That the rollback leaves a machine genuinely clean. Nothing here executed an installer. What is proven is
that every step is reachable in the compiled script, that the two harnesses compile it (including the uninstaller pass),
and that the checker now rejects the shape.

## The harness was missing values the real build supplies

The rollback reached for `${SHORTCUT_NAME}`, `${INSTALL_REGISTRY_KEY}` and `${UNINSTALL_REGISTRY_KEY}`, which belong to
electron-builder's template, and for `$newStartMenuLink` and friends, which its `setLinkVars` computes. The harness has
neither, so `-WX` turned `warning 6000: unknown variable/constant` into four failed builds — a failure about the harness
presented as a failure about the script.

The first attempt had both harnesses **restate** `multiUser.nsh:8-9`:

```
!define INSTALL_REGISTRY_KEY "Software\${APP_GUID}"
!define UNINSTALL_REGISTRY_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${UNINSTALL_APP_KEY}"
```

The existing test *"defines no prerequisite path of its own"* failed on it, correctly. That test exists because the
harness once defined `PREREQUISITE_VCREDIST` and thereby hid that no real build did. Its whitelist is the list of values
electron-builder genuinely passes on the command line.

The right fix was not to add to the whitelist. The real template does `!include "multiUser.nsh"`
(`templates/nsis/installer.nsi:10`), so the harness now includes it too, and supplies only what electron-builder passes
with `-D`: `APP_GUID`, `UNINSTALL_APP_KEY`, `SHORTCUT_NAME` (`node_modules/app-builder-lib/out/targets/nsis/NsisTarget.js`, defines at 265-267, shortcut name at 571). The two derived keys are
no longer written anywhere twice.

That distinction matters because the whitelist test cannot tell a faithful copy of a formula from an invention — both
look like `!define NAME "value"`. Including the vendor's own header removes the question. A second assertion now forbids
the harness restating either derived key and requires the `!include`, mutation-verified by putting the two defines back.

`compile-check-installer.ts` gained the templates directory itself on the include path (not only its `include/`
subdirectory), mirroring the same file's `cwd: nsisTemplatesDir`.

## A checker rule that could never fire

The rule for "a refusal that fires after the payload copy" was written three times before it worked, and only mutation
found each version:

1. **It read only the `customInstall` macro body.** The `Abort` is in `InstallPrerequisites`, which the macro *calls*.
   The rule reported nothing on the script carrying the defect, and the mutation (deleting the rollback call) "passed"
   because the rule was already reporting nothing.
2. **It followed calls but collected their names, not their bodies.** `const bodies = [body, ...reachable].join()` where
   `reachable` was a `Set<string>` of function names — so the concatenation contained the literal text
   `InstallPrerequisites` and never its code. Same outcome, same false pass.
3. **It then fired on the download page**, which says "Nothing was installed. Nothing on this computer was changed." and
   is *right* to: that page runs before the install section. The rule is now scoped to functions that actually reach an
   `Abort`.

That is three defects in one rule, all silent, in a file that already carries two instances of the same class
(reading comments as code; testing for a name rather than a write). The lesson is not "be careful"; it is that a rule with
no inputs and a rule with wrong inputs are indistinguishable from the outside, and only breaking the thing on purpose
tells them apart.

### The rollback's own two bugs, and what an upgrade can and cannot preserve

Both were mine, and both were in the fix rather than in the defect.

**It deleted the wrong registry key.** `${INSTALL_REGISTRY_KEY}` is electron-builder's bookkeeping; the Apps & features
entry is `${UNINSTALL_REGISTRY_KEY}`. Covered above, and pinned by a mutation-verified test.

**It deleted `install-config.json` unconditionally.** `InstallApplication` writes that file only when
`$WasInstalled == "0"`, precisely so an update never rewrites a working shop's currency. A rollback that deleted it
regardless would have wiped that currency on a failed *upgrade* — a worse outcome than the half-install the function
exists to clean up, because the half-install is visible and the lost setting is not. The deletion is now behind the same
`$WasInstalled == "0"` test, and a test asserts the guard comes before the deletion.

**What the rollback cannot do on an upgrade.** It cannot restore the previous version, and neither can anything else at
that point: `installSection.nsh:52` runs `uninstallOldVersion` *before* line 67 copies the payload, so by the time
`customInstall` is reached the old version is already uninstalled. A failed upgrade therefore leaves no working app
either way; the rollback's job is to leave a *clean* machine rather than a broken-looking one. The earlier draft of the
release-checklist step asserted the previous version must still work, which is not something this installer can deliver
— it was a checklist item that could only ever fail. It now checks the thing that genuinely can regress: that the shop's
currency file survives a failed upgrade.

## The Authenticode check was never implemented, on any path

The brief requires that a downloaded executable have its checksum **and** its Authenticode signature and publisher
verified before it runs. The installer verified the checksum and nothing else.

The evidence was all present, which is why it survived: `download-allowlist.ts` documents the rule, implements
`verifySignature` for it, and states at line 121 that reading the signature "is done by the NSIS side". The NSIS side
did not read it. `VCREDIST_PUBLISHER` was generated into the header for exactly this check and referenced by nothing.
`DownloadBrowseClicked` carried the comment "held to the same checksum **and publisher** check as a download" and
performed only `--sha256`. The download page told the customer the files were "checked before they are run".

So the same file was described as signature-checked in four places and was checked in none. This is the same class as the
install log and the progress bar: the promise is written down, the mechanism is not, and every reader takes the comment
as proof.

**The fix.** `password-check.exe` gained a third mode:

```
password-check.exe --authenticode <expectedPublisher> <file>
```

It runs `Get-AuthenticodeSignature` through PowerShell, refuses unless `Status -eq "Valid"`, prints the signer's
subject, and exits 0 only when that subject contains the pinned publisher. `interpretAuthenticode` is a separately
tested decision (mirroring `buildstudio/src/authenticode.ts`, so the vendor's tool and the installer cannot disagree
about what counts as verified) and fails closed on a non-zero exit, a missing exit code, empty output (an unsigned
file), and output that is not a single line.

`CheckRedistSignature` wraps it in NSIS and is called from all three paths that can reach the executable:

| path | where the check sits |
| --- | --- |
| download | after the checksum passes, before "verified" is shown |
| browse-for-file | after the checksum, before the file is copied into `$PLUGINSDIR` |
| the run itself | immediately before `ExecWait` — the line that actually executes it |

Each path re-checks rather than sharing an "already verified" flag. A single flag would have to survive a page the
customer can leave and return to, and the cost is one process launch on a path that already launches one for the
checksum. A failed check deletes the file and refuses: on the download paths by stopping the retry loop, on the run path
by continuing without the runtime (which the app tolerates) rather than executing something unsigned.

**Not proven.** That the PowerShell invocation works on a real Windows machine, that `Get-AuthenticodeSignature`
resolves on the stripped images the installer may run on, or that Microsoft's signature subject contains the string
"Microsoft Corporation". The last one is a real risk: the substring match is deliberately loose, but if the subject is
formatted differently the check fails closed and the runtime is skipped — the installer still works, the prerequisite
does not. `RELEASE-CHECKLIST.md` carries the step that would show it.

## The host allowlist was generated and never read

`generate-installer-script.ts` emits `${ALLOWED_HOST_1}`..`${ALLOWED_HOST_3}` from `ALLOWED_DOWNLOAD_HOSTS`. The script
referenced none of them. `NSISdl::download "${VCREDIST_URL}"` was handed whatever URL the header contained.

The TypeScript side is genuinely strict — `resolveDownload` takes an id and never a URL, so a caller cannot express
"fetch this instead" — but the installer does not go through it. The rule was enforced on the half of the system that
does not download, and unenforced on the half that does. It is a compile-time constant today, so this was defence in
depth rather than a live hole; it is also four lines, and the failure it prevents (a future edit or a hand-patched
`.nsi` sending a customer's machine to an arbitrary host) is precisely the one the brief names.

The download now checks all three hosts and requires `https://`, refusing before `NSISdl` opens a socket.
`${StrContains}` comes from electron-builder's own header of that name in `templates/nsis/include`, which the
assisted template already includes for the same purpose.

**A detail worth recording:** `${StrContains}` is a `Function` behind a `!define` macro wrapper, not a LogicLib test, so
it cannot appear inside `${IfNot}`. The first version did, and the compile check rejected it — which is exactly what
that check is for.

## Dead generated defines, and the one that was not dead

Six defines were emitted and never read. The new checker rule (fed the names by reading the generator, not by keeping a
second list) reports any that remain. Three were removed:

- `CURRENCY_COUNT` — the currency list is expanded at generation time, so the count is never needed at runtime.
- `VCREDIST_SIZE` — was for a progress bar, which cannot exist on that page (see above).

And one was **not** dead weight, which only mutation revealed. `INSTALLER_APP_VERSION` carries the version the vendor
entered in Build Studio. Deleting it made `build-profile-wiring.test.ts` fail — *"carries the build version into both the
installer and the app"* — a test that had been passing because the header mentioned the version somewhere, not because
anything used it. The installer writes `install-config.json`'s `appVersion` from electron-builder's `${APP_VERSION}`, so
a build made for 2.3.4 recorded 0.1.0 on the customer's machine and in the install log.

That is the quiet sort of bug: the value exists, is validated, is carried into the installer, and is then not the value
written down. The install-config writer already takes `appVersion` as a parameter and the reader already parses it —
nothing had ever compared them to what the vendor asked for. The script now writes `${INSTALLER_APP_VERSION}` and logs
both, so the two can be told apart in a support call.

## The prerequisite's digest is data, not source code

**Decided:** the pinned SHA-256 of the VC++ redistributable lives in `build-profile.json`, a committed text file, and
the binary lives in `installer/cache/`, which is gitignored. The release job writes the digest; nobody edits
`download-allowlist.ts` to pin a release.

**Why not put the digest in the allowlist.** The allowlist is the security boundary: it says *where* bytes may come from
and *whose signature* is acceptable. A digest is a fact about one particular build of the file, and it changes whenever
Microsoft ships a patch. Folding the two together would mean every release edits the file the security rules live in,
which is exactly where a hurried edit goes unnoticed. Keeping them apart means the allowlist can be read and audited
once, and the digest can be a value that is simply recorded.

**Why not commit the binary.** It is roughly 25 MB of Microsoft's code, it appears in the repository history forever,
and it is not ours to redistribute from a git remote. `download-allowlist.ts` already pinned the URL; the offline build
needs the bytes at build time, not at clone time. A gitignored cache directory plus a recorded digest gives the offline
installer what it needs and leaves the repository the size it should be.

**A correction, because the first version of this section was wrong.** It said the profile was "a committed text file".
It was not committed. The root profile is not gitignored, but it was never added either, so every release recorded its
digitally-signed installers with no statement of which runtime binary they carried — the one fact requirement 4 exists
to preserve. `.gitignore` now has an explicit `!build-profile.json` and the file is in the tree. The lesson is narrow
and worth keeping: "not ignored" and "tracked" are different states, and only `git ls-files` distinguishes them.

**The cost, stated plainly:** a fresh clone cannot build a shippable offline installer. It can build a development one,
which carries no runtime and says so. That is a deliberate trade — an unbuildable-by-default shippable installer is
better than a repository carrying a vendor binary whose provenance nobody re-checks.

**And why the profile, not a `-D` define.** electron-builder's NSIS options expose `customNsisBinary` and
`warningsAsErrors` and nothing that forwards defines to makensis (checked in `nsisOptions.d.ts`). The include route —
a generated `.nsh` the script `!include`s — is how the currency table and the digest already travel, so it is the one
path with no new mechanism.

## A development build fails closed; a release refuses to finish

**Decided:** the all-zeros digest is a legitimate state for a development build and a hard error for a release. The
zeros mean "nobody has verified a file yet", and the installer treats them as an unsatisfiable checksum: every
verification fails, by design. A release build cannot be in that state, so `assertReleasePin` throws and
`release:assemble` exits non-zero before writing anything into `release/`.

**Why not refuse to compile at all while the digest is zeros.** The installer must be buildable on a machine with no
network and no Microsoft binary, or nobody can work on it. Making the development state impossible would push people
to paste in a digest from somewhere, which is the failure this whole check exists to prevent.

**Why not warn instead of stopping.** `release/` is what somebody copies to a USB stick and hands to a customer. A line
in `MANIFEST.json` does not stop them. The stop has to be the exit code.

**Not a substitute for the human check.** The gate proves the digest is not the placeholder. It cannot prove the file
behind it is current, untouched Microsoft bytes — that is what `docs/RELEASE-CHECKLIST.md` asks a person to compare on a
real PC with `certutil`, and what the signature check on the installing machine re-establishes at install time.


## The pin is a list because "one" was a guess about the future

**Decided:** a build profile records verified components as `prerequisites: BuildPrerequisitePin[]`, each with its own
`id`, and every reader matches by id. A profile that pins more than the installer can carry is refused, with the
components named.

**Why it changed.** The field was a single optional object whose `id` was the literal type `'vcredist-x64'`. That was
accurate for today and wrong as a structure, because `download-allowlist.ts` is deliberately a table — the whole point
of it is that a second component is an entry, not a refactor. With a single-value pin, adding that entry would have
produced a component that is fetched, verified and bundled while the release record says the build carries one thing.
Nothing would have failed; the record would simply have been incomplete, which is the failure mode this phase keeps
finding: the check runs, the answer is plausible, and it is not the truth.

**Why refuse a second pin rather than ignore it.** The installer carries one runtime today — one `VCREDIST_*` family of
defines, one `File` command, one execution. A profile pinning two would otherwise build an installer that bundles one
and reports the build's components. Failing names what is pinned and says nothing was built, which is a five-minute
problem instead of a release that misdescribes itself.

**Why id and not position.** A list read as `[0]` is a list that will eventually be read wrong, and the profile is a
document a vendor can edit. Matching by id also means a pin for a component the header does not describe cannot have its
digest compiled into the installer's defines.


## The release kit is required, not best-effort

**Decided:** every file in `release/installer-sources/` is required, and the folder is rebuilt from scratch on each
assembly. A missing file stops the release with the command that produces it.

**Why the earlier version was wrong in a way that looked fine.** It copied what it found and skipped what it did not.
`generated.nsh` and `prerequisite.nsh` are build products, so they are exactly the files most likely to be absent on a
machine that has not run `installer:script` — and exactly the files a recompile cannot proceed without. The kit still
contained `installer.nsi`, `json-escaping.nsh` and `currency-ui.nsh`, so it looked like a kit. Nobody counts files they
did not know to expect.

**Why clear rather than overwrite.** Overwriting leaves anything no longer produced behind. A header from the previous
release sitting beside this release's installer is not detectable by looking at it — it has the right name and a
plausible digest. The only reliable statement that the kit matches the release is that the kit was built from nothing.

**The general rule this belongs to**, and the one this phase keeps rediscovering: a check that runs and produces a
plausible answer is more dangerous than a check that is absent, because the plausible answer stops anyone looking.


## A changed profile field is read from the old shape, not refused

**Decided:** when `prerequisite` became `prerequisites`, `parseBuildProfile` gained a migration that reads the old
singular field into the list and marks the profile so the tool can name the command that rewrites it. The marker is
runtime-only and never serialised.

**Why read rather than refuse.** The old file holds a real, verified digest. Refusing it would strand a checked-out
release profile with an error about a field name, when what the operator needs is for the build to keep working. The
data is valid; only its shape is old.

**Why warn at all, then.** Because silently reading it leaves an old-shaped file in the tree that the next hand-editor
will copy. One line naming `npm run release:prerequisite` is enough.

**The rule behind it:** a migration that drops data is worse than one that refuses, and far worse than one that
proceeds. Dropping is invisible — the profile still parses, still looks pinned, and describes a different build from the
one the reader believes they have.


## A checker that has never been seen to fail is not a checker

**Decided:** every guard in the installer and release pipeline gets at least one test that removes its input or disables
its logic and asserts the failure — and where the input is a list of files the tooling keeps by hand, the list is
*derived from the thing it describes* rather than compared with a second hand-kept copy.

**Why.** This phase produced four defects of one shape: the static checker's include list did not grow when
`prerequisite.nsh` was added, so it reported "consistent" with the file deleted; `release/installer-sources/` skipped a
missing generated header; the address allowlist was checked before the redirect rather than after it; and
`parseBuildProfile` did not read the pin field it was supposed to preserve. In each case the code ran, produced a
plausible answer, and the plausible answer is what stopped anybody looking.

**Concretely:** the include list is now checked against `installer.nsi`'s own `!include` lines; the signature and digest
comparisons were each disabled in turn and the tests that caught them are named in the commit; the redirect predicate
was run against six addresses including a lookalike host. Where a check genuinely cannot be exercised on this machine —
the copy into `release/installer-sources/`, because the signature gate stops the assembly first and is right to — the
test injects the predicate and the documentation says that is what it does, rather than implying the copy ran.

## The repository is not moved into `apps/` and `packages/` in one sweep

**Decided:** the brief's target layout is adopted incrementally, in the direction it names. `/packages/core` is
created and populated in this phase, because the permission table and the role vocabulary genuinely belong to both a
client and a server. The physical `apps/server` and `apps/client` split is deferred, and the boundary it is meant to
enforce is built now instead: only the server process may open the database, and a test proves it.

**Why.** The brief's own MIGRATION RULE says to reuse what exists rather than rebuild it, and it outranks its
directory list. A `git mv` of the tree is measured at 76 files outside `src/` that name an `src/…` path — three build
configs, the NSIS script and its checker, the release assembler, the Build Studio, the cloud package, eight scripts and
the documentation — plus roughly 800 relative imports inside `src/` whose depth would change, with the `@shared`,
`@main` and `@renderer` aliases declared in three separate configs. Doing that in the same phase that introduces a new
schema, a new policy table and a new ownership rule would make a failing test ambiguous: nobody could tell whether the
data model or the moved import was at fault. And it would be done on an agent that cannot compile the installer, so a
broken path would be found by the customer.

**What keeps it honest:** `/packages/core` may not grow an I/O dependency. If something needs the filesystem, a socket
or a database handle it does not belong in the shared package, and `packages/core/test/no-io.test.ts` walks the real
import graph — including out of the package into `src/currency/` — to enforce that.

## The permission table refuses what it does not name

**Decided:** one declarative table in `packages/core/src/policy.ts` maps every action, HTTP route and IPC channel to
the roles allowed to use it. A route or channel with **no entry is refused**, not allowed. The surface it is checked
against is **derived from the code that registers the handlers**, never a hand-kept list.

**Why absence is denial rather than a deny-list.** A deny-list fails open: forgetting to add a new route to it ships
the route to everybody. An allow-list fails closed, and the failure is loud — the caller is refused and the coverage
test names the route. The two ways this can go wrong are both covered: a route nobody policed fails the build
(`policy-coverage.test.ts`), and a route nobody policed in a build that shipped anyway is refused at runtime by the
registration wrapper.

**Why the table is consulted at registration rather than by a global hook.** The first version used a global
`onRequest` hook, and it was wrong twice over. It answered before the route's own pre-handler chain, so it returned
403 to a caller the rate limiter was about to answer with a more accurate 429 after five failures; and it turned
Fastify's own 404 for an unknown path into a 403, which tells an attacker that a path exists. A floor should refuse
what nothing else refuses, not pre-empt a check with more to say. So the check wraps the route and runs **after** the
route's own pre-handlers have had their say.

## `CASHIER` is split into `ACCOUNT` and `USER`, and the old value still reads

**Decided:** the role vocabulary is `ADMIN`, `SUPERVISOR`, `ACCOUNT`, `USER`. The stored value `CASHIER` is retained in
the `users` CHECK constraint and resolved to `USER` by `resolveRole()` at every read. **No migration rewrites a
`CASHIER` row.**

**Why not rewrite the rows.** A rewrite is irreversible, and it would silently reclassify a real person's account
during an upgrade nobody watched. Reading the alias costs one function call and can be undone by changing one map.

**Why split rather than rename.** In a client/server shop, "a login that may exist" and "a person who may take an
order and a payment" are different things, so the old role is genuinely two. Crucially, **both inherit everything the
old cashier could do** — the split takes nothing away from anybody — and the tests assert that: `ACCOUNT` and `USER`
can each quote a sale, complete a sale, hold a cart, raise a return and open a shift, and neither can administer.

## The Supervisor becomes audit-only, in the services and not just in the table

**Decided:** `SUPERVISOR` may resolve nothing in the approval queue and may approve no return. It gains two positive
acts instead — an append-only `audit_signoffs` attestation and an `audit_flags` concern — and may read the audit
surface (pending and recent approvals, the accounting report, the user list).

**Why the service, not only the policy.** The manifest needs one authority per operation. Hiding a button in the
interface is the thing the brief explicitly forbids; refusing the route is better; refusing the *operation* is right.
A second caller added later — a client, a script, a future mobile route — inherits the table but not necessarily the
route, so the rule has to live where the money moves.

**What this deliberately breaks:** three tests asserted that a Supervisor could approve a return or decide a
discount. They now assert the opposite, and the refusal is visible in the diff rather than the capability quietly
disappearing. One test that used the Supervisor as its "somebody else" approver now uses a second Admin, which is also
a truer picture of a shop with more than one administrator.

## The role split is enforced by capability, and the menus are derived from the capability table

**Decided (phase 17):** `packages/core/src/capabilities.ts` holds a named `Capability` vocabulary and one set per
non-Admin role. Every role-sensitive row in `policy.ts` is written with `withCapability(...)` or `rolesWith(...)` rather
than a hand-written list, and `canAccessPageForRole()` reads the same sets through a page→capability table. A page or
channel with no entry is **refused**, not allowed.

**Why this replaced the literals.** Three separate copies of the same rule had drifted apart:

| Copy | What it said | What the brief says |
| --- | --- | --- |
| `policy.ts` role constants | `USER` could complete a sale, print receipts, raise returns and read reports | A `USER` "cannot print anything, take payment, process returns … or see reports" |
| `shared/auth/policy.ts` page list | a `SUPERVISOR` could open almost every page; a `USER` could open Returns and Reports | Supervisor is "Audit and Stock (view)"; User is "Pick goods, My orders" |
| `accounting-report-service.ts` | `['ADMIN','SUPERVISOR','CASHIER']` — excluding `ACCOUNT` entirely | Account sees the day's report |

Each copy was individually reasonable and together they were wrong in both directions. The literals were replaced with
one table and the tests moved with the brief.

**What this deliberately breaks, and why each break is a correction rather than a regression:**

- `USER` loses selling, printing, returns and reports. Nine policy rows changed. Every one is asserted in
  `packages/core/test/capabilities.test.ts` and `policy-coverage.test.ts`, and the assertions that used to require the
  wider authority now require the refusal.
- `SUPERVISOR` loses the accounting report. It keeps the audit surface, its sign-offs and flags, and stock — including
  batches and expiry.
- `ACCOUNT` gains `view_reports`. Its absence was a genuine omission: the report rows are written
  `withCapability('view_reports')`, so without the entry an Account would have been refused the very screen the role
  exists to read.
- Reading stock (`getInventoryOverview`) moved from the `products` page to the `stock` page. It was gated on "may edit
  products", which withheld stock from the two roles that exist to look at it. The product *export* stayed on `products`
  deliberately: it carries supplier cost columns.

## A seat is a real row with no password, not a placeholder count

**Decided:** first-run setup creates `users` rows for the team size the Admin chose, with `password_set_at` null, no
usable password hash, and `is_active = 0`. A seat without a password cannot sign in — enforced by the account row, the
`AuthService` check, and `TeamService.canSignIn()`, which are three independent guards.

**Why not a count.** "How many Users may this shop have" and "who are they" are different questions. A count would leave
the Admin with nothing to name, and the first person to be given a password would need a second, different code path to
create their row. A real row means one creation path, one table to read, and a seat that can be renamed and prepared in
advance of the person starting.

**Why the hash is a placeholder rather than empty.** The seat's stored hash is `!no-password!<uuid>`, deliberately not a
bcrypt string. If a future bug flipped `is_active` for such a seat, no comparison could succeed against it. The tests
assert the shape.

**Licence caps are `NULL` for "no cap", never `0`.** Zero forbids the role outright. The distinction is tested in both
directions, because "the cap is 0" and "there is no cap" reading the same would make a licence silently disable a role.

## The Server and the Client are told apart by the installer, not by a setting

**Decided:** `install-config.json` carries `appRole`, written by the NSIS script from a build-profile field, read once at
startup before the database opens. It cannot be overridden by an environment variable, unlike the currency.

**Why not a setting.** A setting is something a client could be pointed at. The single most important property of the
architecture is that **only the server opens the database**, and an install that could be argued into believing it is a
server would break that. A file the installer wrote, on a machine the installer chose, is the right authority.

**Why `server` for a file that says nothing.** Every build before this split was the server, and a shop locked out of
its own Admin login because of an unread field would be a worse failure than either misreading.

## The login refusal is one sentence for every cause

**Decided:** a correct password on the wrong application, a wrong password, a deactivated account, a seat with no
password and a username that does not exist all produce the identical message. The reason is written to the audit log
instead, where only the Admin can read it.

**Why the password is checked first.** Refusing a non-Admin on a client PC before comparing the password would let
somebody learn that an Admin username exists there without knowing the password, and the timing would differ from a
wrong-password attempt — the two leaks the "never reveals whether a username exists" rule exists to prevent.

**What is proven and what is not.** `src/services/login-app-scoping.test.ts` asserts the messages are byte-identical
across the five causes. It does **not** measure timing, because a timing assertion on bcrypt in CI is a flaky test that
tells you nothing about a real PC under load. Constant-time behaviour rests on the comparison being done
unconditionally against a dummy hash, which is in the code and readable; timing on real hardware is on
`docs/RELEASE-CHECKLIST.md`.

## The approval PIN is a bcrypt hash, and there is no PIN lockout

**Decided:** `settings.approval_pin_hash` holds a bcrypt hash at the same cost as a password. There is no failed-PIN
counter.

**Why no lockout.** The Admin is physically present when an approval PIN is typed, in front of whoever is waiting. A
lockout would lock the Admin out of their own shop mid-transaction while the person who caused it waited. The cost
factor is what makes a 4–8 digit space impractical to walk, and the PIN space is small enough that a *fast* hash would
be a lookup table.

**Why it did not exist before this phase.** Migration 13 recorded only `supervisor_pin_required` and
`supervisor_pin_length` — whether a PIN was needed and how long it was. Nothing stored the PIN, so the rule could be
switched on and honoured by nothing. That is now a stored hash and a `verifyApprovalPin()` that returns false when none
is set.

## The Server and Client icons differ by a badge, generated by a script that is tested against silence

**Decided:** `scripts/generate-app-icons.ts` composes a `SERVER` or `TILL` badge onto the existing transparent logo. The
brand does not change between the two; only the launcher icon does, because that is where the two sit side by side.

**Why a script and a test rather than six `convert` commands in a README.** The first version of this script produced a
file **byte-identical to its input**: ImageMagick accepted every argument and drew nothing. Every check a person makes by
hand — the file exists, it is 512×512 — passed. The test therefore asserts the two sets differ from each other and from
the unbadged source, and reads the ICO directory back to confirm it holds seven distinct sizes rather than seven copies
of 256. Both assertions were verified to fail when the badge is suppressed.

## Two guards, and the test that told them apart

Deactivating a seat has to stop that person working. There are two ways to do it, and this codebase now has both — which
is only defensible because a test says what each one is for.

`resolveCurrentUser` re-reads the user row on every call and refuses one that is inactive or locked. That is the guard
that protects the till: a deactivated person cannot act, immediately, and would still be unable to if nothing ever
deleted their session.

`setSeatActive` additionally deletes the session. On its own that looks redundant, and the first test written for it
proved nothing: disabling the line left the test green. The reason is that the lazy guard already covered it. What the
deletion actually earns is the *reactivation* case — a session left in the map, merely refused, comes back to life the
moment the seat is switched on again, signing in somebody who never re-authenticated.

So the tests are written as a pair, and each guard was disabled in turn:

| Line removed | Test that fails |
|---|---|
| `if (!isActive) this.invalidateSessions(userId)` | only "reactivating does not sign anybody back in" |
| `!current.isActive` in `resolveCurrentUser` | only "refuses the deactivated person at the host" |

The lesson is about the tests, not the feature. A guard-disabling check that comes out green has not shown the guard is
unnecessary — it has shown that *this test* does not reach the guard. The honest response is to ask what the line is
really for and write the test that finds out, not to delete the line because nothing appeared to need it.

## The Users and Seats screen replaced an older screen, and the older one had to go

`UserManagement.tsx` already did part of this job: per-user wholesale, discount, credit and return limits. `UsersAndSeats`
was written around the brief's seat model and did not carry those four fields across, and for a while both files existed
with only one of them routed. That is the worst of the three possible states — the code that was actually used was
missing a feature, and the code that had the feature was dead.

The limits are now on the seat screen, and `UserManagement.tsx` is deleted along with the `.user-management` selector
that styled it. Deleting rather than leaving it unreferenced is deliberate: an orphaned screen that still compiles is the
one a future edit revives by accident, and its copy of the validation rules would drift from the live one. The rules
themselves are not duplicated either — `setSeatPermissions` calls `UserService`'s `validatePermissions`, so the two
screens could not have accepted different values even while both existed.

## A class name is not checked by the compiler, so the stylesheet is

The seat screen and the setup's team-size step were written with **31 class names that no stylesheet defined**. Nothing
failed. `tsc` does not read CSS, Vite bundles the components happily, and the screens render — as unstyled HTML: a table
with no borders, badges that are plain text, a modal with no backdrop, stepper buttons at whatever size the browser
chose. It is the quietest way to ship a visibly broken screen, and it was found by hand only because the screens were
being looked at.

`css-coverage.test.ts` now derives every class every renderer component asks for and checks it against every stylesheet.
Two details make it trustworthy rather than decorative:

- **The component list is walked from the tree, not written out.** A hand-written list of screens would stop covering
  exactly the screen somebody adds next, which is the one most likely to get this wrong.
- **Comparison operands are stripped before extraction.** A `className` expression mixes the classes to apply with the
  values being compared — `tab === 'onsite' ? 'is-active' : ''`. The first version of the scan reported 22 missing
  classes, 8 of which were `onsite`, `grace` and `RETAIL`: state literals, not class names. A test that cries wolf on
  eight false positives gets switched off.

Fourteen genuinely unstyled classes remain, in six files this phase did not touch. They are listed in the test with a
reason each, and the test fails if any of them becomes styled or if a seventeenth appears — the list can only shrink.
Writing them down is what keeps them from being mistaken for a decision.

## The PC a seat last signed in from is read from the audit trail, not stored

The seat table shows which machine each person last used. There are two candidate sources and both are already written:
`sessions.pc_name`, and the `device_name` on every `auth.login.succeeded` audit row.

`sessions.pc_name` is the wrong one, and not for a subtle reason: the desktop host does not write it. It is populated by
the client API, so it is empty for exactly the sign-ins this screen lists. Storing a third copy on the seat was the other
option, and was rejected because a denormalised "last PC" is a second thing to keep in step with the login that changes
it — and the day the two disagree, nobody can say which is right.

So it is derived: the most recent successful sign-in row for that username, matched on the recorded login time so a
person who moved between machines shows the machine they last used. The host writes `LOCAL` when it has no machine name,
which is filtered out, because showing `LOCAL` in a column headed "PC" is worse than showing nothing.

## The screen that crashed on mount, found only by mounting it

`UsersAndSeats.tsx` read the licence floor as:

```ts
const atFloor = (entry?.seats ?? 0) <= entry!.activeAccounts
```

`counts` begins as an empty array and is filled by an effect after the first render, so on that first render `entry` is
`undefined` and the non-null assertion throws. The screen did not degrade — it rendered nothing at all. Every line beside
it used `entry?.` correctly, which is why reading the file did not reveal it: the bug is only visible if you know that the
first render happens before the data arrives.

Nothing caught it. `tsc` accepts `!` by definition — that is what the operator is for. The service tests pass, because the
service is correct and the crash is in the component. The build succeeds. The screen would have been a blank panel the
first time an Admin opened it, on a machine, in front of a customer.

`UsersAndSeats.test.tsx` mounts the component into jsdom and found it immediately: all 17 tests failed with the same
`TypeError`. Restoring the assertion fails all 17 again, so the fix is load-bearing rather than incidental.

Two things follow, and both are now rules here rather than intentions:

- **A screen this phase builds gets a mount test.** Not a snapshot, and not a service test with a component-shaped name:
  something that renders it and asserts on the markup a person would meet. The service tests prove the rules; only a mount
  proves the screen survives contact with an empty first render.
- **A non-null assertion in a component is a claim about timing, not about types.** `!` says "this is populated by now",
  and in a component that fetches on mount, "by now" is exactly the case that is false. Where the value genuinely may be
  absent, `?.` with a default is not defensive padding — it is the correct description of the first render.

The same file records two smaller lessons about driving React from a test, both of which cost a failed run before they
were understood: `onChange` is the DOM `input` event and not `change`; and a *controlled* input ignores a direct
assignment to `.value`, because React compares against the value it last rendered. Writing through the prototype's native
setter is what makes the change visible. Neither is a product defect, and both would have looked like one.

## Print controls cover the application, and a determined person can photograph the screen

The brief asks for this to be written down, and it is the honest limit of everything in this phase.

Role checks, the single print endpoint, the `print_log` row for every copy, the mandatory reason for a reprint, the
DUPLICATE marking, the absence of any print button for a USER or SUPERVISOR, and the refusal of both roles at the
endpoint — all of it governs **what the application will do**. None of it governs what a person standing in front of the
screen will do with a phone. A picker who cannot print a receipt can still photograph the NOT PAID slip, read the
figures off it, or memorise them. There is no software control for that, in this product or any other, and claiming one
would be worse than saying so.

What the controls are actually for is the ordinary case: an account that prints receipts it should not, a reprint nobody
can account for, a till that produces a document the shop cannot trace. Those are the failures a shop meets every week,
and every one of them now leaves a row naming the person, the machine, the time, the copy number and the reason. The
determined insider is a different problem, and it is managed the way shops have always managed it — by who is hired,
what they are trusted with, and the audit trail that makes a pattern visible after the fact.

## An order number is allocated when the order is created, not when it is paid

Migration 16's comment on `orders.order_number` says it stays NULL until finalisation, so a cancelled draft burns no
document number. That was a sensible design for a number nobody reads until a receipt exists, and it is wrong for the
workflow the brief describes.

A picker's on-screen slip has to name the order. The Account's queue has to name it. The two of them are having a
conversation across a shop floor — "that's ORD-000041" — and a number that appears only at payment cannot take part in
it. So the number is allocated at creation, from `document_sequences` (kind `ORDER`), which is the allocator migration 16
built for exactly this: one row per document kind, Server-owned, with a trigger that refuses a number moving backwards.

The consequence is that a cancelled or expired order burns its number and leaves a gap. That is accepted. Gaps are
normal in document numbering, and a sequence with no gaps in it is a sequence somebody has been closing up — which is
the thing an auditor is trained to look for. Reading `MAX()` over `orders` and parsing the number back out of its own
string would have been a second allocator that no trigger protects.

## The order-to-sale link lives on `sales.order_id`, and a shadow table was removed to put it there

An earlier draft of migration 18 created an `order_sales` join table on the stated grounds that `sales` had no
`order_id` column and could not get one without rebuilding the table that holds every completed sale in the shop. The
first half of that was false: migration 16 line 209 adds `sales.order_id TEXT REFERENCES orders(id)`, alongside
`finalized_by` and `server_receipt_no`. The column existed and had never been written, because nothing finalized an
order until now.

The table was removed before release. Two records of one relationship are two chances for them to disagree, and the
disagreement would have been invisible: an audit query reading one and a report reading the other.

What survives from the draft's reasoning is the ordering constraint, which was real. The link must be written at INSERT
time, because the sale is `COMPLETED` the moment it exists and migration 3's `completed_sales_cannot_be_changed` trigger
aborts any later UPDATE. That rule is right — a printed receipt's contents are history — and it is why
`CompletePosSaleInput` gained `orderId` and `finalizedBy` rather than the order being patched on afterwards.

## An over-limit sale now asks an Admin, and the answer is bound to one exact amount

A discount above the cap and a credit sale above the customer's limit both used to be flat refusals. The cashier's only
routes were to reduce the discount — overcharging a customer who had been promised it — or to abandon the sale. Neither
is a shop working correctly, and both push the decision underground, where it happens without being recorded at all.

Both now raise an approval request. Three details carry the weight:

**The excess is what gets authorized, not the sale.** The request records how far over the line the attempt went, and a
retry is authorized only by an `APPROVED` request whose excess matches exactly. Approving a ₦5 overage must not become a
pass for a ₦50 one on the next attempt; if it did, the first approval would be worth whatever the cashier decided to
ask for next.

**The request is matched to an attempt, not to a person.** Kind, idempotency key, requesting cashier and amount all have
to agree. An approval is not transferable between cashiers, and a `CREDIT` approval does not unlock a `DISCOUNT` — both
are "an Admin said yes", but to different questions.

**It is raised after the sale's transaction rolls back, never inside it.** A throw inside a better-sqlite3 transaction
rolls back everything that transaction wrote, including a request raised inside it; the cashier would have been told to
wait for an approval nobody had ever been asked for. Quoting a basket still files nothing, because the till quotes on
every keystroke and only completing a sale moves money. An Admin who authorizes their own over-limit sale is allowed to:
they are the approver role, and inventing a second approver for a one-Admin shop would leave the sale stuck forever.

## The print gate learns which machine asked from the Server, never from the client

The gate runs on the Server and serves every till, so a workstation name captured when it was constructed would be the
Server's name on every entry — the log would say one machine printed every receipt in the shop. The name therefore
arrives per request, as a `PrintContext`, filled by the Server from the session it authenticated.

It is never taken from anything a client asserts about itself. A client that could name itself could name itself after
somebody else's PC, and then the print log — the one record whose whole purpose is saying who did what from where —
would be a document a till could write. Where the session belongs to an approved `client_devices` row, that device's
name is used; otherwise the request came from the Server's own window and the gate's own workstation is correct. An
order's `origin_pc` is filled from the same source for the same reason.

Reading the log is deliberately wider than writing to it: a SUPERVISOR may see every copy every Account printed, without
being able to print one. That asymmetry is the job — the auditor reads, the till acts.

## A refused print names the caller's own role and nothing else

`PrintRefusedError` says "A user account cannot print documents." It does not say which role *could*. Naming the role
that would have been allowed leaks exactly the information the login refusal is written to withhold: what to become to
get further. A test asserts the message does not mention `ACCOUNT`.

## Reservations are rows, and are released before a sale deducts

A hold is a row in `reservations`, not arithmetic on `stock.reserved_milli`. Releasing it is a deletion, which cannot
drift; decrementing a counter can, and a counter that has drifted is wrong forever in a direction nobody notices until
stock says there are goods on the shelf that the system believes are elsewhere.

Reserves are per **product**, not per batch. FEFO across batches is `deductStock`'s job and it already did it correctly;
reserving per batch would mean choosing a batch at pick time, which is choosing it before anybody knows what will still
be in date when the customer pays.

Release happens **before** deduction, inside the same transaction, and that ordering is load-bearing rather than tidy:
`deductStock` measures availability as `quantity − reserved`, so an order's own reservation blocks its own finalize. A
test removes the release call and asserts five failures.

## The browser preview implements the same workflow, by the same route

`preview-bridge.ts` gained the eight order methods and the reprint-reason rule. It delegates to its own `quotePosSale`
and `completePosSale` rather than growing a second pricing path, and it releases reservations before deducting for the
same reason the real service does. A preview that reached a sale by a different route would demonstrate behaviour the
product does not have — which is worse than no preview, because it is believed.

It is in memory and says so. It exists to show the workflow, not to stand in for the Server.

## A day's figures are recomputed at every read, and the only thing stored about them is a digest

`DailyAuditService` writes no totals anywhere. A day's gross sales, discounts, returns, credit sales, debtor payments,
payment-method breakdown and expected drawer cash are all queries, run when the day is opened. What a sign-off stores is
`subject_digest`: a SHA-256 of the figures the signer was shown.

The alternative — writing the totals down at sign-off time and reading them back — was rejected because it creates two
numbers for one day, and the day it disagrees with the ledger is the day somebody has to decide which one is the record.
A recomputed figure cannot drift, so "the totals agree with the sales ledger" is a property of the reading rather than a
promise made once. The digest is what makes the *other* question answerable: the day can move after it was signed (a
return posted late, a price corrected), and when it does the screen and the export both say **"The day still reads as it
did when signed" → "No — sales have moved since"**. That warning is not suppressible, because a suppressed warning on an
attestation is a signature on a document nobody read.

The digest's *content* lives in `audit-digest.ts` — the business date, the currency, the account id or `STORE`, nine
totals, the expected and counted cash, two reconciliation figures and the findings as `code:count` — NUL-joined into a
key. Hashing it is the Server's job; the browser preview compares the key directly, because a synchronous SHA-256 in a
tab would be a second implementation of the same hash for no benefit. Which figures make a day *the day that was signed*
is a rule, and a rule gets one spelling.

## An audit is a file, and the print gate refuses a kind it cannot name

`exportAudit` writes CSV or Excel. There is no PDF path and none is planned: a PDF is a document designed to be handed to
somebody, and the requirement this phase answers is that nothing leaves an audit screen in a form that could be mistaken
for a receipt across a counter. The audit screen has no print button and *says so on screen* — "No printing from this
screen. An audit is a file, not a receipt." — because an unexplained missing control reads as a broken one and invites a
workaround.

Not offering a button is not a guarantee, so the guarantee lives where the printer is. `PrintGateService` dispatched on a
ternary: a `SALE` went to the receipt renderer and **everything else** went to the returns renderer. A kind outside the
closed union `'SALE' | 'RETURN'` was therefore not refused — it was treated as a return and printed as one. TypeScript
protects compile-time callers; a print request crosses an IPC boundary that casts. The gate now checks against
`PRINTABLE_KINDS`, the two kinds as a *value*, before reading anything about the document. A guard the compiler already
satisfies is free; the alternative is a document nobody asked for coming out of the printer. With the guard disabled the
caller got "Only a completed return can be printed" — a true sentence about the wrong refusal, and one that tells a
determined caller the kind was accepted and the document was not found.

`print_log.document_kind` still allows `REPORT`. The log is a record and the audit reads history from it, including rows
this gate could no longer write. Reading a wider schema is not the same as being able to write to it.

## The phone lists the days to audit and never signs one off

The Admin dashboard shows unaudited days (at most eight) and open flags (at most five), says when there are more, and ends
with "Signing a day off is done on the Server, where the whole day can be read first." There is no sign-off control on the
phone. That is not a missing feature: a tile that invited a verdict would invite an attestation made from a summary, and
the attestation is the one thing in this phase that cannot be taken back — `audit_signoffs` is immutable on update and
delete by trigger.

Two consequences follow, and both are load-bearing. **Money crosses to the phone as text**, not as a number: the phone
formats with the shop's currency definition from the header, and a bigint that survived JSON as a number would be a figure
whose decimals the phone has to guess. And **`null` is not an empty list**: `audit: null` means this Server has no audit
service and renders as "This Server has no audit service", while an empty list means every day with activity has been
audited and renders as "Every day has been audited". Collapsing the two would tell an Admin on an old Server that
somebody had finished the work.

`MobileAdminSurfaceDeps.audit` is **required**, not optional, for the same reason. An optional dependency compiles
everywhere and quietly produces the "no audit service" message on a perfectly healthy install — a true sentence about a
mis-wired one. Making it required named all three stale test fixtures immediately. `MobileAdminHost.getAuditSummary` stays
optional only because older hosts must keep compiling, and its absence maps to `null`, never to an empty list.

Absence is checked by **shape**, not by truthiness, and the difference is not pedantry. `if (!host.getAuditSummary)` lets
through an empty array — truthy, and what a stub or a catch-all test double answers with — and then calls it, so a host
that has the property but cannot answer it took the entire dashboard down with a `TypeError` over an informational block.
The service now checks that the answer is a function before calling it and that what comes back has the three arrays it
needs before building anything; every other answer is `null`. The day's sales, the stock alerts and the pending approvals
are all still true when the audit block cannot be built, and "this Server has no audit service" is a more useful answer
than an error. `createMobileAdminSurface` returns the host beside the service so a test can vary that one method and keep
the rest of the Server's wiring real, which is how four unit tests and the HTTP test reach the guard — disabling it fails
five.

## The export contains exactly what the caller was shown, including the absence of things

`buildAuditExportTables` is built from an already permission-gated report rather than from a second query, so a
Supervisor's file carries no cost and no margin — not because the exporter redacts them, but because the report it was
given never had them. A test asserts no column heading contains `cost` or `profit`, and a second asserts that none of
`cost of goods`, `cogs`, `gross profit`, `margin` or `unit cost` appears anywhere in the CSV — a heading is where a
column would advertise itself, and the text is where a stray figure would hide. Redaction in the exporter would be a second place to get this wrong.

An empty section never reads as an unchecked one. The checks table always lists all six codes, with "Nothing found"
beside the quiet ones and "Not run for this day" where a check genuinely did not run; the flags table says "No flags were
raised on this day." in a row of its own. A heading with nothing under it is the shape of a document that stopped early,
and an auditor reading it a month later cannot tell the difference. Percentages leave as **text** so nobody sums them, and
a cell beginning with `=`, `+` or `@` is neutralised, because a receipt number pasted into Excel is not a receipt number
if it can also be a formula.

## A second reader of a money rule calls the service that owns it

The audit needs each shift's expected cash. `cashier_shifts.expected_cash` is NULL while a shift is OPEN — the figure does
not exist yet — and a second reader selecting that column threw `TypeError: Cannot convert null to a BigInt`. The fix was
not a null check in the reader; it was `AccountingReportService.shiftRowsForDay`, which reports the stored figure for a
CLOSED shift and recomputes it for an OPEN one, and is the only place that knows which is which. A null check would have
silently reported zero expected cash for every open shift, which is the figure that makes a full drawer look like a
surplus.

## A price override is measured against the price at the time of the sale

A line charged below catalogue is compared against the catalogue price *as it was when the sale was rung up*,
reconstructed from `audit_log` rows of `product.updated` whose metadata carries the old and new prices. Today's price is
the wrong comparator in both directions: it flags every legitimate price change made after the sale, and it excuses every
undercharge made after a fraudulent one. `products.updated_at` is not evidence of what the price was at noon on Tuesday,
and a raw `UPDATE products` leaves no trace at all — which is why the tests change prices through
`inventory.updateProduct` rather than with SQL. A guard is only as good as the path that has to pass it.

## A class name is not a string the compiler sees, and neither is a fragment of one

`css-coverage.test.ts` reads every string literal inside a `className={…}` expression as a class name, which is what makes
it able to find `.audit-verdict--signed` being used by a component and never defined. It also reads the operands of a
ternary in that expression: `className={\`badge--${ok ? 'clean' : 'issues'}\`}` reports `clean` and `issues` as unstyled
classes, because to the extractor they are.

The fix is to move the fragments into named helper functions — `outcomeClass(outcome)`, `flagBadgeClass(flag)` — where the
extractor cannot see them, and to keep the template inside the helper. The wrong fix is adding the component to
`KNOWN_UNSTYLED`, a list that may only shrink and exists to name debt, not to absorb it.

## A capability with nothing to call it is an omission, not a restriction

Two gaps of the same shape were found in this phase by asking one question of every feature: *can a person actually reach
this?* The audit export could write an Excel workbook — service, export module and tests all supported it — and no screen
offered anything but CSV. `record_debtor_payment` had been granted to ACCOUNT since the capability table was written, with
a policy row, an IPC channel, a preload binding and a tested service behind it, and no control anywhere in the product
called it.

Neither shows up as a failing test, because nothing is broken: the code that exists works, and the code that would call it
does not exist. Both are the same defect as a page with no navigation entry, and the test that finds them is a person
reading the capability table and then looking for the button.

The fix for the second one had to go deeper than a button. The Debtors list lived inside `adminReports`, which the service
builds only for an Admin, and the Reports screen renders its section selector only for an Admin — so the role that holds
the capability could not see a balance to settle even in principle. Where a control goes is not a layout question when the
role that needs it cannot reach the screen it would go on.

The panel that now exists derives its offer from `can(role, 'record_debtor_payment')` rather than from a role name written
in the component, which is the order screen's idiom and the same principle as the audit screen's: a screen that decides for
itself eventually disagrees with the service that decides for real. To a caller without the capability the balances stay
readable and the panel says so — "This view can read what customers owe. It cannot take a payment against a balance." —
without naming the role that may, because that is the same information a refusal withholds.

## What a customer owes is on the report, not inside the Admin block

`AccountingReport.debtors` moved out of `AdminReportData` and onto the report itself. The reason is what the row contains:
a name, a phone number, a balance and a credit limit. There is no cost in it and no margin, so there is nothing a personal
view has to withhold, and the test says so from the row rather than from memory — it lists the row's own keys, so a cost
field added to a debtor row in future fails there instead of quietly reaching an ACCOUNT.

The alternative considered was to build `adminReports` for everybody and fill only the sections a caller may see. It was
rejected because it makes the type lie: an empty `valuation` and an empty `purchases` are indistinguishable, on the wire,
from a shop with no stock and no suppliers. `adminReports` staying null for a non-Admin keeps null meaning "no Admin
sections for you", and one member with one reader keeps the Admin's Debtors section and the ACCOUNT's day summary from
being able to disagree about what a customer owes — two lists of balances would be two chances for them to drift, which is
the mistake this repository keeps deleting.

The export follows the data: `buildReportExportTables` answers the debtors section before it refuses the Admin-only ones,
so a personal view may export what it was just shown, which is the rule every other section already follows. Every other
detail section still throws "Detailed report exports are restricted to the Admin." for a personal report, and the test that
asserts that now also asserts that the debtors table it does allow carries no cost, profit or margin column — derived from
the columns it would write, so the exemption has to be re-earned if the table ever grows one.

That rule then decided a second question. A personal *summary* export carries the balances as well, because the policy rows
for these channels promise the file holds "whatever the same caller was just shown" — and since the balances moved onto the
report, an ACCOUNT is shown them in the day summary, which is the only view that role has of this screen. A file without
them would not match the screen it was taken from. A store-wide summary still does not carry them: an Admin sees the
balances under Debtors, and a table in an export that was not on the screen is a table nobody can account for. The
condition is read from `report.header.scope`, which the service sets from the actor, rather than from a role name in the
export module — so the file follows the report it was handed and cannot disagree with the screen that handed it over.

## Two vocabularies for one gate: assert the relationship, do not add a third check

The preview's `recordDebtorPayment` asks whether the caller may open the `customers` page, which `PAGE_CAPABILITY` keys to
`take_payment`. The licensed host asks a different question of the same act: its policy row for
`ipc:reports:debtor-payment` requires `record_debtor_payment`. Two spellings of one gate is how a demo comes to offer an
act the product refuses — and the demo is what a prospective shop sees first.

The first response was to add the capability check to the preview bridge as well, and it was withdrawn. The preview's
audit module already checks `record_debtor_payment` before recording anything, which is the faithful mirror of the real
service's own check; the host also checks it at the channel, so the real stack genuinely does ask twice, once per layer.
Adding a third check in the bridge would have invented a *third sentence* for one refusal, and this repository's standing
rule is one spelling shared by every caller. A duplicated gate with its own wording does not make the gate stronger; it
makes it two places to keep in step.

What replaced it is an assertion of the relationship, in the matrix test that is generated from the policy table: for
every role in every edition, if the preview would let the caller through, `authorize('ipc:reports:debtor-payment', …)`
allows it too. One direction only — the host may permit a role the demo's page gate stops, which is the safe direction.
The host side is read from the enforcement function rather than from a capability name written in the test, so the test
follows the table the host actually consults, and narrowing that row to `REVIEW` fails it with a message naming the role
and the edition that drifted.

The test also guards its own vacuity. A sweep over an empty intersection passes while proving nothing, so it counts the
roles that can reach the control and asserts the count is not zero, and asserts separately that ACCOUNT — the role the
brief names as the one that "records debtor payments" — is allowed by both gates in all three editions.

## The file's name is built from the same value as its contents

An export asks the Server for a section and downloads what comes back under a name. On the Reports screen those two were
read from different places: the request used `exportSection` — the section the caller may export, which is the summary for
anybody with no section selector — and the filename used `section`, the one the screen happened to be opened on.

For an Admin the two are the same value and nothing shows. For an ACCOUNT arriving at a detail section by deep link they
differ, and the result is a correct summary in a file named for a valuation it does not contain. Nothing in the product
would have failed: the guard did its job, the Server sent the right rows, and the download succeeded. The file simply lied
about itself, and it would keep lying in somebody's archive until the day they opened it expecting stock costs.

Both now read `exportSection`. This is the same rule the phase keeps applying to money and to refusals — one spelling of a
decision, so the two places that need it cannot drift — applied to a filename, where the cost of drifting is not a wrong
figure but a wrong label on a document that outlives the screen that produced it.

A test asserts the name and the requested section agree, by reading the date off the screen's own date field rather than
writing a date into the test: that field defaults to today, and today in the sandbox is not the business date the fixtures
use, so a hard-coded expectation would pass or fail on the calendar instead of on the code.

## A ceiling is not a switch

The till's discount field was switched off by `user.permissions.maxDiscountBasisPoints > 0`. That reads a ceiling as a
boolean, and it lost two things on the way. The shop-wide ceiling from Settings was not in the expression at all, so the
number on screen was not the number the till enforces. And a ceiling of zero — the Admin saying "nothing without asking
me" — became "nothing, and no way to ask", which is the outcome Phase 18 removed from the Server when it turned the flat
refusal into an approval request.

The screen now reads the ceiling from `discount-cap`, the module the till and the daily audit both read, states it in
words above the cart, and leaves what happens above it to the Server. The sentence says what happens rather than what is
forbidden — "Manual discounts up to 5% go through; above that the Admin is asked" — because the ceiling is not a wall.

The distinction worth keeping is that this was not a general rule about disabling controls. Wholesale and credit are
switches on the Server: each is a flat refusal, so a boolean on the screen mirrors them faithfully, and both already say
why when they are off. Only the discount had been turned into a boolean when the thing it came from was a limit. Before
disabling a control because of a permission, it is worth asking whether the Server refuses the act or merely asks about
it — the two look identical in a permissions table and behave nothing alike at a till.

The sentence is tested by deriving it from `resolveDiscountCap` across every combination of the two ceilings and all three
roles, rather than from a list of expected sentences written into the test. A written-out list is a second spelling of the
rule, which is the thing this change exists to remove; a derived one fails when the module changes and passes when it does
not, which is the only useful behaviour for a test of a shared rule.

## A test can pass while proving the wrong guard

The first sweep of the till's guards caught seven of eight. The one that slipped was the idempotency key: the test changed
the sale by editing the quantity, and editing a line clears the pending submission outright — so the key changed whether or
not the fingerprint comparison existed. The test passed, the assertion was true, and it said nothing about the guard it was
written for.

Reaching the same outcome by clicking the product again, a path that does *not* clear the pending sale, makes the
fingerprint comparison load-bearing, and breaking it now fails that test alone.

The general form is worth more than the instance: an assertion can hold for a reason other than the one claimed, and the
only way to know which reason is to disable the guard and watch. That is why the bar here is not "the tests pass" but
"each guard, disabled, fails a test that names it" — and why a sweep that catches fewer guards than there are is a result
to investigate rather than a near miss to accept.

## A test that derives its expectation from the code cannot catch the code being wrong

The till's ceiling sentence is asserted by deriving the expected words from `resolveDiscountCap` across every combination
of the two ceilings and all three roles. That was the right call for what it tests: a hand-written list of sentences would
be a second spelling of the rule, and the whole point of the change was to leave one spelling. But it is worth stating
plainly what it cannot do. Both sides of each assertion come from the same call, so when the module is wrong they move
together and the test stays green.

Making the shop limit win ties, and reading an unconfigured shop limit as 0 instead of as "no ceiling", were both tried
against the whole suite — twenty files that reach the module through the till, the sale path, the order path and the audit
— and neither was caught by anything. Both change money behaviour. The first sends a cashier to Settings to fix a ceiling
their own permission row set; the second would turn "the Admin has not configured a shop limit" into "every discount in
the shop needs the Admin", on every till at once, silently.

So `discount-cap.ts` now has its own test, with every expectation written out — `5`, `9n`, `USER_PERMISSION`, `10_000` —
rather than computed. A module that owns a rule needs one test that would fail if the rule were wrong, and that test
cannot ask the module what the rule is.

The two halves are complementary and neither replaces the other. The derived matrix catches a screen that stops reading
the module, or renders it carelessly; the absolutes catch a module that is wrong. A reader of either test should know
which failure it is able to report, because the reassuring one is the one that is green.

## A demo host may simplify a flow but not a number

The browser preview refused an over-ceiling discount outright, where the installed Server raises an approval request and
completes the sale once the Admin accepts. That was left alone: the preview is a memory-only host for looking at screens,
it already models approvals for returns, and rehearsing the sale-approval flow there would be work on a file nothing
else exercises.

What was not left alone is the ceiling itself. The preview computed it inline, twice, from the cashier's own permission
row, ignoring the shop-wide limit in Settings — so a limit set on the preview's own Settings screen changed nothing at the
preview's till. Both sites now read `discount-cap`.

The line between those two decisions is worth keeping. A flow is a sequence of screens and states, and a demo may shorten
one without lying about money. A number is the product's answer to "how much may this person take off", and two readers
that disagree about it are two products. Where a simplification is kept, it is written down next to the code, because the
alternative is a reader who cannot tell whether the divergence is a decision or an oversight.

## Asking twice is one question

A till that raises a request tells the cashier to press Complete again once the Admin accepts. So pressing it again is
the instructed thing to do — and pressing it *before* anybody has answered used to file a second request, then a third.
The Admin's queue and the phone's badge showed one question several times over, and approving one of them left the rest
pending against a sale that had already completed: phantoms somebody had to reject by hand.

The queue now answers a repeated question with the request already waiting. Same question means same kind, same asker,
still waiting, identical payload. The payload carries the idempotency key and the exact excess, so a cashier who raises
the discount and tries again is asking something new and gets a new row — an Admin who authorized 500 must never be
recorded as having authorized 1,000.

Three choices inside that are worth keeping.

The check runs inside the raising transaction. A double click is two near-simultaneous raises, which is precisely the
case a check-then-insert outside the transaction loses; an IMMEDIATE transaction makes the second wait for the first to
commit and then see its row.

Reuse does not emit `approval.created`. The event is what refreshes the desktop queue and rings the Admin's phone, and
announcing a row that already exists says there is new work when there is not. So `raiseInTransaction` reports whether it
inserted, and the caller announces only when it did.

The check is scoped to the person asking, and that is not tidiness. An approval only ever unlocks an attempt by the
cashier it was filed for, so folding a second cashier's identical question into the first one's row would leave the
second waiting on a decision that can never reach them. The test gives both cashiers the same display name so that what
separates them has to be who asked rather than a string that happens to differ.

A related one: a waiting row whose payload cannot be parsed is never treated as a match. Two unreadable payloads might be
the same question or might not, and guessing wrong swallows a real request — so the safe direction is to file a new one.
The same reasoning appears wherever this codebase has to decide what to do with data it cannot read: refuse or repeat,
never assume.

Not audited, deliberately. The question is already on the record from the first attempt, and writing an audit row per
repeat press would move the clutter from the Admin's queue into the audit log while telling nobody anything new.

Worth recording why this landed in the queue and not everywhere. A sale that crosses a limit **rolls back**, so there is
no row for a second attempt to be idempotent against — the request is the only trace the first attempt left, and it is
raised after the rollback precisely so that it survives it. Nothing else in the path can notice that the question was
already asked.

A return above the cashier's limit is the opposite shape: its request is written inside a transaction that commits, and
the return carries its own `idempotency_key` and `request_hash`, so a repeated submit finds the return it already made
and its approval with it. Its Submit button is disabled while the request is in flight, as the till's Complete is. Both
screens are protected against a double click; what the till could not be protected against is the *instructed* second
press — the one that happens after the first attempt has come back, with the button live again and the customer still
standing there. That is the press this rule exists for.

## A role that lost its authority keeps its sentences

Making the Supervisor audit-only removed its authority in the places that enforce it: the service that resolves a return,
the IPC policy row, the queue's resolver table. What it did not remove was every place that *describes* the rule — and
descriptions outnumber enforcements, because each screen writes its own.

The returns screen still computed `user.role === 'ADMIN' || user.role === 'SUPERVISOR'` and rendered a whole approval
section on it. It told a cashier their return was "pending Admin/Supervisor approval". The queue panel told everybody
else it was "Waiting for an Admin or Supervisor". The browser preview admitted a Supervisor outright — the second caller
that the return service's own comment warns will "inherit the old behaviour silently", doing precisely that.

The cost is not symmetrical, and it is worth being exact about it. The Supervisor's buttons were unreachable: the Returns
page is ADMIN and ACCOUNT in every edition, so no Supervisor could open the screen. The *sentences* were reached every
day by an Account, who raises above-limit returns and reads who is going to decide them — and were sent to look for a
person who could not decide anything. A dead control is a maintenance hazard; a live sentence naming the wrong person is
a queue of returns nobody goes and approves.

The fix is not a corrected string. The screen now asks the capability set the Server enforces —
`can(resolveRole(user.role), 'approve_money')` — so the offer and the enforcement cannot disagree, and the reachability
is asserted beside it, so widening the page gate fails a test before it puts a control in front of a role that cannot use
it.

Two habits follow from this one. When a role loses an authority, the grep is not for the enforcement points, which the
change already touched, but for the role's *name* in strings and in conditions — those are the ones nobody thinks to
update. And when a screen needs to know who may do something, the answer is read from the module that decides it, not
written next to the button; a screen that spells out a permission is a second copy of a rule that will be edited once.

## The landing page is a screen too

The hunt for the returns screen's stale claims was a grep for a role's *name* rather than for the enforcement points, and
the same grep landed on the shell — on `AppShell`, in a fallback component that no one thinks of as a screen.

The fallback page computed `salesAllowed = user.role === 'ADMIN' || user.role === 'SUPERVISOR' || user.role === 'CASHIER'`
and, when it was false, printed "This role cannot access sales transactions." Three things made this worse than the
returns screen's copy.

It was not stale. Nobody had taken selling away from USER and ACCOUNT; they had always been the roles that run a till.
The list simply never matched the map that decides the sidebar, and nothing would have made it match later. A sentence
that goes out of date gets noticed eventually, because someone remembers it being right. One that was never right reads
like a fact about the product.

It was not dead. There is no dashboard component: the fallback *is* the landing page, for every role, and it is also what
a dozen delivered-later pages fall through to. So the two roles that sell were told they could not, on the first screen
they see, while SUPERVISOR — the one role with no `pos` page in any edition — was told nothing. CASHIER, the deprecated
stored value, was listed while the two roles it became were not.

And it was one of two descriptions of a single fact. The sidebar comes from the host's page map; the note came from a list
written beside it. The fix derives the note from `can(resolveRole(user.role), 'build_order')`, and then asserts the
relationship instead of trusting it: for every role in every edition, that capability is true exactly when `pos` is in the
pages the host will offer. If an edition ever drops the till but keeps the capability, or the reverse, a person reads a
sentence contradicting their own sidebar — so that disagreement now fails a test by role and edition first.

Two habits carry over. The grep for a role change is for the role's name in conditions as well as in strings, and it does
not stop at the screens that look like the feature — the shell, the fallback and the empty state are where these lists
live, because they were written once and never revisited. And an unreachable branch is not harmless: the fallback carried
a `page === 'pos'` summary that could not render, because the till is answered earlier in the chain for every role, and
whose own sentence — "delivered in their later product phase" — would have been false if it ever had. Untestable code can
only be wrong, so it was removed with a comment saying what to write instead if the till's entry ever grows a role gate.

## A rule written down four times and enforced nowhere

The deprecated `CASHIER` value has four statements of the same rule in the product. `packages/core/src/roles.ts` calls
the alias "Read-only: never written by new code". Migration 016's comment on the column's CHECK says "new rows never
write it". `SCHEMA.md` says it "resolves to `USER` and is never written by new code". And `ASSIGNABLE_ROLES` exists, per
its own doc comment, to keep the alias out of the creation form.

Three places wrote it anyway. The demonstration-data seeder created two `CASHIER` users, through the repository, which
does no role validation at all. The browser preview's `createUser` validated the password and the username and not the
role. And the one validator that could have stopped either of them — `validateRoleForEdition` — exempted the alias, with
a comment explaining the exemption as a way for "an existing shop to re-save an untouched account", which is an *update*
concern, in a function called from `createUser` as well as `updateUser`. So the only place that could have stopped a new
deprecated row was the only place that allowed it.

The consequence was not theoretical, and it was hidden by the seeder. The Admin's phone lists the people whose wholesale
permission can be turned on or off, and it listed them with `user.role === 'CASHIER' || user.role === 'SUPERVISOR'`. A
shop set up after the client/server split stores its till staff as `USER` and `ACCOUNT`, so that list was empty and the
screen read "No cashier accounts on this shop yet. Add them on the desktop." to a person who had just done exactly that;
toggling one of them was refused with "Only a Cashier's wholesale permission can be changed from the phone." Loading
demonstration data made the screen work, because the seeder wrote the very value the filter looked for — two defects
covering for each other, and the demo is the path most likely to be exercised. The same list also offered a Supervisor,
who has not been able to open a till in any edition since that split, an edit that could never matter.

Two of the three writes are now impossible rather than merely absent. `defaultPermissions` takes a `Role`, not any value
the column can hold, so the alias cannot be asked about; the seeder's plan is typed `AssignableRole`; and creation and
update are validated as the two different questions they are — creation accepts exactly the four roles the form offers,
update still accepts a row that already holds the alias, because the migration deliberately left upgraded shops' rows
alone and correcting somebody's name must not force a change of role on them.

`defaultPermissions` also gave the alias a perk: `allowWholesale: role === 'CASHIER'` made the deprecated value the one
non-Admin role that started out able to sell wholesale, and the `USER` it resolves to could not. Two people doing the
same job began with different rights depending on whether their row had been upgraded. Every non-Admin default is now the
same conservative set, and a permission can only arrive by being granted.

The phone's list is derived: `MOBILE_CASHIER_ROLES` is written out so the wire type stays exact, and a test asserts it
equals `rolesWith('build_order')` minus the Admin — who holds the phone and whom the route refuses to edit. Give a new
role the till and that test fails until the phone is told about it.

The same hunt found two role gates in the preview that were written out rather than derived. The one that decides a sale
approval refused only a `CASHIER`, so an Account, a User and a Supervisor could decide anything in the queue while the
refusal they would have seen said "Only an Admin can decide this request." It is the sibling of the returns decision
fixed earlier, and it was missed then. The one that gates printing was a copy of `print_documents` that happened to
refuse the right people for every role a shop can create: reverting it faithfully survives every test, so it is recorded
here as normalisation and not as a fix, and the difference is worth keeping straight — a change that no test can see is
not a change that was broken.

The habit: a rule in a comment is not a rule. When a document says a value is never written, the check is a grep for the
value being *stored*, and the places to look are the seeders, the fixtures and the validators, because those are the
paths that never go through a screen. And where a value must stay readable, make the read path the only one that can
name it — a parameter typed to the four real roles stops the next seeder at compile time, which a comment did not.

## A cast that hides an impossible value

Round after round of this work has come back to the same shape: a rule spelled out where it is used instead of read from
the module that owns it. The deprecated `CASHIER` alias had eleven such spellings left, in six files, after the places
that *wrote* the value were closed. All eleven were correct for every role a shop can hold. Five of them ended in a cast.

A cast is an assertion to the compiler that nothing at runtime ever checks. Where the value is then handed to `can()`,
which looks a role up in a table of capability sets and calls `.has()` on what it finds, the runtime answer for a value
the table has never heard of is `undefined.has()`. So `can(role as Role, capability)` does not fail safely; it fails with
a `TypeError` wearing the clothes of a permission check.

Two of the eleven gave a wrong answer rather than a crash. `canAccessPageForRole` threw out of a function whose entire
contract is to answer true or false — and out of `pagesForRole` with it, which is only a loop over it, so the shell's
sidebar, the host's navigation and the phone's page checks would all have thrown together. And `maySignInOnThisApp`
spelled the mapping inline and then fell through to `return true` for anything that was not the Admin, which admitted an
unrecognised role to a client PC. That is precisely the shape `roles.ts` warns against — a default that happens to be
permissive — and this one was on the door.

Neither is reachable today, and it is worth saying so plainly rather than letting the fix sound larger than it is: the
column's CHECK admits five values and all five are handled. But that CHECK has been widened once already, by migration
016, to add two roles. The day it is widened again, these are the functions that decide what the new role may open and
whether it may sign in, and one of them would have crashed while the other waved it through.

There is now one spelling. Each service that asks a capability has a single `may()` that owns both halves of the
question — the alias rule and the answer for a value that is not a role — and `null` holds nothing. The page gate
returns false. The door returns false.

Two places have to produce a role *value* rather than a yes or no: `TeamService.toSeat`, and the seat list in the browser
preview. Both used to cast, and both now refuse out loud. That is a deliberate asymmetry with the seat *counts*, which
skip a row they cannot place: a count may leave an unrecognised person out and the screen still works, but a seat may not
invent a role for them, because the Admin sizes seats against what that screen says.

Twenty-two guards were disabled one at a time and nineteen were caught, including the page gate's null check, the door's,
and each service's alias resolution. Three survive, for one reason that is worth stating rather than hiding: the null
branch is unreachable behind the CHECK, so no test can reach it. In the preview it is unreachable twice over, because its
own `createUser` refuses a role outside `ASSIGNABLE_ROLES`. A change no test can see is not a change that was broken —
this round alters no behaviour a real shop can reach. What it removes is eleven copies of one rule and five casts, so the
next role this product adds is decided in one place instead of being discovered, one screen at a time, by whatever
happens to be written next to the button.

## One name per role

The previous entry closed the last place that *read* the deprecated `CASHIER` alias by hand. This one closes the last
place that *named* a role by hand, and it turned out to be seven of them, in seven files, across the desktop, the
services and the phone.

They did not agree. The shell's sidebar and top bar ran `if ADMIN ... if SUPERVISOR ... return 'Cashier'`, so a signed-in
Account was called a cashier on the desktop while the Admin sized that same person as an "Account" two screens away, and
the phone — after an earlier fix — called them an "Account" too. The demo panel asked `role === 'SUPERVISOR'` and named
everything else a cashier, so a sample login the Admin had since promoted to Admin was listed as a cashier. The phone
named a User a "Cashier" where the seats screen named the same person "User". Three screens, one person, two names, and
no test on any of them that could tell.

Two of the seven were worse than a stale word. The seats screen built its confirmation from a role-to-word function whose
last branch returned 'Admin' for a role it had not been given, and the seats service had the same shape returning
'Supervisor'. Both were unreachable through the roles their callers pass, which is the usual fate of a fall-through: it
is never wrong until the day somebody adds a fourth sized role and every message about it starts naming a role that was
not involved.

And the setup wizard's table carried a comment claiming the names came from `SIZED_ROLES`, "so renaming a role or adding
a fourth is one edit". `SIZED_ROLES` is real — it lives in the seats service — and the wizard had never imported it. The
three labels were written out by hand, immediately under a sentence saying they were not. A comment that describes a
single source which does not exist costs more than no comment, because it is the thing that stops the next person
looking.

There is one table now, `ROLE_LABELS`, beside `ROLES` and `resolveRole` in the package that owns the vocabulary, and one
function `roleLabel()` that resolves first — so a legacy `CASHIER` row is named as the `USER` it became — and then looks
the name up. The shell, the seats screen's rows and confirmation, the seats service's refusals, the setup wizard's
steppers and their `aria-label`s, the demo panel and the phone all ask it. `setup-service` asks it too, which is what
keeps the wizard's promise to the customer and the refusal the server sends them in the same words.

"Cashier" survives in the product, deliberately, as ordinary English: the receipt, the daily audit and the reports all
have a **Cashier** column meaning whoever rang that sale up. That is a sentence about a person who did a thing, not a
role label, and telling those two uses apart is the whole reason the word was in seven places and wrong in three. The
release checklist's four instructions to "sign in with a Cashier account" now say User, because a tester following them
would otherwise look for a role the product no longer names anywhere.

`roleLabel` refuses for a value it cannot name rather than returning one. Same reasoning as `TeamService.toSeat`, and the
same as the door: there is no honest name for a value nobody recognises, and every fallback this code had tried named a
role the person does not hold — which on a screen is worse than a crash, because the Admin reads it and then acts on it.

Two more casts went with it. The seats screen called `label(seat.role as SizedRole)` twice, and the cast is what let a
seat holding any value at all reach a function whose last branch invented a name.

`packages/core/src/roles.test.ts` is new — eleven tests over the vocabulary the entire product now reads roles through,
in the one package that had no test of its own despite `vitest.config.ts` including its test files and saying why.
`SetupScreen.test.tsx` is new too: the wizard had none, and it is the first screen a customer sees and the one where they
choose what to buy. The shell gains three tests, the seats screen two and one strengthened to assert the confirmation's
words rather than only that a status element appeared, the demo panel one, and its fixture stops carrying
`role: 'CASHIER'` — a row the seeder stopped writing in the previous round, so the panel was being tested against a
state the product no longer produces. Fourteen mutations were applied one at a time, each naming a different site, and
all fourteen were caught.

## A setting nobody read

The brief writes three sentences about cost, and they are not three versions of one sentence. An ACCOUNT "can view stock
quantities **(no cost)**". A USER "CANNOT print anything, take payment, process returns, **see cost**, edit stock or
prices, or see reports". A SUPERVISOR "views ALL stock available (quantities, batches, expiry, reorder level, reserved
quantity; **cost only if the Admin enables it**)".

So cost is two rules and not one: a capability, and an exception for a single role that the Admin controls. Migration 017
shipped the column for that exception, the seats service read and wrote it, and the Users and Seats screen offered it as a
labelled toggle promising that it "adds buying cost and margin". Nothing else in the product read it. Thirteen places
decided the whole question as `actor.role === 'ADMIN'` — six in the inventory service, six in the report service, and one
in the stock screen — so the toggle saved, the screen said "Saved.", the box was still ticked after a restart, and a
Supervisor saw precisely what they had seen before.

The screen is the half worth dwelling on, because fixing the services alone would have changed nothing a person could
see. `InventoryWorkspace` hid the column behind its own `isAdmin`, in a different process from the service that decides
whether to send a cost, with nothing tying the two together: a service that started honouring the setting would have been
sending figures to a screen that threw them away. So the screen now renders what it was given — the column exists exactly
when a cost arrived. A column of em-dashes under a heading reading "Cost" would be worse than no column, because it says
the figure exists and is being withheld from you, which is a different statement from "this product has no cost recorded"
and one the screen has no way to tell apart.

`maySeeCost(role, supervisorSeesCost)` lives in the package that owns the capabilities, and it is deliberately *not* a
grant of `see_cost` to SUPERVISOR. Adding the capability to the role's set would make cost unconditional and contradict
the sentence it exists to encode, and `policy.ts` builds every page and route list from those sets — a capability is a
fact about a role, while this is a fact about a shop. `src/services/cost-visibility.ts` owns the SQL that reads the
setting, so the column is named in one place, and reads it at the moment of the decision rather than per session: an
Admin who turns it off is obeyed by the next query, not by the next sign-in.

Two things did not move, on purpose. `adminReports` stays Admin-only. It is a single block holding the stock valuation
and the pharmacy expiry lots — both of which carry unit costs — alongside the audit log, the stocktakes, the top sellers
and user performance, so opening it to "anybody who may see a cost" would have handed a Supervisor all of that to reach
two of it. And the report service's *other* `isAdmin` decides whose sales are counted, the day's or this person's own;
that is a different question with a different owner, and what an Account should see there is a product decision rather
than a mechanical one, so it is left alone and left visible.

The browser preview was wrong twice, and the second time had nothing to do with cost. Comparing it against the host
method by method — fifteen methods, each with a page it requires — found one disagreement: `getInventoryOverview`
required the `products` page where the host requires `stock`, and the host carries a comment saying that gating this call
on products was already recognised as a mistake there, because `products` means "may edit products". In the demo an
Account, a User and a Supervisor — all three offered the Stock page by the same policy the preview reads — were refused
the only call that screen makes, so a prospective customer clicking through was told that three of the four roles cannot
see stock. The preview now asks for `stock` and withholds cost by the same rule, reading the shop's own setting from the
state its team screen writes.

The toggle's copy promised it added "buying cost and margin". Margin lives in the day report, which a Supervisor cannot
open in any edition, so the copy says what the setting does instead.

`packages/core/src/capabilities.test.ts` is new — six tests over a rule the whole product now asks, in the package's
second test file. The inventory service gains four over the setting, the report service one over what it must not widen,
`InventoryWorkspace.test.tsx` is new with four (the stock screen had no test of its own, and it is the screen this
changes), and the preview gains three, including one that every role the host lets look at stock can load it in the demo
too. Seventeen mutations were applied one at a time and fourteen were caught. Three survive because each is equivalent on
every reachable path: the purchase-order costs sit behind `assertAdmin`, the report's cost lines behind `view_reports`,
which a Supervisor does not hold, and the preview's export behind the products page. A fourth survival turned out to be
false — the mutation's anchor did not match, so nothing had been changed and the tests passed against the fixed file;
re-run with the anchor verified, it is caught by three tests. A surviving mutation is a claim about the tests, and it is
worth checking that the mutation happened.

## A table that said "Admin only" by leaving a cell empty

`src/shared/auth/policy.ts` decides who may open which screen, and it is the one rule the shell's sidebar, the host's
`getNavigation`, the phone's page checks and a dozen tests are all built on. It had two ways of saying "the Admin's
only", and only one of them was a question.

Most pages named a capability — `products` names `edit_products`, `reports` names `view_reports` — and the gate asked
`can(role, capability)`. Six pages named nothing: the cell held `null`, and the gate had a second branch to answer it,
`if (capability === null) return role === 'ADMIN'`. That branch was the only place in the function that decided a
permission without consulting the table, and it was wrong in the quietest way available: it was correct, and it would
have stayed correct after any change to `ADMIN_ONLY_CAPABILITIES` that it never read. The capabilities it should have
been asking were already in the table — `manage_users`, `manage_settings`, `manage_clients` name exactly those pages,
and `ADMIN_ONLY_CAPABILITIES` already says who holds them. So `null` was a third spelling of a rule something else
owned. Each page now names its capability, the branch is gone, and the table is a `Record<AppPage, Capability>` with no
cast on the literal.

That last part found something else. The literal ended in `as Partial<Record<AppPage, Capability | null>>`, and a cast
on an object literal switches off the excess-property check, so the table had been free to carry rows for pages that do
not exist. It carried six: `expenses`, `purchases`, `suppliers`, `license`, `backup` and `license_activation`. Nothing
in the product can pass any of them — `AppPage` does not include them, the shell renders a chain of `activePage === ...`
that has no case for them, and the host's `PAGE_LABELS` is typed `NavigationItem[]` whose `id` is one of the eighteen
real pages. Backup is a panel inside Settings; the licence screen is a start-up screen that runs before anybody signs
in; `purchases` survives only as a *report section* id in `ReportsWorkspace.tsx`, which is a different list sharing a
word. They were invisible to the compiler and not invisible to `pagesForRole`, which returns the table's own keys cast
to `AppPage[]` — so the function every menu test compares against had been handing back six screens that cannot be
opened. Removing them is why the type can now be `Record` rather than `Partial`: the compiler requires a capability for
every page, and refuses a row for a page that is not one.

Removing them orphaned `edit_stock`. Its only two readers had been the phantom `expenses` and `purchases` rows, so a
capability the brief names — receive, adjust, stocktake, purchase orders — was granted to the Admin and asked by
nothing, while the three methods that perform those acts each carried a hand-written `actor.role !== 'ADMIN'` beside a
page gate keyed to `view_stock`, which a USER and a SUPERVISOR may both open. The page answers "may this person look at
quantities" and the act answers "may this person change them"; only the second was written by hand. All three now ask
`edit_stock`, through a new `roleMay(role, capability)` in `packages/core` that pairs `resolveRole` with `can` once. The
pair had been written out by hand in four places in the browser preview, one of them as
`can(resolveRole(user.role) ?? 'USER', 'export_audit')` — answering for an invented USER rather than refusing the value
it was given. USER happens to hold no `export_audit`, so the accident landed on the right refusal, and `roles.ts` says
why that is not good enough: an unrecognised role must never fall through to a default that happens to be permissive.

The preview was missing five gates outright. Every cashier-shift, cash-drawer and report-export channel in the host
begins with `requireReportsAccess`, which asks the policy table for the `reports` page; the preview asked only whether
anybody was signed in, so a USER — who holds no `view_reports` and may not open the page — could open a shift, record a
drawer event and export a day's summary in the demo. Four more methods (`getShopSettings` and the three approval reads)
had no session check at all, where the host's begin with `requireSignedIn`: an approval queue is a list of the money
somebody has asked to spend, and it answered with no user signed in whatsoever. The refusals now use the host's own
sentences, because two hosts that refuse the same act in different words teach a person that one of them is broken.

`src/main/permission-matrix.test.ts` now checks the capability table against the code that ships. Every capability must
be named by some source file that is not a test and is not the file declaring it, or be listed with the rule that guards
the act instead. This has been worth asking before: `see_cost` was granted and read by nothing until the round that
built `maySeeCost`, and a page gate was once left pointing at a capability its screen did not use. Four capabilities are
listed, each with the place its act is enforced — `manage_seats` and `manage_backup` behind the users and settings pages
and the `ADMIN` rows on their IPC channels, `manage_licence` behind the `ipc:license:*` rows, and `sell_at_counter`
because the product asks the till as two capabilities, `build_order` to open it and `take_payment` to settle it, whose
intersection is the same two roles. A grant nobody consults cannot fail, which is why the list is checked in both
directions: wiring one up fails the test until the entry is deleted.

Twenty-five mutations were applied one at a time and twenty-four were caught. The survivor is
`if (!may(user, 'export_audit'))` in the preview's audit export, which nothing can reach: the two roles that may open the
audit page both hold `export_audit`, so the check exists only for a role nobody recognises, and the preview cannot
create one. One mutation was caught only on the second attempt, and it is the interesting one — re-pointing `reports`
from `view_reports` to `take_payment` left every test green, because those two capabilities are held by exactly the same
pair of roles. Every assertion in the file was derived from the table, and a derived assertion cannot notice a page
pointed at the wrong capability when the wrong one happens to match. The mapping is now written out in full as well, and
the mutation is caught.

`src/renderer/src/preview-bridge-gates.test.ts` is new with seven tests, and `src/main/stock-gates-host.test.ts` is new
with two: the host's stock gates had no test at any level, which is why three hand-written role checks could sit beside a
page gate a USER passes and nothing noticed. Each of those files asserts the positive case as well as the refusal — an
Account reaching the shift that does not exist, an Admin stopped by the product rather than the role — because a gate
that refuses everybody looks correct from the refused side.

## The demo asked half the question, and one rule was written down five times

The licensed host's gate is not the check inside the controller method. `src/main/ipc.ts` wraps every
handler in `authorize(ipcKey(channel), resolveRole(role), signedIn)` before the method runs, so the
answer is that row *and* whatever the method checks *and*, behind both, whatever the service checks.
Two rounds of comparing the browser preview against the host read the controller and the preview,
which is the middle of three layers, and found one disagreement each time. Reading the row as well
found eight at once.

The worst was the till. `ipc:pos:complete-sale` is gated on `take_payment` and its row carries the
note "Finalising takes money, which a USER may not do. This is the phase's sharpest rule." The demo
gated the same call on the `pos` *page*, which is `build_order`, and a USER holds that — so in the
preview a picker could ring up a sale and take the money, the one thing the phase exists to prevent.
An ACCOUNT could read the stocktake variance report, whose row says it "exposes cost and shrinkage",
two rounds after cost visibility became a rule with an owner. An ACCOUNT and a USER could read the
approval queue, which is a list of the money somebody has asked to spend. And a licence check-in
answered with nobody signed in at all, because the host's `checkInLicense` takes no `senderId` — its
only gate is the row, and the demo had no row to copy.

The fix is not eight more hand-written checks. `requireChannel(channel)` asks the table the host
asks, with the call the host makes, so a row added on the host now applies to the demo without
anybody remembering to mirror it. The refusal is the host's flat sentence for every channel, for the
reason `ipc.ts` gives: a caller must not be able to learn which role it would take to reach a
particular channel.

`src/renderer/src/preview-channel-agreement.test.ts` is the comparison as a test, and it parses
neither file. It asks `authorize(ipcKey(channel), resolveRole(role), true)` — the host's own question
— then signs into the demo as that role, calls the method, and compares. Both directions: a demo that
offers an act the shop would be refused is the dangerous one, and a demo that refuses an act the shop
allows is the safe direction but still a lie about the product, so both fail. Twelve channels and
four roles, eight of them the defects and four of them gates earlier rounds put right, so that a
regression is caught and not only a first fix.

What that test cannot see is worth stating, because it is the reason it covers channels and not the
product: the host's third layer. `ipc:users:list` permits an Admin and a Supervisor, and its note
says "An audit-only supervisor may see who exists" — but `UserService.listUsers` calls
`requireActiveAdmin`, so the effective answer is Admin-only and the demo's `requireAdmin()` is right.
Where the host's own layers disagree, the test follows the channel, and the row's promise to a
Supervisor is a discrepancy in the host rather than in the demo. It is left alone and left visible:
deciding whether a Supervisor should see who exists is a product decision, and the safest reading of
two disagreeing layers is the stricter one.

One test was measuring a path no shop can reach. `preview-bridge-discount.test.ts` set up "Bola
Cashier" with `role: 'USER'` and then completed a sale as her, which only worked because the preview
was missing the gate above — so the discount ceiling was being proved against a sale the product
refuses before it ever looks at a discount. Bola is an ACCOUNT now. The arithmetic did not move: the
ceiling comes from the `maxDiscountBasisPoints` row the fixture sets explicitly, and an ACCOUNT is
not the Admin whose row is overridden. A fixture that names a person "Cashier" and gives them the
role that may not take money is the kind of thing that survives review because the tests are green.

The wholesale question was written down five times: `UserService.canMakeWholesaleSale`, which is what
a real till obeys; `canWholesale` in `PosWorkspace.tsx`, which is what greys the button out; and three
places in the preview — the question it answers and the two sales calls that enforce it. All five said
`user.role === 'ADMIN' || user.permissions.allowWholesale`. They agreed, which is the only reason it
lasted, and the shape of the disagreement it was heading for is worth naming: the copies that
*enforce* the rule run in a different process from the copy that *answers* it, so changing one would
have looked like a bug in the other. `maySellWholesale` in `src/shared/auth/policy.ts` is the rule now,
beside `defaultPermissions`, which is where the rest of the role policy lives.

It is not a capability and does not become one. The table has no "may sell wholesale" because the
brief makes it a per-person switch the Admin sets, and the Admin's own row cannot limit the Admin —
the row is the Admin's decision about somebody else, which is the same reason `actorDiscountBasisPoints`
gives the Admin the whole price. What the helper does add is a refusal for a role nobody recognises.
All five spellings answered that case from the row: `'OWNER' === 'ADMIN'` is false, so
`|| allowWholesale` decided it, and a row saying yes meant yes. Nothing can store such a role today,
and `roles.ts` says why that is not the end of the question.

Two gaps closed while pinning it. The till's two wholesale tests both mounted an ACCOUNT — the role
the switch is for — and between them they left the distinguishing case unpinned: a screen that read
the row and ignored the role would have passed both, and would have locked the one person who can
grant the permission out of using it. And `preview-bridge-discount.test.ts` already created an ADMIN
with `allowWholesale: false` for an unrelated assertion, so the preview's answer is now pinned there
for the cost of one line.

The sweep then found what those two assertions still did not cover, and it is the more useful result.
Re-inlining the rule at the preview's two enforcement sites survived, and so did re-inlining it in
`UserService.canMakeWholesaleSale`. The only Admin-with-switch-off assertions in the repository were
on the till's *button* and on the preview's *answer*, so nothing anywhere sold wholesale as an Admin
whose own row says no — and a copy that dropped the Admin's override at an enforcement point would
have left the button unlocked and refused the sale behind it, the worst of both, because the screen
would have been telling the truth about a permission the product then declined to honour. Pinning a
rule's answer does not pin its enforcement, and a rule with three enforcement points needs a test per
point rather than one per rule. Three assertions closed it: the button, the preview's quote *and*
completion of a real wholesale sale, and the service's own delegation — which takes a `PublicUser`
and so needed no database and no team service to pin. The sweep ended fifteen caught of fifteen, and
both survivors were caught only on the second attempt, which is how the two gaps were found at all.

## Four names, written down fifteen times

The vocabulary is four words: Admin, Supervisor, Account, User, plus a fifth the product has stopped
assigning. Every question about them is answered by a table — `capabilities.ts` says what each role
may do, `policy.ts` says who may use each of the 136 channels and 32 routes. So a list of role names
written anywhere else is a second answer to a question the table already answers, and a scan for the
three shapes such a list takes — an array literal, a union type, a chain of `role ===` comparisons —
found fifteen of them in the product's own source.

Nine belong where they are. The other six were copies, and one of them was wrong.

`preview-audit.ts` built the day audit's account dropdown — the list of people whose till the Admin
can select — by filtering its users to Admin, Account and Supervisor. The installed product derives
the same list from activity instead: `DailyAuditService.readAccountOptions` unions the day's
completed sales, the day's cashier shifts and the day's debtor payments and returns whoever those
rows name, consulting no role at all, because none needs to be. Each of those three rows is written
by one capability, and the table says who holds each: `take_payment`, `do_cash_count` and
`record_debtor_payment` are all held by Admin and Account and by nobody else. A Supervisor reads the
day and cannot appear in it. So the demo offered an account the product could never list — a
Supervisor with zero transactions and zero sales, selectable as though they had run a till.

That is the dangerous direction for a demo to be wrong in, for the reason the last round's eight
divergences were: it shows a shop something the product would refuse to show them, and the shop
learns the wrong thing from a screen that looks like the real one. The preview filters by role
because it has no per-day activity to derive from, and that is a legitimate reason to filter — but
not a reason to name the roles. It asks the table for the three capabilities the host's union depends
on now, so a role that ever gained one of them would belong in the dropdown without anybody
remembering to add it here too.

Two of the nine that were dead got deleted rather than kept. `isTillRole` had no callers anywhere in
the repository, and its comment said it was "true for the roles that may operate a till: take an
order **and a payment**" — which the table contradicts, since a User may build an order and may not
take the money. That is the sharpest rule in the phase, the one the last round found the demo had
missed, stated backwards in the module that owns the vocabulary, where the next person to look for a
predicate would find it and believe it. `isAdminRole` and `actionKey` were dead too, and the third
had no `action:` rows to build a key for. Deleting all three is proven by `tsc`, not by inspection.

That sentence did not live only there. `policy.ts` opens the comment on `TILL` with the same claim —
"the roles that may operate a till: take an order and a payment" — and then spends its second
paragraph retracting it, because `TILL` is `rolesWith('build_order')` and a User holds that and not
`take_payment`. A reader who stopped at the first line got the wrong rule from the module that owns
the right one, so the first line now says what `TILL` is. And `DailyAuditService.readCashierCap`
carried a comment explaining that going through `discount-cap` rather than restating the rule is what
makes "above the cap" mean the same thing on the audit screen as in the refusal the cashier saw,
above a body that restated the rule and an import list that did not include it. It goes through
`actorDiscountBasisPoints` now. Neither change alters any behaviour; both remove a place where the
documentation was the only thing that was wrong.

The seat list was written twice, and the two copies had the same name. `team-service.ts` exported
`SIZED_ROLES` and refused to size a role outside it; `UsersAndSeats.tsx` declared its own local
`SizedRole` type and its own `SIZED` list, shadowing the service's name with a hand-written copy of
it. Nothing said the two had to agree, and the reason the screen had a copy is a real constraint
rather than an oversight: the renderer cannot import a service that pulls in `node:crypto`,
`bcryptjs` and `better-sqlite3`. The list moved to `roles.ts`, which the screen already imported for
`roleLabel`, and both copies are gone. `MOBILE_CASHIER_ROLES` is the same shape and was already done
right — written out so the phone's wire type stays exact, with a test asserting it against
`rolesWith('build_order')` so the two cannot drift. That test is the model, and the seat list had no
equivalent.

The remaining four copies were types: the preview's seat-count record and its inline list of the four
roles, two service functions whose return types spelled out the four names instead of saying `Role`,
the licence read in the desktop entry point, and — inside the package that owns the vocabulary —
`rolesWith`'s display order, which listed the four roles in the same order `ROLES` already does.

What is deliberately *not* derived matters as much as what is. `policy.ts` keeps `EVERYONE` and
`ADMIN_SUPERVISOR` written out: that `EVERYONE` names all four today is a fact about the table, and
deriving it from `ROLES` would mean a fifth role silently received every `EVERYONE` row in the
product without anybody deciding that it should. `ASSIGNABLE_ROLES` names the same four as `ROLES`
but means something different — the roles the creation form may offer — and the two may legitimately
diverge, so the pin is that the form offers nothing the vocabulary has not heard of and never offers
the deprecated alias, not that the lists are equal forever. And `UserRole` and `StoredRole` are the
same five values in two modules; that is pinned at compile time in both directions, with no list
written out to pin it with.

`packages/core/test/role-vocabulary.test.ts` states those relationships and then counts the places a
list is written out at all, so that a tenth is a defect until somebody writes down what it owns. The
census covers source and not tests: a test that writes out `['ADMIN', 'ACCOUNT']` is doing the right
thing, because a derived assertion cannot catch a mapping that is wrong but equivalent, and the
expectations are literals on purpose. What must not be written out is a list the product then obeys.
It was checked by putting a copy back and watching it fail with the file, the line and the offending
text — a census that finds nothing passes for the wrong reason.

The lesson is uncomfortable. A duplicated *rule* at least reads like a decision, so a reviewer asks
whether the two copies agree. A duplicated *list* reads like data, and data does not invite the
question; the seat list survived with the same name in two files, one of them enforcing it, because
nothing about it looked like a claim. Counting the places is the only check that catches the next
one, which is why this round ends with a count rather than with six corrections.

## The order gate should have one type, not two

There are twenty-six capabilities in the product's vocabulary. A scan for short lists of their names found one
legitimate grouping in the preview — the three activities that can put somebody in a day's audit — and the same
three-name union written twice, in `OrderService.requireCapability` and the preview's `requireOrderRole`. They ask
the same question, and accepting a different answer in each process is exactly the drift these two gates exist to
prevent. Both signatures take `OrderCapability` now, derived from one `ORDER_CAPABILITIES` tuple in the module that
owns the names. The tuple is pinned against the three actions the order lifecycle asks about: building an unpaid
order, taking payment, and following one's own orders. That is a narrowing with meaning, not a copy of the full
`Capability` vocabulary. The other small repeat was local to the preview: both its inventory-page and
inventory-admin gates wrote `products | stock | pos` separately. A single `PreviewInventoryOrPosPage` now names
that boundary, derived from `AppPage` so removing a real page from the application cannot leave a phantom gate.
Neither edit changes what a caller may do.

The sweep note had raised `ADMIN_SUPERVISOR` as a possible survivor of the blind spot `EVERYONE` exposed. That
part was not quite right: removing Supervisor from the shared set fails the existing literal authorization test,
which directly asks the table whether a Supervisor may review pending requests, recent decisions, and see who
exists. But its pending-count channel was absent from that list, so overriding just that one row to Admin-only
would have survived. I added the count beside the other three and proved the test fails when that row is widened
back to Admin-only. The one discrepancy is deliberately still visible and undecided: the table lets a Supervisor
ask `ipc:users:list`, while the host's `UserService.listUsers` requires an active Admin. A pin of the table is not
a decision about which layer has the right rule.

The small change is the point: a canonical type where the permission vocabulary lives; one literal pin where the
meaning must not drift; and a test that names every row the Supervisor is meant to review. The next role or channel
should have to earn its place in both.
