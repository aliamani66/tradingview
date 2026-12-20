import { useCallback, useRef, useState } from 'react';
import {
  createPatternLabSessionStore,
  type PatternLabSavedSummary,
  type PatternLabSessionState,
} from './session';

/**
 * Lightweight React shell hook keeping Pattern Lab state alive across tab switches (PL-33).
 * Never shares state with `validationCachedResult` or `truthAuditCachedResult`.
 */
export function usePatternLab<T = unknown>() {
  const storeRef = useRef<ReturnType<typeof createPatternLabSessionStore<T>> | null>(null);
  if (!storeRef.current) {
    const safeStorage=(()=>{try{return typeof window==='undefined'?null:window.localStorage;}catch{return null;}})();
    storeRef.current = createPatternLabSessionStore<T>(safeStorage);
  }
  const [state, setState] = useState<PatternLabSessionState<T>>(() =>
    storeRef.current!.getState()
  );

  const sync = useCallback(() => {
    setState(storeRef.current!.getState());
  }, []);

  const beginJob = useCallback(
    (signature: string, jobId: string) => {
      const res = storeRef.current!.beginJob(signature, jobId);
      sync();
      return res;
    },
    [sync]
  );

  const completeJob = useCallback(
    (jobId: string, signature: string, result: T) => {
      const ok = storeRef.current!.completeJob(jobId, signature, result);
      if (ok) sync();
      return ok;
    },
    [sync]
  );

  const cancelActiveJob = useCallback(() => {
    storeRef.current!.cancelActiveJob();
    sync();
  }, [sync]);

  const updateSignature = useCallback(
    (signature: string) => {
      storeRef.current!.updateSignature(signature);
      sync();
    },
    [sync]
  );

  const saveSummary = useCallback(
    (summary: PatternLabSavedSummary) => {
      const ok = storeRef.current!.saveSummary(summary);
      if (ok) sync();
      return ok;
    },
    [sync]
  );

  return {
    state,
    beginJob,
    completeJob,
    cancelActiveJob,
    updateSignature,
    saveSummary,
  };
}
