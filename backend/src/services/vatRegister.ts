import { strToU8, zipSync } from 'fflate';
import type { FilingReview, FilingSnapshot } from './vatFilingTypes';
import { placementInPeriod } from './vatPlacement';

const sheetNs = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const relNs = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const packageNs = 'http://schemas.openxmlformats.org/package/2006/relationships';
const content = 'application/vnd.openxmlformats-officedocument.spreadsheetml';

// Explicit inline strings preserve leading zeros in identifiers and never
// interpret a supplier name or a document number as a spreadsheet formula.
function row(cells: (string | number)[]) {
  return '<row>' + cells.map(value => {
    if (typeof value === 'number') return '<c><v>' + value + '</v></c>';
    const text = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return '<c t="inlineStr"><is><t xml:space="preserve">' + text + '</t></is></c>';
  }).join('') + '</row>';
}

export function vatRegister(snapshot: FilingSnapshot, review: FilingReview, en: boolean) {
  const sheets = en ? ['Invoices', 'Expenses'] : ['Faktury', 'Náklady'];
  const header = en
    ? ['Period', 'Document', 'Source number', 'Counterparty', 'VAT ID', 'Tax point', 'Currency',
      'Base', 'Recorded VAT', 'Total', 'Return rows', 'Control sections', 'EU codes', 'Status']
    : ['Období', 'Doklad', 'Evidenční číslo', 'Protistrana', 'DIČ', 'DUZP', 'Měna',
      'Základ', 'DPH na dokladu', 'Celkem', 'Řádky přiznání', 'Oddíly KH', 'Kódy SH', 'Stav'];
  const files: Record<string, Uint8Array> = {};
  const relevant = new Set(review.documents.map(d => d.id));
  const pending = new Set<string>();
  for (const issue of review.issues) {
    if (!issue.documentId) continue;
    relevant.add(issue.documentId);
    if (issue.severity === 'blocker' || issue.code === 'registration_candidate') pending.add(issue.documentId);
  }
  for (const [i, direction] of ['issued', 'received'].entries()) {
    const rows = [row(header)];
    for (const d of snapshot.documents) {
      if (d.direction !== direction || !relevant.has(d.id)) continue;
      const { rows: numbers, control, eu } = placementInPeriod(review, d.id, snapshot.profile?.status === 'payer');
      const included = numbers.length || control.length || eu.length;
      const status = pending.has(d.id) ? (en ? 'Check document' : 'Zkontrolovat doklad')
        : included ? (en ? 'Included' : 'Zahrnuto') : (en ? 'Excluded' : 'Nezahrnuto');
      rows.push(row([
        review.period, d.number, d.sourceNumber, d.clientName, d.metadata?.vatId || d.clientVatId,
        d.metadata?.taxPoint || '', d.currency, d.base, d.tax, d.total,
        ...[numbers, control, eu].map(values => pending.has(d.id) ? '' : values.join(', ')), status,
      ]));
    }
    files['xl/worksheets/sheet' + (i + 1) + '.xml'] = strToU8(
      `<worksheet xmlns="${sheetNs}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
      <cols><col min="1" max="3" width="21" customWidth="1"/><col min="4" max="4" width="32" customWidth="1"/><col min="5" max="14" width="21" customWidth="1"/></cols>
      <sheetData>${rows.join('')}</sheetData><autoFilter ref="A1:N${rows.length}"/></worksheet>`,
    );
  }
  files['[Content_Types].xml'] = strToU8(`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
    <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
    <Default Extension="xml" ContentType="application/xml"/>
    <Override PartName="/xl/workbook.xml" ContentType="${content}.sheet.main+xml"/>
    ${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${content}.worksheet+xml"/>`).join('')}</Types>`);
  files['_rels/.rels'] = strToU8(`<Relationships xmlns="${packageNs}"><Relationship Id="rId1" Type="${relNs}/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  files['xl/workbook.xml'] = strToU8(`<workbook xmlns="${sheetNs}" xmlns:r="${relNs}"><sheets>
    ${sheets.map((name, i) => `<sheet name="${name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`);
  files['xl/_rels/workbook.xml.rels'] = strToU8(`<Relationships xmlns="${packageNs}">
    ${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${relNs}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>`);
  return Buffer.from(zipSync(files));
}
