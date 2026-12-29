# Architecture

Essential Invoice is a self-hosted invoicing application for Czech freelancers with a frontend/backend separation.

## Backend (`backend/src/`)

- **Express API** with JWT authentication and rate limiting
- **Entry point**: `index.ts` - Express app setup, middleware, route mounting
- **Routes**: `routes/` - REST endpoints for auth (register, login, forgot-password, reset-password, delete account), clients, invoices, recurring invoices, expenses, payments, settings, ARES lookup, dashboard, AI
- **Services**: `services/` - Business logic:
  - `pdfGenerator.ts` - Invoice PDF generation using **pdfmake** library with Czech formatting, QR payment codes (SPAYD), and VAT/non-VAT payer support, per-line tax treatments, tax-point dates and grouped VAT breakdowns
  - `emailSender.ts` - Per-user SMTP email sending for invoice delivery
  - `globalEmailSender.ts` - Global SMTP email sending for system emails (welcome, password reset), configured via env vars
  - `emailPoller.ts` - IMAP polling for bank payment notifications
  - `invoiceDocument.ts` - Owner-scoped export data loading and normalization of stored line taxes
  - `isdocGenerator.ts` - ISDOC 6.0.2 serialization with tax groups, exemption/reverse-charge metadata and CZK/EUR amounts
  - `accountantExport.ts` - Bounded period ZIP packages with CSV summaries, PDFs, ISDOC and expense attachments; exposed through `routes/exports.ts`
  - `recurringInvoiceGenerator.ts` - In-process scheduler (setInterval) that auto-generates invoices from recurring templates, with optional auto-send via SMTP
  - `aiProvider.ts` - AI features via OpenRouter (default: openai/gpt-5.6-luna) or an operator-approved OpenAI-compatible API: personalized Czech tax advisor, expense extraction from documents, payment reminder drafting
  - `cnbExchangeRate.ts` - CNB (Czech National Bank) exchange rate fetching with DB caching and weekend/holiday fallback. Used to convert EUR invoices and expenses to CZK equivalents for dashboard totals and paušální daň tracking
  - `bankParsers/` - Extensible bank email parsing (Air Bank implemented)
- **i18n**: `i18n/translations.ts` - Plain TypeScript translation maps (cs/en) for PDF labels and email templates. Services look up translations by the user's `language` column. Backend error messages use language-neutral error codes (e.g., `TOO_MANY_LOGIN_ATTEMPTS`) that the frontend maps to localized strings
- **Utils**: `utils/` - Utility functions:
  - `validation.ts` - Czech IČO validation, IBAN conversion, SPAYD generation
  - `encryption.ts` - AES-256-GCM encryption/decryption for sensitive data at rest (SMTP/IMAP credentials)
  - `logger.ts` - Timestamped logging utility (info, warn, error)
- **Scripts**: `scripts/delete-user.ts` - Admin CLI script to delete a user by email
- **Seed**: `db/seed.ts` / `db/developmentSeed.ts` - Atomically creates named `core`, `vat`, and `identified` development scenarios with invoices, expenses, payments and locally validated VAT history. Requires an explicit disposable local database and `SEED_CONFIRM_LOCAL=1`; see [safe seed commands and scenario coverage](development.md#seed-test-data).
- **Middleware**: `middleware/auth.ts` - JWT authentication middleware
- **Database**: PostgreSQL with `pg` driver. Schema managed in `db/init.ts` using idempotent CREATE TABLE IF NOT EXISTS and inline ALTER TABLE migrations (no separate migration files). `db/migrate.ts` is the migration runner script. Users table includes `vat_payer` (BOOLEAN, default false) for VAT payer status, `onboarding_completed` (BOOLEAN, default false) to track new-user onboarding, `language` (VARCHAR(5), default 'cs') for locale preference, and `pausalni_dan_enabled`/`pausalni_dan_tier`/`pausalni_dan_limit` for paušální daň settings. `password_reset_tokens` table stores hashed tokens for password reset flow. Invoices and expenses tables both include `exchange_rate` (DECIMAL) and `total_czk` (DECIMAL) for EUR→CZK conversion. `exchange_rates` table caches fetched CNB rates by date and currency.

## Frontend (`frontend/src/`)

- **React** with TypeScript, Vite, and Tailwind CSS; see `frontend/package.json` for current versions
- **Design system ("Calm Indigo")**: semantic colour tokens defined as CSS custom properties in `index.css` (`:root` for light, `.dark` for dark) and mapped to Tailwind names in the same file's `@theme` block — `canvas`, `surface`, `surface-sunken`, `border`, `border-strong`, `hairline`, `hairline-soft`, `text`, `text-secondary`, `text-muted`, `text-faint`, `accent` (with `-hover`, `-soft`, `-tint`, `-quiet`, `-link`), `success`, `success-bg`, `danger`, `danger-bg`, `neutral-chip-bg/fg`, `chart-secondary`, `row-hover`, `nav-hover`. Dark mode is a pure token swap — components carry no `dark:` colour variants. Shared component classes (`card`, `btn*`, `badge*`, `input`, `input-auth`, `label`) live in `index.css`
- **i18n**: react-i18next with 10 namespaces (common, dashboard, invoices, expenses, clients, payments, settings, profile, auth, calculator). Translation JSON files in `i18n/locales/{cs,en}/`. Language selection in Settings persists the choice to the `users.language` column via `PUT /auth/me`, sending the full profile to preserve company fields. Format utilities (`utils/format.ts`) are locale-aware
- **Context**:
  - `context/AuthContext.tsx` - Authentication state management
  - `context/AIContext.tsx` - AI assistant state management
  - `context/ThemeContext.tsx` - Dark/light theme state management
- **Components**: `components/` - Reusable UI:
  - `Layout.tsx` - Main layout wrapper with navigation (desktop sidebar; mobile uses bottom tab bar)
  - `MobileBottomNav.tsx` - Mobile bottom tab bar (Dashboard, Invoices, new-invoice action, Clients, More sheet with secondary navigation, AI assistant, appearance toggle, and logout). The sheet has no Profile entry — the mobile settings index is the only way into it
  - `AIAssistant.tsx` - AI assistant chat component
  - `CommandPalette.tsx` - Global ⌘K/Ctrl+K command palette (mounted in `Layout.tsx`); loads invoices and contacts on open and filters client-side
  - `OfflineBanner.tsx` - Offline state banner driven by the browser `online`/`offline` events
  - `ErrorBoundary.tsx` - Render-error boundary showing the app's own failure state with a reference code; wraps the routed outlet (reset on navigation) and the whole route tree
  - `ReminderComposer.tsx` - Payment-reminder modal with an AI draft and a Friendly/Neutral/Firm tone control; drafts are editable and only sent on an explicit user action
  - `SettingsList.tsx` - Grouped settings-list primitives (group card with inset dividers, row with icon tile / trailing value / toggle, drill-in back header) used by the mobile Settings and Profile indexes
  - `StickySaveBar.tsx` - Save/discard bar for Settings and Profile; hidden until the form differs from its last saved state, then fixed above the mobile tab bar
- **Invoice draft preview**: `InvoiceDraftPreview.tsx` debounces form changes, cancels stale requests, and keeps the previous PDF visible during updates. Wide screens use a sticky document pane; smaller screens open a native modal with the PDF viewer and an external-view fallback. The lazily loaded `InvoicePdfViewer.tsx` renders pages with PDF.js in its own worker, with fit-to-width, zoom and page navigation. Offscreen rendering preserves the last complete page during updates; extracted page text is available to screen readers. `routes/invoicePreview.ts` validates draft fields and owner-scoped references, calculates totals, and calls the same `renderInvoicePDF` as saved invoices. New drafts use localized number/QR placeholders without creating records. The item editor uses container queries to adapt to the space left beside the document.
- **Pages**: `pages/` - Dashboard, Clients, ClientDetail, Invoices, InvoiceCreate, InvoiceDetail, RecurringInvoices, RecurringInvoiceCreate, RecurringInvoiceDetail, Expenses, ExpenseCreate, ExpenseDetail, Payments, VatFilings, Settings, Profile, Calculator, Login, Register, Onboarding, ForgotPassword, ResetPassword
  - `Settings.tsx` / `Profile.tsx`: sections are routes (`/settings/:section`, `/profile/:section`) rather than local state, so mobile can drill in and the browser Back button works. Desktop keeps the two-column `[230px_1fr]` nav + panel; below `lg` the section-less route renders a grouped index instead. The Settings index is the single mobile entry point and includes the profile rows; Language moved from Profile to `/settings/language` and applies immediately, as Appearance does
  - `Dashboard.tsx` revenue chart: hand-rolled bar pairs (no chart library). Months are buttons: hovering shows the tooltip, and tapping pins it until a second tap, a tap outside the plot, Escape, or a year change. The tooltip carries the month's Income, Expenses and Net and is anchored in pixels off a measured wrapper so the edge months stay inside the card; it uses `bg-text`/`text-canvas`, which invert together, so it reads in both themes. The year picker runs oldest→newest with the latest on the right and shows three years at a time, chevrons page further back. The flat-rate tax footnote follows the selected year — a pace projection for the running year, a final in/over verdict for a year that has closed
- **Utils**:
  - `utils/format.ts` - Date/currency formatting helpers
  - `utils/api.ts` - API client and request utilities
- **Path alias**: `@/*` maps to `src/*`

## Helm Chart (`helm-chart/`)

- **Chart.yaml**: Chart metadata (no external dependencies)
- **values.yaml**: All configurable values (backend, frontend, ingress, postgresql, secrets, security contexts, autoscaling, PDBs)
- **templates/**: Kubernetes manifests:
  - `serviceaccount.yaml` - ServiceAccount with configurable annotations (IRSA/Workload Identity)
  - `backend-deployment.yaml` / `frontend-deployment.yaml` - Deployments with security contexts, checksum annotations for auto-rollout, extraEnv/extraEnvFrom support
  - `backend-service.yaml` / `frontend-service.yaml` - Configurable service types
  - `ingress.yaml` - Ingress with configurable pathType and ingressClassName
  - `secret.yaml` - JWT and optional DB password secrets
  - `hpa.yaml` - HorizontalPodAutoscaler (optional, disabled by default)
  - `pdb.yaml` - PodDisruptionBudget (optional, disabled by default)
  - `frontend-configmap.yaml` - Nginx reverse-proxy config and main nginx.conf
  - `postgresql.yaml` - PostgreSQL StatefulSet, Service, and Secret (conditional)
- PostgreSQL deployed via built-in StatefulSet with PVC persistence; can be disabled in favor of external DB
- Ingress disabled by default; supports TLS via cert-manager annotations
- Secrets managed via k8s Secret or existing secret reference
- Security hardened: `runAsNonRoot`, `readOnlyRootFilesystem` (frontend), `drop ALL` capabilities

## Key Integrations

- **ARES API**: Czech company registry lookup by IČO (`routes/ares.ts`)
- **SPAYD**: Czech QR payment code standard for bank transfers
- **Air Bank**: Email notification parsing for automatic payment matching
- **OpenRouter / OpenAI-compatible AI**: Czech tax advisor chat (personalized with the user's tax situation), expense data extraction from uploaded documents, and payment reminder drafting. Defaults to OpenRouter with `openai/gpt-5.6-luna` (web search via `:online` for the tax advisor); users select an allowed provider and model; custom endpoints require the deployment operator’s `AI_ALLOWED_BASE_URLS` configuration (`routes/ai.ts`, `services/aiProvider.ts`)
- **CNB Exchange Rates**: Auto-fetches daily EUR/CZK rates from the Czech National Bank for EUR invoice conversion. Rates are cached in the `exchange_rates` table. Falls back up to 5 days for weekends/holidays (`services/cnbExchangeRate.ts`)

## Security

- All API endpoints (except auth) require JWT authentication
- Passwords are hashed with bcrypt (12 rounds)
- Rate limiting on API endpoints (1,000 requests per IP per 15 minutes; health probes excluded). See the [planned rate-limiting improvements](planned-rate-limiting.md).
- HTTPS recommended for production (configure via reverse proxy)
- Environment-based configuration (no hardcoded secrets)
- Input validation on all endpoints

## Bank Support

Currently supported:
- **Air Bank** - Parses incoming payment notification emails

The bank parsing system is designed to be extensible. To add support for another bank:

1. Create a new parser in `backend/src/services/bankParsers/`
2. Implement the `ParsedPayment` interface
3. Register the parser in `bankParsers/index.ts`

## VAT data and exports

`invoice_items` stores `vat_rate`, `vat_treatment`, `vat_reason`, `vat_code` and allocated `vat_amount`; recurring items store the same tax inputs without calculated VAT. `db/init.ts` backfills legacy invoice rates and allocates the existing recorded VAT without rewriting document totals. Migration is repeatable. The invoice/template header rate remains an API-compatible default.

`utils/money.ts` rounds line bases, computes tax per rate/treatment group, and allocates it cumulatively to invoice lines. Frontend `utils/money.ts` mirrors that calculation for previews; the backend remains authoritative. `InvoiceItemsEditor`, `VatBreakdown`, and `useLineItems` share the editing/display behavior between invoices and recurring templates. Invoice details use `InvoiceDownloadMenu` on desktop and mobile to download PDF or ISDOC directly. `AccountantExport` runs its own form at `/settings/exports` for every user. The older `/exports` address redirects there with history replacement. The command palette links directly to the accountant export and, for eligible users, to VAT. Invoice editors use a compact per-line VAT selector and reveal special-treatment fields as needed; tax breakdowns are collapsed while editing. For ordinary nonpayers, `invoiceVatMode` hides the selector and zero-tax summaries. Existing taxable lines and special treatments remain visible. Identified persons and scheduled payers can reveal the selector even when the tax point falls outside payer status.

`utils/vatStatus.ts` resolves the saved registration on a Czech calendar date. The stored `vat_payer` flag represents the configured status for review. Auth resolves the current status in Prague. Invoice previews, PDFs and ISDOC use the tax point. Undated legacy profiles retain the stored flag until setup is complete. Frontend `utils/invoiceVat.ts` mirrors this logic for inherited rates. The recurring generator checks the actual issue date before sending and leaves conflicts in draft.

Exports use current supplier/client profiles and stored invoice amounts. `invoiceDocument.ts` resolves the tax-point CNB rate for taxed EUR invoices. PDF VAT, ISDOC and the VAT register use that rate. The invoice ledger and dashboard retain the issue-date equivalent. The accountant ZIP does not use filing snapshots or include filing XML. ISDOC import and credit/advance document types remain unsupported. Expenses now have additive supplier-recorded VAT buckets; aggregate totals remain compatible with existing reports.

`services/dphPreparation.ts` builds the accountant ZIP's DPH summaries, document register, bilingual review report and guidance from the same owner-scoped documents already loaded by `accountantExport.ts`. It does not query the database or fetch exchange rates. Issued amounts retain per-line stored bases/taxes and use ISDOC's per-line CZK conversion rounding before aggregation; received amounts retain recorded VAT buckets (legacy fallback: document-level VAT) with unreviewed deductibility and unclassified treatment. Missing conversions produce blank register values and explicit excluded-group counts in incomplete summaries. Selection basis, missing fields, classification/deduction review and inconsistent totals are surfaced without inferring filing eligibility. The existing download limits and invoice validation still apply to the whole ZIP.

### VAT filing workspace

Both profile writers use `services/userTaxSettings.ts` to lock the authenticated user row and update the VAT and flat tax flags together. The filing profile takes precedence over the undated payer checkbox. `flatTaxEnabled` in `utils/vatStatus.ts` evaluates the current Prague date on each profile, dashboard and AI context read. This handles [scheduled starts and year-end transitions](vat-filings.md#flat-tax-tracking) without a background task. The next profile write persists any expired flag.

`/vat-filings` adds taxpayer setup, document tax review, period calculations and XML history. `routes/vatFilings.ts` loads an owner-scoped repeatable-read snapshot through `vatFilingData.ts`, calculates all form relationships through `vatFiling.ts`, and renders/validates EPO XML through `vatFilingXml.ts`. Official XSDs, period-dated code lists and their source manifest are bundled under `services/vatSchemas/`. `vatDeduction.ts` groups recorded amounts by rate, calculates §75 shares and applies remaining asset years to §79 deductions. The document save and filing review use the same calculation. The UI displays the server result. New versions recheck the preview hash and save exact XML transactionally. Saving and downloading do not submit XML or infer submission.

`VatVersions.tsx` manages active and archived exports. `vat_filing_versions` stores an optional `submitted_on` date, `submission_recorded_at` timestamp for ordering and `archived_at` timestamp. The API derives status from these fields and guards each state change in the owner-scoped SQL mutation. PostgreSQL triggers keep export contents and recorded submissions immutable. An active unsubmitted version can be deleted. Account deletion still cascades. The comparison uses the latest submitted version for this user, form and period, including archived ones. It compares the stored taxpayer and calculation documents with the current review, while preview validation retains its full snapshot hash.

`showVatFeatures` enables VAT navigation, document placement and export options for payers, scheduled payers and identified persons. `hasPayerRegistration` controls the default invoice rate setting and deduction choices. Other users reach registration through Company details. Direct links show only setup and any saved versions for these users. These visibility rules apply in the frontend. API authorization and accountant ZIP contents are unchanged.

Payers, including scheduled registrations, and identified persons reach `/vat-filings` from the sidebar or mobile More menu. With a filing schedule, `VatDashboard.tsx` requests `GET /period` on entry and whenever the period changes. Without a requested period, Overview first checks the latest completed registered period in Prague. It moves to the current period if there is no outstanding form or unresolved applicability. This choice runs only on entry. The selected period travels in the URL, including trips to linked corrections. Legacy `section=review` links also open Overview. The main dashboard makes no VAT requests. Opening the document and profile editors loads the workspace and code lists.

One repeatable-read transaction supplies all three reviews, the ordinary deadline, shared issues, period history and comparisons with the latest submitted versions. The API validates applicable XML locally and returns only the document references and quick-review fields needed for this view. The balance uses the same calculation as `/summary`, excluding blocked documents. The detailed reviews retain the original diagnostics. `VatReview.tsx` renders live and saved calculations, and `VatVersions.tsx` handles both per-form and full history. A manual submission confirmation refreshes the period.

`vatPayment.ts` reads row 64 of the latest submitted DPHDP3 per period and credits all recorded payments in that period, including archived versions. `paid_on` and `paid_amount` are nullable fields on each version. The payment routes lock the user's submitted returns for one period in a repeatable-read transaction, check the expected version and exact amount, and update the payment fields only. An undo must match the latest payment entry. `VatPayment.tsx` records manual confirmation independently of expense, bank and filing status.

Invoice and expense details request an owner-scoped single-document snapshot. `vatPlacement.ts` runs the existing calculation for relevant periods and reports source rows, KH sections and SH codes. It accounts for registration, deferred deductions and asset use. `vatRegister.ts` uses that same mapping on the full period review to produce a two-sheet Excel register with inline text and numeric amounts.

`services/expenseExtraction.ts` defines the document prompt and parses a restricted set of fields. It validates dates and enums and reconciles the recorded VAT buckets against invoice totals. `ExpenseCreate.tsx` and `VatAiImport.tsx` use the same extraction endpoint on demand. The advanced review receives only proposed fields via one-time router state. Attachment bytes stay out of navigation state and filing snapshots. The UI requires an explicit decision and confirmation before saving an AI proposal.

`expenses.received_date` stores the receipt date separately from the issue date and tax point. A known receipt date participates in the source fingerprint. Omitting the key for older expenses preserves their existing review hashes. The editor prefers a reviewed receipt date, then the value recorded in Expenses. The workspace response adds an attachment availability flag outside the hashed snapshot.

For ordinary nonpayers, `ExpenseCreate.tsx` sends a manually entered total as a single bucket with zero recorded VAT. If a supplier breakdown was entered, imported or already stored, the displayed total is calculated from those amounts. Users can change them in the breakdown.

`ExpenseDeduction.tsx` collects an optional decision on creation. `services/expenseDeduction.ts` normalizes the inserted row with the owned supplier data, calculates the deduction per VAT rate and runs the filing checks. The expense and its reviewed fingerprint commit together. Skipping this step preserves the unreviewed expense flow.

Reviewed taxpayer and document metadata use nullable JSONB columns; expenses use recorded VAT buckets. A separate `eu_service` issued/recurring line treatment avoids reusing domestic reverse charge. Source changes invalidate tax reviews by fingerprint. Historical migrations infer neither classifications nor deductions. The version table has an update-rejecting trigger. [Filing scope, row mappings and limitations](vat-filings.md) describe the supported 2026–2027 cases.
