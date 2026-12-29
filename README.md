# Essential Invoice

A lightweight, self-hosted invoicing web application designed for Czech freelancers and small businesses. Features include PDF invoice generation with QR payment codes, SMTP email sending, and automatic bank payment matching via bank email notifications parsing.

<p align="center">
  <img src="docs/dashboard-showcase.png" alt="Dashboard" width="100%">
</p>

## Features

- **AI Features**: Personalized Czech tax advisor with live web search, expense extraction from uploaded receipts/invoices, and AI-drafted payment reminders (via OpenAI/OpenRouter or an operator-approved OpenAI-compatible API)
- **Invoice Management**: Create, edit, duplicate, and send invoices with automatic numbering
- **Per-line VAT**: Mixed VAT rates, exemption reasons and domestic reverse charge, with consistent totals in invoices, recurring templates and PDFs
- **Accountant Exports**: Period ZIP packages with CSV summaries, invoice PDFs, expense attachments and ISDOC 6.0.2 files; individual ISDOC downloads
- **Recurring Invoices**: Monthly recurring invoice templates with optional auto-send
- **Expense Tracking**: Track business expenses with PDF attachments and automatic numbering
- **Client Management**: Store and manage client contacts with ARES API integration for Czech companies
- **Live Invoice Preview**: See the actual PDF while editing, with a larger desktop preview and an expanded viewer on mobile. Draft previews do not save invoices or assign numbers.
- **PDF Generation**: Professional Czech invoice templates with QR payment codes (SPAYD format), VAT/non-VAT payer support
- **Email Integration**: Send invoices via SMTP, receive bank notifications via IMAP
- **Bank Payment Matching**: Automatic matching of Air Bank payment notifications to invoices
- **Email Sign-in**: Registration, login, and password recovery trim surrounding whitespace from pasted email addresses
- **Password Reset**: Email-based password recovery with secure token flow
- **Welcome Emails**: Automatic welcome email on registration (when global SMTP configured)
- **Onboarding Wizard**: Guided 2-step setup after registration to collect company and bank details
- **Account Deletion**: Self-service account deletion with password confirmation
- **Dashboard**: Overview of revenue, outstanding payments, and recent activity
- **Multi-language**: Czech and English UI, PDFs, and emails with language setting in profile
- **Multi-currency**: Support for CZK and EUR
- **Docker Ready**: Single command deployment with docker compose
- **Helm Chart**: Kubernetes deployment with built-in PostgreSQL StatefulSet

### VAT and accounting workflow

Without a VAT registration, new invoices and recurring templates start at 0% and hide VAT controls. Enter the full amount on a new expense. Use **Amount breakdown from the receipt** to record supplier VAT before registration. Editing a document preserves existing rates and amounts.

To set up VAT, open **Profile → Company details → VAT registration and identified person settings**. Payers, including those with a future start date, and identified persons can open **VAT** from the sidebar or **More → VAT** on mobile.

An active VAT payer cannot turn on **Paušální daň** income-limit tracking. Identified persons can use it. If you already track the limit and become a payer during the year, enter the effective date in VAT registration to keep tracking through 31 December. A January 1 start ends tracking that day. Selecting the payer checkbox without a registration date turns tracking off when you save. Your tier and limit are retained. See [registration and flat tax tracking](docs/vat-filings.md#flat-tax-tracking).

**Overview** opens the last completed month or quarter if filing is still pending. Otherwise it opens the current period. The app checks all three forms together for the selected period. See the deadline, estimated payment or excess, and why each filing applies. Follow links to resolve issues or confirm a simple domestic expense deduction in place. Download an Excel register with separate sheets for invoices and expenses. Open an invoice or expense to see which periods, return rows and statement sections it affects.

When AI extraction is enabled, use it on an expense attachment or from **VAT → Documents**. Review the supplier VAT ID, tax point, VAT breakdown and proposed classification. The receipt date is separate from the issue date. Confirm the deduction yourself or leave it for later. The [VAT guide](docs/vat-filings.md) covers the review steps.

For ordinary domestic purchases, choose a full, proportional or zero deduction when creating an expense. Confirm the tax point, receipt date and claim period where applicable. You can also record a purchase from a Czech nonpayer, leave the decision for later (default), or open the saved document in **VAT filings** for special cases.

Expense VAT breakdown edits keep the single-rate summary in sync. AI extraction refreshes single-rate amounts together, preserving supplier rounding when amounts are unchanged. Existing mixed-rate amounts and currency stay intact, with a reminder to review them manually. Advance receipts for a later supply block VAT filing XML in the receipt period for accountant review.

If an expense changes before its attachment is fetched for an accountant ZIP, the export stops with a retry message to keep its totals and receipt consistent.

Set the VAT rate and treatment on each invoice line. Exempt lines require a reason/legal reference; domestic reverse-charge lines require the supply code and show “Daň odvede zákazník” on Czech PDFs. The default rate applies to lines without their own rate. Tax-point dates can be set separately from issue dates.

The item VAT selector inherits your saved default; exemption and reverse-charge fields appear only when selected. The tax breakdown can be expanded, and the tax-point date follows the issue date unless overridden.

After you enter a VAT registration date, invoice defaults, previews, PDF and ISDOC use the status at the tax point. Check your supplier DIČ in **Profile → Company details** and review existing prices and rates when you register. Recurring invoices with conflicting VAT details stay in draft for review, including when you use the payer checkbox without a registration date. Taxed EUR invoices show VAT in CZK using the tax-point rate.

Open **Settings → Accountant export** to download a ZIP. Use **⌘K / Ctrl+K** to find the export. The ZIP form starts with the previous month by issue date. Choose the previous quarter, year to date or a custom period. Users with VAT features can also select by tax-point date. Package details expand on demand, and failed downloads show an inline error with a retry action. It includes issued invoices (sent, overdue, paid) and expenses, with a limit of 500 documents / 100 MB. Use **Download → PDF / ISDOC** on an invoice to download an individual file immediately. The ZIP exports accounting records; filing XML is available in the separate VAT filing workspace. ISDOC import is not implemented. See the [API reference](docs/api-reference.md#accountant-export) for package contents and format details.

**VAT filing XML:** Open **VAT → Overview** to review 2026–2027 domestic transactions and supported EU B2B services, resolve validation blockers, and save VAT return, control-statement and recapitulative-statement XML files. If you switch back to nonpayer status, you can still access saved XML through the registration page. Downloads are for manual EPO import; nothing is submitted automatically. Historical expenses retain recorded VAT and require explicit deduction review. See the [supported cases and workflow](docs/vat-filings.md). Taxpayer setup reuses existing profile details, and expense VAT breakdowns save together with their tax review.

Under **VAT → Saved versions**, every export starts as a draft. Older exports also appear as drafts until you record their submission. After filing in EPO, choose **Mark as submitted** and confirm the actual date. This only records the submission in the app. You can permanently delete an active draft after confirmation. Archive and restore any version to keep the list manageable. Each form in **Overview** compares taxpayer details and relevant documents with the most recent submitted version of that form and period, including archived submissions. Eligible submitted returns and control statements offer a replacement under **More options** through the ordinary deadline.

After confirming a return with VAT payable, use **Mark as paid** in **VAT → Overview** to record the actual payment date. The app shows outstanding earlier payments and credits recorded amounts against a replacement return. Confirmation only updates the VAT records. No bank transfer is initiated.

For a [first VAT return](docs/vat-filings.md#first-return-and-asset-purchases), enter the actual registration date, including mid-month starts. Use monthly periods in the registration year. The following year requires a tax office decision to switch to quarterly filing. In **Overview**, select a month or quarter and expand each form to check its dates and calculation. Review pre-registration turnover and confirm eligible purchases under §79. The app calculates the business share under §75, includes registration deductions on row 45, reports fixed assets on row 47 and includes eligible earlier domestic sales on rows 50 and 51.

Every accountant ZIP also includes **DPH preparation**: CZK summaries by VAT rate/treatment, a document register linked to supporting files, and a bilingual completeness/review report. Mixed-rate expenses retain their recorded VAT breakdown and supplier rounding. Missing conversions remain blank and affected totals are marked incomplete. Received VAT is recorded VAT only, not a confirmed deduction; the pack does not calculate VAT payable. For DPH preparation, consider selecting by tax-point date and have your accountant confirm expense deduction periods and transaction classifications.

**Filing support limits:** XML generation covers the documented 2026–2027 cases for Czech resident individuals filing for themselves, using CZK/EUR documents. Advances, supplementary/subsequent filings, §76 coefficients, annual adjustments and most special regimes require accountant processing. Read the [supported-case matrix](docs/vat-filings.md#supported-case-matrix) and [explicit limitations](docs/vat-filings.md#corrections-and-explicit-limitations) before relying on an export. Some conditions depend on the user's confirmation and cannot be detected automatically.

## Quick Start

### Prerequisites

- Docker and Docker Compose installed

### Run

```bash
git clone https://github.com/yourusername/essential-invoice.git
cd essential-invoice
cp .env.example .env
# Edit .env - set JWT_SECRET and DB_PASSWORD
docker compose up -d
```

Access the application at `http://localhost:8080` and register your first user account.

### Kubernetes

```bash
cd helm-chart
helm install essential-invoice . \
  --namespace essential-invoice --create-namespace \
  --set jwtSecret=$(openssl rand -base64 32) \
  --set postgresql.auth.password=$(openssl rand -base64 16)
```

See [helm-chart/README.md](helm-chart/README.md) for full Helm configuration.

## Development

```bash
docker compose up -d db          # Start PostgreSQL
cd backend && bun install && bun run dev    # Backend (port 3001)
cd frontend && bun install && bun run dev   # Frontend (port 5173)
```

Set `CORS_ORIGIN=http://localhost:5173` in `.env` for local development.

See [docs/development.md](docs/development.md) for full setup, testing, and project structure.

## Documentation

| Document | Description |
|----------|-------------|
| [Architecture](docs/architecture.md) | Backend, frontend, Helm chart structure, integrations, security |
| [API Reference](docs/api-reference.md) | All REST API endpoints |
| [Configuration](docs/configuration.md) | Environment variables, SMTP, IMAP, AI setup |
| [Deployment](docs/deployment.md) | Docker, Helm/Kubernetes, backup & restore |
| [Development](docs/development.md) | Local setup, testing, project structure, contributing |
| [Troubleshooting](docs/troubleshooting.md) | Common issues and debugging |
| [Planned rate limiting](docs/planned-rate-limiting.md) | Deferred account quotas, proxy support, and session recovery |

## License

MIT License - See LICENSE file for details.

## Support

For issues and feature requests, please use the GitHub issue tracker.
