/**
 * Custom equality comparator used to determine whether a state or computed value changed.
 * Returning `true` skips downstream notifications.
 * @public
 */
export type EqualityFn<T = any> = (prev: T, next: T) => boolean;

/**
 * Configuration options for `state()` and `computed()`.
 * @public
 */
export interface StateOptions<T = any> {
  /**
   * Custom equality function, or `false` to always notify on every write/recomputation.
   * Defaults to `Object.is`.
   */
  equals?: EqualityFn<T> | false;
  /**
   * Optional debug label for devtools / error diagnostics.
   */
  name?: string;
}

/**
 * Cleanup callback registrar passed into `effect` and `watch` callbacks.
 * @public
 */
export type OnCleanup = (cleanupFn: () => void) => void;

/**
 * Disposer function returned by `effect`, `watch`, and `subscribe`.
 * @public
 */
export type StopHandle = () => void;

/**
 * Configuration options for `effect()`.
 * @public
 */
export interface EffectOptions {
  /**
   * Custom scheduler invoked instead of immediate execution when dependencies change
   * after the initial synchronous run. Note: `scheduler` should eventually invoke `run()`
   * (or dispose the effect via `stop()`) so upstream dirty computed nodes are pulled.
   */
  scheduler?: (run: () => void) => void;
  /**
   * Optional debug label.
   */
  name?: string;
  /**
   * When `true`, prevents this effect from being automatically adopted and disposed
   * by an enclosing `effectScope` or parent `effect`.
   */
  detached?: boolean;
}

/**
 * Flush timing mode for `watch()`.
 * @public
 */
export type FlushMode = 'sync' | 'microtask';

/**
 * Configuration options for `watch()`.
 * @public
 */
export interface WatchOptions<Immediate extends boolean = boolean> {
  /**
   * Run callback immediately upon creation with `(currentValue, undefined)`.
   * Defaults to `false`.
   */
  immediate?: Immediate;
  /**
   * Callback execution timing. Defaults to `'sync'`.
   */
  flush?: FlushMode;
  /**
   * Automatically stop watching after the first change callback runs.
   */
  once?: boolean;
}

/**
 * Scope container managing grouped reactive effects and watchers.
 * @public
 */
export interface EffectScope {
  /** Whether this scope is still active (not stopped). */
  readonly active: boolean;
  /** Execute `fn` within this scope, collecting created effects/watchers. */
  run<T>(fn: () => T): T | undefined;
  /** Dispose all effects, watchers, and `onScopeDispose` hooks registered in this scope. */
  stop(): void;
}

/**
 * Built-in or non-plain objects treated as atomic values rather than deep lens proxies.
 * @public
 */
export type OpaqueObject =
  | ((...args: any[]) => any)
  | Date
  | RegExp
  | Error
  | Map<any, any>
  | Set<any>
  | WeakMap<any, any>
  | WeakSet<any>
  | Promise<any>
  | ArrayBuffer
  | SharedArrayBuffer
  | ArrayBufferView;

/**
 * Structural phantom brand carried by values returned from `raw()`, preventing TypeScript
 * from projecting deep reactive child lenses onto custom class instances or opaque objects
 * while keeping `Raw<T>` assignable to `T` across `.d.ts` bundles.
 * @public
 */
export interface RawBrand {
  /** @internal */
  readonly __microReactiveRaw?: { readonly __brand: 'micro-reactive.raw' };
}

/**
 * Marks type `T` as an atomic raw object skipped by deep reactive lenses.
 * @public
 */
export type Raw<T> = T & RawBrand;

type IsRaw<T> = '__microReactiveRaw' extends keyof NonNullable<T>
  ? 0 extends 1 & NonNullable<T>['__microReactiveRaw']
    ? false
    : [NonNullable<NonNullable<T>['__microReactiveRaw']>] extends [{ readonly __brand: 'micro-reactive.raw' }]
    ? [NonNullable<T>['__microReactiveRaw']] extends [never]
      ? false
      : true
    : false
  : false;

type IsOpaque<T> = [NonNullable<T>] extends [OpaqueObject] ? true : IsRaw<T>;

type RawForwardedProps<T> = IsRaw<T> extends true
  ? [T] extends [(...args: any[]) => any]
    ? unknown
    : [T] extends [object]
    ? {
        readonly [K in Exclude<
          keyof T,
          'then' | '__microReactiveRaw' | '__microReactiveNode' | '__microReactiveStateBrand'
        >]: T[K];
      }
    : unknown
  : unknown;

/**
 * Setter argument supporting direct values or functional updaters `(prev) => next`.
 * Whenever `T` is (or contains in a union) a function type, function values must be wrapped in an updater
 * `() => myFn` so runtime function-as-updater dispatch is never ambiguous.
 * @public
 */
export type SetterArg<T> = 0 extends 1 & T
  ? any
  : [Extract<T, (...args: any[]) => any>] extends [never]
  ? T | ((prev: T) => T)
  : Exclude<T, (...args: any[]) => any> | ((prev: T) => T);

/**
 * Zero-argument read call signature.
 * @public
 */
export interface GetterCall<T> {
  (): T;
  /** @internal */
  readonly __microReactiveNode: 'readonly' | 'writable';
}

/**
 * Read/write call signature for writable reactive signals (`state` and writable `computed`).
 * @public
 */
export interface SignalCall<T> extends GetterCall<T> {
  (next: SetterArg<T>): T;
  /** @internal */
  readonly __microReactiveNode: 'writable';
}

/**
 * Structural phantom brand carried by `ReadonlyState<T>` so readonly `computed` lenses
 * are never assignable to writable `State<T>` or `WritableComputed<T>` parameters.
 * @public
 */
export interface ReadonlyBrand {
  /** @internal */
  readonly __microReactiveNode: 'readonly';
}

/**
 * Structural phantom brand carried by `State<T>` (and NOT by `WritableComputed<T>` or `ReadonlyState<T>`).
 * Uses a string literal property key so cross-bundle `.d.ts` files (`micro-reactive` vs `micro-reactive/store`)
 * always match structurally without `unique symbol` identity splitting.
 * @public
 */
export interface StateBrand<T> {
  /** @internal */
  readonly __microReactiveStateBrand?: { value: T };
}

/**
 * Minimal readable reactive node (satisfied by `State<T>`, `WritableComputed<T>`, and `ReadonlyState<T>`).
 * @public
 */
export type ReadableState<T> = GetterCall<T>;

/**
 * Non-mutating `Array.prototype` methods forwarded on reactive array lenses.
 * @public
 */
export type ReadonlyArrayMethods<E> = Pick<
  ReadonlyArray<E>,
  | 'slice'
  | 'concat'
  | 'join'
  | 'includes'
  | 'indexOf'
  | 'lastIndexOf'
  | 'forEach'
  | 'map'
  | 'filter'
  | 'reduce'
  | 'reduceRight'
  | 'find'
  | 'findIndex'
  | 'every'
  | 'some'
  | 'flatMap'
  | 'entries'
  | 'keys'
  | 'values'
> & {
  flat<D extends number = 1>(depth?: D): FlatArray<readonly E[], D>[];
};

/**
 * Readonly array methods and `length` lens exposed on `ReadonlyState<readonly E[]>` and `WritableComputed<E[]>`.
 * @public
 */
export interface ReadonlyArrayStateMethods<E> extends ReadonlyArrayMethods<E> {
  readonly length: ReadonlyState<number>;
  [Symbol.iterator](): IterableIterator<ReadonlyState<E>>;
}

/**
 * Array methods exposed directly on `State<E[]>` lenses, performing copy-on-write updates on mutators.
 * @public
 */
export interface ArrayStateMethods<E> extends ReadonlyArrayMethods<E> {
  readonly length: State<number>;
  push(...items: E[]): number;
  pop(): E | undefined;
  shift(): E | undefined;
  unshift(...items: E[]): number;
  splice(start: number, deleteCount?: number): E[];
  splice(start: number, deleteCount: number, ...items: E[]): E[];
  sort(compareFn?: (a: E, b: E) => number): E[];
  reverse(): E[];
  fill(value: E, start?: number, end?: number): E[];
  copyWithin(target: number, start: number, end?: number): E[];
  [Symbol.iterator](): IterableIterator<State<E>>;
}

/**
 * Helper to detect `any` so `State<any>` preserves arbitrary property access.
 */
type IsAny<T> = 0 extends 1 & T ? true : false;

/**
 * Propagates `| undefined` to child property lenses when parent container `T` itself is nullable (`null | undefined`).
 */
type PropagateNullish<T, V> = null extends T ? V | undefined : undefined extends T ? V | undefined : V;

/**
 * Maps tuple fixed numeric positions to per-element `ReadonlyState` lenses while keeping general index access.
 */
type ReadonlyTupleLenses<TOuter, T extends readonly any[], E> = (number extends T['length']
  ? unknown
  : {
      readonly [K in keyof T as K extends `${number}`
        ? K extends `${infer N extends number}`
          ? N
          : never
        : never]-?: ReadonlyState<PropagateNullish<TOuter, T[K]>>;
    }) & { readonly [K in number]: ReadonlyState<E> };

/**
 * Maps tuple fixed numeric positions to per-element `State` lenses while keeping general index access.
 */
type WritableTupleLenses<TOuter, T extends readonly any[], E> = (number extends T['length']
  ? unknown
  : {
      readonly [K in keyof T as K extends `${number}`
        ? K extends `${infer N extends number}`
          ? N
          : never
        : never]-?: State<PropagateNullish<TOuter, T[K]>>;
    }) & { readonly [K in number]: State<E> };

/**
 * Readonly child lens properties for `ReadonlyState<T>` and `WritableComputed<T>`.
 */
type ReadonlyLensProps<T> = IsAny<T> extends true
  ? Record<PropertyKey, any>
  : IsOpaque<T> extends true
  ? RawForwardedProps<T>
  : [T] extends [readonly (infer E)[]]
  ? ReadonlyTupleLenses<T, T, E> & ReadonlyArrayStateMethods<E>
  : NonNullable<T> extends readonly (infer E)[]
  ? ReadonlyTupleLenses<T, NonNullable<T>, PropagateNullish<T, E>> & {
      readonly length: ReadonlyState<PropagateNullish<T, number>>;
    }
  : NonNullable<T> extends Record<PropertyKey, any>
  ? {
      readonly [K in keyof NonNullable<T>]-?: ReadonlyState<PropagateNullish<T, NonNullable<T>[K]>>;
    }
  : unknown;

/**
 * Readonly reactive lens (returned by readonly `computed`).
 * Supports `node()` reading as well as deep property lens destructuring.
 *
 * @remarks
 * Every lens is a callable function proxy. Always invoke with `()` to read the value
 * (e.g. `summary.total()`, NOT `summary.total`).
 *
 * @public
 */
export type ReadonlyState<T> = GetterCall<T> & ReadonlyBrand & ReadonlyLensProps<T>;

/**
 * Writable computed lens (returned by `computed({ get, set })`).
 * Top-level supports `node()` read and `node(val | updater)` write (and array CoW mutators when `T` is a mutable array),
 * while child property lenses are readonly derived `ReadonlyState` lenses.
 * @public
 */
export type WritableComputed<T> = SignalCall<T> &
  (IsAny<T> extends true
    ? Record<PropertyKey, any>
    : IsOpaque<T> extends true
    ? RawForwardedProps<T>
    : [T] extends [(infer E)[]]
    ? ReadonlyTupleLenses<T, T, E> &
        Omit<ArrayStateMethods<E>, 'length' | typeof Symbol.iterator> & {
          readonly length: ReadonlyState<number>;
          [Symbol.iterator](): IterableIterator<ReadonlyState<E>>;
        }
    : ReadonlyLensProps<T>);

/**
 * Writable reactive lens (returned by `state`).
 * Supports `node()` read, `node(val | updater)` write, deep property access, and destructuring.
 *
 * @remarks
 * - Always invoke with `()` to read (`user.name()`, NOT `user.name` which returns `Function.name`).
 * - When `T` is a function type, wrap function values as `fnLens(() => nextFn)` so single-arg
 *   calls are not treated as `updater(prev)`.
 *
 * @public
 */
export type State<T> = SignalCall<T> &
  StateBrand<T> &
  (IsAny<T> extends true
    ? Record<PropertyKey, any>
    : IsOpaque<T> extends true
    ? RawForwardedProps<T>
    : [T] extends [(infer E)[]]
    ? WritableTupleLenses<T, T, E> & ArrayStateMethods<E>
    : [T] extends [readonly (infer E)[]]
    ? ReadonlyTupleLenses<T, T, E> & ReadonlyArrayStateMethods<E>
    : NonNullable<T> extends (infer E)[]
    ? WritableTupleLenses<T, NonNullable<T>, PropagateNullish<T, E>> & {
        readonly length: State<PropagateNullish<T, number>>;
      }
    : NonNullable<T> extends readonly (infer E)[]
    ? ReadonlyTupleLenses<T, NonNullable<T>, PropagateNullish<T, E>> & {
        readonly length: ReadonlyState<PropagateNullish<T, number>>;
      }
    : NonNullable<T> extends Record<PropertyKey, any>
    ? {
        readonly [K in keyof NonNullable<T>]-?: State<PropagateNullish<T, NonNullable<T>[K]>>;
      }
    : unknown);

/**
 * Compile-time constraint rejecting arrays and opaque/raw values on `patch(node, partial)`.
 * @public
 */
export type PatchNodeConstraint<T> = IsAny<T> extends true
  ? unknown
  : [NonNullable<T>] extends [readonly any[]]
  ? never
  : IsOpaque<T> extends true
  ? never
  : unknown;

/**
 * Getter/setter pair for writable `computed`.
 * @public
 */
export interface WritableComputedOptions<T> {
  get: (prev?: T) => T;
  set: (value: T) => void;
}

/**
 * Single watchable reactive source (a `State`, `ReadonlyState`, or plain getter function).
 * @public
 */
export type WatchSource<T = any> = ReadableState<T> | (() => T);

/**
 * Tuple/array of watchable sources.
 * @public
 */
export type WatchSourceList = readonly WatchSource<any>[];

/**
 * Extracts resolved value types from a single `WatchSource` or tuple/array of `WatchSource`s.
 * @public
 */
export type WatchValue<S> = S extends WatchSource<infer V>
  ? V
  : S extends WatchSourceList
  ? { -readonly [K in keyof S]: WatchValue<S[K]> }
  : never;

/**
 * Old value parameter type in `watch` (may be `undefined` on the initial run when `immediate: true`).
 * @public
 */
export type WatchOldValue<S, Immediate extends boolean> = Immediate extends true
  ? WatchValue<S> | undefined
  : WatchValue<S>;

/**
 * Callback signature for `watch`.
 * @public
 */
export type WatchCallback<S, Immediate extends boolean = false> = (
  value: WatchValue<S>,
  oldValue: WatchOldValue<S, Immediate>,
  onCleanup: OnCleanup,
) => void;

// ==================== Optional Store Types (micro-reactive/store) ====================

/**
 * Store getters record.
 * @public
 */
export type StoreGetters<T = Record<string | symbol, any>> = {
  [K in keyof T]: () => T[K];
};

/**
 * Store actions record.
 * @public
 */
export type StoreActions = {
  [key: string | symbol]: (...args: any[]) => any;
};

/**
 * Computed properties mapped from store getters.
 * @public
 */
export type StoreComputeds<G extends StoreGetters> = {
  readonly [K in keyof G]: ReadonlyState<ReturnType<G[K]>>;
};

/**
 * Options object passed to `defineStore`.
 * @public
 */
export interface StoreOptions<
  Id extends string,
  S extends Record<string | symbol, any>,
  G extends StoreGetters,
  A extends StoreActions,
> {
  id: Id;
  state: S | (() => S);
  getters?: G & ThisType<Store<Id, S, G, A>>;
  actions?: A & ThisType<Store<Id, S, G, A>>;
}

/**
 * Reactive store instance returned by options `defineStore`.
 * @public
 */
export type Store<
  Id extends string,
  S extends Record<string | symbol, any>,
  G extends StoreGetters = Record<never, never>,
  A extends StoreActions = Record<never, never>,
> = {
  readonly $id: Id;
  $reset: () => void;
  $patch: (partial: Partial<S> | ((prev: S) => Partial<S>)) => S;
  $subscribe: (listener: (state: S) => void) => StopHandle;
} & State<S> &
  StoreComputeds<G> &
  Readonly<A>;

/**
 * Helper extracting the unwrapped value type `V` from writable `State<V>` members of a setup store return object.
 * @public
 */
export type ExtractSetupStateValue<T> = 0 extends 1 & T
  ? never
  : '__microReactiveStateBrand' extends keyof T
  ? NonNullable<T['__microReactiveStateBrand']> extends { value: infer V }
    ? V
    : never
  : never;

/**
 * Plain state snapshot shape inferred from writable `State<T>` signals returned by a composition `defineStore(id, setup)` function.
 * @public
 */
export type SetupStoreState<R> = {
  [K in keyof R as [ExtractSetupStateValue<R[K]>] extends [never] ? never : K]: ExtractSetupStateValue<R[K]>;
};

/**
 * Callable read / partial-patch signature on a composition `SetupStore`.
 * @public
 */
export interface SetupStoreCall<S> extends GetterCall<S> {
  (partial: Partial<S> | ((prev: S) => Partial<S>)): S;
  /** @internal */
  readonly __microReactiveNode: 'writable';
}

/**
 * Reactive store instance returned by composition `defineStore(id, setup)`.
 * @public
 */
export type SetupStore<Id extends string, R extends Record<string | symbol, any>> = {
  readonly $id: Id;
  $reset: () => void;
  $patch: (
    partial: Partial<SetupStoreState<R>> | ((prev: SetupStoreState<R>) => Partial<SetupStoreState<R>>),
  ) => SetupStoreState<R>;
  $subscribe: (listener: (state: SetupStoreState<R>) => void) => StopHandle;
} & SetupStoreCall<SetupStoreState<R>> &
  Readonly<R>;
