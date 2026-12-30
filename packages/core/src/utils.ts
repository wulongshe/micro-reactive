import type { EqualityFn, Raw, ReadableState, ReadonlyState, WritableComputed } from './type';

/** Internal symbol attached to State and ReadonlyState proxies to retrieve underlying SourceNode. */
export const NODE_SYMBOL = Symbol('micro-reactive.node');

/** WeakSet storing objects explicitly marked as raw/opaque via `raw()`. */
const rawObjects = new WeakSet<object>();

/**
 * Marks an object so that `micro-reactive` treats it as an atomic/opaque value
 * without creating deep property lenses or shallow-cloning it during copy-on-write updates.
 *
 * Works safely on frozen objects (`Object.freeze`) without mutating the object itself.
 *
 * @example
 * ```ts
 * const canvasStore = state({
 *   zoom: 1,
 *   engine: raw(new ThirdPartyEngine()),
 * });
 * ```
 *
 * @public
 */
export function raw<T extends object>(value: T): Raw<T> {
  if (typeof value === 'object' && value !== null) {
    rawObjects.add(value);
  }
  return value as Raw<T>;
}

/**
 * Checks whether an object has been marked via `raw()`.
 *
 * @public
 */
export function isRaw(value: unknown): boolean {
  return typeof value === 'object' && value !== null && rawObjects.has(value);
}

/**
 * Checks whether `value` is a `State` or `ReadonlyState` reactive lens created by `micro-reactive`.
 *
 * @public
 */
export function isState<T = unknown>(value: unknown): value is ReadableState<T> {
  return (typeof value === 'function' || (typeof value === 'object' && value !== null)) && Boolean((value as any)[NODE_SYMBOL]);
}

/**
 * Checks whether `value` is a `computed` reactive lens created by `micro-reactive`.
 *
 * @public
 */
export function isComputed<T = unknown>(value: unknown): value is ReadonlyState<T> | WritableComputed<T> {
  if (typeof value !== 'function' && (typeof value !== 'object' || value === null)) {
    return false;
  }
  const node = (value as any)[NODE_SYMBOL];
  return Boolean(node && node.kind === 'computed' && !node.isStoreRoot);
}

/**
 * Checks whether `val` is a plain JavaScript object (`{}` or `Object.create(null)`) and not marked `raw`.
 */
export function isPlainObject(val: unknown): val is Record<PropertyKey, any> {
  if (typeof val !== 'object' || val === null || rawObjects.has(val)) {
    return false;
  }
  const proto = Object.getPrototypeOf(val);
  return proto === null || proto === Object.prototype;
}

/**
 * Checks whether `val` is a non-raw Array.
 */
export function isCloneableArray(val: unknown): val is any[] {
  return Array.isArray(val) && !rawObjects.has(val);
}

/**
 * Checks whether `val` supports spine copy-on-write cloning (PlainObject or non-raw Array).
 */
export function isCloneableContainer(val: unknown): val is Record<PropertyKey, any> | any[] {
  return isCloneableArray(val) || isPlainObject(val);
}

/**
 * Checks whether `val` is a non-null object that should be treated as an atomic opaque value
 * (`raw()` objects, `Date`, `Map`, `Set`, `RegExp`, `Promise`, `Error`, TypedArrays, and custom class instances).
 */
export function isOpaqueObject(val: unknown): boolean {
  return typeof val === 'object' && val !== null && !isCloneableContainer(val);
}

/**
 * Safely defines or updates an own enumerable data property without invoking `Object.prototype.__proto__` setters.
 */
export function defineOwnProp(target: Record<PropertyKey, any>, key: PropertyKey, value: any): void {
  if (key === '__proto__') {
    Object.defineProperty(target, key, {
      value,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  } else {
    target[key] = value;
  }
}

/**
 * Shallow-clones a plain object (`{}` or `Object.create(null)`) while preserving its prototype,
 * own property descriptors, and own `'__proto__'` properties without triggering prototype pollution.
 */
export function shallowClonePlain<T extends Record<PropertyKey, any>>(src: T): T {
  if (Object.getPrototypeOf(src) === Object.prototype) {
    return { ...src };
  }
  return Object.assign(Object.create(null), src);
}

/**
 * Vue 3 `@vue/reactivity` internal probe flags that must not synthesize child lens proxies.
 */
export function isVueInternalFlag(key: PropertyKey): boolean {
  return (
    key === '__v_skip' ||
    key === '__v_raw' ||
    key === '__v_isReactive' ||
    key === '__v_isReadonly' ||
    key === '__v_isShallow' ||
    key === '__v_isRef'
  );
}

/**
 * Converts a resolved state value into a JS primitive for `Symbol.toPrimitive` coercion (`${state}`, `Number(state)`).
 */
export function toPrimitiveValue(val: unknown, hint: string): unknown {
  if (val === null || (typeof val !== 'object' && typeof val !== 'function')) {
    return val;
  }
  const custom = (val as any)[Symbol.toPrimitive];
  if (typeof custom === 'function') {
    return custom.call(val, hint);
  }
  const methods = hint === 'string' ? ['toString', 'valueOf'] : ['valueOf', 'toString'];
  for (let i = 0; i < methods.length; i++) {
    const fn = (val as any)[methods[i]];
    if (typeof fn === 'function') {
      const res = fn.call(val);
      if (res === null || (typeof res !== 'object' && typeof res !== 'function')) {
        return res;
      }
    }
  }
  return hint === 'number' ? Number(val) : String(val);
}

/**
 * Checks whether `key` represents a valid non-negative integer array index.
 */
export function isIndexKey(key: PropertyKey): boolean {
  if (typeof key !== 'string') return false;
  const n = Number(key);
  return Number.isInteger(n) && n >= 0 && String(n) === key && n < 4294967295;
}

/**
 * Normalizes `StateOptions.equals` into an `EqualityFn`.
 */
export function resolveEquals<T>(equals?: EqualityFn<T> | false): EqualityFn<T> {
  if (equals === false) return () => false;
  return equals ?? Object.is;
}

/** Set of in-place Array.prototype mutator method names intercepted for copy-on-write updates. */
export const ARRAY_MUTATORS = new Set<PropertyKey>([
  'push',
  'pop',
  'shift',
  'unshift',
  'splice',
  'sort',
  'reverse',
  'fill',
  'copyWithin',
]);

/**
 * Checks whether two arrays have identical length, sparse hole structure, and `Object.is` elements.
 */
export function arraysShallowIdentical(a: any[], b: any[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (i in a !== i in b || !Object.is(a[i], b[i])) return false;
  }
  return true;
}

/**
 * Creates a clean callable proxy target with `name` and `length` stripped
 * and no non-configurable `prototype` property (arrow function) so business properties
 * and `ownKeys` / `getOwnPropertyDescriptor` traps never collide with `Function` own properties.
 */
export function createCleanCallableTarget(): () => void {
  const fn = () => {};
  delete (fn as any).name;
  delete (fn as any).length;
  return fn;
}
