import ExpenseDeduction, { readExpenseReview } from '../components/ExpenseDeduction';
import { pragueDate, showVatFeatures } from '../utils/invoiceVat';
import { roundMoney } from '../utils/money';
import ExpenseVatEditor, { type ExpenseTaxBucket } from '../components/ExpenseVatEditor';
import { useState, useEffect, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api } from '../utils/api';
import { toast } from 'sonner';
import { ArrowLeft, Upload, X, Sparkles } from 'lucide-react';
import { formatCurrency } from '../utils/format';
import { PageLoader } from '../components/Spinner';
import { useAI } from '../context/AIContext';
import { useAuth } from '../context/AuthContext';
import { vatSuggestion, type VatSuggestion } from '../utils/expenseVatSuggestion';
import { findSupplierClient } from '../utils/supplierMatch';
import { useObjectUrl, toPreviewMimeType } from '../hooks/useObjectUrl';

interface Client {
  id: string;
  companyName: string;
  primaryEmail: string;
  ico: string | null;
  dic?: string | null;
}

export default function ExpenseCreate() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { t } = useTranslation('expenses');
  const { t: tVat } = useTranslation('vat');
  const isEdit = !!id;

  const { aiStatus, extractExpense } = useAI();
  const [clients, setClients] = useState<Client[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const { user } = useAuth();
  const showVat = showVatFeatures(user);
  const canReview = !!user?.vatFilingEffectiveFrom && (user.vatFilingStatus === 'payer' || user.vatFilingStatus === 'identified');
  const [suggestion, setSuggestion] = useState<VatSuggestion | null>(null);
  const [checkAmounts, setCheckAmounts] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [extraction, setExtraction] = useState(0);
  const fileRevision = useRef(0);
  const receiptEntered = useRef(false);
  const [reviewError, setReviewError] = useState('');
  const [extracting, setExtracting] = useState(false);

  const [formData, setFormData] = useState({
    clientId: '',
    supplierInvoiceNumber: '',
    issueDate: pragueDate(),
    receivedDate: null as string | null,
    dueDate: pragueDate(14),
    currency: 'CZK',
    amount: '' as unknown as number,
    vatRate: showVat ? 21 : 0,
    description: '',
    notes: '',
  });

  const [vatBreakdown,setVatBreakdown] = useState<ExpenseTaxBucket[] | null>(null);
  const [fileData, setFileData] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [fileMimeType, setFileMimeType] = useState<string | null>(null);
  const [flatRateEnabled, setFlatRateEnabled] = useState(false);

  // Images preview inline; a PDF shows the file icon instead. Narrowing to a
  // literal keeps the stored MIME string out of the URL entirely.
  const imageMimeType = (() => {
    const narrowed = toPreviewMimeType(fileMimeType);
    return narrowed === 'application/pdf' ? null : narrowed;
  })();
  const previewUrl = useObjectUrl(fileData, imageMimeType);

  useEffect(() => {
    loadData();
  }, [id]);

  async function loadData() {
    try {
      const [clientsData, dashboard] = await Promise.all([
        api.get('/clients'),
        api.get('/dashboard').catch(() => null),
      ]);
      setFlatRateEnabled(!!dashboard?.pausalniDan?.enabled);
      setClients(clientsData);

      if (isEdit) {
        const expense = await api.get(`/expenses/${id}`);
        receiptEntered.current = !!expense.receivedDate;
        setVatBreakdown(expense.vatBreakdown || [{rate:expense.vatRate,base:expense.amount,tax:expense.vatAmount}]);
        setFormData({
          clientId: expense.clientId || '',
          supplierInvoiceNumber: expense.supplierInvoiceNumber || '',
          issueDate: expense.issueDate.split('T')[0],
          receivedDate: expense.receivedDate || null,
          dueDate: expense.dueDate.split('T')[0],
          currency: expense.currency,
          amount: expense.amount,
          vatRate: expense.vatBreakdown?.length === 1 ? expense.vatBreakdown[0].rate : expense.vatRate,
          description: expense.description || '',
          notes: expense.notes || '',
        });
        if (expense.fileData) {
          setFileData(expense.fileData);
          setFileName(expense.fileName);
          setFileMimeType(expense.fileMimeType);
        }
      }
    } catch (err) {
      console.error('Failed to load data:', err);
      toast.error(t('common:errors.loadFailed'));
    } finally {
      setLoading(false);
    }
  }

  function handleChange(e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) {
    const { name, value } = e.target;
    if (name === 'amount' || name === 'vatRate') setVatBreakdown(null);
    if (name === 'receivedDate') receiptEntered.current = true;
    if (name === 'clientId' && suggestion && formData.clientId) {
      // A replacement supplier must never inherit another supplier's VAT ID.
      setSuggestion({ ...suggestion, supplierVatId: null, supplierCountry: null, classification: null });
      setExtraction(n => n + 1);
    }
    setFormData(prev => ({ ...prev, [name]: value }));
  }

  function handleVatBreakdownChange(buckets: ExpenseTaxBucket[]) {
    setConfirmed(false);
    setVatBreakdown(buckets);
    setFormData(prev => ({
      ...prev,
      amount: Math.round(buckets.reduce((sum, bucket) => sum + bucket.base, 0) * 100) / 100,
      vatRate: buckets.length === 1 ? buckets[0].rate : prev.vatRate,
    }));
  }

  function resetSuggestion() {
    fileRevision.current++;
    if (suggestion) setExtraction(n => n + 1);
    if (!receiptEntered.current) setFormData(prev => ({ ...prev, receivedDate: null }));
    setSuggestion(null);
    setConfirmed(false);
    setCheckAmounts(false);
    setReviewError('');
    setExtracting(false);
  }

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;

    const allowedTypes = ['application/pdf', 'image/jpeg', 'image/png'];
    if (!allowedTypes.includes(file.type)) {
      toast.error(t('create.attachment.allowedFormats'));
      return;
    }

    if (file.size > 5 * 1024 * 1024) {
      toast.error(t('create.attachment.maxFileSize'));
      return;
    }

    resetSuggestion();
    const revision = fileRevision.current;
    const reader = new FileReader();
    reader.onload = () => {
      if (revision !== fileRevision.current) return;
      const base64 = (reader.result as string).split(',')[1];
      setFileData(base64);
      setFileName(file.name);
      setFileMimeType(file.type);
    };
    reader.readAsDataURL(file);
  }

  function removeFile() {
    resetSuggestion();
    setFileData(null);
    setFileName(null);
    setFileMimeType(null);
  }

  async function handleExtract() {
    if (!fileData || !fileMimeType || extracting) return;
    const revision = fileRevision.current;
    setExtracting(true);

    try {
      const extracted = await extractExpense(fileData, fileMimeType, fileName || undefined);
      if (revision !== fileRevision.current) return;
      setExtraction(value => value + 1);
      setConfirmed(false);
      setCheckAmounts(!!extracted.checkAmounts);
      setSuggestion(canReview ? vatSuggestion(extracted) : null);
      setReviewError('');
      const matchedSupplier = findSupplierClient(
        clients, extracted.supplierName, extracted.supplierIco, extracted.supplierVatId,
      );
      // Preserve manually entered mixed rates and historic supplier rounding.
      const preserveMixedVat = (vatBreakdown?.length || 0) > 1;
      const keep = preserveMixedVat || extracted.checkAmounts;
      const amount = keep ? formData.amount : extracted.amount ?? formData.amount;
      const vatRate = keep ? formData.vatRate : extracted.vatRate ?? formData.vatRate;
      if (!keep && extracted.vatBreakdown?.length) {
        setVatBreakdown(extracted.vatBreakdown);
      } else if (Number(amount) !== Number(formData.amount) || Number(vatRate) !== Number(formData.vatRate)) {
        setVatBreakdown(null);
      }
      setFormData(prev => ({
        ...prev,
        clientId: matchedSupplier?.id ?? prev.clientId,
        supplierInvoiceNumber: extracted.supplierInvoiceNumber ?? prev.supplierInvoiceNumber,
        issueDate: extracted.issueDate ?? prev.issueDate,
        receivedDate: receiptEntered.current ? prev.receivedDate : extracted.receivedDate || '',
        dueDate: extracted.dueDate ?? prev.dueDate,
        currency: !keep && (extracted.currency === 'EUR' || extracted.currency === 'CZK') ? extracted.currency : prev.currency,
        amount,
        vatRate,
        description: extracted.description ?? extracted.supplierName ?? prev.description,
      }));
      toast.success(t(preserveMixedVat ? 'create.attachment.aiExtractMixedVatPreserved' : 'create.attachment.aiExtractSuccess'));
    } catch (err: unknown) {
      const error = err as Error;
      if (revision === fileRevision.current) toast.error(error.message || t('create.attachment.aiExtractFailed'));
    } finally {
      if (revision === fileRevision.current) setExtracting(false);
    }
  }

  function calculateVatAmount(): number {
    if (vatBreakdown) return Math.round(vatBreakdown.reduce((s,b)=>s+b.tax,0)*100)/100;
    return roundMoney(Number(formData.amount) * Number(formData.vatRate) / 100);
  }

  function calculateTotal(): number {
    return Number(formData.amount) + calculateVatAmount();
  }

  const buckets = vatBreakdown ?? [{
    rate: Number(formData.vatRate), base: Number(formData.amount) || 0, tax: calculateVatAmount(),
  }];
  // Only a single untaxed amount can be edited directly as a total. A supplier's
  // recorded tax and rounding must survive unrelated edits and later registration.
  const calculatedGross = !showVat && (buckets.length > 1 || buckets.some(b => b.rate !== 0 || b.tax !== 0));

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();

    if (extracting || saving) return;
    if (Number(formData.amount) <= 0) {
      toast.error(t('create.validation.enterAmount'));
      return;
    }

    const values = new FormData(e.currentTarget);
    const advanced = values.get('vatDecision') === 'advanced';
    if (values.get('vatDecision') === 'pending') {
      setReviewError(tVat('issues.deduction_decision'));
      return;
    }
    const review = isEdit ? undefined : readExpenseReview(values);
    if (review && !review.vatReview.receivedDate) {
      setReviewError(tVat('issues.receipt_date'));
      return;
    }
    if (suggestion && review && !confirmed) {
      setReviewError(tVat('ai.confirm'));
      return;
    }
    setReviewError('');
    if (review?.vatReview.classification === 'domestic' && !formData.supplierInvoiceNumber.trim()) {
      setReviewError(tVat('issues.document_number'));
      return;
    }
    setSaving(true);

    try {
      const payload = {
        clientId: formData.clientId || null,
        supplierInvoiceNumber: formData.supplierInvoiceNumber || null,
        issueDate: formData.issueDate,
        ...((!isEdit || formData.receivedDate !== null) && {
          receivedDate: (formData.receivedDate ?? formData.issueDate) || null,
        }),
        ...(suggestion && values.get('vatTaxPoint') && { deliveryDate: values.get('vatTaxPoint') }),
        dueDate: formData.dueDate,
        currency: formData.currency,
        amount: Number(formData.amount),
        vatBreakdown: buckets,
        ...review,
        vatRate: Number(formData.vatRate),
        description: formData.description || null,
        notes: formData.notes || null,
        fileData,
        fileName,
        fileMimeType,
      };

      const result = isEdit ? await api.put(`/expenses/${id}`, payload) : await api.post('/expenses', payload);
      if (advanced) {
        const expenseId = id || result.id;
        navigate('/vat-filings?section=documents&document=' + expenseId, {
          state: suggestion ? {
            expenseId,
            suggestion: { ...suggestion, receivedDate: payload.receivedDate, taxPoint: payload.deliveryDate },
          } : null,
        });
        return;
      }
      if (review && result.deductibleTax != null) {
        toast.success(tVat('savedDeduction', { amount: formatCurrency(result.deductibleTax) }));
      }

      navigate('/expenses');
    } catch (err: unknown) {
      const error = err as Error;
      if (review && (error as Error & { status?: number }).status === 422) {
        const message = tVat('issues.' + error.message, { defaultValue: t('create.toast.saveFailed') });
        setReviewError(message);
        toast.error(message);
      } else {
        toast.error(error.message || t('create.toast.saveFailed'));
      }
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return <PageLoader />;
  }

  const formatCurrencyLocal = (amount: number) => {
    return formatCurrency(amount, formData.currency);
  };

  const title = isEdit ? t('create.titleEdit') : t('create.titleNew');
  const submitLabel = saving
    ? t('create.buttons.saving')
    : isEdit
      ? t('create.buttons.saveChanges')
      : t('create.buttons.createExpense');

  return (
    <div className="pb-28 lg:pb-0">
      {/* Desktop header bar */}
      <div className="hidden lg:flex items-center gap-4 -mx-7 -mt-7 mb-6 h-[60px] px-7 bg-surface border-b border-border">
        <button
          onClick={() => navigate('/expenses')}
          className="flex items-center gap-1.5 text-sm text-text-muted hover:text-text transition-colors"
        >
          <ArrowLeft className="h-4 w-4" />
          {t('list.title')}
        </button>
        <div className="h-4 w-px bg-border-strong" />
        <h1 className="text-base font-semibold text-text">{title}</h1>
        <div className="ml-auto flex items-center gap-2">
          <button type="button" onClick={() => navigate('/expenses')} className="btn btn-secondary">
            {t('create.buttons.cancel')}
          </button>
          <button type="submit" form="expense-form" disabled={saving || extracting} className="btn btn-primary">
            {submitLabel}
          </button>
        </div>
      </div>

      {/* Mobile header */}
      <div className="lg:hidden flex items-center gap-3 mb-4">
        <button
          onClick={() => navigate('/expenses')}
          className="flex items-center gap-1.5 text-sm text-text-muted hover:text-text"
        >
          <ArrowLeft className="h-4 w-4" />
          {t('list.title')}
        </button>
        <h1 className="text-lg font-bold tracking-[-0.02em] text-text">{title}</h1>
      </div>

      <form id="expense-form" onSubmit={handleSubmit} onChange={event => {
        setReviewError('');
        if (event.target.name !== 'aiConfirmed') setConfirmed(false);
      }}>

        <div className="max-w-[980px] grid grid-cols-1 lg:grid-cols-[1fr_320px] gap-4 lg:gap-5">
          {/* Left column */}
          <div className="space-y-4">
        {/* Supplier + details */}
        <div className="card">
          <h2 className="text-[15px] font-semibold text-text mb-4">{t('create.details.title')}</h2>
          <div className="mb-4">
            <label htmlFor="clientId" className="label">{t('create.supplier.label')}</label>
            <select
              id="clientId"
              name="clientId"
              value={formData.clientId}
              onChange={handleChange}
              className="input"
            >
              <option value="">{t('create.supplier.noSupplier')}</option>
              {clients.map(client => (
                <option key={client.id} value={client.id}>
                  {client.companyName}
                </option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="supplierInvoiceNumber" className="label">{t('create.details.supplierInvoiceNumber')}</label>
              <input
                type="text"
                id="supplierInvoiceNumber"
                name="supplierInvoiceNumber"
                value={formData.supplierInvoiceNumber}
                onChange={handleChange}
                className="input"
                maxLength={100}
                placeholder={t('create.details.supplierInvoiceNumberPlaceholder')}
              />
            </div>
            <div>
              <label htmlFor="issueDate" className="label">{t('create.details.issueDate')}</label>
              <input
                type="date"
                id="issueDate"
                name="issueDate"
                value={formData.issueDate}
                onChange={handleChange}
                className="input"
                required
              />
            </div>
            <div>
              <label htmlFor="receivedDate" className="label">{tVat('fields.receivedDate')}</label>
              <input type="date" id="receivedDate" name="receivedDate" className="input"
                value={formData.receivedDate ?? formData.issueDate} onChange={handleChange} />
              {formData.receivedDate === null && <p className="mt-1 text-xs text-text-secondary">{tVat('ai.legacyReceipt')}</p>}
              {suggestion && !formData.receivedDate && (
                <div className="mt-1 text-xs text-text-secondary">
                  <p>{tVat('ai.missingReceipt')}</p>
                  {formData.issueDate && <button type="button" className="py-2 text-accent-link underline"
                    onClick={() => {
                      receiptEntered.current = true;
                      setConfirmed(false);
                      setReviewError('');
                      setFormData(prev => ({ ...prev, receivedDate: prev.issueDate }));
                    }}>
                    {tVat('ai.sameAsIssue')}
                  </button>}
                </div>
              )}
            </div>
            <div>
              <label htmlFor="dueDate" className="label">{t('create.details.dueDate')}</label>
              <input
                type="date"
                id="dueDate"
                name="dueDate"
                value={formData.dueDate}
                onChange={handleChange}
                className="input"
                required
              />
            </div>
            <div>
              <label htmlFor="currency" className="label">{t('create.details.currency')}</label>
              <select
                id="currency"
                name="currency"
                value={formData.currency}
                onChange={handleChange}
                className="input"
              >
                <option value="CZK">CZK</option>
                <option value="EUR">EUR</option>
              </select>
            </div>
          </div>
        </div>

        {/* Amount */}
        <div className="card">
          <h2 className="text-[15px] font-semibold text-text mb-4">{t('create.amount.title')}</h2>
          <div className={showVat ? 'grid grid-cols-2 gap-3' : undefined}>
            <div>
              <label htmlFor="amount" className="label">{t(showVat ? 'create.amount.taxBase' : 'create.amount.gross')}</label>
              <input
                type="number"
                id="amount"
                name="amount" disabled={showVat && buckets.length > 1}
                readOnly={calculatedGross}
                aria-describedby={calculatedGross ? 'calculated-gross' : undefined}
                value={calculatedGross ? roundMoney(calculateTotal()) : formData.amount}
                onChange={handleChange}
                className="input tabular-nums"
                min="0.01"
                step="0.01"
                required
              />
              {calculatedGross && <p id="calculated-gross" className="mt-1 text-xs text-text-secondary">
                {t('create.amount.calculated')}
              </p>}
            </div>
            {showVat && (
              <div>
                <label htmlFor="vatRate" className="label">{t('create.amount.vatRate')}</label>
                <select
                  id="vatRate"
                  name="vatRate" disabled={buckets.length > 1}
                  value={formData.vatRate}
                  onChange={handleChange}
                  className="input"
                >
                  <option value="0">0%</option>
                  <option value="12">12%</option>
                  <option value="21">21%</option>
                </select>
              </div>
            )}
          </div>

          {checkAmounts && <p role="alert" className="mt-3 text-sm text-danger">
            {showVat ? tVat('ai.amounts') : t('create.amount.check')}
          </p>}
          <details className="mt-4" open={(showVat && buckets.length > 1) || undefined}>
            <summary className="cursor-pointer text-sm text-accent py-3">
              {showVat ? tVat('editBreakdown') : t('create.amount.breakdown')}
            </summary>
            <ExpenseVatEditor
              buckets={buckets}
              onChange={handleVatBreakdownChange}
            />
          </details>

          {showVat && <div className="mt-4 pt-4 border-t border-hairline">
            <div className="flex flex-col items-end space-y-2">
              <div className="flex justify-between w-full max-w-xs">
                <span className="text-[13px] text-text-muted">{t('create.amount.taxBaseLabel')}</span>
                <span className="text-sm font-medium text-text tabular-nums">{formatCurrencyLocal(Number(formData.amount))}</span>
              </div>
              <div className="flex justify-between w-full max-w-xs">
                <span className="text-[13px] text-text-muted">{(vatBreakdown?.length || 0) > 1 ? tVat('tax') : t('create.amount.vatLabel', { rate: formData.vatRate })}</span>
                <span className="text-sm font-medium text-text tabular-nums">{formatCurrencyLocal(calculateVatAmount())}</span>
              </div>
              <div className="flex justify-between w-full max-w-xs items-baseline">
                <span className="text-sm font-semibold text-text">{t('create.amount.total')}</span>
                <span className="text-xl font-bold text-accent tabular-nums">{formatCurrencyLocal(calculateTotal())}</span>
              </div>
            </div>
          </div>}
        </div>

        {showVat && (!isEdit || suggestion) && (
          <ExpenseDeduction key={extraction} issueDate={formData.issueDate} currency={formData.currency}
            receivedDate={formData.receivedDate ?? formData.issueDate}
            supplierId={formData.clientId} supplierDic={clients.find(c => c.id === formData.clientId)?.dic}
            suggestion={suggestion} onSuggestion={setSuggestion} edit={isEdit} confirmed={confirmed} onConfirm={setConfirmed}
            buckets={buckets} />
        )}
        {reviewError && <p role="alert" className="rounded-xl bg-danger-bg p-3 text-sm text-danger">{reviewError}</p>}

        {/* Description & notes */}
        <div className="card">
          <h2 className="text-[15px] font-semibold text-text mb-3">{t('create.description.title')}</h2>
          <textarea
            name="description"
            value={formData.description}
            onChange={handleChange}
            className="input"
            rows={2}
            maxLength={300}
            placeholder={t('create.description.placeholder')}
          />
          <p className="text-xs text-text-faint mt-1">
            {t('create.description.charCount', { count: formData.description.length })}
          </p>
          <h2 className="text-[15px] font-semibold text-text mb-3 mt-4">{t('create.notes.title')}</h2>
          <textarea
            name="notes"
            value={formData.notes}
            onChange={handleChange}
            className="input"
            rows={2}
            maxLength={300}
            placeholder={t('create.notes.placeholder')}
          />
          <p className="text-xs text-text-faint mt-1">
            {t('create.notes.charCount', { count: formData.notes.length })}
          </p>
        </div>

        {/* The honest flat-rate one-liner */}
        {flatRateEnabled && (
          <p className="text-xs text-text-faint px-1">{t('create.flatRateNote')}</p>
        )}
          </div>

          {/* Right column — the receipt */}
          <div className="space-y-4">
            <div className="card">
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-[11px] uppercase font-semibold tracking-[.04em] text-text-faint">
                  {t('create.attachment.title')}
                </h2>
                {fileName && (
                  <button
                    type="button"
                    onClick={removeFile}
                    className="flex items-center gap-1 text-[13px] text-text-muted hover:text-danger transition-colors"
                  >
                    <X className="h-3.5 w-3.5" />
                    {t('create.attachment.remove')}
                  </button>
                )}
              </div>
              {fileName ? (
                <div className="space-y-3">
                  <div className="bg-[#fdfdff] border border-hairline rounded-[12px] p-3">
                    <p className="text-[11px] font-mono text-text-faint truncate mb-2">{fileName}</p>
                    {previewUrl ? (
                      <img
                        src={previewUrl}
                        alt={fileName}
                        className="w-full max-h-[300px] object-contain rounded-sm"
                      />
                    ) : (
                      <div className="flex items-center justify-center h-32">
                        <Upload className="h-8 w-8 text-[#8b90a8]" />
                      </div>
                    )}
                  </div>
                  {aiStatus?.available && (
                    <button
                      type="button"
                      onClick={handleExtract}
                      disabled={extracting || saving}
                      className="w-full flex items-center justify-center gap-2 text-[13px] font-medium text-accent bg-accent-tint rounded-[10px] px-3.5 py-2.5 hover:opacity-90 transition-opacity disabled:opacity-50"
                    >
                      <Sparkles className="h-4 w-4" />
                      <span>{extracting ? t('create.attachment.aiExtracting') : t('create.attachment.aiExtract')}</span>
                    </button>
                  )}
                </div>
              ) : (
                <label className="flex flex-col items-center justify-center w-full h-48 border-2 border-dashed border-border-strong rounded-[16px] cursor-pointer bg-surface hover:bg-row-hover transition-colors">
                  <Upload className="h-6 w-6 text-text-faint mb-2" />
                  <p className="text-sm text-text-secondary px-4 text-center">
                    {t('create.attachment.uploadPrompt')}
                  </p>
                  <p className="text-xs text-text-faint mt-1">{t('create.attachment.fileHint')}</p>
                  <input
                    type="file"
                    className="hidden"
                    accept=".pdf,.jpg,.jpeg,.png"
                    onChange={handleFileChange}
                  />
                </label>
              )}
            </div>
          </div>
        </div>
      </form>

      {/* Mobile sticky total bar */}
      <div className="lg:hidden fixed inset-x-0 bottom-[calc(var(--mobile-nav-height)+env(safe-area-inset-bottom))] z-20 px-[18px] py-2.5 bg-surface border-t border-border flex items-center justify-between gap-3">
        <div>
          <p className="text-[11px] text-text-muted">{t('create.amount.total')}</p>
          <p className="text-xl font-bold text-text tabular-nums leading-tight">
            {formatCurrencyLocal(calculateTotal())}
          </p>
        </div>
        <button
          type="submit"
          form="expense-form"
          disabled={saving || extracting}
          className="btn btn-primary rounded-[12px] py-3 px-6"
        >
          {submitLabel}
        </button>
      </div>
    </div>
  );
}
