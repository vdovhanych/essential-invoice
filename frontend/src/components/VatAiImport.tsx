import { useLayoutEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Sparkles } from 'lucide-react';
import { useAI } from '../context/AIContext';
import { api } from '../utils/api';
import type { FilingDocument, TaxBucket } from '../types/vatFiling';
import { vatSuggestion, type VatSuggestion } from '../utils/expenseVatSuggestion';

interface Props {
  document: FilingDocument;
  busy: boolean;
  action: (work: () => Promise<void>) => Promise<void>;
  onImport: (suggestion: VatSuggestion, breakdown: TaxBucket[] | null) => void;
}

export default function VatAiImport({ document, busy, action, onImport }: Props) {
  const { t } = useTranslation('vat');
  const { aiStatus, extractExpense } = useAI();
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  if (!aiStatus?.available || aiStatus.features?.expenseExtraction === false) return null;

  async function readAttachment() {
    const { fileData, fileMimeType, fileName } = await api.get('/expenses/' + document.id);
    if (!active.current) return;
    if (!fileData || !fileMimeType) throw new Error('ai_failed');
    const data = await extractExpense(fileData, fileMimeType, fileName).catch(() => {
      throw new Error('ai_failed');
    });
    if (!active.current) return;
    // Never use the attachment to change the booked amounts or the document identity.
    if (data.checkAmounts || (data.currency && data.currency !== document.currency) ||
        (data.amount != null && data.amount !== document.base) ||
        (data.total != null && data.total !== document.total) ||
        (data.vatAmount != null && data.vatAmount !== document.tax) ||
        (data.supplierInvoiceNumber && document.sourceNumber && data.supplierInvoiceNumber !== document.sourceNumber)) {
      throw new Error('ai_mismatch');
    }
    onImport(vatSuggestion(data), data.vatBreakdown);
  }
  return (
    <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void action(readAttachment)}>
      <Sparkles className="size-4 shrink-0" aria-hidden="true" />
      {t('ai.extract')}
    </button>
  );
}
