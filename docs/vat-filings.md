# Czech VAT filing XML

The VAT filing workspace at `/vat-filings` prepares XML for manual import, checking and submission in MOJE daně / EPO. An export is never a submission. This is a bounded implementation for Czech individual freelancers, with explicit transaction review, local XSD validation and immutable saved versions.

## How to use

1. Open **Settings → Exports → VAT filings** (Czech: **Podání DPH**). This card is shown for VAT payers and users whose saved taxpayer status is **identified person**. Ordinary nonpayers still have the accountant ZIP export. To configure registration for the first time, including identified-person status, use **Profile → Company details → VAT registration and identified person settings**. Taxpayer setup and saved history remain accessible directly at `/vat-filings`.
2. The first visit opens **Taxpayer**, prefilled from the existing user name, DIČ, email, VAT-payer flag and recognizable Czech address. Saved filing values are preserved, and the original free-form address remains visible for checking. Explicitly confirm registration status, effective date, monthly/quarterly frequency, registered personal identity, tax office/branch, address, contact email and current CZ-NACE activity code. A sole trader's VAT ID uses the assigned personal tax identifier, not their IČO. Saving status synchronizes the existing VAT-payer flag without replacing unrelated profile fields.
3. In **Documents**, review each transaction's country, VAT ID, business/consumer status, tax classification, document kind and actual tax point. Received documents additionally need receipt date and an explicit deduction decision. For a standard full deduction enter the CZK amount and claim period. For proportional deductions, capital assets or registration claims the server calculates the amount when you save. Unknown historical classifications are not treated as domestic by default.
4. Enter supplier-recorded bases and VAT by rate for expenses. Their amounts must match the historical totals. The workspace saves an edited breakdown and its reviewed tax metadata together in one transaction, preserving those totals; correct erroneous amounts in the source expense editor. The expense creation/editing form also supports mixed rates and recorded-tax rounding.
5. For EUR, confirm a tax-point exchange rate. **Get CNB rate** reuses the existing CNB cache/service. The reviewed filing rate is separate from the dashboard's issue-date conversion. Compare converted amounts with the actual VAT evidence, especially Czech VAT stated by a supplier on an EUR document.
6. In **Period review**, select the year (if more than one is available) and a month or quarter. Only periods that include or follow registration can be selected. The date range reflects the chosen form. Use the arrow keys to move between periods or select one directly, then **Calculate and validate**. Review applicability, contributing documents, blockers, warnings, return rows/statement sections and cross-form comparisons. Resolve blockers through the linked records.
7. **Save new version and download XML** validates again and saves the exact XML and snapshots transactionally. Import the XML into EPO and review it there. Use **Saved versions** to inspect or download previous bytes; regeneration always creates a new version.

## First return and asset purchases

1. Set the actual effective date from your registration decision. Use monthly filing in the year you become a payer. The VAT-payer flag changes as soon as you save the profile. The workspace suggests the latest completed period or the first registration month if that is later.
2. Review sales from 1 January through the day before registration. Mark ordinary domestic sales without VAT as **Nonpayer domestic**. The first return reports them on both rows 50 and 51 under §79(7), outside the §76 coefficient. Other pre-registration sales in that year require separate review. Check that the ledger covers **all** relevant supplies.
3. For each eligible earlier domestic purchase, confirm the supplier, tax point, receipt and deduction. Select the §79 basis to confirm business property at registration. The app suggests unconfirmed VAT purchases within the previous 12 months without claiming them. For older inputs to unfinished assets, open the relevant documents yourself. Confirm the right to deduct, possession of valid evidence and absence of duplicate refund entitlement. Choose **No deduction** for ineligible purchases.
4. Choose **Full** for wholly business use. For mixed business/private use, enter the §75 business percentage rounded up to a whole percent (1–99). A single percentage applies to the whole document. Review the saved amount and check actual use at year end.
5. For a fixed asset, also choose the asset category and enter the date put into use. Use one consistent date and category for all eligible components. Review the underlying asset register for completeness. The app does not link components across invoices.

For registration on **15 January 2027**, select **January 2027**. The return carries the month and dates 15–31 January. The control statement and services statement keep whole-month headers. Regular VAT entries start on 15 January inclusive. An eligible registration deduction goes to row 45 only in January, without an entry in KH. An ordinary post-registration purchase goes to rows 40/41 and KH in the chosen claim period.

For example, suppose a qualifying car with CZK 210,000 input VAT on CZK 1,000,000 was acquired and put into use in December 2026. At 100% business use, the January registration deduction is four remaining fifths, CZK 168,000 on row 45. Row 47 reports the CZK 1,000,000 base and CZK 210,000 input VAT once. It adds nothing to the deduction. If the car was acquired and put into use earlier in January 2027 before registration, the five-year window still has all five years remaining.

## Verified sources and applicability

Reviewed **28 December 2026** for 2026 and 2027 monthly and calendar-quarter periods. Check new statutory rules, form structures, code lists and fixtures before adding another year.

| Filing | Export structure | Published | Bundled validation XSD | Instructions |
| --- | --- | --- | --- | --- |
| Přiznání k DPH, `DPHDP3` | `03.01.04` | 11 August 2026 | `03.01.03` | 25 5412, versions 22 and 23 |
| Kontrolní hlášení, `DPHKH1` | `03.01.17` | 20 November 2026 | `03.01.14` | EPO structure, KH instructions and 2027 update |
| Souhrnné hlášení, `DPHSHV` | `02.01.05` | 11 August 2026 | `02.01.04` | 25 5525, version 7 |

The validation rules of the three bundled files matched the published XSDs after excluding annotations, whitespace between tags and namespace declaration order. The manifest distinguishes export versions from the unchanged, checksummed XSD snapshots. Saved validation records the local XSD version. A4 and B2 continue to use `zdph_44="N"` for ordinary transactions. The additional 2027 correction codes are outside the supported cases. The bundled code lists remain September 2026 snapshots. Verify the office, branch and activity in EPO.

Primary sources:

- [2027 form register](https://financnisprava.gov.cz/cs/dane/danove-tiskopisy?rok=2027), [GFŘ 2027 changes including §74b and passenger cars](https://financnisprava.gov.cz/assets/cs/prilohy/d-seznam-dani/Informace_zmeny_oblast_DPH_01012027.pdf), [2027 KH corrections](https://financnisprava.gov.cz/cs/dane/dane/dan-z-pridane-hodnoty/kontrolni-hlaseni-dph/aktuality/2026/informace-ke-zmenam-ve-vykazovani-udaju).
- [VAT Act in 2027](https://www.zakonyprolidi.cz/cs/2004-235/zneni-20270101), especially §§73, 75, 78–79 and 99a. [GFŘ guidance on first-period turnover](https://financnisprava.gov.cz/cs/dane/dane/dan-z-pridane-hodnoty/informace-stanoviska-a-sdeleni/informace-ke-zmenam-v-oblasti-dph-od-01012025/povinnosti-nove-registrovanych-platcu-dph) and [KH methodology on first registrations](https://financnisprava.gov.cz/assets/cs/prilohy/d-placeni-dani/Metodicka_informace_k_vyplneni_KH_k_27_4_2023.pdf).

- [EPO structure register](https://mojedane.gov.cz/dpr/adis/idpr_pub/epo2_info/popis_struktury_seznam.faces).
- [VAT return structure and field/row descriptions](https://adisspr.mfcr.cz/dpr/adis/idpr_pub/epo2_info/popis_struktury_detail.faces?zkratka=DPHDP3).
- [Control statement structure and field/section descriptions](https://adisspr.mfcr.cz/dpr/adis/idpr_pub/epo2_info/popis_struktury_detail.faces?zkratka=DPHKH1).
- [Recapitulative statement structure](https://adisspr.mfcr.cz/dpr/adis/idpr_pub/epo2_info/popis_struktury_detail.faces?zkratka=DPHSHV).
- [2026 return instructions, version 22](https://financnisprava.gov.cz/assets/tiskopisy/5412_22.pdf); [2026 SH instructions, version 7](https://financnisprava.gov.cz/assets/tiskopisy/5525_7.pdf).
- [Current KH instructions and amendments](https://financnisprava.gov.cz/cs/dane/dane/dan-z-pridane-hodnoty/kontrolni-hlaseni-dph/soubory-ke-stazeni); [KH grouping examples and deduction-period explanations](https://financnisprava.gov.cz/cs/dane/dane/dan-z-pridane-hodnoty/kontrolni-hlaseni-dph/caste-dotazy-a-odpovedi).
- [Who files KH](https://financnisprava.gov.cz/cs/dane/dane/dan-z-pridane-hodnoty/kontrolni-hlaseni-DPH/kdo-podava-kontrolni-hlaseni); [KH frequency](https://financnisprava.gov.cz/cs/dane/dane/dan-z-pridane-hodnoty/kontrolni-hlaseni-dph/kdy).
- [SH services and frequency](https://financnisprava.gov.cz/cs/dane/dane/dan-z-pridane-hodnoty/informace-stanoviska-a-sdeleni/souhrnna-hlaseni/podavani-souhrnneho-hlaseni-od-roku-2010-a-dale).
- [EPO code-list interface](https://mojedane.gov.cz/dpr/adis/idpr_pub/epo2_info/rozhrani_ciselniku.faces). Bundled lists contain offices, office branches, countries, activities and domestic reverse-charge codes. CZ-NACE codes changed for 2026; validity is checked, not just numeric format. Some queries are capped at 300 entries: the complete activity list must use `C=okec` without the limiting `M` parameter.

Unmodified official XSDs, a source/version/SHA-256 manifest and code-list snapshots live in `backend/src/services/vatSchemas/`. Their field names, including historically named attributes such as `obrat23` and `obrat5`, are retained exactly; these names do not imply current tax rates of 23% or 5%.

## Supported-case matrix

All cases require ordinary positive documents and explicit classification. A single registration start is supported. Mixed **rates** are supported; mixed **tax regimes on one document** are unsupported. Use the `unsupported` classification for such documents; validation also rejects issued line treatments that conflict with the selected classification. Only CZK and EUR documents are supported; EUR requires an explicitly reviewed conversion to CZK.

| Case | Taxpayer | Return rows | KH | SH | Selection |
| --- | --- | --- | --- | --- | --- |
| Domestic sales, ordinary 21% / 12% | Payer | 1 / 2 | A4 / A5 | None | Confirmed tax point |
| Domestic purchases, full or §75 proportional deduction | Payer | 40 / 41 | B2 / B3 | None | Explicit claim period after receipt/tax-point conditions |
| Eligible domestic inputs held at registration (§79(1) or (2)) | Payer | 45 | None | None | First return only |
| Fixed assets with deduction entitlement | Payer | 47 (information only) | No additional entry | None | Period put into use, or first return for assets already in use |
| Earlier domestic nonpayer sales in registration year | Payer | 50 and 51 | None | None | First return only |
| Domestic purchases, no deduction | Payer or identified person | No deduction | No input entry | None | Retained for review; never assumed deductible |
| Domestic construction supplied, code 4 (§ 92e) | Both parties Czech payers | 25 | A1 | None | Confirmed tax point |
| Domestic construction received, code 4, 21% / 12% | Both parties Czech payers | 10 / 11; full or §75 same-period deduction 43 / 44 if eligible | B1 | None | Liability at tax point; optional full or §75 deduction in that same period |
| EU B2B services supplied (§ 9(1)), taxable by recipient, not exempt in destination | Payer or identified person | 21 for payer | None | Code 3, grouped per country/VAT ID | Confirmed service tax point |
| EU B2B services received from EU VAT-registered supplier, taxable at Czech 21% | Payer or identified person | 5; payer's full or §75 same-period deduction 43 if eligible | A2 for payer; no KH for identified person | None | Liability at tax point; optional full or §75 same-period deduction for payer |
| Ordinary domestic activity of nonpayer / identified person | Nonpayer or identified person | No ordinary filing | None | None | Explicit `nonpayer_domestic`; no charged output VAT or deductions |
| Empty period | Payer | Zero return | No KH | No SH | Registered period |

For natural persons, KH follows the VAT return frequency. For the supported **services-only** EU supplier, SH follows the payer's return frequency. Identified persons use monthly periods, have no deduction entitlement, never file KH, and generate a return only when they incur a liability. They may need SH without a return. Northern Ireland (`XI`) is not treated as an EU services destination.

Domestic A4/B2 detail is selected strictly **above CZK 10,000 including VAT**. Exactly CZK 10,000 is A5/B3. Ordinary sales to consumers belong to A5 even above the threshold; business sales above it require a Czech VAT ID. The gross document amount before any business-use reduction determines the boundary. For §75, B2 sets `pomer="A"` and B2/B3 report the reduced base and VAT. Mixed rates stay in one statement row. Detail rows require the original evidential number, correct dates and counterparty VAT ID. This implementation additionally requires a document number for all supported documents, including purchases aggregated in B3.

## Amounts, periods and reconciliation

- Source totals and supplier-recorded tax are never recomputed from VAT rates for ordinary domestic input VAT. Expense breakdown sums must exactly match the stored amount/VAT/total. Issued allocated line tax is preserved and grouped by rate.
- CZK filing amounts use two-decimal recorded values. EUR conversion uses the explicitly reviewed tax-date rate, with base and recorded tax converted separately per rate. A daily CNB rate may have an earlier publication date at weekends/holidays; it is the rate applicable on the selected tax date. Fixed/alternative recorded rates must be verified by the user against their tax records. Do not reuse dashboard or accountant-pack totals as a filing calculation.
- Reverse-charge acquisitions have zero supplier-charged tax. The calculation derives Czech self-assessment from each converted base and its confirmed Czech rate. A2 and B1 always report the full liability. Only the deduction on rows 43/44 uses the business share. For ordinary full deductions the entered CZK amount must equal eligible tax. No deduction requires zero and an empty claim period.
- §75 applies the confirmed percentage to converted base and VAT separately per rate, rounded to haléře. Ordinary proportional claims must fall within the first eligible calendar year after accounting for receipt. A full claim can cross from 2026 to 2027.
- §79(1) uses the 12 months immediately before registration. §79(2) allows inputs to an unfinished fixed asset within 60 months if it entered use in the previous 12 months or will do so on or after registration. Both require business property at registration. For assets, row 45 uses the remaining calendar years including the registration year, out of five or ten as applicable. Row 47 uses the §75 share before the remaining-year adjustment. Acquisition year is taken from the date put into use. Different acquisition years and complex transitions require review.
- Row 45 feeds rows 46 and 63. Rows 47, 50 and 51 are excluded from payable and refundable VAT. No automatic registration claims are made on unconfirmed documents.
- The return emits whole-CZK row amounts (nearest whole crown after aggregation), then computes 46, 62, 63, 64 and 65 from the displayed rows. The XSD requires integer amounts. KH retains two decimals as permitted by its instructions. SH totals are grouped before rounding **up** to whole CZK as required by instructions version 7. SH and row 21 need not be identical after their different rounding operations.
- Reconciliation compares exact pre-whole-crown values of rows 1/2, 40/41, 10/11, 25 and 5 with the corresponding KH sections, and row 21 with SH code 3 before SH rounding. XML, review and comparisons all use the same calculation result. Reconciliation mismatches block all downloads.
- Unknown earlier records within the confirmed registration remain in the review queue. A source fingerprint detects changes in amounts, lines, counterparties, dates or payment state. Unreviewed records block instead of disappearing. Drafts are excluded with a warning; cancelled issued documents block pending a correction workflow.
- Issued advance payments also select the receipt period, even when the supply date is in a later month or quarter. They block XML generation for accountant review; the future supply is not added to that period's ordinary rows. Positive linked payments with unknown dates remain blocked until their dates are corrected.

## Corrections and explicit limitations

`original` maps to return/KH `B` and SH `R`. `replacement` maps to return/KH `O`: it replaces the entire original filing before its ordinary deadline. Generation after that deadline is blocked (25th of the next month, advanced over weekends and Christmas public holidays); the review still warns that the user must confirm the actual filing circumstances in EPO. A saved export is not evidence of a prior submission.

SH has no equivalent replacement mode. SH subsequent (`N`, cancellation/replacement rows), supplementary VAT returns (`D` / `E`, differences from the last assessed liability), subsequent KH (`N` / `E`, discovery date or tax-authority notice) and tax document corrections are explicitly unsupported. Do not pass a regenerated ordinary export off as one of these corrections.

The following require accountant processing and are not mapped to ordinary rows: advance/deposit and settlement documents; credit/debit notes and bad-debt corrections; §76 coefficients and year-end corrections, split-use percentages on one invoice, §79(3)–(5), capital-goods adjustments and vehicle deduction caps, unpaid-invoice deduction reversals; imports/exports; intra-EU goods, triangulation/call-off stock; third-country services; exempt/zero-rate domestic supplies; OSS/IOSS/SME regimes; investment gold, margin schemes, real-estate special cases and reverse-charge codes other than construction code 4. The form's `unsupported` classification and special document kinds retain these as actionable blockers.

The §74b overdue check covers domestic full and proportional deductions, including delayed claims. This check excludes EU-service and domestic reverse-charge purchases. Payment is assessed at the end of the third month after the due-date month for supplies from 2027 and the sixth for earlier supplies. Quarterly payers have through the containing quarter's end. A later payment does not clear a historical blocker: the adjustment period through the repayment period remains blocked because both deduction reversal and subsequent restoration require accountant processing. Periods after repayment are not blocked by that expense. A paid expense with a missing/invalid payment date remains flagged for review. See [GFŘ guidance, pages 2–3](https://financnisprava.gov.cz/assets/cs/prilohy/d-seznam-dani/Informace_k_paragrafu_74b_ZDPH.pdf).

For a selected passenger car put into use before 2027, input tax above CZK 420,000 blocks export for manual review. The cap does not apply to cars put into use from 2027. Review transitional and multi-invoice cases separately.

Only Czech resident **individuals filing for themselves** are supported. Legal entities, groups, representatives, nonresident identities, deregistration, multiple status changes and prior identified-person liabilities are outside scope. A period entirely before the effective date is blocked. Residency, representation and complete registration history are not modeled, so the app cannot automatically detect every out-of-scope taxpayer situation. The user must confirm these conditions before using the workspace. Nonpayer special liabilities are not implemented. Ordinary claims originating before 2026 and split claims across periods are unsupported. The §79 windows can include earlier documents at supported rates. The app cannot detect transactions never entered into it: complete the ledger and disclose special cases rather than selecting an ordinary classification to bypass a blocker.

VAT ID checks validate format and applicable local checksum rules; they do not query VIES or confirm actual registration. A blocker-free review or successful XSD validation does not establish that the user's classification, deduction entitlement or ledger is complete and correct. Import and check the XML in EPO before submission, and use an accountant for cases outside the supported matrix.

AI expense extraction returns a single rate, not a supplier-recorded mixed-rate breakdown. Existing mixed-rate amounts and currency are preserved with a notice; review them manually. Single-rate extraction refreshes the breakdown when amount or rate changes and preserves recorded rounding when both are unchanged. Extraction does not confirm tax classification or deduction eligibility.

## Persistence and security

Migrations in `db/init.ts` add nullable taxpayer/document JSON metadata and expense VAT breakdowns. Historical expenses receive exactly one bucket with their recorded rate, base and tax. No classification, tax point, deduction decision or claim period is inferred. Existing document totals are unchanged. The extra `eu_service` issued/recurring line treatment has zero supplier VAT and stays distinct from domestic reverse charge in PDF and ISDOC output.

Versions persist the taxpayer/document snapshot, snapshot hash, period/type/mode, schema version, calculated rows/sections, issues, reconciliation, local XSD result and exact UTF-8 XML. Creation and review use repeatable-read transactions. A stale preview hash produces HTTP 409; validation blockers produce 422. Every select/update/download scopes ownership to the authenticated user, including joins. A PostgreSQL trigger rejects version updates. There is no version update/delete API; deleting the owning account still cascades as part of account erasure. Versions deliberately have no submitted status. Database administrator actions are outside this immutability boundary.

The snapshot currently contains the user's normalized ledger, including documents outside the chosen period, so source changes can conservatively mark an export as changed even when totals are unaffected. Binary attachments and credentials are excluded. Saved versions survive source document deletion. All downloads use the stored XML rather than recalculating it. These records contain personal tax identifiers: include them in protected database backups and do not enable request-body or XML/parser-error logging.

## Validation evidence

The automated suites validate representative domestic, mixed-rate, reverse-charge and EU cases against the actual bundled XSDs using `xmllint-wasm` (libxml2). Runtime checks use the same validator, with no tax-authority calls. Source/schema manifests and fixtures should be reviewed together when rules change.

The 2027 cases have automated offline XML checks only. The previous EPO import/check used synthetic data on 8 September 2026; see the final verification notes in this repository's development documentation. Synthetic identifiers are not proof of registration, and EPO import acceptance is not tax-authority acceptance of a submitted filing. No submission was performed. Every saved version retains `epoImportVerified: false`: the application does not call EPO to validate that particular user's export.
