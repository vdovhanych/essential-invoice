import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import QRCode from 'qrcode';
import { getEurCzkRate } from './cnbExchangeRate';

vi.mock('./cnbExchangeRate', () => ({ getEurCzkRate: vi.fn() }));
import type { TDocumentDefinitions } from 'pdfmake/interfaces';
import * as dbInit from '../db/init';

// Mock database query
vi.mock('../db/init.js', () => ({
  query: vi.fn(),
}));

// Mock qrcode
vi.mock('qrcode', () => ({
  default: {
    toDataURL: vi.fn().mockResolvedValue('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='),
  },
}));

// Observe the renderer boundary without replacing document construction or PDF
// generation. Inspect a copy before pdfmake mutates its input during layout.
const pdfmake: { createPdf: (definition: TDocumentDefinitions) => { getBuffer: () => Promise<Uint8Array> } } = require('pdfmake');
// Select the promise overload (qrcode also exposes a callback overload).
const mockQRCode = vi.mocked(QRCode.toDataURL as (text: string, options: object) => Promise<string>);
let renderedContent: unknown;
function valuesForKey(value: unknown, key: string): unknown[] {
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([name, child]) => [
    ...(name === key ? [child] : []), ...valuesForKey(child, key),
  ]);
}
function renderedText(): string {
  return valuesForKey(renderedContent, 'text').flat().join(' ').replace(/\s+/g, ' ');
}

const mockQuery = vi.mocked(dbInit.query);

function makeInvoiceRow(overrides: Record<string, any> = {}) {
  return {
    id: 'inv-1',
    invoice_number: 'FV2024001',
    variable_symbol: '2024001',
    status: 'sent',
    currency: 'CZK',
    issue_date: new Date('2024-01-15'),
    due_date: new Date('2024-02-15'),
    delivery_date: new Date('2024-01-15'),
    subtotal: '10000.00',
    vat_rate: '21',
    vat_amount: '2100.00',
    total: '12100.00',
    notes: null,
    qr_payment_data: 'SPD*1.0*ACC:CZ6508000000192000145399*AM:12100.00*CC:CZK*MSG:Faktura FV2024001*X-VS:2024001',
    client_name: 'Test Klient s.r.o.',
    client_address: 'Testovací 123, Praha 1',
    client_ico: '12345678',
    client_dic: 'CZ12345678',
    user_name: 'Jan Novák',
    user_company_name: 'Novák IT',
    user_address: 'Dodavatelská 456, Brno',
    user_ico: '87654321',
    user_dic: 'CZ87654321',
    user_bank_account: '192000145399',
    user_bank_code: '0800',
    user_logo_data: null,
    user_logo_mime_type: null,
    ...overrides,
  };
}

function makeItemRows() {
  return [
    {
      description: 'Vývoj webové aplikace',
      quantity: '40',
      unit: 'hod',
      unit_price: '200.00',
      total: '8000.00',
      sort_order: 1,
    },
    {
      description: 'Konzultace',
      quantity: '10',
      unit: 'hod',
      unit_price: '200.00',
      total: '2000.00',
      sort_order: 2,
    },
  ];
}

const mockQueryResult = (rows: any[]) => ({
  rows,
  rowCount: rows.length,
  command: 'SELECT' as const,
  oid: 0,
  fields: [],
});

describe('generateInvoicePDF', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mockQRCode.mockResolvedValue('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==');
    renderedContent = undefined;
    const createPdf = pdfmake.createPdf.bind(pdfmake);
    vi.spyOn(pdfmake, 'createPdf').mockImplementation((definition) => {
      renderedContent = JSON.parse(JSON.stringify(definition.content));
      return createPdf(definition);
    });
  });

  afterEach(() => vi.restoreAllMocks());

  it('should return a valid PDF buffer starting with %PDF', async () => {
    mockQuery
      .mockResolvedValueOnce(mockQueryResult([makeInvoiceRow()]))
      .mockResolvedValueOnce(mockQueryResult(makeItemRows()));

    const { generateInvoicePDF } = await import('./pdfGenerator.js');
    const buffer = await generateInvoicePDF('inv-1', 'user-1');

    expect(buffer).toBeInstanceOf(Buffer);
    expect(renderedText()).toContain('FV2024001');
    expect(renderedText()).toContain('Test Klient s.r.o.');
    expect(renderedText()).toContain('Vývoj webové aplikace');
    expect(renderedText()).toContain('12 100,00');
    expect(renderedText()).toContain('192000145399/0800');
    expect(mockQuery).toHaveBeenNthCalledWith(1, expect.stringMatching(/WHERE i.id = \$1 AND i.user_id = \$2/), ['inv-1', 'user-1']);
    expect(buffer.subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('should generate PDF for CZK invoice with QR code', async () => {
    mockQuery
      .mockResolvedValueOnce(mockQueryResult([makeInvoiceRow()]))
      .mockResolvedValueOnce(mockQueryResult(makeItemRows()));

    const { generateInvoicePDF } = await import('./pdfGenerator.js');
    const buffer = await generateInvoicePDF('inv-1', 'user-1');

    expect(QRCode.toDataURL).toHaveBeenCalledExactlyOnceWith(makeInvoiceRow().qr_payment_data, expect.any(Object));
    expect(valuesForKey(renderedContent, 'image')).toHaveLength(1);
    expect(buffer.toString('latin1')).toContain('/Subtype /Image');
    expect(buffer).toBeInstanceOf(Buffer);
    expect(buffer.subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('should generate PDF for EUR invoice without QR code', async () => {
    mockQuery
      .mockResolvedValueOnce(mockQueryResult([makeInvoiceRow({ currency: 'EUR', qr_payment_data: 'stale-CZK-QR', exchange_rate: '25.1234', total_czk: '303993.14' })]))
      .mockResolvedValueOnce(mockQueryResult(makeItemRows()));

    const { generateInvoicePDF } = await import('./pdfGenerator.js');
    const buffer = await generateInvoicePDF('inv-1', 'user-1');

    expect(renderedText()).toContain('25.1234 CZK/EUR');
    expect(renderedText()).toContain('303 993,14');
    expect(renderedText()).toContain('52 759,14');
    expect(getEurCzkRate).not.toHaveBeenCalled();
    expect(QRCode.toDataURL).not.toHaveBeenCalled();
    expect(valuesForKey(renderedContent, 'image')).toEqual([]);
    expect(buffer.toString('latin1')).not.toContain('/Subtype /Image');
    expect(buffer).toBeInstanceOf(Buffer);
    expect(buffer.subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('rounds each recorded EUR VAT line to CZK before summing, as in ISDOC and KH', async () => {
    mockQuery.mockResolvedValueOnce(mockQueryResult([makeInvoiceRow({
      currency: 'EUR', exchange_rate: '24.321', subtotal: '0.48', vat_amount: '0.10', total: '0.58',
    })])).mockResolvedValueOnce(mockQueryResult(makeItemRows().map(item => ({
      ...item, quantity: '1', unit_price: '0.24', total: '0.24', vat_amount: '0.05',
    }))));
    const { generateInvoicePDF } = await import('./pdfGenerator.js');
    await generateInvoicePDF('inv-1', 'user-1');
    expect(renderedText()).toContain('2,44');
  });

  it('converts VAT separately on the actual tax point when the issue date differs', async () => {
    const row = makeInvoiceRow({
      currency: 'EUR', exchange_rate: '25', total_czk: '302500',
      delivery_date: new Date('2024-01-12T00:00:00'), issue_date: new Date('2024-01-15T00:00:00'),
    });
    mockQuery.mockResolvedValueOnce(mockQueryResult([row])).mockResolvedValueOnce(mockQueryResult(makeItemRows()));
    vi.mocked(getEurCzkRate).mockResolvedValueOnce({ rate: 24, rateDate: '2024-01-12' });
    const { generateInvoicePDF } = await import('./pdfGenerator.js');
    await generateInvoicePDF('inv-1', 'user-1');
    expect(getEurCzkRate).toHaveBeenCalledWith('2024-01-12');
    expect(renderedText()).toContain('50 400,00');
    expect(renderedText()).toContain('302 500,00');

    mockQuery.mockResolvedValueOnce(mockQueryResult([row])).mockResolvedValueOnce(mockQueryResult(makeItemRows()));
    vi.mocked(getEurCzkRate).mockResolvedValueOnce(null);
    await expect(generateInvoicePDF('inv-1', 'user-1')).rejects.toThrow('Missing EUR/CZK rate');
  });

  it('should generate PDF with notes', async () => {
    mockQuery
      .mockResolvedValueOnce(mockQueryResult([makeInvoiceRow({ notes: 'Děkujeme za spolupráci.' })]))
      .mockResolvedValueOnce(mockQueryResult(makeItemRows()));

    const { generateInvoicePDF } = await import('./pdfGenerator.js');
    const buffer = await generateInvoicePDF('inv-1', 'user-1');

    expect(renderedText()).toContain('Děkujeme za spolupráci.');
    expect(buffer).toBeInstanceOf(Buffer);
    expect(buffer.subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('omits legacy SVG logos while still generating an invoice', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [makeInvoiceRow({ qr_payment_data: null, user_logo_data: Buffer.from('<svg/>').toString('base64'), user_logo_mime_type: 'image/svg+xml' })] } as any);
    mockQuery.mockResolvedValueOnce({ rows: [] } as any);
    const { generateInvoicePDF } = await import('./pdfGenerator');
    const buffer = await generateInvoicePDF('inv-1', 'user-1');
    expect(valuesForKey(renderedContent, 'image')).toEqual([]);
    expect(buffer.subarray(0, 4).toString()).toBe('%PDF');
  });

  it('should generate PDF with logo', async () => {
    // 1x1 transparent PNG as base64
    const logoPng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    mockQuery
      .mockResolvedValueOnce(mockQueryResult([makeInvoiceRow({
        qr_payment_data: null,
        user_logo_data: logoPng,
        user_logo_mime_type: 'image/png',
      })]))
      .mockResolvedValueOnce(mockQueryResult(makeItemRows()));

    const { generateInvoicePDF } = await import('./pdfGenerator.js');
    const buffer = await generateInvoicePDF('inv-1', 'user-1');

    expect(valuesForKey(renderedContent, 'image')).toEqual([expect.stringMatching(/^data:image\/png;base64,/)]);
    expect(buffer.toString('latin1')).toContain('/Subtype /Image');
    expect(buffer).toBeInstanceOf(Buffer);
    expect(buffer.subarray(0, 5).toString()).toBe('%PDF-');
  });


  it.each([
    ['payer', '2027-01-14', 'standard', false],
    ['payer', '2027-01-15', 'standard', true],
    ['identified', '2027-01-15', 'eu_service', true],
    ['identified', '2027-01-15', 'standard', false],
  ])('uses the supplier ID applicable to %s on %s for %s', async (status, taxPoint, treatment, showId) => {
    const taxed = status === 'payer' && showId;
    mockQuery
      .mockResolvedValueOnce(mockQueryResult([makeInvoiceRow({
        issue_date: new Date('2027-01-20'), delivery_date: new Date(taxPoint + 'T00:00:00'),
        user_vat_payer: status === 'payer', vat_filing_status: status, vat_effective_from: '2027-01-15',
        vat_rate: taxed ? '21' : '0', vat_amount: taxed ? '2100' : '0', total: taxed ? '12100' : '10000',
        qr_payment_data: null,
      })]))
      .mockResolvedValueOnce(mockQueryResult(makeItemRows().map(i => ({ ...i, vat_treatment: treatment }))));
    const { generateInvoicePDF } = await import('./pdfGenerator.js');
    await generateInvoicePDF('inv-1', 'user-1');
    expect(renderedText().includes('CZ87654321')).toBe(showId);
    expect(renderedText().includes('Neplátce DPH')).toBe(!showId);
    if (treatment === 'eu_service') expect(renderedText()).toContain('daň odvede zákazník');
  });

  it('omits supplier VAT identification and tax rows for a non-VAT payer', async () => {
    mockQuery
      .mockResolvedValueOnce(mockQueryResult([makeInvoiceRow({
        user_vat_payer: false, vat_rate: '0', vat_amount: '0', total: '10000.00', qr_payment_data: null,
      })]))
      .mockResolvedValueOnce(mockQueryResult(makeItemRows()));
    const { generateInvoicePDF } = await import('./pdfGenerator.js');
    await generateInvoicePDF('inv-1', 'user-1');
    expect(renderedText()).toContain('Neplátce DPH');
    expect(renderedText()).not.toContain('CZ87654321');
    expect(renderedText()).not.toContain('DPH (');
    expect(renderedText()).toContain('CZ12345678'); // customer's identification remains
    expect(renderedText()).toContain('10 000,00');
  });

  it('still renders payment details on QR failure and retries QR on the next invoice', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mockQRCode.mockRejectedValueOnce(new Error('QR unavailable'));
    const { generateInvoicePDF } = await import('./pdfGenerator.js');
    for (const qrAvailable of [false, true]) {
      mockQuery
        .mockResolvedValueOnce(mockQueryResult([makeInvoiceRow()]))
        .mockResolvedValueOnce(mockQueryResult(makeItemRows()));
      const buffer = await generateInvoicePDF('inv-1', 'user-1');
      expect(buffer.subarray(0, 5).toString()).toBe('%PDF-');
      expect(renderedText()).toContain('192000145399/0800');
      expect(renderedText()).toContain('12 100,00');
      expect(valuesForKey(renderedContent, 'image')).toHaveLength(qrAvailable ? 1 : 0);
    }
    expect(QRCode.toDataURL).toHaveBeenCalledTimes(2);
  });

  it('should throw when invoice is not found', async () => {
    mockQuery.mockResolvedValueOnce(mockQueryResult([]));

    const { generateInvoicePDF } = await import('./pdfGenerator.js');
    await expect(generateInvoicePDF('missing', 'user-1')).rejects.toThrow('Invoice not found');
    expect(mockQuery).toHaveBeenCalledTimes(1);
    expect(pdfmake.createPdf).not.toHaveBeenCalled();
    expect(QRCode.toDataURL).not.toHaveBeenCalled();
  });
});

describe('server invoice renderer compatibility', () => {
  const fixture = {
    id: 'synthetic', invoiceNumber: 'TEST-000123', variableSymbol: '000123', status: 'draft',
    currency: 'CZK', issueDate: new Date(2026, 9, 26), dueDate: new Date(2026, 10, 9),
    deliveryDate: new Date(2026, 9, 26), subtotal: 1500, vatRate: 21, vatAmount: 270, total: 1770,
    notes: 'Žluťoučký kůň — testovací faktura', qrPaymentData: 'SPD*1.0*ACC:CZ6508000000192000145399*AM:1770.00*CC:CZK',
    exchangeRate: null, totalCzk: null, clientName: 'Příjemce Test', clientAddress: 'Praha',
    clientIco: '', clientDic: '', userName: 'Dodavatel Test', userCompanyName: 'Test s.r.o.',
    userAddress: 'Brno', userIco: '', userDic: '', userVatPayer: true,
    userBankAccount: '192000145399', userBankCode: '0800', userLogoDataUrl: null, language: 'cs',
    items: [
      { description: 'Služba základní', quantity: 1, unit: 'ks', unitPrice: 1000, total: 1000, vatRate: 21, vatAmount: 210 },
      { description: 'Služba snížená', quantity: 1, unit: 'ks', unitPrice: 500, total: 500, vatRate: 12, vatAmount: 60 },
    ],
  };

  it('renders embedded fonts and QR images without a Web Worker', async () => {
    const { renderInvoicePDF } = await import('./pdfGenerator.js');
    vi.stubGlobal('Worker', undefined);
    try {
      const buffer = await renderInvoicePDF(fixture);
      expect(buffer.subarray(0, 5).toString()).toBe('%PDF-');
      expect(buffer.length).toBeGreaterThan(1000);
      expect(buffer.toString('latin1')).toContain('/FontFile2');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each(['/synthetic-denied-logo.png', 'https://example.invalid/synthetic-logo.png'])(
    'rejects non-embedded logo resource %s', async userLogoDataUrl => {
      const { renderInvoicePDF } = await import('./pdfGenerator.js');
      await expect(renderInvoicePDF({ ...fixture, userLogoDataUrl })).rejects.toThrow(/denied by resource access policy/);
    },
  );
});
