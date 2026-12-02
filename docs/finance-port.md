# Finance: port ledger

Finance (`dashboard/apps/finance`, app id `finance`, es-ES "Finanzas") is the
port of the owner's private the source app repo (the source repository) into an installable
Polaris app. This file is the coverage ledger: every the source app feature, where it
lives in Polaris, and its status. Keep it current with each commit so another
agent can resume from it. Status: `done`, `partial (<what is missing>)`,
`pending (phase x)`, `mapped (<to what Polaris already has>)`, `dropped (<why>)`.

Inventory source: `gh api repos/the source repository/git/trees/HEAD?recursive=1`
(950 blobs; 114 API route files under `src/app/api`, 46 under `src/app/dash`,
~170 under `src/lib`, ~200 components; 1583-line `prisma/schema.prisma` with
41 models).

## Decisions

- **Own tables, own schema.** Finance keeps its data in `app_finance`, created
  by the host from `apps/finance/migrations/NNNN_*.sql` (`polaris.assets.migrations`,
  `docs/addons-delivery.md` "App-owned data"), not in the core Prisma schema:
  installing or updating it needs no dashboard release (`coreTables: false`).
  Rows carry a `shelf_key` (`user:<id>` or `org:<id>`); every query filters on it.
- **Money** is `bigint` cents plus an ISO 4217 `currency` on every row; amounts
  in different currencies are never summed together.
- **Workspaces** map onto Polaris's workspace scope (personal or an
  organization), read through a new generic host service
  `host.workspaceScope.{currentShelf, orgAccess}` (host API 1.7). the source app's own
  workspaces, members, invitations and admin invitations are dropped: Polaris
  organizations, members and invitations already do that.
- **Modes.** A personal shelf is `personal` by default and may switch to
  `business` (a sole trader); an organization's shelf is always `business`,
  with cost centres (venues, departments, projects).
- **Access** is decided twice on the server: the Polaris permissions
  `finance.view` / `finance.manage` / `finance.purchases` (manifest
  `permissionDefs`, Users > Capabilities and roles) and, on an organization's
  shelf, the role there (`org.read` reads; the manifest's `orgPermissionDefs`
  `finance.manage` / `finance.purchases` write). Both must allow a write.
- **Auth, sessions, passcode**: the source app's better-auth, sessions and the
  "redacted passcode" gate are dropped; Polaris accounts, sessions, 2FA and
  step-up cover them.
- **AI**: the source app's chat, gateway and tools go to Polar (Polaris's assistant)
  through the manifest's MCP tools; no DYMO key, Polar's own model resolution.
- **MCP tools** read the caller's personal books: an MCP call carries no
  workspace choice. An organization's books are read from the screens.
- **Bank connections** (Enable Banking, SimpleFIN, PayPal) need provider
  credentials; they must ship switched off with a screen that names what is
  missing and offers the fix inside Polaris (phase b2, pending).
- **Invoices and receipts** read documents through the core document reader
  being built on `feat/document-reader`; Finance keeps a thin adapter and never
  its own OCR (phase c).

## Ledger

| the source app feature (source) | Polaris location | Status |
| --- | --- | --- |
| App scaffold, manifest, permissions, rail sections, catalog | `apps/finance/package.json`, `src/lib/finance-extension.ts`, web `app/(app)/finance` | done (a) |
| Workspaces PERSONAL/BUSINESS (`Workspace`, `lib/actions/workspace.ts`, `groups.ts`) | workspace scope + `settings` table, `src/lib/setup.ts`, Settings screen | done (a) |
| Workspace members, invitations, admin invitations, profile access (`Invitation`, `AdminInvitation`, `ProfileAccess`, `app/invite`, `api/invite`, `lib/actions/invitations.ts`, `admin.ts`) | Polaris organizations and roles | mapped |
| Auth, sessions, users (`api/auth/*`, `lib/auth.ts`, `session.ts`) | Polaris accounts | mapped |
| Security passcode, redacted gate (`lib/security/*`, `api/security/*`, `components/security`) | Polaris step-up and 2FA | mapped |
| Preferences, profile, language, currency display (`lib/actions/preferences.ts`, `profile.ts`, `lib/i18n`) | Polaris display preferences + Finance settings currency | done (a) |
| Cost centres (business) | `cost_center` table, Settings screen | done (a) |
| Bank accounts CRUD, balances, adjust (`BankAccount`, `api/bank-accounts/*`, `lib/actions/bank.ts`, `lib/balance/adjust.ts`, `account-type.ts`) | `account` table, `src/lib/accounts.ts`, Accounts screen | partial (balance adjust movement, running balance view pending) |
| Running balance, balance snapshots, cash pool, reserve (`lib/balance/running-balance.ts`, `cash.ts`, `reserve.ts`, `BalanceSnapshot`) | - | pending (e) |
| Bank connections + sync + cron (`LinkedAccount`, `lib/banking/*`, `api/banking/*`, `api/cron/banking-sync`, `docs/banking.md`) | - | pending (b2: switched off without credentials, screen with the fix) |
| Categories (`Category`, `lib/categories/*`) | `category` table, `src/lib/categories.ts`, Categories screen | partial (built-in catalog, auto-categorization tables of `categorization.ts`/`categories/auto.ts` pending) |
| Category rules (`CategoryRule`, `lib/category-rules.ts`) | `category_rule`, `src/model/rules.ts`, Categories screen | done (b) |
| Transactions list/create/delete (`Transaction`, `api/transactions/*`, `lib/actions/transactions.ts`) | `movement` table, `src/lib/movements.ts`, Movements screen | partial (edit dialog, bulk categorize/flag, reorder, detail page, refunds, split, notes pending) |
| Transaction import: CaixaBank, Revolut (`lib/import/caixabank.ts`, `revolut.ts`, `dedupe.ts`, `api/transactions/import`) | `src/model/statements.ts`, `src/lib/import.ts`, Import dialog | done (b) |
| Import: OFX, QIF, CAMT, generic XML, statement reconciliation (`lib/import/ofx.ts`, `qif.ts`, `camt.ts`, `xml.ts`, `statement.ts`, reconcile*) | - | pending (b) |
| Transfers detect/create/direction (`lib/transfers/*`) | `movement.transfer_direction`/`transfer_group` columns | partial (columns only; pairing detection pending) |
| Refunds (`lib/transactions/refund*.ts`) | - | pending (b) |
| Transaction simplify / merchant tables (`lib/transactions/simplify.ts`, `hooks/use-transaction-icon.tsx`) | - | pending (b) |
| Contacts CRUD, aliases, merge (`Contact`, `lib/contacts/merge.ts`, `api/contacts/*`) | `contact` table, `src/lib/contacts.ts`, Contacts screen | done (b) |
| Contact extraction and matching (`lib/contacts/extract.ts`, `detect.ts`) | `src/model/contact-extract.ts`, linked on import | partial (auto-creating contacts from detected names pending) |
| Contact payment methods (`ContactPaymentMethod`, `lib/contacts/payment-methods.ts`, `payment-method-links.ts`) | `contact_payment_method` table | partial (table only; screens and linking pending) |
| Matching primitives, GENERIC_TOKENS (`lib/matching/score.ts`, `subscriptions/matching.ts`) | `src/model/matching.ts` | done (b) |
| Concept identity (`lib/recurring/concept.ts`) | `src/model/concept.ts` | done (b) |
| Invoices, folders, batches, settle, steps, upload, matching, parse, storage (`Invoice*`, `lib/invoices/*`, `api/invoices*`, `api/invoice-*`) | - | pending (c) |
| Receipts scan (`lib/receipts/*`, `api/receipts/scan`, `docs/receipts.md`) | core document reader (`feat/document-reader`) | pending (c) |
| Subscriptions, arrangements, periods, effective cost, reconcile, savings (`Subscription*`, `lib/subscriptions/*`, `api/subscriptions/*`) | - | pending (d) |
| Recurring patterns, occurrences, fulfil, business days (`RecurringPattern`, `RecurringOccurrenceException`, `lib/recurring/*`, `lib/actions/recurring-patterns.ts`) | - | pending (d) |
| Pending payments + steps + settlement (`PendingPayment*`, `lib/pending-payments/*`) | - | pending (d) |
| Payment groups, projection (`PaymentGroup`, `lib/payment-groups/*`) | - | pending (d) |
| Budgets, group budgets (`Budget`, `lib/budgets`, `lib/groups/budget*.ts`) | - | pending (e) |
| Debts, installments, loans, eligibility, amortization, limits (`Debt`, `Installment`, `lib/debt/*`, `lib/loans/*`, `docs/loans.md`, `installment-providers.ts`) | - | pending (e) |
| Savings goals and contributions (`SavingsGoal`, `SavingsContribution`, `lib/actions/savings.ts`) | - | pending (e) |
| Risk capital (`RiskVenture`, `RiskEntry`, `lib/risk-capital`) | - | pending (e) |
| Wishlist, offers, price points, purchases (`Wishlist*`, `lib/wishlist/*`, `lib/actions/wishlist-detection.ts`) | - | pending (e) |
| Calendar, forecast, scheduled flows (`api/calendar/*`, `lib/forecast.ts`, `lib/balance/scheduled-flows.ts`) | - | pending (e) |
| Analytics, insights, financial health, net worth, safe to spend (`api/analytics`, `api/insights`, `lib/financial-health/*`, `lib/reports/net-worth.ts`, `lib/balance/safe-to-spend.ts`, `estimate.ts`) | Overview screen (balances, month in/out, top categories) | partial (health score, net worth, insights, safe-to-spend pending) |
| Simulation, calculators (`lib/simulation`, `lib/calculators/*`) | - | pending (e) |
| Export (`lib/export/transactions.ts`, `lib/actions/export.ts`) | - | pending (b) |
| Search (`api/search`, command palette) | MCP `finance_transactions` | partial (Polaris search provider pending) |
| Notes linked to movements (`Note`, `lib/actions/notes.ts`) | Polaris Notes | mapped (link pending) |
| Change history (`ChangeHistory`) | - | pending (e) |
| AI chat, tools, execute-action, financial-data (`api/ai/*`, `lib/ai/*`) | Polar via MCP tools `finance_accounts`, `finance_transactions` | partial (more tools: categorize, budgets, forecast pending) |
| Automations events | manifest `events`: `finance.transaction-created`, `finance.import-finished` | done (a/b) |
| Notifications (import finished, budget over, price rise) | - | pending (notification kinds with a sender) |
| Overview widget for Polaris home | - | pending (e) |
| Developer API routes for Finance | - | pending |
| Hospitality integration (sales, closings, purchase documents) via manifest contract; supplier unit-price tracking | - | pending (f) |

## Verification log

- Phase a+b: `vitest run test/finance` (pure model and contract tests), web
  typecheck with the app sources. Database behaviour (the SQL in `src/lib`)
  has not been exercised against Postgres on this machine (no Docker).
