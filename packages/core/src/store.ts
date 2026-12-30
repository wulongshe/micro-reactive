import {
  batch,
  computed,
  isComputed,
  isRaw,
  isState,
  NODE_SYMBOL,
  peek,
  state,
  subscribe,
} from './index';
import type {
  SetupStore,
  State,
  StopHandle,
  Store,
  StoreActions,
  StoreGetters,
  StoreOptions,
} from './type';

function isPlainRecord(val: unknown): val is Record<PropertyKey, any> {
  if (typeof val !== 'object' || val === null || isRaw(val)) {
    return false;
  }
  const proto = Object.getPrototypeOf(val);
  return proto === null || proto === Object.prototype;
}

function defineOwnProp(target: Record<PropertyKey, any>, key: PropertyKey, value: any): void {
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

function shallowCloneRecord<T extends Record<PropertyKey, any>>(src: T): T {
  if (Object.getPrototypeOf(src) === Object.prototype) {
    return { ...src };
  }
  return Object.assign(Object.create(null), src);
}

function isVueInternalFlag(key: PropertyKey): boolean {
  return (
    key === '__v_skip' ||
    key === '__v_raw' ||
    key === '__v_isReactive' ||
    key === '__v_isReadonly' ||
    key === '__v_isShallow' ||
    key === '__v_isRef'
  );
}

function deepClonePlain<T>(val: T, seen = new WeakMap<object, any>()): T {
  if (Array.isArray(val) && !isRaw(val)) {
    if (seen.has(val)) return seen.get(val);
    const out: any[] = [];
    seen.set(val, out);
    for (let i = 0; i < val.length; i++) {
      if (i in val) {
        out[i] = deepClonePlain(val[i], seen);
      }
    }
    out.length = val.length;
    return out as unknown as T;
  }
  if (isPlainRecord(val)) {
    if (seen.has(val)) return seen.get(val);
    const out: Record<PropertyKey, any> = Object.create(Object.getPrototypeOf(val));
    seen.set(val, out);
    for (const key of Reflect.ownKeys(val)) {
      const desc = Object.getOwnPropertyDescriptor(val, key);
      if (!desc) continue;
      if ('value' in desc) {
        Object.defineProperty(out, key, {
          ...desc,
          value: deepClonePlain(desc.value, seen),
        });
      } else {
        Object.defineProperty(out, key, desc);
      }
    }
    return out as T;
  }
  return val;
}

function cloneInitial<S>(rawState: S | (() => S)): S {
  if (typeof rawState === 'function') {
    return (rawState as () => S)();
  }
  return deepClonePlain(rawState);
}

function createStoreTarget(): () => void {
  const fn = () => {};
  delete (fn as any).name;
  delete (fn as any).length;
  return fn;
}

function isClassConstructor(fn: (...args: any[]) => any): boolean {
  return Function.prototype.toString.call(fn).startsWith('class ');
}

const BUILTIN_STORE_KEYS = new Set<string | symbol>(['$id', '$reset', '$patch', '$subscribe']);

function createCompositionStore<Id extends string, R extends Record<string | symbol, any>>(
  id: Id,
  setup: () => R,
): SetupStore<Id, R> {
  if (typeof id !== 'string' || id.length === 0) {
    throw new TypeError('Store id must be a non-empty string.');
  }

  const members = new Map<string | symbol, any>();
  const stateSignals = new Map<string | symbol, State<any>>();
  const initialValues = new Map<string | symbol, any>();

  const readSnapshot = (track: boolean): Record<string | symbol, any> => {
    const snap: Record<string | symbol, any> = {};
    for (const [k, sig] of stateSignals) {
      defineOwnProp(snap, k, track ? sig() : peek(sig));
    }
    return snap;
  };

  function applyPatch(partialOrUpdater: any) {
    const partial =
      typeof partialOrUpdater === 'function' ? partialOrUpdater(peek(snapshotNode)) : partialOrUpdater;
    if (!isPlainRecord(partial)) {
      throw new TypeError('patch() expects a plain object partial or updater returning a plain object.');
    }
    batch(() => {
      for (const k of Reflect.ownKeys(partial)) {
        if (!Object.prototype.propertyIsEnumerable.call(partial, k)) continue;
        const sig = stateSignals.get(k);
        if (sig) {
          const val = (partial as any)[k];
          sig(typeof val === 'function' ? () => val : val);
        }
      }
    });
    return peek(snapshotNode);
  }

  const snapshotNode: ReturnType<typeof computed<Record<string | symbol, any>>> = computed({
    get: () => readSnapshot(true),
    set: (next: any) => {
      applyPatch(next);
    },
  });
  const internalSnapshotNode = (snapshotNode as any)[NODE_SYMBOL];
  internalSnapshotNode.isStoreRoot = true;
  internalSnapshotNode.patch = applyPatch;

  const target = createStoreTarget();
  const storeProxy = new Proxy(target, {
    get(fnTarget, key) {
      if (key === NODE_SYMBOL) {
        return internalSnapshotNode;
      }
      if (members.has(key)) {
        return members.get(key);
      }
      if (key === 'then') return undefined;
      if (typeof key === 'string' && isVueInternalFlag(key)) {
        return key === '__v_skip' ? true : undefined;
      }
      if (key === 'toJSON') return () => snapshotNode();
      if (key === Symbol.toStringTag) return 'Store';
      if (key === Symbol.toPrimitive) {
        return (hint: string) => (hint === 'number' ? Number(snapshotNode()) : String(snapshotNode()));
      }
      return Reflect.get(fnTarget, key);
    },
    apply(_fnTarget, _thisArg, argArray) {
      if (argArray.length === 0) {
        return snapshotNode();
      }
      return applyPatch(argArray[0]);
    },
    has(_fnTarget, key) {
      if (key === NODE_SYMBOL) return true;
      return members.has(key);
    },
    deleteProperty(_fnTarget, key) {
      throw new TypeError(`Cannot delete store member "${String(key)}".`);
    },
    ownKeys() {
      return Array.from(members.keys());
    },
    set(_fnTarget, key) {
      throw new TypeError(
        `Cannot assign to "${String(key)}" directly; call the lens instead, e.g. store.${String(key)}(value).`,
      );
    },
    defineProperty(_fnTarget, key, descriptor) {
      if (key === '__v_skip' && descriptor.configurable !== false) {
        return true;
      }
      throw new TypeError(`Cannot define property "${String(key)}" on a reactive store proxy.`);
    },
    getOwnPropertyDescriptor(_fnTarget, key) {
      if (members.has(key)) {
        return {
          configurable: true,
          enumerable: !BUILTIN_STORE_KEYS.has(key),
          writable: false,
          value: members.get(key),
        };
      }
      return undefined;
    },
  });

  const setupResult = setup();
  if (typeof setupResult !== 'object' || setupResult === null || Array.isArray(setupResult)) {
    throw new TypeError(`Store "${id}" setup function must return a plain object.`);
  }

  for (const key of Reflect.ownKeys(setupResult)) {
    if (BUILTIN_STORE_KEYS.has(key)) {
      throw new Error(`Store "${id}" setup cannot use reserved key "${String(key)}".`);
    }
    const val = (setupResult as any)[key];
    if (isState(val) && !isComputed(val)) {
      stateSignals.set(key, val as State<any>);
      initialValues.set(key, deepClonePlain(peek(val)));
      members.set(key, val);
    } else if (typeof val === 'function' && !isState(val) && !isClassConstructor(val)) {
      members.set(key, (...args: any[]) => batch(() => val.apply(storeProxy, args)));
    } else {
      members.set(key, val);
    }
  }

  members.set('$id', id);
  members.set('$reset', () => {
    batch(() => {
      for (const [k, sig] of stateSignals) {
        const init = deepClonePlain(initialValues.get(k));
        sig(typeof init === 'function' ? () => init : init);
      }
    });
  });
  members.set('$patch', applyPatch);
  members.set('$subscribe', (listener: (val: any) => void): StopHandle =>
    subscribe(snapshotNode, () => listener(peek(snapshotNode))),
  );

  return storeProxy as unknown as SetupStore<Id, R>;
}

/**
 * Defines a structured singleton reactive store instance (available via `micro-reactive/store`).
 * Unlike Pinia's `useStore()` factory convention, `defineStore` returns the live `Store` proxy directly.
 *
 * Supports three forms:
 * 1. Composition setup store (recommended for complex logic & full TypeScript inference):
 *    `defineStore('counter', () => { const count = state(0); ... return { count }; })`
 * 2. Declarative options store:
 *    `defineStore({ id: 'counter', state: () => ({ count: 0 }), getters: { ... }, actions: { ... } })`
 * 3. Context callback options store:
 *    `defineStore((ctx) => ({ id: 'counter', state: () => ({ count: 0 }), ... }))`
 *
 * All state properties, computed getters, and batched bound actions can be freely destructured without losing reactivity.
 *
 * @example
 * ```ts
 * import { state, computed } from 'micro-reactive';
 * import { defineStore } from 'micro-reactive/store';
 *
 * export const counterStore = defineStore('counter', () => {
 *   const count = state(0);
 *   const double = computed(() => count() * 2);
 *   const increment = (step = 1) => count((c) => c + step);
 *   return { count, double, increment };
 * });
 *
 * const { count, double, increment } = counterStore;
 * increment(2);
 * console.log(count(), double()); // 2, 4
 * ```
 *
 * @public
 */
export function defineStore<
  Id extends string,
  S extends Record<string | symbol, any>,
  G extends StoreGetters = Record<never, never>,
  A extends StoreActions = Record<never, never>,
>(options: StoreOptions<Id, S, G, A>): Store<Id, S, G, A>;

export function defineStore<Id extends string, R extends Record<string | symbol, any>>(
  id: Id,
  setup: () => R,
): SetupStore<Id, R>;

export function defineStore<
  Id extends string,
  S extends Record<string | symbol, any>,
  G extends StoreGetters = Record<never, never>,
  A extends StoreActions = Record<never, never>,
  Context extends Store<Id, S, G, A> = Store<Id, S, G, A>,
>(setup: (context: Context) => StoreOptions<Id, S, G, A>): Store<Id, S, G, A>;

export function defineStore(optionsOrIdOrSetup: any, maybeSetup?: any): any {
  if (typeof optionsOrIdOrSetup === 'string' && typeof maybeSetup === 'function') {
    return createCompositionStore(optionsOrIdOrSetup, maybeSetup);
  }

  if (
    (typeof optionsOrIdOrSetup !== 'object' || optionsOrIdOrSetup === null || Array.isArray(optionsOrIdOrSetup)) &&
    typeof optionsOrIdOrSetup !== 'function'
  ) {
    throw new TypeError('defineStore() expects a store options object, (ctx) => options, or (id, setup).');
  }

  const extras = new Map<string | symbol, any>();
  const rootState: State<any> = state({});
  let storeId = '';

  const assertValidRootKeys = (candidate: Record<PropertyKey, any>, keys: readonly (string | symbol)[]) => {
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (BUILTIN_STORE_KEYS.has(k) || extras.has(k)) {
        throw new Error(
          `Store "${storeId}" state cannot overwrite reserved, getter, or action key "${String(k)}".`,
        );
      }
    }
  };

  const applyOptionsPatch = (partial: any) => {
    const initialCurrent = peek(rootState);
    if (!isPlainRecord(initialCurrent)) {
      throw new TypeError('patch() target must currently hold a non-null plain object.');
    }
    const delta = typeof partial === 'function' ? partial(initialCurrent) : partial;
    if (!isPlainRecord(delta)) {
      throw new TypeError('patch() expects a plain object partial or updater returning a plain object.');
    }
    const keys = Reflect.ownKeys(delta).filter((k) => Object.prototype.propertyIsEnumerable.call(delta, k));
    assertValidRootKeys(delta, keys);

    const current = peek(rootState);
    if (!isPlainRecord(current)) {
      throw new TypeError('patch() target must currently hold a non-null plain object.');
    }
    let changed = false;
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (!Object.prototype.hasOwnProperty.call(current, k) || !Object.is(current[k], (delta as any)[k])) {
        changed = true;
        break;
      }
    }
    if (!changed) return current;

    const nextObj = shallowCloneRecord(current);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      defineOwnProp(nextObj, k, (delta as any)[k]);
    }
    return rootState(() => nextObj);
  };

  const rootInternalNode = (rootState as any)[NODE_SYMBOL];
  rootInternalNode.isStoreRoot = true;
  rootInternalNode.patch = applyOptionsPatch;

  const target = createStoreTarget();
  const storeProxy = new Proxy(target, {
    get(_fnTarget, key) {
      if (extras.has(key)) {
        return extras.get(key);
      }
      if (key === Symbol.toStringTag) {
        const cur = peek(rootState);
        if (!(cur != null && typeof cur === 'object' && Object.prototype.hasOwnProperty.call(cur, Symbol.toStringTag))) {
          return 'Store';
        }
      }
      return Reflect.get(rootState as object, key);
    },
    apply(_fnTarget, thisArg, argArray) {
      if (argArray.length > 0) {
        const nextVal = typeof argArray[0] === 'function' ? argArray[0](peek(rootState)) : argArray[0];
        if (!isPlainRecord(nextVal)) {
          throw new TypeError('Store root state must evaluate to a plain object.');
        }
        assertValidRootKeys(nextVal, Reflect.ownKeys(nextVal));
        return rootState(() => nextVal);
      }
      return Reflect.apply(rootState as unknown as (...args: any[]) => any, thisArg, argArray);
    },
    has(_fnTarget, key) {
      return extras.has(key) || Reflect.has(rootState as object, key);
    },
    deleteProperty(_fnTarget, key) {
      if (extras.has(key)) {
        throw new TypeError(`Cannot delete store member "${String(key)}".`);
      }
      return Reflect.deleteProperty(rootState as object, key);
    },
    ownKeys() {
      const stateKeys = Reflect.ownKeys(rootState as object);
      const seen = new Set<string | symbol>(stateKeys);
      for (const k of extras.keys()) {
        if (!seen.has(k)) {
          stateKeys.push(k);
          seen.add(k);
        }
      }
      return stateKeys;
    },
    set(_fnTarget, key) {
      throw new TypeError(
        `Cannot assign to "${String(key)}" directly; call the lens instead, e.g. state.${String(key)}(value).`,
      );
    },

    defineProperty(_fnTarget, key, descriptor) {
      if (key === '__v_skip' && descriptor.configurable !== false) {
        return true;
      }
      throw new TypeError(`Cannot define property "${String(key)}" on a reactive state proxy.`);
    },

    getOwnPropertyDescriptor(_fnTarget, key) {
      if (extras.has(key)) {
        return {
          configurable: true,
          enumerable: !BUILTIN_STORE_KEYS.has(key),
          writable: false,
          value: extras.get(key),
        };
      }
      return Reflect.getOwnPropertyDescriptor(rootState as object, key);
    },
  });

  const resolvedOptions: StoreOptions<any, any, any, any> =
    typeof optionsOrIdOrSetup === 'function' ? optionsOrIdOrSetup(storeProxy) : optionsOrIdOrSetup;

  if (typeof resolvedOptions !== 'object' || resolvedOptions === null || Array.isArray(resolvedOptions)) {
    throw new TypeError('defineStore() options must resolve to a plain object.');
  }

  const { id, state: stateSource, getters = {}, actions = {} } = resolvedOptions;
  if (typeof id !== 'string' || id.length === 0) {
    throw new TypeError('Store id must be a non-empty string.');
  }
  storeId = id;

  const initialState = cloneInitial(stateSource);
  if (!isPlainRecord(initialState)) {
    throw new TypeError(`Store "${id}" state must evaluate to a plain object.`);
  }

  const stateKeySet = new Set<string | symbol>(Reflect.ownKeys(initialState));
  for (const key of stateKeySet) {
    if (BUILTIN_STORE_KEYS.has(key)) {
      throw new Error(`Store "${id}" state cannot use reserved key "${String(key)}".`);
    }
  }

  rootState(() => initialState);

  extras.set('$id', id);
  extras.set('$reset', () => {
    const nextInitial = cloneInitial(stateSource);
    if (!isPlainRecord(nextInitial)) {
      throw new TypeError(`Store "${id}" state must evaluate to a plain object.`);
    }
    assertValidRootKeys(nextInitial, Reflect.ownKeys(nextInitial));
    rootState(() => nextInitial);
  });
  extras.set('$patch', applyOptionsPatch);
  extras.set('$subscribe', (listener: (val: any) => void): StopHandle =>
    subscribe(rootState, () => listener(peek(rootState))),
  );

  for (const key of Reflect.ownKeys(getters)) {
    if (BUILTIN_STORE_KEYS.has(key) || stateKeySet.has(key) || extras.has(key)) {
      throw new Error(`Duplicate or reserved store getter key "${String(key)}" in store "${id}".`);
    }
    const getterFn = (getters as any)[key];
    if (typeof getterFn === 'function') {
      extras.set(key, computed(getterFn.bind(storeProxy)));
    }
  }

  for (const key of Reflect.ownKeys(actions)) {
    if (BUILTIN_STORE_KEYS.has(key) || stateKeySet.has(key) || extras.has(key)) {
      throw new Error(`Duplicate or reserved store action key "${String(key)}" in store "${id}".`);
    }
    const actionFn = (actions as any)[key];
    if (typeof actionFn === 'function') {
      extras.set(key, (...args: any[]) => batch(() => actionFn.apply(storeProxy, args)));
    }
  }

  return storeProxy;
}

export type {
  ExtractSetupStateValue,
  SetupStore,
  SetupStoreCall,
  SetupStoreState,
  Store,
  StoreActions,
  StoreComputeds,
  StoreGetters,
  StoreOptions,
} from './type';
