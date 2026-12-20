import { useEffect, useState } from 'react';
import { apiRequest } from '../services/api.ts';

export interface EffectiveDatePolicyState {
  effectiveDate: string;
  hidePreEffectiveData: boolean;
  excludePreEffectiveProcessing: boolean;
  effectiveDateThaiLabel: string;
  initialFiscalYearBe: number;
}

export const DEFAULT_EFFECTIVE_DATE_POLICY: EffectiveDatePolicyState = {
  effectiveDate: '2026-10-01',
  hidePreEffectiveData: true,
  excludePreEffectiveProcessing: true,
  effectiveDateThaiLabel: '1 ตุลาคม 2569',
  initialFiscalYearBe: 2570,
};

let cachedPolicy: EffectiveDatePolicyState | null = null;
let inflightPromise: Promise<EffectiveDatePolicyState> | null = null;
const listeners = new Set<(policy: EffectiveDatePolicyState) => void>();

function notifyListeners(policy: EffectiveDatePolicyState) {
  cachedPolicy = policy;
  for (const fn of listeners) {
    fn(policy);
  }
}

export function setEffectiveDatePolicyCache(policy: EffectiveDatePolicyState) {
  notifyListeners(policy);
}

export async function refreshEffectiveDatePolicy(): Promise<EffectiveDatePolicyState> {
  inflightPromise = apiRequest<EffectiveDatePolicyState>('/attendance/effective-date-policy')
    .then((res) => {
      const normalized: EffectiveDatePolicyState = {
        effectiveDate: res?.effectiveDate || DEFAULT_EFFECTIVE_DATE_POLICY.effectiveDate,
        hidePreEffectiveData:
          res?.hidePreEffectiveData !== undefined
            ? Boolean(res.hidePreEffectiveData)
            : DEFAULT_EFFECTIVE_DATE_POLICY.hidePreEffectiveData,
        excludePreEffectiveProcessing:
          res?.excludePreEffectiveProcessing !== undefined
            ? Boolean(res.excludePreEffectiveProcessing)
            : DEFAULT_EFFECTIVE_DATE_POLICY.excludePreEffectiveProcessing,
        effectiveDateThaiLabel:
          res?.effectiveDateThaiLabel || DEFAULT_EFFECTIVE_DATE_POLICY.effectiveDateThaiLabel,
        initialFiscalYearBe:
          Number(res?.initialFiscalYearBe) || DEFAULT_EFFECTIVE_DATE_POLICY.initialFiscalYearBe,
      };
      notifyListeners(normalized);
      return normalized;
    })
    .catch(() => cachedPolicy || DEFAULT_EFFECTIVE_DATE_POLICY)
    .finally(() => {
      inflightPromise = null;
    });
  return inflightPromise;
}

export function useEffectiveDatePolicy(): EffectiveDatePolicyState {
  const [policy, setPolicy] = useState<EffectiveDatePolicyState>(
    () => cachedPolicy || DEFAULT_EFFECTIVE_DATE_POLICY
  );

  useEffect(() => {
    listeners.add(setPolicy);
    if (!cachedPolicy && !inflightPromise) {
      void refreshEffectiveDatePolicy();
    } else if (inflightPromise) {
      void inflightPromise.then((p) => setPolicy(p));
    }
    return () => {
      listeners.delete(setPolicy);
    };
  }, []);

  return policy;
}
