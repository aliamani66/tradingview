import React, { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';
import { Loader2, XCircle } from 'lucide-react';

export interface DashboardBusyTask {
  id: string;
  titleFa: string;
  detailFa?: string;
  pct?: number;
  onCancel?: () => void;
}

function clampPct(pct: number | undefined): number | undefined {
  if (typeof pct !== 'number' || !Number.isFinite(pct)) return undefined;
  return Math.max(0, Math.min(100, Math.round(pct)));
}

export function pushBusyTask(
  queue: ReadonlyArray<DashboardBusyTask>,
  task: DashboardBusyTask
): DashboardBusyTask[] {
  const normalized: DashboardBusyTask = {
    ...task,
    ...(task.pct !== undefined ? { pct: clampPct(task.pct) } : {}),
  };
  const next = queue.filter((t) => t.id !== normalized.id);
  next.push(normalized);
  return next;
}

export function updateBusyTask(
  queue: ReadonlyArray<DashboardBusyTask>,
  id: string,
  patch: Partial<Omit<DashboardBusyTask, 'id'>>
): DashboardBusyTask[] {
  return queue.map((t) => {
    if (t.id !== id) return t;
    const nextPct = patch.pct !== undefined ? clampPct(patch.pct) : t.pct;
    return {
      ...t,
      ...patch,
      ...(nextPct !== undefined ? { pct: nextPct } : {}),
    };
  });
}

export function removeBusyTask(
  queue: ReadonlyArray<DashboardBusyTask>,
  id: string
): DashboardBusyTask[] {
  return queue.filter((t) => t.id !== id);
}

export function getTopBusyTask(
  queue: ReadonlyArray<DashboardBusyTask>
): DashboardBusyTask | null {
  return queue.length > 0 ? queue[queue.length - 1] : null;
}

/**
 * Yields long enough for React to commit and the browser to actually composite a frame
 * before any heavy CPU work begins (prevents silent UI comas with zero visible spinner).
 */
export function yieldForPaint(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        window.setTimeout(resolve, 0);
      });
    } else {
      setTimeout(resolve, 0);
    }
  });
}

export interface DashboardBusyContextValue {
  hasProvider: boolean;
  activeTask: DashboardBusyTask | null;
  beginBusy: (task: DashboardBusyTask) => string;
  updateBusy: (id: string, patch: Partial<Omit<DashboardBusyTask, 'id'>>) => void;
  endBusy: (id: string) => void;
}

const NOOP_BUSY: DashboardBusyContextValue = {
  hasProvider: false,
  activeTask: null,
  beginBusy: (task) => task.id,
  updateBusy: () => {},
  endBusy: () => {},
};

export const DashboardBusyContext = createContext<DashboardBusyContextValue>(NOOP_BUSY);

export const DashboardBusyProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [queue, setQueue] = useState<DashboardBusyTask[]>([]);

  const beginBusy = useCallback((task: DashboardBusyTask) => {
    setQueue((prev) => pushBusyTask(prev, task));
    return task.id;
  }, []);

  const updateBusy = useCallback((id: string, patch: Partial<Omit<DashboardBusyTask, 'id'>>) => {
    setQueue((prev) => updateBusyTask(prev, id, patch));
  }, []);

  const endBusy = useCallback((id: string) => {
    setQueue((prev) => removeBusyTask(prev, id));
  }, []);

  const activeTask = useMemo(() => getTopBusyTask(queue), [queue]);

  const value = useMemo<DashboardBusyContextValue>(
    () => ({
      hasProvider: true,
      activeTask,
      beginBusy,
      updateBusy,
      endBusy,
    }),
    [activeTask, beginBusy, updateBusy, endBusy]
  );

  return (
    <DashboardBusyContext.Provider value={value}>
      {children}
      <DashboardLoadingOverlay task={activeTask} />
    </DashboardBusyContext.Provider>
  );
};

/**
 * Consumes global `DashboardBusyProvider` when mounted inside `FlagProDashboardApp`,
 * or provides a self-contained fallback queue when a tab is mounted standalone.
 */
export function useDashboardBusy(): DashboardBusyContextValue & {
  standaloneTask: DashboardBusyTask | null;
} {
  const ctx = useContext(DashboardBusyContext);
  const [localQueue, setLocalQueue] = useState<DashboardBusyTask[]>([]);
  const seqRef = useRef(0);

  const beginLocal = useCallback((task: DashboardBusyTask) => {
    const id = task.id || `local_${++seqRef.current}`;
    setLocalQueue((prev) => pushBusyTask(prev, { ...task, id }));
    return id;
  }, []);

  const updateLocal = useCallback((id: string, patch: Partial<Omit<DashboardBusyTask, 'id'>>) => {
    setLocalQueue((prev) => updateBusyTask(prev, id, patch));
  }, []);

  const endLocal = useCallback((id: string) => {
    setLocalQueue((prev) => removeBusyTask(prev, id));
  }, []);

  const standaloneTask = useMemo(() => getTopBusyTask(localQueue), [localQueue]);

  if (ctx.hasProvider) {
    return { ...ctx, standaloneTask: null };
  }
  return {
    hasProvider: false,
    activeTask: standaloneTask,
    standaloneTask,
    beginBusy: beginLocal,
    updateBusy: updateLocal,
    endBusy: endLocal,
  };
}

export const DashboardLoadingOverlay: React.FC<{ task: DashboardBusyTask | null }> = ({ task }) => {
  if (!task) return null;
  const hasPct = typeof task.pct === 'number';

  return (
    <div
      dir="rtl"
      role="status"
      aria-live="polite"
      className="fixed inset-0 z-[100] bg-slate-950/70 backdrop-blur-[2px] flex items-center justify-center p-4"
    >
      <div className="fp-card-elevated w-full max-w-sm rounded-xl border border-teal-500/40 p-5 shadow-2xl space-y-3 text-center">
        <div className="flex justify-center">
          <div className="w-12 h-12 rounded-full bg-teal-500/15 border border-teal-400/35 flex items-center justify-center">
            <Loader2 className="w-6 h-6 animate-spin text-teal-400" />
          </div>
        </div>

        <div className="text-[13.5px] font-bold fp-text">{task.titleFa}</div>

        {task.detailFa && (
          <div className="text-[11.5px] fp-muted leading-5">{task.detailFa}</div>
        )}

        <div className="space-y-1">
          <div className="w-full h-2 rounded-full overflow-hidden bg-slate-800/80 border border-slate-700/60">
            {hasPct ? (
              <div
                className="h-full bg-teal-400 transition-all duration-150"
                style={{ width: `${task.pct}%` }}
              />
            ) : (
              <div className="h-full w-2/5 bg-teal-400/85 animate-pulse rounded-full" />
            )}
          </div>
          {hasPct && (
            <div dir="ltr" className="text-[11px] font-bold text-teal-300 fp-num">
              {task.pct}%
            </div>
          )}
        </div>

        {task.onCancel && (
          <div className="pt-1">
            <button
              type="button"
              onClick={task.onCancel}
              className="fp-btn-danger px-3 py-1 rounded-lg text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
            >
              <XCircle className="w-3.5 h-3.5" />
              <span>لغو عملیات</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
