import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { useChartStore } from '../../store/useChartStore';
import { RightWatchlist } from '../RightWatchlist';

type Dispatcher = Record<string, (...args: unknown[]) => unknown>;

function captureHookOrder(fn: () => unknown): string[] {
  const internals = (
    React as unknown as {
      __SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED: {
        ReactCurrentDispatcher: { current: Dispatcher | null };
      };
    }
  ).__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED;

  const prev = internals.ReactCurrentDispatcher.current;
  const calls: string[] = [];
  const dispatcher: Dispatcher = {
    useState: (init) => {
      calls.push('useState');
      return [typeof init === 'function' ? (init as () => unknown)() : init, () => {}];
    },
    useReducer: (_reducer, init) => {
      calls.push('useReducer');
      return [init, () => {}];
    },
    useRef: (init) => {
      calls.push('useRef');
      return { current: init };
    },
    useEffect: () => {
      calls.push('useEffect');
    },
    useLayoutEffect: () => {
      calls.push('useLayoutEffect');
    },
    useMemo: (factory) => {
      calls.push('useMemo');
      return (factory as () => unknown)();
    },
    useCallback: (cb) => {
      calls.push('useCallback');
      return cb;
    },
    useContext: (ctx) => {
      calls.push('useContext');
      return (ctx as { _currentValue?: unknown })?._currentValue;
    },
    useDebugValue: () => {
      calls.push('useDebugValue');
    },
    useSyncExternalStore: (_subscribe, getSnapshot) => {
      calls.push('useSyncExternalStore');
      return (getSnapshot as () => unknown)();
    },
    useId: () => {
      calls.push('useId');
      return ':r0:';
    },
  };

  internals.ReactCurrentDispatcher.current = dispatcher;
  try {
    fn();
  } finally {
    internals.ReactCurrentDispatcher.current = prev;
  }
  return calls;
}

describe('RightWatchlist hook stability (B-01)', () => {
  const prevVisible = useChartStore.getState().watchlistVisible;

  afterEach(() => {
    useChartStore.setState({ watchlistVisible: prevVisible });
  });

  it('invokes the exact same React hooks when watchlistVisible toggles from true to false', () => {
    useChartStore.setState({ watchlistVisible: true });
    const visibleHooks = captureHookOrder(() => RightWatchlist({}));

    useChartStore.setState({ watchlistVisible: false });
    const hiddenHooks = captureHookOrder(() => RightWatchlist({}));

    expect(hiddenHooks).toEqual(visibleHooks);
  });
});
