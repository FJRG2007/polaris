# Finance: port ledger

Finance (`dashboard/apps/finance`, app id `finance`, es-ES "Finanzas") is the
port of the owner's private finance app (called "the source app" here) into an
installable Polaris app. This file is the coverage ledger: every feature of the
source app, where it lives in Polaris, and its status. Keep it current with each commit so another
agent can resume from it. Status: `done`, `partial (<what is missing>)`,
`pending (phase x)`, `mapped (<to what Polaris already has>)`, `dropped (<why>)`.

Inventory source: the source repository's tree (`gh api .../git/trees/HEAD?recursive=1`;
950 blobs; 114 API route files under `src/app/api`, 46 under `src/app/dash`,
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
  `host.workspaceScope.{currentShelf, orgAccess}` (host API 1.8). The source app's own
  workspaces, members, invitations and admin invitations are dropped: Polaris
  organizations, members and invitations already do that.
- **Modes.** A personal shelf is `personal` by default and may switch to
  `business` (a sole trader); an organization's shelf is always `business`,
  with cost centers (venues, departments, projects).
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
- **Bank connections** never read `.env`. A SimpleFIN Bridge setup token is
  pasted on the Bank connections screen, claimed once through the host's
  guarded fetch, and the access address is sealed with the master key through
  a new generic host service `host.appSecrets.{seal, open}` (host API 1.8) and
  kept in Finance's own `bank_connection` table. With no connection the screen
  says what one needs and offers Connect. Enable Banking goes through one
  application for the whole instance, set up once by an administrator in
  Management > Polaris apps > Finance > Settings (the app's `settingsAt`,
  `/finance/admin`, drawn only inside `/admin/apps/finance/settings`; the
  actions check `isAdmin` through `host.session`): application id and private
  key, checked with Enable Banking and sealed in `bank_instance_app` (`0011`) -
  never `.env`. People then only press Connect and sign in at their bank; until
  it is set up they read "Your administrator hasn't enabled bank connections",
  and an administrator gets a button to those settings instead. Enable Banking
  sends the person to their bank and back to `/api/finance/banking/callback`
  (the settings show that address to register); the session is sealed on the
  connection with the consent's end date.
- **PayPal is a connection credential, not an instance app.** PayPal's client
  credentials grant reads only the account the REST app belongs to; Log In with
  PayPal grants identity scopes only (`openid`, `profile`, `email`, `address`,
  `paypalattributes`), and Transaction Search on behalf of other accounts needs
  membership in PayPal's partner network (partner onboarding). An instance app
  would have shown the administrator's own PayPal to every shelf, so Connect
  PayPal asks for that person's REST app (client id, secret, live or sandbox),
  checked with PayPal and sealed on the `bank_connection` row with its
  `environment` (`0011`); a refused secret marks the connection "Needs
  connecting again", whose button asks for new credentials. Sources:
  developer.paypal.com/docs/log-in-with-paypal/integrate/reference/,
  developer.paypal.com/api/transaction-search/v1/ (partner network note),
  developer.paypal.com/limited-release/commerce-platform/v3/reports/transaction-search-api-for-partners.
- **PayPal partner mode (`0012`, optional).** An administrator with PayPal
  partner access enters, in Finance settings, the partner REST app's client id
  and secret, the partner's own merchant (payer) id, live or sandbox, and the
  BN code if PayPal gave one (`paypal_partner_app`, secret sealed; removing it
  keeps the row with no secret). Set up: Connect PayPal (and Connect again on
  any PayPal connection) asks for nothing but a name and goes to PayPal; not
  set up: the per-person app dialog exactly as before. What the docs support
  and what is built:
  - `POST /v2/customer/partner-referrals` with `tracking_id` (48 random hex
    chars, single use, `paypal_partner_state`, one hour), `operations:
    [{operation: API_INTEGRATION, api_integration_preference:
    {rest_api_integration: {integration_method: PAYPAL, integration_type:
    THIRD_PARTY, third_party_details: {features: [ADVANCED_TRANSACTIONS_SEARCH,
    PAYPAL_BALANCE]}}}}]`, `products: [EXPRESS_CHECKOUT]` (as in PayPal's
    sample) and `partner_config_override.return_url` (schema limit 127 chars,
    refused with a sentence when longer); `PayPal-Partner-Attribution-Id` sent
    only when a BN code is set. `legal_consents` is left out: optional in the
    schema, and Finance shares no customer data with PayPal. The person is sent
    to `links[rel=action_url]`, only when it is https on a paypal.com host.
  - Back at `/api/finance/banking/paypal/callback`, PayPal appends `merchantId`
    (our tracking id) and `permissionsGranted`. `merchantIdInPayPal` is never
    trusted: the merchant is asked of PayPal by tracking id (`GET
    /v1/customer/partners/{partner}/merchant-integrations?tracking_id=`), and
    kept only when `GET .../merchant-integrations/{merchant}` lists
    `https://uri.paypal.com/services/reporting/search/read` in an
    `oauth_third_party` entry whose `partner_client_id` is ours. The
    connection keeps only `merchant_id` (no secret).
  - Each sync uses the partner's token with `PayPal-Auth-Assertion`: unsigned
    JWT, `{"alg":"none"}` . `{"iss": <partner client id>, "payer_id":
    <merchant>}` . empty signature, each part Base64-encoded, as PayPal's REST
    requests page specifies.
  - Consent revoked: PayPal lists the webhook `MERCHANT.PARTNER-CONSENT.REVOKED`
    but publishes no payload for it (no documented merchant or tracking field),
    so no webhook receiver is built. A 401/403 on Transaction Search for a
    partner connection is read as consent taken back and marks it "Needs
    connecting again" (`banking.paypalConsentRevoked`), whose button starts the
    consent again. A refused partner token is the administrator's
    (`appRejected`, error), never the person's.
  - Partner Referrals is available to approved partners only (the schema's own
    description), and `PAYPAL_BALANCE` is documented only as "Read the merchant
    balance amount"; whether `/v1/reporting/balances` needs exactly that
    feature is not stated, so a refused balance read leaves the balance empty,
    as before.
  - Sources (developer.paypal.com): api/partner-referrals/v2/schema.json;
    docs/multiparty/seller-onboarding/before-payment/ (sample request, return
    URL parameters, seller status calls and scopes); api/rest/requests/
    (PayPal-Auth-Assertion, PayPal-Partner-Attribution-Id);
    api/rest/webhooks/event-names/ (merchant onboarding events).
  - Connections made with a person's own app (`merchant_id` empty) keep
    reading with it in either mode; connecting one of them again in partner
    mode turns it into a partner connection, and giving a partner connection
    an app again (partner mode off) clears its merchant.
- **Carry-over (`0011`, additive).** The first Enable Banking application any
  shelf set up (oldest `updated_at`) becomes the instance's; every PayPal
  connection without a credential takes its shelf's old app. `bank_provider_app`
  is never deleted or changed: its other rows stay unused, and the code still
  reads it as a fallback while nothing newer exists (no `bank_instance_app`
  row; a connection with no credential). Removing the instance app keeps its
  row with no secret, so the old rows are not read in its place.
- **Auto-categorization** lives in `categorization_rule` (`0010`): who,
  concept, a word in the description or only an amount, any of them narrowed
  to an amount range and money in or out; typed on the Categories screen or
  learned from a category picked by hand (a learned rule never overwrites a
  typed one). The most specific match wins (`model/rules.ts`), then a built-in
  table of well-known merchants files spending under the shelf's own category
  for that kind (only when the shelf has one by such a name; nothing is
  created). Applied on every import and sync, and to existing movements on
  "File again" or after a rule is saved - only to movements whose category did
  not come from a person (`category_source = 'auto'`). The older
  `category_rule` rows move into the new table the first time a shelf's rules
  are read (migrations here may only create and add).
- **Host API 1.8** is Finance's slot (`workspaceScope`, `appSecrets`); 1.7 is
  the document reader's (#1284). When main gets 1.7, keep its `documents`
  service and stay on 1.8.
- **Pairing after import**: transfers between the shelf's own accounts and
  full refunds are linked conservatively (`model/pairing.ts`): an unhinted or
  tied transfer match is counted "to review" and left alone; only an exact
  full refund of the same merchant on the same account within 180 days links.
- **Recurring detection** groups movements by concept identity key, type and
  currency (three or more at a steady cycle and amount); the source app's
  detector was re-derived on its own primitives (`concept.ts`, `cycle.ts`).
- **Invoices and receipts** read documents through the core document reader
  (`host.documents.readReceipt`, merged with #1284); Finance keeps a thin
  adapter and never its own OCR. What was read only prefills a form.

## Ledger

| the source app feature (source) | Polaris location | Status |
| --- | --- | --- |
| App scaffold, manifest, permissions, rail sections, catalog | `apps/finance/package.json`, `src/lib/finance-extension.ts`, web `app/(app)/finance` | done (a) |
| Workspaces PERSONAL/BUSINESS (`Workspace`, `lib/actions/workspace.ts`, `groups.ts`) | workspace scope + `settings` table, `src/lib/setup.ts`, Settings screen | done (a) |
| Workspace members, invitations, admin invitations, profile access (`Invitation`, `AdminInvitation`, `ProfileAccess`, `app/invite`, `api/invite`, `lib/actions/invitations.ts`, `admin.ts`) | Polaris organizations and roles | mapped |
| Auth, sessions, users (`api/auth/*`, `lib/auth.ts`, `session.ts`) | Polaris accounts | mapped |
| Security passcode, redacted gate (`lib/security/*`, `api/security/*`, `components/security`) | Polaris step-up and 2FA | mapped |
| Preferences, profile, language, currency display (`lib/actions/preferences.ts`, `profile.ts`, `lib/i18n`) | Polaris display preferences + Finance settings currency | done (a) |
| Cost centers (business) | `cost_center` table, Settings screen | done (a) |
| Bank accounts CRUD, balances, adjust (`BankAccount`, `api/bank-accounts/*`, `lib/actions/bank.ts`, `lib/balance/adjust.ts`, `account-type.ts`) | `account` table, `src/lib/accounts.ts`, Accounts screen; balance adjust from a reported balance (`src/lib/balances.ts` `adjustToSnapshot`) | done |
| Running balance, balance snapshots, cash pool, reserve (`lib/balance/running-balance.ts`, `cash.ts`, `reserve.ts`, `BalanceSnapshot`) | `balance_snapshot` (`0009`), `src/lib/balances.ts`, `src/screens/balance-dialog.tsx` (an account's name opens it): every movement with the balance after it (a window over the movements, never stored), the bank's balances (statement, bank sync, typed) against the books' one for that day, Adjust books the difference | done (e; cash pool and reserve are the health score's reserved goals, already ported) |
| Bank connections + sync + cron (`LinkedAccount`, `lib/banking/*`, `api/banking/*`, `api/cron/banking-sync`, `docs/banking.md`) | `bank_connection`/`bank_link`, `src/lib/banking.ts`, `src/model/banking.ts`, Bank connections screen | done (b2: SimpleFIN connect, sealed credential, Sync now, auto-created accounts; scheduled sync: the `finance-scheduled-sync` job (`src/lib/scheduled.ts`) syncs active connections every 6 hours and linked venues every hour, as whoever set each up. Enable Banking and PayPal: `src/lib/bank-providers.ts`, `src/lib/enable-banking-jwt.ts`, `bank_provider_app`/`bank_auth_state` (`0010`), parsers in `src/model/banking.ts`, the callback route, Bank connections > Providers (state only; administrators get a button to Finance settings, where `src/screens/bank-apps-admin.tsx` sets up, changes and removes the instance's Enable Banking app); PayPal credentials per connection (`0011`). Not exercised against either provider: no application credentials on this machine) |
| Categories (`Category`, `lib/categories/*`) | `category` table, `src/lib/categories.ts`, Categories screen | done (auto-categorization: `categorization_rule` (`0010`), `src/model/rules.ts` `autoCategory`/`BUILTIN_TOPICS`, `src/lib/categories.ts` (`loadAutofile`, `learnRule`, `refileAuto`), learned from every category picked by hand (row, bulk, edit dialog); Categories > Rules: who, concept, contains, amount only, range, money in/out, learned badge, how many it filed, edit, File again) |
| Category rules (`CategoryRule`, `lib/category-rules.ts`) | `categorization_rule` (was `category_rule`), `src/model/rules.ts`, Categories screen | done (b) |
| Transactions list/create/edit/delete (`Transaction`, `api/transactions/*`, `lib/actions/transactions.ts`) | `movement` table, `src/lib/movements.ts`, Movements screen | done (edit dialog with notes, bulk categorize; split and flag from the row's menu, `src/screens/movement-extras.tsx`; `?q=` opens it searched) |
| Transaction import: CaixaBank, Revolut (`lib/import/caixabank.ts`, `revolut.ts`, `dedupe.ts`, `api/transactions/import`) | `src/model/statements.ts`, `src/lib/import.ts`, Import dialog | done (b) |
| Import: OFX, QIF, CAMT, generic XML (`lib/import/ofx.ts`, `qif.ts`, `camt.ts`, `xml.ts`) | `src/model/statement-formats.ts`, Import dialog | done (b) |
| Statement balance reconciliation (`lib/import/statement.ts`, reconcile*) | `src/model/payments.ts` `statementClosing` (either file order), kept as a `statement` snapshot on import and a `bank` one on every SimpleFIN sync (`storeLines` `closing`), compared in the same transaction; the import toast says whether it matches and by how much it is off | done (e) |
| Transfers detect/create/direction (`lib/transfers/*`) | `src/model/pairing.ts`, `src/lib/reconcile.ts`, run after every import/sync | done (b; by hand: a movement's menu > Pair as transfer lists the other side on the shelf's other accounts within ten days, same amount first (`src/lib/transfers.ts`, `model/pairing.ts` `manualPairRefusal`/`rankPairCandidates`); Unpair takes a pair apart and marks both `pair_dismissed` (`0010`) so the next import leaves them alone) |
| Refunds (`lib/transactions/refund*.ts`) | `movement.refunded`/`refund_of`, `src/model/pairing.ts`, badges in the list, left out of month totals | done (b; the source's merchant tables: `knownMerchants` lists every merchant a line names, processors and financiers last, `sameMerchant` compares canonical names so "AMAZON* F01H30" pairs with "AMAZON* SR1IG3" and "Refund from Cofidis Amazon" with an Amazon purchase) |
| Transaction simplify / merchant tables (`lib/transactions/simplify.ts`, `hooks/use-transaction-icon.tsx`) | `src/model/merchants.ts`: a table of well-known merchants by the words their lines carry, else the concept without the bank's prefix, card mask, dates, references and legal suffix; `MovementView.merchant`, shown as who it was with when there is no contact | done (b; no merchant logos: a logo is sourced, never drawn, and none is bundled) |
| Contacts CRUD, aliases, merge (`Contact`, `lib/contacts/merge.ts`, `api/contacts/*`) | `contact` table, `src/lib/contacts.ts`, Contacts screen | done (b) |
| Contact extraction and matching (`lib/contacts/extract.ts`, `detect.ts`) | `src/model/contact-extract.ts`, linked on import; a full name nobody has becomes an auto-created contact | done (b) |
| Contact payment methods (`ContactPaymentMethod`, `lib/contacts/payment-methods.ts`, `payment-method-links.ts`) | `contact_payment_method`, `src/lib/payments.ts` (`saveContactMethod`, `linkByMethods`), Payments > Methods: add an IBAN, phone or handle to a contact; movements without a contact whose line names it are linked at once and on every import | done (b) |
| Matching primitives, GENERIC_TOKENS (`lib/matching/score.ts`, `subscriptions/matching.ts`) | `src/model/matching.ts` | done (b) |
| Concept identity (`lib/recurring/concept.ts`) | `src/model/concept.ts` | done (b) |
| Invoices, folders, batches, settle, steps, upload, matching, parse, storage (`Invoice*`, `lib/invoices/*`, `api/invoices*`, `api/invoice-*`) | `invoice`/`invoice_folder`/`invoice_batch`/`invoice_step` (`0013`), `src/model/invoices.ts` (totals from lines and VAT, states, `batchRefusal`, `nextInvoiceNumber` INV-YYYY-NNNN, `paymentReference` RCV-/PAY-, `referenceHit`, `scoreSettlement`/`suggestSettlements` with the source's weights, gate and threshold, `sniffInvoiceFile`), `src/lib/invoices.ts`, `src/lib/invoice-files.ts` (the document through `host.storageTarget.placeFile`, key `<target>:<uuid>`, type from the bytes, 15 MB), `src/lib/invoice-pdf.ts`, `src/actions/invoices.ts`, routes `/api/finance/invoices/file` (POST/GET/DELETE), Invoices screen (`src/screens/invoices-screen.tsx`, `invoice-dialogs.tsx`) | done (issued with lines and VAT, numbered and downloadable as PDF; received from a PDF or photo, read by the core reader into the form (parse mapped to the reader) and kept with its file; folders with nesting, move, rename, remove; owed to you / you owe per currency; settle by a movement, by hand on a day, undo; batches create, join, leave, settle, undo, cancel; steps add, status, reorder, remove; suggestions on screen, exact references settled after every import and sync (`settleByReference` in `storeLines`); linked to a pending payment and a contact. The source's `groupId` (TransactionGroup) and `linkedNoteId` are not carried: Finance has no transaction groups, and notes link to movements) |
| Receipts scan (`lib/receipts/*`, `api/receipts/scan`, `docs/receipts.md`) | core document reader on main (#1284) through `host.documents.readReceipt`; `src/lib/documents.ts` (one read at a time per person, the shelf's names passed as the owner, the reader's refusal codes worded), `POST /api/finance/documents`, `src/model/documents.ts`; Movements > Scan receipt opens a new expense prefilled (account in the receipt's currency), fields held back marked | done (no device read is sent: the browser has no on-device reader to give; the reader goes from the PDF's text layer to Polar's vision model) |
| Subscriptions, arrangements, effective cost, savings (`Subscription*`, `lib/subscriptions/cycle.ts`, `effective.ts`, `savings.ts`) | `subscription`/`subscription_arrangement`, `src/model/subscriptions.ts`, `src/model/cycle.ts`, `src/lib/subscriptions.ts`, Subscriptions screen | done (d) |
| Subscription periods override, charge matching/reconcile (`SubscriptionPeriod`, `lib/subscriptions/matching.ts`, `reconcile.ts`) | `subscription_charge` (`0008`), `src/model/charges.ts` (period of a charge with an early grace, one charge per period, a charge two subscriptions could own links to neither), `src/lib/charges.ts` (matched after every recurring refresh: imports, syncs, Look again), Subscriptions screen: the last four periods per subscription paid or missing, a missing one linked by hand from the expenses around it (likely ones first), a wrong one unlinked | done (d) |
| Recurring patterns: detect, confirm, dismiss, promote to subscription, day window (`RecurringPattern`, `lib/recurring/concept.ts`, `day-window.ts`, `lib/actions/recurring-patterns.ts`) | `recurring_pattern`, `src/model/recurring.ts`, Subscriptions screen | done (d) |
| Recurring occurrence exceptions, fulfill, business days, pass-through, duplicates (`RecurringOccurrenceException`, `lib/recurring/fulfill.ts`, `business-days.ts`, `pass-through.ts`, `duplicates.ts`) | `recurring_exception` (`0008`), `recurring_pattern.business_day`/`pass_through` (`0009`), `src/model/exceptions.ts`, `src/model/payments.ts` (`businessDay`, `duplicatePatterns`), `src/lib/plan.ts` `buildSchedule`; Subscriptions > Options per pattern (weekend: keep, Monday after, Friday before; passes through), badges for pass-through and "seen twice?" | done (d; public holidays are not known, said on screen) |
| Pending payments + steps + settlement (`PendingPayment*`, `lib/pending-payments/*`) | `pending_payment`/`pending_payment_step` (`0009`), `src/lib/payments.ts`, Payments > Pending: to pay or collect, due day, contact, group; Record payment from a likely movement (same contact or exact amount first, one movement pays one) or typed; settled when the parts cover it, cancel and reopen | done (d) |
| Payment groups, projection (`PaymentGroup`, `lib/payment-groups/*`) | `payment_group` (`0009`), `src/model/payments.ts` `groupProjection`, Payments > Groups: total, paid, left, next due, what is left month by month (overdue first) | done (d) |
| Budgets (`Budget`, `lib/budgets`) | `budget`, `src/lib/plan.ts`, Plan screen (monthly use per category, near/over) | done (e) |
| Group budgets (`lib/groups/budget*.ts`) | `group_budget`/`group_budget_category` (`0008`), `src/lib/extras.ts`, Plan > Groups (a monthly limit over several categories, near/over), `GET /api/finance/v1/budgets` | done (e) |
| Debts and loans, payments, amortization (`Debt`, `lib/debt/*`, `lib/loans/*`) | `debt`/`debt_payment`, `src/model/plan.ts` (`amortize`, `monthlyPayment`), Plan screen | done (e) |
| Installment providers, loan eligibility and limits (`Installment`, `installment-providers.ts`, `docs/loans.md`) | `installment_provider`/`installment_plan` (`0009`), `src/model/payments.ts` (`installmentSchedule`, `installmentEligibility`), Payments > Installments: limit, owed, available, plans with each installment and next due, Paid one, "Can I split it?" (minimum purchase, credit left, most installments) | done (e) |
| Savings goals and contributions, reserved money (`SavingsGoal`, `SavingsContribution`, `lib/actions/savings.ts`) | `savings_goal`/`savings_contribution`, Plan screen; a reserved goal is the health score's floor | done (e) |
| Risk capital (`RiskVenture`, `RiskEntry`, `lib/risk-capital`) | `risk_venture`/`risk_entry` (`0008`), `src/model/risk.ts`, Plan > Risk (put in, back, valuation; value at cost without one, gain, multiple) | done (e) |
| Wishlist, offers, price points, purchases (`Wishlist*`, `lib/wishlist/*`, `lib/actions/wishlist-detection.ts`) | `wish`/`wish_price` (`0008`), `src/model/wishlist.ts`, `src/model/payments.ts` `spotWishPurchase`, Plan > Wishlist (target price, prices seen per store, lowest, change since first, at target, bought; an expense that looks like the purchase is offered with "That was it") | done (e) |
| Forecast, scheduled flows (`lib/forecast.ts`, `lib/balance/scheduled-flows.ts`) | `src/model/plan.ts` `forecastBalance`, Insights screen (90 days: subscriptions at effective cost, confirmed recurring, debt payments) | done (e) |
| Calendar view of scheduled flows (`api/calendar/*`) | `calendar_feed` (`0008`), `src/model/ics.ts`, `src/lib/calendar.ts`, `GET /api/finance/calendar/<token>` (iCalendar, 180 days, rate limited per address, token stored as SHA-256, reads as its maker), Settings > Calendar (make, replace, turn off; the address shown once) | done (e) |
| Financial health, net worth, safe to spend (`lib/financial-health/score.ts`, `lib/reports/net-worth.ts`, `lib/balance/safe-to-spend.ts`) | `src/model/health.ts` (score ported factor by factor), `src/lib/plan.ts` `readInsights`, Insights screen | done (e; the budget-split factor is scored only when a split is given (`computeHealth` `split`): the source's categories carry no need/want either, so there is nothing stored to compute it from) |
| Analytics charts and AI insights (`api/analytics`, `api/insights`, `estimate.ts`) | Overview screen; Insights > In and out (`src/model/periods.ts`, `src/lib/report.ts` `readPeriods`): bars per month, quarter or year and the categories that took most | done (AI insights mapped to Polar) |
| Simulation, calculators (`lib/simulation`, `lib/calculators/*`) | `src/model/calculators.ts`, Insights > Calculators (savings growth, months to a target, loan cost) | done (e; the source's what-if scenario (`lib/simulation/scenario.ts`, `components/simulation/*`): `src/model/scenario.ts` and Insights > What if (`src/screens/scenario-panel.tsx`): income or spending, once or on a cycle, from a day to an optional end, laid over the 90-day forecast, kept in session storage per shelf, never sent) |
| Export (`lib/export/transactions.ts`, `lib/actions/export.ts`) | `src/model/export.ts`, Export CSV on Movements (the list's filters, up to 20,000 rows, formula-safe); `src/model/pdf.ts` (a dependency-free PDF writer, WinAnsi, page breaks), `src/lib/report.ts` `buildReport`, Insights > PDF report between two months | done |
| Search (`api/search`, command palette) | manifest `mcpSearch` (`finance.movements`, `finance.accounts`, the caller's own books) and `provides.searchRecords` (the open shelf's accounts, contacts and movements), `src/lib/search.ts`; a hit opens Movements or Contacts searched for it; generic host `workspaceScope.activeAccount` | done |
| Notes linked to movements (`Note`, `lib/actions/notes.ts`) | `movement_note` (`0009`), `src/lib/movement-extras.ts`, a movement's menu > Notes: write a note in Notes from it, link one by title, unlink; generic host `notes` (byIds, search, shelves, create; `apps/web/src/lib/notes-host.ts`), each reader sees only the notes Notes lets them read | done |
| Change history (`ChangeHistory`) | `change_log` (`0008`), `src/lib/history.ts` (written by every save and remove of movements, accounts, categories, subscriptions, budgets, debts, goals, group budgets, wishes, ventures, charges, exceptions and the calendar feed; keeps the record's name), Settings > Change history (fifty at a time) | done (e) |
| AI chat, tools, execute-action, financial-data (`api/ai/*`, `lib/ai/*`) | Polar via MCP tools `finance_accounts`, `finance_transactions`, `finance_budgets`, `finance_forecast`, `finance_pending_payments`, `finance_categorize` (writes, `finance.manage`) | done |
| Automations events | manifest `events`: `finance.transaction-created`, `finance.import-finished` | done (a/b) |
| Automation step: record income or an expense | manifest `automationSteps` `finance.action.recordMovement`, `src/lib/automation-steps.ts` (amount set, or read from the trigger's field by name; the run-as account must be able to change the account's shelf) | done (f) |
| Notifications: price rise | manifest `notificationKinds` `finance.price-rise`, sent to whoever records the shelf's purchases | done (f) |
| Notifications: import finished, budget over | `src/lib/notify.ts`, manifest `notificationKinds` `finance.import-finished` (to whoever imported), `finance.budget-over` (to the shelf's managers, once per budget and month, checked after an import and after an expense is saved) | done |
| Overview widget for Polaris home | manifest `provides.overviewCards: ["money"]`, `src/lib/overview-cards.ts`: balance, month in/out, prices to look at, each linked venue's sales and food cost this month | done |
| Developer API routes for Finance | `src/lib/api.ts` (Polaris API key, scopes = Finance permissions, `?org=<id>` for an organization's books, per-key rate limits), `GET /api/finance/v1/accounts`, `GET`/`POST /api/finance/v1/movements`, `GET /api/finance/v1/budgets`, `GET /api/finance/v1/prices`, `GET /api/finance/v1/venues[?linkId&from&to]`, mounted by `app/api/finance/[...path]` | done |
| Hospitality integration via the manifests (no app imports the other) | an automation on Hospitality's `hospitality.shift-closed` (or `bill-paid`) runs Finance's `finance.action.recordMovement` with Amount from `counted` (or `due`); both manifests asserted in `test/finance/model/integrations.test.ts` | done (f; purchase documents are read on Supplier prices and Invoices through the core reader) |
| Hospitality venues linked with no setup (feed contract `venue-ledger/1`) | core `app-feeds` registry + `host.appFeeds` (manifest `feeds.provides` in Hospitality behind `hospitality.manage`, `feeds.consumes` in Finance; core names neither app); Hospitality `src/lib/venue-ledger.ts` answers venues and a month (sales by day and category, tips, discounts, refunds, Z closings, received purchases line by line); Finance `0007`, `src/lib/venues.ts`, Venues screen: "Connect a <app> venue" on a business shelf for managers, 13-month backfill, then every month after the last complete one, idempotent per feed key (`external_key`), venue -> cost center + account; daily sales as income, monthly refunds and each purchase as expenses (purchase booked to the supplier contact), every purchase line as a supplier price; metrics per venue and period: sales, purchases, food cost %, margin, average ticket, tips, refunds, sales by day/category, purchases by supplier, price alerts | done (f2; sync runs on link, on Sync now, when the screen opens after 15 minutes and hourly from the scheduled job; partially received purchase orders wait until received) |
| Supplier unit-price tracking | `supplier_article`/`price_observation` (`0006`), `src/model/unit-price.ts`, `src/lib/prices.ts`, Supplier prices screen: per kg, l or unit from the line's unit or pack size; VAT, discount, deposit and shipping stored apart and never in the price; supplier by tax id, then by name/alias (a contact); article by supplier code, then name; an alert only on a confident match in the same unit and currency above the shelf's threshold (default 5 %), anything less certain marked review and settled from the row | done (f; a back-dated price does not re-assess later ones) |
| Purchase documents into prices | `src/model/documents.ts` `pricesFromDocument`, Supplier prices > Read an invoice (`src/screens/document-prices-dialog.tsx`): supplier, day and VAT once, each line checked and ticked, recorded with source `document` (`recordDocumentPricesAction`) | done |

## Verification log

- Round 8 (invoices, receipts, purchase documents, merchant tables):
  `vitest run test/finance test/i18n test/app-bundles --maxWorkers=1`
  (`invoices.test.ts`: totals, states, batches, numbering, references,
  matching, file types, schemas; what-if scenarios in `plan.test.ts`;
  merchant and refund cases in
  `payments.test.ts` and `formats-and-pairing.test.ts`; `0013` passes the
  migration contract), and the web typecheck (`tsconfig.typecheck.json`).
  `0013` and the invoice queries have not run against Postgres here (no
  Docker); no document was read through Polar's model and no file was
  stored on a real storage target; the screens were not opened in a browser.

- Round 7 (PayPal partner mode): `vitest run test/finance
  test/apps/admin-settings-links.test.ts test/i18n test/app-bundles
  --maxWorkers=2` (`bank-providers.test.ts`: the mode switch, the
  PayPal-Auth-Assertion parts, the referral body, the action URL host check,
  the merchant and granted-scope checks, the partner schema, `0012` additive),
  and the web typecheck (`tsconfig.typecheck.json`). No PayPal call was made
  (no partner account here), `0012` has not run against Postgres (no Docker),
  and the consent round trip and screens were not opened in a browser.

- Round 6 (provider apps move to the instance administrator): `vitest run
  test/finance test/apps/admin-settings-links.test.ts test/i18n
  test/app-bundles` (`bank-providers.test.ts`: the instance schema refuses
  PayPal, PayPal's connection schema and the sealed-credential reader, the
  manifest's `settingsAt`, the `0011` carry-over statements;
  `app-contract.test.ts`: migrations may carry data forward only with an
  insert that skips what exists or an update that fills what is empty, never a
  `DELETE FROM`), and the web typecheck (`tsconfig.typecheck.json`). The `0011`
  SQL has not run against Postgres here (no Docker); neither provider was
  called for real; the screens were not opened in a browser on this machine.

- Round 5 (auto-categorization, pairing by hand, Enable Banking and PayPal):
  `vitest run test/finance` (`autofile.test.ts`: rule kinds, precedence,
  built-in table, rule schema, manual pairing; `bank-providers.test.ts`: the
  RS256 token verified with the public key, session, transactions, balances,
  bank list, PayPal windows, fees and currencies, credential schemas),
  `test/i18n`, `test/app-bundles`, `test/components/raw-file-inputs.test.ts`,
  and the web typecheck (`tsconfig.typecheck.json`). The `0010` SQL and the new
  queries have not run against Postgres here (no Docker); neither provider has
  been called for real (no application credentials); the screens have not
  been opened in a browser on this machine.

- Round 4 (balances and reconciliation, flags, splits, merchants, notes,
  payments, groups, installments, payment methods, search, Polar tools,
  weekend and pass-through rules, duplicates, wish purchases):
  `vitest run test/finance` (`payments.test.ts` with the pure model and the
  manifest declarations) and the web typecheck. The `0009` SQL, the window
  query of the running balance and the notes host have not run against
  Postgres here (no Docker); the screens have not been opened in a browser on
  this machine.

- Round 3 (charges, exceptions, group budgets, wishlist, risk, calculators,
  calendar feed, history, periods, PDF, API): `vitest run test/finance`
  (`extras.test.ts`: charge periods and matching, exceptions, wishlist, risk,
  calculators, periods, ICS folding and escaping, PDF cross-reference and
  page breaks), `test/i18n`, `test/components/raw-file-inputs.test.ts`,
  `test/app-bundles`, and `npm run typecheck` (tsconfig.typecheck.json). The
  `0008` SQL and the new queries have not run against Postgres here (no
  Docker); the PDF has not been opened in a reader on this machine.

- Phase f: `vitest run test/finance` (unit-price, integrations, documents), the
  bundled-app and automation-step manifest tests, web typecheck.
- Phase a+b: `vitest run test/finance` (pure model and contract tests), web
  typecheck with the app sources. Database behavior (the SQL in `src/lib`)
  has not been exercised against Postgres on this machine (no Docker).
