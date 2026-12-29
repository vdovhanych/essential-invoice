import type { FilingMetadata, TaxBucket } from '../types/vatFiling';
import React, { createContext, useContext, useState, useCallback } from 'react';
import { useAuth } from './AuthContext';

interface AIFeatures {
  available: boolean;
  features: {
    taxAdvisor: boolean;
    expenseExtraction: boolean;
    reminderDrafting: boolean;
  };
}

export interface ExtractedExpense {
  supplierName: string | null;
  supplierIco: string | null;
  supplierInvoiceNumber: string | null;
  issueDate: string | null;
  dueDate: string | null;
  currency: 'CZK' | 'EUR' | null;
  amount: number | null;
  vatRate: number | null;
  total: number | null;
  description: string | null;
  supplierVatId: string | null;
  supplierCountry: string | null;
  taxPoint: string | null;
  receivedDate: string | null;
  vatAmount: number | null;
  vatBreakdown: TaxBucket[] | null;
  classification: FilingMetadata['classification'] | null;
  documentKind: FilingMetadata['documentKind'] | null;
  assetKind: FilingMetadata['assetKind'] | null;
  assetUseDate: string | null;
  reverseChargeCode: string | null;
  exchangeRate: number | null;
  checkAmounts: boolean;
}

export type ReminderTone = 'auto' | 'friendly' | 'neutral' | 'firm';

interface AIContextType {
  aiStatus: AIFeatures | null;
  loading: boolean;
  error: string | null;
  assistantOpen: boolean;
  openAssistant: () => void;
  closeAssistant: () => void;
  checkAIStatus: () => Promise<void>;
  askTaxAdvisor: (question: string) => Promise<any>;
  extractExpense: (fileData: string, fileMimeType: string, fileName?: string) => Promise<ExtractedExpense>;
  draftReminder: (invoiceId: string, tone?: ReminderTone) => Promise<{ subject: string; body: string }>;
}

const AIContext = createContext<AIContextType | undefined>(undefined);

export function AIProvider({ children }: { children: React.ReactNode }) {
  const { token } = useAuth();
  const [aiStatus, setAIStatus] = useState<AIFeatures | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [assistantOpen, setAssistantOpen] = useState(false);

  const openAssistant = useCallback(() => setAssistantOpen(true), []);
  const closeAssistant = useCallback(() => setAssistantOpen(false), []);

  const checkAIStatus = useCallback(async () => {
    if (!token) return;

    try {
      const response = await fetch('/api/ai/status', {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });

      if (response.ok) {
        const data = await response.json();
        setAIStatus(data);
      }
    } catch (err) {
      console.error('Failed to check AI status:', err);
    }
  }, [token]);

  const askTaxAdvisor = useCallback(
    async (question: string) => {
      if (!token) throw new Error('Not authenticated');

      setLoading(true);
      setError(null);

      try {
        const response = await fetch('/api/ai/tax-advisor', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ question }),
        });

        if (!response.ok) {
          const data = await response.json();
          throw new Error(data.error || 'Failed to get tax advice');
        }

        const data = await response.json();
        return data;
      } catch (err: any) {
        setError(err.message);
        throw err;
      } finally {
        setLoading(false);
      }
    },
    [token]
  );

  const extractExpense = useCallback(
    async (fileData: string, fileMimeType: string, fileName?: string) => {
      if (!token) throw new Error('Not authenticated');

      const response = await fetch('/api/ai/extract-expense', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ fileData, fileMimeType, fileName }),
      });

      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || 'Failed to extract expense data');
      }
      return data.extracted as ExtractedExpense;
    },
    [token]
  );

  const draftReminder = useCallback(
    async (invoiceId: string, tone: ReminderTone = 'auto') => {
      if (!token) throw new Error('Not authenticated');

      const response = await fetch('/api/ai/draft-reminder', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ invoiceId, tone }),
      });

      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || 'Failed to draft reminder');
      }
      return data as { subject: string; body: string };
    },
    [token]
  );

  return (
    <AIContext.Provider
      value={{
        aiStatus,
        loading,
        error,
        assistantOpen,
        openAssistant,
        closeAssistant,
        checkAIStatus,
        askTaxAdvisor,
        extractExpense,
        draftReminder,
      }}
    >
      {children}
    </AIContext.Provider>
  );
}

export function useAI() {
  const context = useContext(AIContext);
  if (context === undefined) {
    throw new Error('useAI must be used within AIProvider');
  }
  return context;
}
