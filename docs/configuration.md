# Configuration

## Environment Variables

Copy `.env.example` to `.env` in the project root and configure:

| Variable | Default | Description |
|----------|---------|-------------|
| `DB_HOST` | `db` | PostgreSQL host for production Compose. Use `localhost` for direct Bun development. The default Compose backend always uses the `db` service. |
| `DB_PORT` | `5432` | Host port published by the default Compose stack. Its backend connects internally on 5432. Direct Bun and production Compose use this value as the connection port. |
| `DB_NAME` | `essential_invoice` | Database name |
| `DB_USER` | `postgres` | Database user |
| `DB_PASSWORD` | `postgres` | Database password |
| `JWT_SECRET` | - | JWT signing secret (required, at least 16 characters — the server refuses to start without it). Generate with `openssl rand -hex 32` |
| `ENCRYPTION_KEY` | - | AES-256 key for encrypting secrets at rest (required, 64-char hex). Generate with `openssl rand -hex 32` |
| `CORS_ORIGIN` | `http://localhost:5173` (dev) / `http://localhost:8080` (Docker) | Allowed CORS origins (comma-separated) |
| `BACKEND_PORT` | `3001` | Backend API port |
| `FRONTEND_PORT` | `80` | Frontend web port |
| `EMAIL_POLLING_INTERVAL` | `600` | Email check interval (seconds, default 10 minutes) |
| `EMAIL_FETCH_TIMEOUT` | `120` | Hard timeout for a single user's IMAP fetch (seconds). Prevents a stuck IMAP connection from blocking future polls |
| `IMAP_ALLOW_INSECURE_TLS` | `false` | Set to `true` to accept IMAP servers with self-signed/invalid TLS certificates. By default certificates are verified |
| `RECURRING_INVOICE_INTERVAL` | `86400` | Recurring invoice generation check interval (seconds, default 24 hours) |
| `FRONTEND_URL` | `http://localhost:8080` | Frontend URL for email links (password reset) |
| `GLOBAL_SMTP_HOST` | - | Global SMTP server host (enables system emails) |
| `GLOBAL_SMTP_PORT` | `587` | Global SMTP server port |
| `GLOBAL_SMTP_USER` | - | Global SMTP username |
| `GLOBAL_SMTP_PASSWORD` | - | Global SMTP password |
| `GLOBAL_SMTP_SECURE` | `false` | Use TLS for global SMTP |
| `GLOBAL_SMTP_FROM_EMAIL` | - | Sender email for system emails |
| `GLOBAL_SMTP_FROM_NAME` | `essentialInvoice` | Sender name for system emails |

## Request limits and proxies

The API currently allows **1,000 requests per IP per 15 minutes**, increased from 100 as an interim measure for small installations. The global limiter runs before authentication; `/api/health` is excluded. Login also has a 10-request limit and forgot-password a 5-request limit, each per IP per 15 minutes. Successful login requests count toward the login limit too. HTTP 429 is temporary throttling, not a permanent ban. Counters are in memory per backend process, so restarts reset them and replicas have separate counters.

Express currently uses a fixed `trust proxy` value of `1`. There is no supported `TRUST_PROXY` environment variable or Helm setting. Users whose requests resolve to the same IP share the allowance; increasing it does not fix client-IP detection. The bundled Helm ingress routes `/api` directly to the backend, but Cloudflare, additional proxies, and ingress header handling can change which address Express sees.

Proxy-aware limits, separate account quotas, and session recovery after temporary failures are **planned**, not implemented. See [the implementation plan](planned-rate-limiting.md) for the proposed design and verification criteria.

## Language / Localization

The application supports Czech (`cs`, default) and English (`en`). Each user's language preference is stored in the `users.language` column and can be changed on the Profile page.

The preference affects:
- All frontend UI text (via react-i18next)
- Generated PDF invoices (labels, footer text)
- Email templates (invoice emails, welcome email, password reset)
- Date and currency formatting

The `GET /auth/me` endpoint returns the `language` field; `PUT /auth/me` accepts it to update the preference.

## SMTP Configuration (In-App)

Configure per-user email sending in Settings > Email (SMTP):
- SMTP Host (e.g., `smtp.gmail.com`)
- Port (typically 587 for TLS, 465 for SSL)
- Username and password
- Sender email and name

## IMAP Configuration (In-App)

Configure bank notification receiving in Settings > Email (IMAP):
- IMAP Host (e.g., `imap.gmail.com`)
- Port (typically 993 for TLS)
- Username and password
- Bank notification email filter (e.g., `noreply@airbank.cz`)

## AI Features (Optional)

AI features work with [OpenRouter](https://openrouter.ai) by default, and OpenAI is also allowed; other OpenAI-compatible endpoints require explicit deployment approval. Each user configures their own API key:

1. Get an API key from [https://openrouter.ai/settings/keys](https://openrouter.ai/settings/keys)
2. Log in to Essential Invoice
3. Go to Settings (Nastavení)
4. Find the "AI Features" section
5. Enter your API key and save

Optional fields:
- **API base URL** — choose an operator-approved endpoint (OpenAI and OpenRouter are enabled by default). Leave empty to use OpenRouter (`https://openrouter.ai/api/v1`).
- **Model** — model identifier at your provider. Leave empty to use `openai/gpt-5.6-luna`. When using OpenRouter, the tax advisor automatically appends the `:online` suffix so answers use live web search; on other providers no web search is added.

Once configured, AI features become available:
- Tax advisor chatbot accessible from the AI assistant button, personalized with your VAT payer status, paušální daň settings, and current-year revenue
- "Fill form from document" on the expense form — extracts supplier, dates, amounts, and VAT from an uploaded invoice/receipt (PDF or photo; requires a vision-capable model such as the default `openai/gpt-5.6-luna`)
- "Draft payment reminder" in the invoice send dialog for sent/overdue invoices — drafts a polite reminder email in your language that you can edit before sending

## VAT filing configuration

No additional runtime environment variables, tax-authority credentials or background jobs are required. Configure the registered individual taxpayer identity, VAT status, effective date, office/branch and filing frequency in **VAT → Taxpayer**. For first-time setup you can also use **Profile → Company details**. Per-document classification, receipt dates, deduction decisions and reviewed tax conversion rates are configured in that workspace. These are separate from SMTP/IMAP/AI settings. A saved registration controls the company VAT setting. Enter its actual effective date and verify the invoice DIČ separately in **Profile → Company details**. Future registrations take effect on their start date in Prague. Review recurring templates before then.

Official XSD/code-list versions are bundled, not fetched at export time. Updating their supported period requires a reviewed application release. The existing CNB service can supply a daily EUR rate on demand. XML, personal tax identifiers and snapshots live in PostgreSQL: protect backups, restrict database access and keep request bodies/parser diagnostics out of logs. [Supported scope](vat-filings.md).

### AI provider destinations

By default only `https://openrouter.ai/api/v1` and `https://api.openai.com/v1` are allowed. All AI requests reject HTTP redirects. To enable a custom/local OpenAI-compatible model, the deployment operator must set `AI_ALLOWED_BASE_URLS` to its exact base URL (comma-separated for multiple destinations), for example `http://ollama:11434/v1`. For Helm use `backend.env.AI_ALLOWED_BASE_URLS`. The same explicit opt-in is required in development. Never add untrusted hosts: each listed destination is reachable from the backend and receives the user's API key and prompt. This is an exact endpoint allowlist, not a private-network blocker.

Existing custom settings are retained but cannot make requests until the operator allows that endpoint or the user selects a built-in provider. There is no automatic fallback that would send the old provider's key or documents to a different provider. Deploy frontend and backend together; Settings exposes only the operator-approved choices.
