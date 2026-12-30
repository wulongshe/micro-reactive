import {
  customRef,
  getCurrentInstance,
  getCurrentScope as getVueScope,
  inject,
  onScopeDispose as onVueScopeDispose,
  ssrContextKey,
  type Ref,
} from 'vue';
import {
  NODE_SYMBOL,
  effect,
  isState,
  peek,
  subscribe,
  untrack,
  type OnCleanup,
  type ReadableState,
  type ReadonlyState,
  type SignalCall,
  type State,
  type StopHandle,
  type WritableComputed,
} from 'micro-reactive';

function isVueSSR(): boolean {
  return Boolean(getCurrentInstance()) && Boolean(inject(ssrContextKey, null));
}

/**
 * Bridges a `micro-reactive` `State<T>`, `WritableComputed<T>`, or `ReadonlyState<T>` lens
 * (or a dynamic getter `() => props.lens` / `() => users[selectedId()].name`) into a native Vue 3 `Ref<T>`.
 * Works seamlessly with `<template>` auto-unwrapping, `v-model`, Vue `computed`/`watch`,
 * avoids leaking subscriptions during Vue SSR (`renderToString`, including post-`await` async setup),
 * and automatically unsubscribes when the enclosing Vue component or `effectScope` disposes.
 *
 * Note: As with standard Vue Composition API lifecycle hooks, call `useMicroRef` synchronously
 * during `setup()` (before the first `await`) or inside an active Vue `effectScope`.
 *
 * @example
 * ```vue
 * <script setup lang="ts">
 * import { state } from 'micro-reactive';
 * import { useMicroRef } from '@micro-reactive/vue';
 *
 * const user = state({ name: 'Alice' });
 * const name = useMicroRef(user.name); // auto-unwraps in <template> and works with v-model
 * </script>
 * <template><input v-model="name" /></template>
 * ```
 *
 * @public
 */
export function useMicroRef<T>(node: State<T> | WritableComputed<T> | SignalCall<T>): Ref<T>;
export function useMicroRef<T>(node: ReadonlyState<T>): Readonly<Ref<T>>;
export function useMicroRef<T>(getter: () => State<T> | WritableComputed<T> | SignalCall<T>): Ref<T>;
export function useMicroRef<T>(getter: () => ReadonlyState<T>): Readonly<Ref<T>>;
export function useMicroRef<T>(node: ReadableState<T>): Readonly<Ref<T>>;
export function useMicroRef<T>(getter: () => ReadableState<T>): Readonly<Ref<T>>;
export function useMicroRef<T>(nodeOrGetter: ReadableState<T> | (() => ReadableState<T>)): Ref<T> {
  const hasScope = Boolean(getVueScope());
  const passive = !hasScope || isVueSSR();
  const isStatic = isState<T>(nodeOrGetter);
  const resolveNode = (): ReadableState<T> =>
    isStatic ? nodeOrGetter : untrack(() => (nodeOrGetter as () => ReadableState<T>)());

  let subscribedNode: ReadableState<T> | null = null;
  let stop: StopHandle | null = null;
  let disposed = false;
  let syncing = false;

  const bridged = customRef<T>((track, trigger) => {
    const syncSubscription = (target: ReadableState<T>) => {
      if (passive || disposed) return;
      if (stop !== null && subscribedNode === target) return;

      stop?.();
      stop = null;
      subscribedNode = null;

      if (isStatic) {
        const nextStop = subscribe(target, trigger);
        subscribedNode = target;
        stop = nextStop;
        return;
      }

      const getter = nodeOrGetter as () => ReadableState<T>;
      syncing = true;
      try {
        let resolvedTarget: ReadableState<T> | null = null;
        const nextStop = effect(
          () => {
            const nextTarget = getter();
            if (!isState<T>(nextTarget)) {
              throw new TypeError('Expected a micro-reactive State or ReadonlyState node.');
            }
            resolvedTarget = nextTarget;
            subscribedNode = nextTarget;
            try {
              nextTarget();
            } catch (err) {
              const internal = (nextTarget as any)[NODE_SYMBOL];
              if (syncing && internal?.running) {
                subscribedNode = null;
                throw err;
              }
            }
            if (!syncing) {
              trigger();
            }
          },
          { detached: true },
        );
        subscribedNode = resolvedTarget;
        stop = nextStop;
      } finally {
        syncing = false;
      }
    };

    return {
      get() {
        track();
        const current = resolveNode();
        syncSubscription(current);
        return peek(current);
      },
      set(nextValue: T) {
        const current = resolveNode();
        const internal = (current as any)?.[NODE_SYMBOL];
        const targetSwitched = !passive && !disposed && subscribedNode !== null && subscribedNode !== current;
        if (!passive && !disposed) {
          syncSubscription(current);
        }
        const prevVer = internal ? internal.version : -1;
        (current as State<T>)((typeof nextValue === 'function' ? () => nextValue : nextValue) as any);
        const nextVer = internal ? internal.version : -1;
        if ((passive && nextVer !== prevVer) || (targetSwitched && nextVer === prevVer)) {
          trigger();
        }
      },
    };
  });

  if (!passive && hasScope) {
    onVueScopeDispose(() => {
      disposed = true;
      stop?.();
      stop = null;
      subscribedNode = null;
    });
  }

  return bridged;
}

/**
 * Runs a `micro-reactive` `effect` automatically disposed with the active Vue component / `effectScope`.
 * Skips persistent effect registration during Vue SSR or when called without an active Vue scope
 * to prevent global store subscription leaks.
 * Call synchronously before any `await` in `async setup()` or within an active `effectScope`.
 *
 * @example
 * ```ts
 * useMicroEffect(() => {
 *   console.log('User changed:', user.name());
 * });
 * ```
 *
 * @public
 */
export function useMicroEffect(fn: (onCleanup: OnCleanup) => void): StopHandle {
  const hasScope = Boolean(getVueScope());
  if (!hasScope || isVueSSR()) {
    return () => {};
  }
  const stop = effect(fn, { detached: true });
  onVueScopeDispose(stop);
  return stop;
}
