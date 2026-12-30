import {
  batch as solidBatch,
  createRoot,
  createSignal,
  getListener,
  getOwner,
  onCleanup,
  type Accessor,
  type Owner,
} from 'solid-js';
import {
  peek,
  registerBatcher,
  subscribe,
  type ReadableState,
  type SetterArg,
  type SignalCall,
  type State,
  type StopHandle,
  type WritableComputed,
} from 'micro-reactive';

interface BridgedSignal {
  track: Accessor<undefined>;
  trigger: () => void;
  owners: WeakSet<object>;
  refs: number;
  disposeScheduled: boolean;
  disposed: boolean;
  stop: StopHandle;
}

interface SolidBridgeGlobalState {
  signalCache: WeakMap<ReadableState<any>, BridgedSignal>;
  activeBridgeCount: number;
  unregisterBatcher: (() => void) | null;
}

const SOLID_BRIDGE_SYMBOL = Symbol.for('@micro-reactive/solid.bridge');
const globalScope = globalThis as unknown as Record<symbol, SolidBridgeGlobalState | undefined>;
const bridgeState: SolidBridgeGlobalState =
  globalScope[SOLID_BRIDGE_SYMBOL] ??
  (globalScope[SOLID_BRIDGE_SYMBOL] = {
    signalCache: new WeakMap<ReadableState<any>, BridgedSignal>(),
    activeBridgeCount: 0,
    unregisterBatcher: null,
  });

// Lazily capture Solid's singleton UNOWNED root owner on first tracked read so module load has zero side effects.
let unownedOwnerResolved = false;
let unownedOwner: Owner | null = null;

function getUnownedOwner(): Owner | null {
  if (!unownedOwnerResolved) {
    unownedOwnerResolved = true;
    unownedOwner = createRoot(() => getOwner());
  }
  return unownedOwner;
}

function ensureBatcherRegistered(): void {
  if (bridgeState.unregisterBatcher === null) {
    bridgeState.unregisterBatcher = registerBatcher(solidBatch);
  }
}

function maybeUnregisterBatcher(): void {
  if (bridgeState.activeBridgeCount === 0 && bridgeState.unregisterBatcher !== null) {
    bridgeState.unregisterBatcher();
    bridgeState.unregisterBatcher = null;
  }
}

function isDisposableOwner(owner: Owner | null): owner is Owner {
  return owner !== null && owner !== getUnownedOwner();
}

function getOrCreateEntry<T>(node: ReadableState<T>): BridgedSignal {
  let entry = bridgeState.signalCache.get(node);
  if (!entry || entry.disposed) {
    const [track, trigger] = createSignal<undefined>(undefined, { equals: false });
    const stop = subscribe(node, () => {
      trigger();
    });
    ensureBatcherRegistered();
    bridgeState.activeBridgeCount++;
    entry = {
      track,
      trigger,
      owners: new WeakSet<object>(),
      refs: 0,
      disposeScheduled: false,
      disposed: false,
      stop,
    };
    bridgeState.signalCache.set(node, entry);
  }
  return entry;
}

function disposeEntry<T>(node: ReadableState<T>, entry: BridgedSignal): void {
  if (entry.disposed) return;
  entry.disposed = true;
  entry.stop();
  if (bridgeState.signalCache.get(node) === entry) {
    bridgeState.signalCache.delete(node);
  }
  bridgeState.activeBridgeCount = Math.max(0, bridgeState.activeBridgeCount - 1);
  maybeUnregisterBatcher();
}

function acquireForOwner<T>(node: ReadableState<T>, owner: Owner): BridgedSignal {
  const entry = getOrCreateEntry(node);
  if (!entry.owners.has(owner)) {
    entry.owners.add(owner);
    entry.refs++;
    onCleanup(() => {
      entry.owners.delete(owner);
      entry.refs--;
      if (entry.refs <= 0 && !entry.disposeScheduled) {
        entry.disposeScheduled = true;
        // Defer disposal across microtask boundary so synchronous effect re-runs / remounts reuse the subscription
        queueMicrotask(() => {
          entry.disposeScheduled = false;
          if (entry.refs <= 0) {
            disposeEntry(node, entry);
          }
        });
      }
    });
  }
  return entry;
}

/**
 * Bridges any `micro-reactive` `State<T>` or `ReadonlyState<T>` into a native SolidJS `Accessor<T>`.
 *
 * Guarantees:
 * - SSR-safe & Universal: relies on `getListener() !== null` (always `false` in Solid SSR) without coupling to `solid-js/web`.
 * - Tear-free & single-flush: reads live `peek(node)` snapshots and wraps `micro-reactive` flush waves in `solidBatch`.
 * - Leak-free: deduplicates `onCleanup` registration per Solid `Owner` and ignores undisposable `UNOWNED` roots.
 *
 * @example
 * ```tsx
 * import { state } from 'micro-reactive';
 * import { fromMicro } from '@micro-reactive/solid';
 *
 * const counter = state(0);
 * export function Counter() {
 *   const count = fromMicro(counter);
 *   return <button onClick={() => counter((c) => c + 1)}>{count()}</button>;
 * }
 * ```
 *
 * @public
 */
export function fromMicro<T>(node: ReadableState<T>): Accessor<T> {
  return () => {
    if (getListener() !== null) {
      const currentOwner = getOwner();
      if (isDisposableOwner(currentOwner)) {
        acquireForOwner(node, currentOwner).track();
      } else {
        const active = bridgeState.signalCache.get(node);
        if (active && !active.disposed) {
          active.track();
        }
      }
    }
    return peek(node);
  };
}

/**
 * Bridges a writable `micro-reactive` `State<T>` (or `WritableComputed<T>`) into a SolidJS-idiomatic `[get, set]` tuple.
 *
 * @example
 * ```tsx
 * const [name, setName] = useMicroSignal(user.name);
 * return <input value={name()} onInput={(e) => setName(e.currentTarget.value)} />;
 * ```
 *
 * @public
 */
export function useMicroSignal<T>(
  node: State<T> | WritableComputed<T> | SignalCall<T>,
): [Accessor<T>, (next: SetterArg<T>) => T] {
  const accessor = fromMicro(node);
  const setter = (next: SetterArg<T>): T => (node as SignalCall<T>)(next);
  return [accessor, setter];
}
