import { effect, rethrowCollected, runAllAndCollectErrors } from './effect';
import { getActiveOwner, setActiveOwner, setCurrentScope, untrack } from './graph';
import type {
  OnCleanup,
  StopHandle,
  WatchCallback,
  WatchOldValue,
  WatchOptions,
  WatchSource,
  WatchSourceList,
  WatchValue,
} from './type';

/**
 * Watches one or more reactive sources (`State`, `ReadonlyState`, or getter functions)
 * and invokes `cb(newValue, oldValue, onCleanup)` when values change.
 *
 * Lazy by default (`immediate: false`). Supports `{ immediate, flush: 'sync' | 'microtask', once }`.
 *
 * @example
 * ```ts
 * import { state, watch } from 'micro-reactive';
 *
 * const first = state('Ada');
 * const last = state('Lovelace');
 * const stop = watch(
 *   [first, last] as const,
 *   ([nextFirst, nextLast], [prevFirst, prevLast]) => {
 *     console.log(`${prevFirst} ${prevLast} -> ${nextFirst} ${nextLast}`);
 *   },
 *   { flush: 'microtask' },
 * );
 * ```
 *
 * @public
 */
export function watch<S extends WatchSource<any>, Immediate extends boolean = false>(
  source: S,
  cb: WatchCallback<S, Immediate>,
  options?: WatchOptions<Immediate>,
): StopHandle;
export function watch<S extends Readonly<WatchSourceList>, Immediate extends boolean = false>(
  sources: readonly [...S],
  cb: WatchCallback<S, Immediate>,
  options?: WatchOptions<Immediate>,
): StopHandle;
export function watch<S extends WatchSourceList, Immediate extends boolean = false>(
  sources: S,
  cb: WatchCallback<S, Immediate>,
  options?: WatchOptions<Immediate>,
): StopHandle;
export function watch(
  source: WatchSource<any> | WatchSourceList,
  cb: WatchCallback<any, any>,
  options?: WatchOptions<any>,
): StopHandle {
  const isMulti = Array.isArray(source);
  const immediate = Boolean(options?.immediate);
  const once = Boolean(options?.once);
  const flush = options?.flush ?? 'sync';

  const readSource = isMulti
    ? () => (source as WatchSourceList).map((s) => s())
    : () => (source as WatchSource<any>)();

  let initialized = false;
  let oldValue: any = undefined;
  let pendingCleanups: (() => void)[] = [];
  let microtaskPending = false;
  let latestValue: any = undefined;
  let snapshotOldValue: any = undefined;
  let stopRequested = false;
  let stopEffect: StopHandle | null = null;
  let enclosingOwner = getActiveOwner();
  if (enclosingOwner !== null && !enclosingOwner.active) {
    return () => {};
  }

  const detachTrackingEffect = () => {
    if (stopEffect !== null) {
      const s = stopEffect;
      stopEffect = null;
      s();
    }
  };

  const unlinkFromOwner = () => {
    const owner = enclosingOwner;
    enclosingOwner = null;
    if (owner && owner.active && owner.removeDisposer) {
      owner.removeDisposer(stop);
    }
  };

  const runUserCleanup = () => {
    if (pendingCleanups.length > 0) {
      const list = pendingCleanups;
      pendingCleanups = [];
      const errors: unknown[] = [];
      untrack(() => {
        const prevOwner = setActiveOwner(null);
        const prevScope = setCurrentScope(null);
        try {
          runAllAndCollectErrors(list, errors);
        } finally {
          setCurrentScope(prevScope);
          setActiveOwner(prevOwner);
        }
      });
      rethrowCollected(errors, 'Multiple watch cleanups threw.');
    }
  };

  const registerCleanup: OnCleanup = (cleanupFn) => {
    if (typeof cleanupFn !== 'function') return;
    if (stopRequested) {
      untrack(cleanupFn);
      return;
    }
    pendingCleanups.push(cleanupFn);
  };

  const hasChanged = (next: any, prev: any): boolean => {
    if (!isMulti) return !Object.is(next, prev);
    for (let i = 0; i < next.length; i++) {
      if (!Object.is(next[i], prev[i])) return true;
    }
    return false;
  };

  const stop: StopHandle = () => {
    if (stopRequested) return;
    stopRequested = true;
    microtaskPending = false;
    unlinkFromOwner();
    try {
      runUserCleanup();
    } finally {
      detachTrackingEffect();
    }
  };

  if (enclosingOwner && enclosingOwner.active) {
    enclosingOwner.addDisposer(stop);
  }

  const invokeCallback = (nextVal: any, prevVal: WatchOldValue<any, any>) => {
    if (stopRequested) return;
    if (once) {
      // Unsubscribe tracking effect BEFORE running `cb` so synchronous self-writes
      // inside `cb` (including `flush: 'microtask'`) never trigger wasted re-reads.
      detachTrackingEffect();
    }
    const errors: unknown[] = [];
    try {
      runUserCleanup();
    } catch (err) {
      errors.push(err);
    }
    if (!stopRequested) {
      try {
        untrack(() => {
          const prevOwner = setActiveOwner(null);
          const prevScope = setCurrentScope(null);
          try {
            cb(nextVal as WatchValue<any>, prevVal, registerCleanup);
          } finally {
            setCurrentScope(prevScope);
            setActiveOwner(prevOwner);
          }
        });
      } catch (err) {
        errors.push(err);
      }
    }
    if (once) {
      try {
        stop();
      } catch (err) {
        errors.push(err);
      }
    }
    rethrowCollected(errors, 'Watch cleanup and callback threw.');
  };

  // Isolate the internal tracking effect from `enclosingOwner` because `stop` itself
  // is registered on `enclosingOwner` (ensuring user cleanups & microtask cancellation run too).
  const prevCreationOwner = setActiveOwner(null);
  try {
    stopEffect = effect(() => {
      if (stopRequested) return;
      const nextVal = readSource();

      if (!initialized) {
        initialized = true;
        oldValue = nextVal;
        if (immediate) {
          invokeCallback(nextVal, undefined);
        }
        return;
      }

      if (!hasChanged(nextVal, oldValue)) {
        return;
      }

      if (flush === 'microtask') {
        if (!microtaskPending) {
          microtaskPending = true;
          snapshotOldValue = oldValue;
          queueMicrotask(() => {
            if (!microtaskPending || stopRequested) return;
            microtaskPending = false;
            if (!hasChanged(latestValue, snapshotOldValue)) return;
            const prev = snapshotOldValue;
            oldValue = latestValue;
            invokeCallback(latestValue, prev);
          });
        }
        latestValue = nextVal;
        oldValue = nextVal;
        return;
      }

      const prev = oldValue;
      oldValue = nextVal;
      invokeCallback(nextVal, prev);
    });
  } catch (err) {
    stopRequested = true;
    microtaskPending = false;
    unlinkFromOwner();
    try {
      runUserCleanup();
    } catch {
      /* preserve original error */
    }
    throw err;
  } finally {
    setActiveOwner(prevCreationOwner);
  }

  if (stopRequested && stopEffect !== null) {
    const s = stopEffect;
    stopEffect = null;
    s();
  }

  return stop;
}
