import {
  useCallback,
  useEffect as useReactEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type DependencyList,
} from 'react';
import {
  computed,
  effect,
  peek,
  state,
  subscribe,
  type EqualityFn,
  type OnCleanup,
  type ReadableState,
  type ReadonlyState,
  type State,
  type StateOptions,
} from 'micro-reactive';

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' &&
  typeof window.document !== 'undefined' &&
  typeof window.document.createElement !== 'undefined'
    ? useLayoutEffect
    : useReactEffect;

/**
 * Initializer argument supporting direct values or lazy initializers `() => T`.
 * Whenever `T` is (or contains in a union) a function type, function values must be wrapped
 * as `() => myFn` so runtime lazy-initializer dispatch is unambiguous at compile time.
 *
 * @public
 */
export type InitializerArg<T> = 0 extends 1 & T
  ? any
  : [Extract<T, (...args: any[]) => any>] extends [never]
  ? T | (() => T)
  : Exclude<T, (...args: any[]) => any> | (() => T);

/**
 * Subscribes a React component to any `State<T>` or `ReadonlyState<T>` lens
 * using `useSyncExternalStore` (Concurrent Mode & StrictMode tear-free).
 * Optionally accepts a `selector` and custom `isEqual` comparator to subscribe to derived slices
 * without causing unnecessary re-renders.
 *
 * @remarks
 * During React render, ALWAYS subscribe via `useValue(lens)` rather than calling `lens()` directly,
 * because bare `lens()` reads do not subscribe the React component to re-render.
 *
 * @example
 * ```tsx
 * import { state } from 'micro-reactive';
 * import { useValue } from '@micro-reactive/react';
 *
 * const user = state({ name: 'Alice', visits: 0 });
 *
 * export function ProfileBadge() {
 *   const name = useValue(user.name);
 *   return <button onClick={() => user.visits((n) => n + 1)}>{name}</button>;
 * }
 * ```
 *
 * @public
 */
export function useValue<T>(node: ReadableState<T>): T;
export function useValue<T, S>(node: ReadableState<T>, selector: (value: T) => S, isEqual?: EqualityFn<S>): S;
export function useValue<T, S = T>(
  node: ReadableState<T>,
  selector?: (value: T) => S,
  isEqual: EqualityFn<S> = Object.is,
): S {
  const sub = useCallback((onStoreChange: () => void) => subscribe(node, onStoreChange), [node]);
  const committedRef = useRef<{ hasValue: boolean; value: S }>({
    hasValue: false,
    value: undefined as unknown as S,
  });

  const getSnap = useMemo(() => {
    if (!selector) {
      return () => peek(node) as unknown as S;
    }
    let hasMemo = false;
    let memoizedSource!: T;
    let memoizedSelection!: S;

    return () => {
      const nextSource = peek(node);
      if (hasMemo && Object.is(memoizedSource, nextSource)) {
        return memoizedSelection;
      }

      const nextSelection = selector(nextSource);
      if (hasMemo && isEqual(memoizedSelection, nextSelection)) {
        memoizedSource = nextSource;
        return memoizedSelection;
      }

      const committed = committedRef.current;
      if (committed.hasValue && isEqual(committed.value, nextSelection)) {
        hasMemo = true;
        memoizedSource = nextSource;
        memoizedSelection = committed.value;
        return memoizedSelection;
      }

      hasMemo = true;
      memoizedSource = nextSource;
      memoizedSelection = nextSelection;
      return nextSelection;
    };
  }, [node, selector, isEqual]);

  const value = useSyncExternalStore(sub, getSnap, getSnap);

  useIsomorphicLayoutEffect(() => {
    committedRef.current.hasValue = true;
    committedRef.current.value = value;
  }, [value]);

  return value;
}

/**
 * Creates a component-scoped `State<T>` instance persisted across re-renders.
 * Passing child lenses (e.g. `form.user.name`) to child components allows children
 * to read/write directly without re-rendering the parent component.
 *
 * Note: A function `initialValue` is treated as a lazy initializer `() => T`
 * (wrap function values as `() => myFn`, matching `React.useState`).
 *
 * @example
 * ```tsx
 * const form = useMicroState({ email: '', remember: true });
 * const email = useValue(form.email);
 * ```
 *
 * @public
 */
export function useMicroState<T>(initialValue: InitializerArg<T>, options?: StateOptions<T>): State<T> {
  const [node] = useState<State<T>>(() => {
    const init = typeof initialValue === 'function' ? (initialValue as () => T)() : (initialValue as T);
    return state(init, options);
  });
  return node;
}

/**
 * Creates a component-scoped memoized `ReadonlyState<T>` computed lens.
 * Pass a React `deps` array whenever `getter` closes over React props or local React state
 * (mirroring `React.useMemo`); omit `deps` only for pure signal-derived computations.
 *
 * Safe under React 18/19 Concurrent Rendering and StrictMode: uses Fiber-managed `useMemo`
 * without mutating `.current` refs during render or risking stale prop reads before commit.
 *
 * @example
 * ```tsx
 * const scaled = useMicroComputed(() => counter() * factor, [factor]);
 * const value = useValue(scaled);
 * ```
 *
 * @public
 */
export function useMicroComputed<T>(getter: (prev?: T) => T, options?: StateOptions<T>): ReadonlyState<T>;
export function useMicroComputed<T>(
  getter: (prev?: T) => T,
  deps: DependencyList,
  options?: StateOptions<T>,
): ReadonlyState<T>;
export function useMicroComputed<T>(
  getter: (prev?: T) => T,
  depsOrOptions?: DependencyList | StateOptions<T>,
  maybeOptions?: StateOptions<T>,
): ReadonlyState<T> {
  const hasDeps = Array.isArray(depsOrOptions);
  const deps = hasDeps ? (depsOrOptions as DependencyList) : [];
  const options = hasDeps ? maybeOptions : ((depsOrOptions as StateOptions<T> | undefined) ?? maybeOptions);

  return useMemo(() => computed(getter, options), deps);
}

/**
 * Runs a `micro-reactive` `effect` bound to the React component lifecycle,
 * automatically disposing reactive subscriptions on unmount.
 *
 * Pass a React `deps` array whenever `fn` closes over React props or local React state
 * (especially when React state gates which signals are read); omit `deps` only for pure signal-driven effects.
 *
 * @example
 * ```tsx
 * useMicroEffect(() => {
 *   document.title = `Count: ${counter()}`;
 * });
 * ```
 *
 * @public
 */
export function useMicroEffect(fn: (onCleanup: OnCleanup) => void, deps: DependencyList = []): void {
  const fnRef = useRef(fn);
  useIsomorphicLayoutEffect(() => {
    fnRef.current = fn;
  });

  useReactEffect(() => {
    return effect((onCleanup) => fnRef.current(onCleanup), { detached: true });
  }, deps);
}
