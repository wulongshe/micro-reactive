import {
  allocateSubscriberId,
  attachLinkToSource,
  bumpGlobalWriteEpoch,
  detachLinkFromSource,
  endBatch,
  enqueueEffect,
  NodeState,
  notifySourceSubscribers,
  startBatch,
  trackSource,
  untrack,
  type Link,
  type RunnableEffect,
  type SourceNode,
} from './graph';
import type {
  EqualityFn,
  PatchNodeConstraint,
  ReadableState,
  SetupStoreCall,
  SignalCall,
  State,
  StateOptions,
  StopHandle,
} from './type';
import {
  ARRAY_MUTATORS,
  arraysShallowIdentical,
  createCleanCallableTarget,
  defineOwnProp,
  isCloneableArray,
  isCloneableContainer,
  isIndexKey,
  isOpaqueObject,
  isPlainObject,
  isVueInternalFlag,
  NODE_SYMBOL,
  resolveEquals,
  shallowClonePlain,
  toPrimitiveValue,
} from './utils';

interface RootContainer {
  value: any;
}

interface WeakCleanupToken {
  parentWeak: WeakRef<TrieNode>;
  key: PropertyKey;
}

const childRegistry =
  typeof FinalizationRegistry !== 'undefined'
    ? new FinalizationRegistry<WeakCleanupToken>(({ parentWeak, key }) => {
        const parent = parentWeak.deref();
        if (!parent) return;
        const ref = parent.weakChildren.get(key);
        if (ref && ref.deref() === undefined) {
          parent.weakChildren.delete(key);
        }
      })
    : null;

export class TrieNode implements SourceNode {
  readonly kind = 'state' as const;
  readonly writable = true;
  readonly root: RootContainer;
  readonly parent: TrieNode | null;
  readonly key: PropertyKey | null;
  readonly path: readonly PropertyKey[];
  readonly equals: EqualityFn<any>;
  readonly name?: string;
  readonly proxy: State<any>;

  subsHead: Link | null = null;
  subsTail: Link | null = null;
  subCount = 0;
  version = 0;
  _activeLink: Link | null = null;

  /** Strong references ONLY to children that currently have active subscribers in their subtree */
  readonly activeChildren = new Map<PropertyKey, TrieNode>();
  /** Weak references to all alive child proxies so repeated property accesses return identical proxy instances */
  readonly weakChildren = new Map<PropertyKey, WeakRef<TrieNode>>();

  private pinned = false;

  constructor(
    root: RootContainer,
    parent: TrieNode | null,
    key: PropertyKey | null,
    path: readonly PropertyKey[],
    equals: EqualityFn<any>,
    name?: string,
  ) {
    this.root = root;
    this.parent = parent;
    this.key = key;
    this.path = path;
    this.equals = equals;
    this.name = name;
    this.proxy = createTrieProxy(this);
  }

  onSubCountChange(count: number): void {
    this.updatePinState(count > 0 || this.activeChildren.size > 0);
  }

  pinChild(key: PropertyKey, child: TrieNode): void {
    this.activeChildren.set(key, child);
    this.updatePinState(true);
  }

  unpinChild(key: PropertyKey): void {
    this.activeChildren.delete(key);
    this.updatePinState(this.subCount > 0 || this.activeChildren.size > 0);
  }

  private updatePinState(shouldPin: boolean): void {
    if (this.pinned === shouldPin) return;
    this.pinned = shouldPin;
    if (this.parent !== null && this.key !== null) {
      if (shouldPin) {
        this.parent.pinChild(this.key, this);
      } else {
        this.parent.unpinChild(this.key);
      }
    }
  }

  getChild(key: PropertyKey): TrieNode {
    const existingRef = this.weakChildren.get(key);
    if (existingRef !== undefined) {
      const existing = existingRef.deref();
      if (existing !== undefined) return existing;
    }

    const childPath = [...this.path, key];
    const child = new TrieNode(this.root, this, key, childPath, Object.is);
    this.weakChildren.set(key, new WeakRef(child));
    if (childRegistry !== null) {
      childRegistry.register(child.proxy, {
        parentWeak: new WeakRef(this),
        key,
      });
    }
    return child;
  }

  peek(): any {
    return resolveAtPath(this.root.value, this.path);
  }

  read(): any {
    trackSource(this);
    return this.peek();
  }

  write(arg: any): any {
    const initialPrevVal = resolveAtPath(this.root.value, this.path);
    const nextVal = typeof arg === 'function' ? arg(initialPrevVal) : arg;

    // Re-read root AFTER executing updater so re-entrant sibling writes inside updater are never overwritten
    const prevRoot = this.root.value;
    const prevVal = resolveAtPath(prevRoot, this.path);

    if (this.equals(prevVal, nextVal)) {
      return prevVal;
    }

    // Perform Spine Copy-on-Write along ancestor path
    const prevAncestors: any[] = [];
    if (this.path.length === 0) {
      this.root.value = nextVal;
    } else {
      this.root.value = updateSpine(prevRoot, this.path, 0, nextVal, prevAncestors);
    }
    const nextRoot = this.root.value;

    bumpGlobalWriteEpoch();
    startBatch();
    try {
      // 1. Notify direct subscribers of this node
      markChanged(this);

      // 1b. If `arr.length(n)` truncated an array, notify affected sibling index lenses under `this.parent`
      if (this.key === 'length' && this.parent !== null && this.parent.weakChildren.size > 0) {
        const prevParentVal = prevAncestors[this.path.length - 1];
        const nextParentVal = resolveAtPath(nextRoot, this.parent.path);
        if (Array.isArray(prevParentVal) && Array.isArray(nextParentVal)) {
          notifyChangedDescendants(this.parent, prevParentVal, nextParentVal, this);
        }
      }

      // 2. Notify ancestor subscribers upward to root (respecting custom `equals` on ancestor nodes)
      let anc = this.parent;
      let depth = this.path.length - 1;
      while (anc !== null) {
        const prevAncVal = prevAncestors[depth];
        const nextAncVal = resolveAtPath(nextRoot, anc.path);
        if (!anc.equals(prevAncVal, nextAncVal)) {
          markChanged(anc);
        }
        // Check if an array's `.length` child lens changed (including auto-vivified arrays `undefined -> [...]`)
        if (Array.isArray(prevAncVal) || Array.isArray(nextAncVal)) {
          const prevLen = Array.isArray(prevAncVal) ? prevAncVal.length : undefined;
          const nextLen = Array.isArray(nextAncVal) ? nextAncVal.length : undefined;
          if (prevLen !== nextLen) {
            const lenChild = anc.weakChildren.get('length')?.deref();
            if (lenChild && lenChild !== this) {
              markChanged(lenChild);
            }
          }
        }
        anc = anc.parent;
        depth--;
      }

      // 3. Notify instantiated descendant lenses whose values actually changed
      if (this.weakChildren.size > 0) {
        notifyChangedDescendants(this, prevVal, nextVal);
      }
    } finally {
      endBatch();
    }

    return nextVal;
  }

  deleteKey(key: PropertyKey): boolean {
    const current = this.peek();
    if (current === undefined || current === null) {
      return true;
    }
    if (typeof current !== 'object') {
      throw new TypeError(`Cannot delete property "${String(key)}" on primitive value (${typeof current}).`);
    }
    if (isCloneableArray(current)) {
      if (!Object.prototype.hasOwnProperty.call(current, key)) {
        return true;
      }
      const copy = current.slice();
      const deleted = Reflect.deleteProperty(copy, key);
      if (deleted) {
        this.write(copy);
      }
      return deleted;
    }
    if (isPlainObject(current)) {
      if (!Object.prototype.hasOwnProperty.call(current, key)) {
        return true;
      }
      const copy = shallowClonePlain(current);
      const deleted = Reflect.deleteProperty(copy, key);
      if (deleted) {
        this.write(copy);
      }
      return deleted;
    }

    throw new TypeError(
      `Cannot delete property "${String(key)}" on a non-plain or raw object; replace the object value instead.`,
    );
  }
}

function resolveAtPath(rootVal: any, path: readonly PropertyKey[]): any {
  let cur = rootVal;
  for (let i = 0; i < path.length; i++) {
    if (cur == null) return undefined;
    cur = cur[path[i]];
  }
  return cur;
}

function updateSpine(
  current: any,
  path: readonly PropertyKey[],
  depth: number,
  leafValue: any,
  prevAncestors: any[],
): any {
  prevAncestors[depth] = current;
  const key = path[depth];
  const isLast = depth === path.length - 1;

  if (current === undefined || current === null) {
    // Auto-vivify plain container along missing optional paths
    const container: any = isIndexKey(key) ? [] : {};
    const nextChild = isLast ? leafValue : updateSpine(undefined, path, depth + 1, leafValue, prevAncestors);
    if (Array.isArray(container)) {
      container[key as any] = nextChild;
    } else {
      defineOwnProp(container, key, nextChild);
    }
    return container;
  }

  if (typeof current !== 'object') {
    throw new TypeError(`Cannot write property "${String(key)}" on non-object value (${typeof current}).`);
  }

  if (!isCloneableContainer(current)) {
    throw new TypeError(
      `Cannot write property "${String(key)}" through a lens on a non-plain or raw object; replace the object value instead.`,
    );
  }

  const nextChild = isLast ? leafValue : updateSpine((current as any)[key], path, depth + 1, leafValue, prevAncestors);

  if (isCloneableArray(current)) {
    const copy = current.slice();
    defineOwnProp(copy, key, nextChild);
    return copy;
  }

  const copy = shallowClonePlain(current);
  defineOwnProp(copy, key, nextChild);
  return copy;
}

function markChanged(node: TrieNode): void {
  node.version++;
  if (node.subsHead !== null) {
    notifySourceSubscribers(node, NodeState.DIRTY);
  }
}

function notifyChangedDescendants(
  node: TrieNode,
  prevVal: any,
  nextVal: any,
  skipChild?: TrieNode,
): void {
  for (const [key, ref] of node.weakChildren) {
    const child = ref.deref();
    if (child === undefined) {
      node.weakChildren.delete(key);
      continue;
    }
    if (child === skipChild) {
      continue;
    }

    const prevChild = prevVal != null ? prevVal[key] : undefined;
    const nextChild = nextVal != null ? nextVal[key] : undefined;

    if (!child.equals(prevChild, nextChild)) {
      markChanged(child);
      if (child.weakChildren.size > 0) {
        notifyChangedDescendants(child, prevChild, nextChild);
      }
    }
  }
}

function createTrieProxy(node: TrieNode): State<any> {
  const target = createCleanCallableTarget();

  return new Proxy(target, {
    get(fnTarget, key) {
      if (key === NODE_SYMBOL) return node;
      // Never expose `.then` on a State proxy so returning `state(promise)` from an async function never unwraps the signal
      if (key === 'then') return undefined;

      const currentVal = node.peek();

      if (
        typeof key === 'string' &&
        isVueInternalFlag(key) &&
        !(currentVal != null && typeof currentVal === 'object' && Object.prototype.hasOwnProperty.call(currentVal, key))
      ) {
        return key === '__v_skip' ? true : undefined;
      }

      if (typeof key === 'symbol') {
        if (key === Symbol.toStringTag) return 'State';

        if (key === Symbol.toPrimitive) {
          if (
            currentVal != null &&
            typeof currentVal === 'object' &&
            Object.prototype.hasOwnProperty.call(currentVal, Symbol.toPrimitive) &&
            typeof (currentVal as any)[Symbol.toPrimitive] === 'function'
          ) {
            return (hint: string) => {
              const tracked = node.read();
              return (tracked as any)[Symbol.toPrimitive](hint);
            };
          }
          return (hint: string) => toPrimitiveValue(node.read(), hint);
        }

        // Support reactive array destructuring: `const [first, second] = state([10, 20])`
        if (key === Symbol.iterator && isCloneableArray(currentVal)) {
          return function* () {
            const arr = node.read();
            const len = isCloneableArray(arr) ? arr.length : 0;
            for (let i = 0; i < len; i++) {
              yield node.getChild(String(i)).proxy;
            }
          };
        }

        if (isOpaqueObject(currentVal)) {
          const tracked = node.read();
          const prop = (tracked as any)[key];
          return typeof prop === 'function' ? prop.bind(tracked) : prop;
        }

        // If the underlying plain object actually owns this symbol key, return a child lens for it
        if (currentVal != null && typeof currentVal === 'object' && Object.prototype.hasOwnProperty.call(currentVal, key)) {
          return node.getChild(key).proxy;
        }

        return Reflect.get(fnTarget, key);
      }

      // Prevent JSON.stringify({ s }) from invoking a 1-arg child lens `s.toJSON("s")` and mutating state!
      if (key === 'toJSON' && !isOpaqueObject(currentVal)) {
        if (
          currentVal != null &&
          typeof currentVal === 'object' &&
          Object.prototype.hasOwnProperty.call(currentVal, 'toJSON') &&
          typeof (currentVal as any).toJSON === 'function'
        ) {
          return (...args: any[]) => {
            const tracked = node.read();
            return typeof tracked?.toJSON === 'function' ? tracked.toJSON(...args) : tracked;
          };
        }
        return () => node.read();
      }

      // Intercept Array mutator methods (push, pop, splice, etc.) on non-raw arrays with Spine Copy-on-Write
      if (isCloneableArray(currentVal) && ARRAY_MUTATORS.has(key)) {
        return (...args: any[]) => {
          const curArr = node.peek();
          if (!isCloneableArray(curArr)) {
            throw new TypeError(`Cannot call array mutator "${String(key)}" on non-array or raw state.`);
          }
          const copy = curArr.slice();
          const result = (Array.prototype as any)[key].apply(copy, args);
          if (!node.equals(curArr, curArr) || !arraysShallowIdentical(curArr, copy)) {
            node.write(copy);
          }
          return result;
        };
      }

      // Read-only Array methods (includes, map, indexOf, slice, ...) run on the tracked array
      if (
        isCloneableArray(currentVal) &&
        key !== 'constructor' &&
        typeof (Array.prototype as any)[key] === 'function'
      ) {
        return (...args: any[]) => (Array.prototype as any)[key].apply(node.read(), args);
      }

      // Opaque objects (`raw()`, `Date`, `Map`, `Set`, `RegExp`, custom class instances) bind methods & return raw props
      if (isOpaqueObject(currentVal)) {
        const tracked = node.read();
        const prop = (tracked as any)[key];
        return typeof prop === 'function' ? prop.bind(tracked) : prop;
      }

      return node.getChild(key).proxy;
    },

    apply(_fnTarget, _thisArg, argArray) {
      // Strictly distinguish read vs write by argument count so `node(undefined)` properly writes `undefined`!
      if (argArray.length === 0) {
        return node.read();
      }
      return node.write(argArray[0]);
    },

    has(_fnTarget, key) {
      if (key === NODE_SYMBOL) return true;
      const currentVal = node.read();
      return currentVal != null && typeof currentVal === 'object' ? key in currentVal : false;
    },

    deleteProperty(_fnTarget, key) {
      return node.deleteKey(key);
    },

    ownKeys() {
      const currentVal = node.read();
      return currentVal != null && typeof currentVal === 'object' ? Reflect.ownKeys(currentVal) : [];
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
      const currentVal = node.read();
      if (currentVal == null || typeof currentVal !== 'object') return undefined;
      const desc = Object.getOwnPropertyDescriptor(currentVal, key);
      if (!desc) return undefined;
      const value = isOpaqueObject(currentVal) ? (currentVal as any)[key] : node.getChild(key).proxy;
      return {
        configurable: true,
        enumerable: desc.enumerable,
        writable: true,
        value,
      };
    },
  }) as unknown as State<any>;
}

/**
 * Extracts the internal `SourceNode` from a `State` or `ReadonlyState`.
 * Throws a `TypeError` if `node` is not a valid reactive state.
 */
export function getInternalNode(node: ReadableState<any>): SourceNode {
  const internal = node != null ? (node as any)[NODE_SYMBOL] : undefined;
  if (!internal) {
    throw new TypeError('Expected a micro-reactive State or ReadonlyState node.');
  }
  return internal as SourceNode;
}

/**
 * Creates a reactive state lens supporting zero-arg read `s()`, single-arg write `s(next | updater)`,
 * chainable property access `s.a.b`, and arbitrary destructuring `const { b } = s.a` without losing reactivity.
 *
 * @remarks
 * - Always call lenses with `()` to read (`user.name()`, never `user.name`).
 * - Do not assign properties directly (`user.name = 'Bob'` throws); call `user.name('Bob')` instead.
 * - To store a function value inside `State<(...args) => any>`, wrap it as `fnState(() => myFn)`.
 *
 * @example
 * ```ts
 * import { state } from 'micro-reactive';
 *
 * const user = state({ name: 'Alice', profile: { count: 0 } });
 * const { count } = user.profile; // destructured lens stays reactive
 * count((n) => n + 1);
 * console.log(user.name(), count()); // 'Alice', 1
 * ```
 *
 * @public
 */
export function state<T>(initialValue: T, options?: StateOptions<T>): State<T> {
  const root: RootContainer = { value: initialValue };
  const equals = resolveEquals(options?.equals);
  const rootNode = new TrieNode(root, null, null, [], equals, options?.name);
  return rootNode.proxy as State<T>;
}

/**
 * Alias of `state` for ergonomic migration and semantic preference.
 *
 * @public
 */
export const reactive = state;

/**
 * Reads the current value of a `State`, `ReadonlyState`, or `Store` without tracking dependencies.
 *
 * @example
 * ```ts
 * effect(() => {
 *   // Re-runs only when `trigger()` changes, not when `count` changes:
 *   if (trigger()) console.log(peek(count));
 * });
 * ```
 *
 * @public
 */
export function peek<T>(node: ReadableState<T>): T {
  return getInternalNode(node).peek();
}

/**
 * Performs a shallow partial merge update on a writable plain-object `State`, `WritableComputed`, or `Store`.
 * Skips cloning and notifications if all patched properties are already `Object.is` equal.
 *
 * @example
 * ```ts
 * const profile = state({ name: 'Alice', city: 'Hangzhou', visits: 1 });
 * patch(profile, { city: 'Shanghai' });
 * patch(profile, (prev) => ({ visits: prev.visits + 1 }));
 * ```
 *
 * @public
 */
export function patch<T extends Record<PropertyKey, any>>(
  node: (SignalCall<T> | SetupStoreCall<T>) & PatchNodeConstraint<T>,
  partial: Partial<T> | ((prev: T) => Partial<T>),
): T {
  const internal = getInternalNode(node);
  if (!internal.writable || !internal.write) {
    throw new TypeError('patch() can only be called on a writable State node.');
  }
  if (internal.patch) {
    return internal.patch(partial);
  }
  const initialCurrent = internal.peek();
  if (!isPlainObject(initialCurrent)) {
    throw new TypeError('patch() target must currently hold a non-null plain object.');
  }
  const delta = typeof partial === 'function' ? partial(initialCurrent) : partial;
  if (!isPlainObject(delta)) {
    throw new TypeError('patch() expects a plain object partial or updater returning a plain object.');
  }

  // Re-read after functional updater in case updater performed re-entrant writes
  const current = internal.peek();
  if (!isPlainObject(current)) {
    throw new TypeError('patch() target must currently hold a non-null plain object.');
  }

  // Check if any enumerable own key in delta adds or changes a property before cloning
  const keys = Reflect.ownKeys(delta).filter((k) => Object.prototype.propertyIsEnumerable.call(delta, k));
  const forceNotify = internal.equals ? !internal.equals(current, current) : false;
  let changed = forceNotify;
  if (!changed) {
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (!Object.prototype.hasOwnProperty.call(current, k) || !Object.is(current[k], (delta as any)[k])) {
        changed = true;
        break;
      }
    }
  }
  if (!changed) return current;

  const nextObj = shallowClonePlain(current);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    defineOwnProp(nextObj, k, (delta as any)[k]);
  }
  return internal.write(nextObj);
}

/**
 * Lightweight single-source subscriber dedicated to `subscribe()` (and framework adapters).
 * Avoids dynamic tracking cursor/cleanup overhead by maintaining a single fixed `Link`.
 */
class SubscriptionNode implements RunnableEffect {
  readonly kind = 'effect' as const;
  readonly id = allocateSubscriberId();
  readonly activeSubscription = true;
  readonly listener: () => void;
  readonly link: Link;

  state: NodeState = NodeState.CLEAN;
  running = false;
  disposed = false;
  queued = false;
  runId = 0;

  depsHead: Link | null;
  depsTail: Link | null;
  depsCursor: Link | null = null;
  needsCleanup = false;

  constructor(source: SourceNode, listener: () => void) {
    this.listener = listener;
    const link: Link = {
      dep: source,
      sub: this,
      version: source.version,
      runId: 0,
      attached: false,
      prevDep: null,
      nextDep: null,
      prevSub: null,
      nextSub: null,
      _prevActiveLink: null,
    };
    this.link = link;
    this.depsHead = link;
    this.depsTail = link;
    try {
      attachLinkToSource(link);
      // Record version AFTER attachLinkToSource in case a stale/uninitialized ComputedNode evaluated on subscribe
      link.version = source.version;
    } catch (err) {
      this.stop();
      throw err;
    }
  }

  notify(flag: NodeState.CHECK | NodeState.DIRTY): void {
    if (this.disposed) return;
    if (this.state < flag) {
      this.state = flag;
    }
    enqueueEffect(this);
  }

  flush(): void {
    if (this.disposed || this.state === NodeState.CLEAN) return;
    const dep = this.link.dep;
    if (dep.refresh) {
      dep.refresh();
    }
    this.state = NodeState.CLEAN;
    if (dep.version === this.link.version) {
      return;
    }
    this.link.version = dep.version;
    untrack(this.listener);
  }

  stop(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.queued = false;
    this.state = NodeState.CLEAN;
    detachLinkFromSource(this.link);
    this.depsHead = null;
    this.depsTail = null;
  }
}

/**
 * Subscribes an external listener to value changes of `node` (ideal for React `useSyncExternalStore`,
 * Vue `customRef`, or custom bridges). The listener runs only on changes (not immediately upon subscription).
 *
 * Detached from any ambient `effectScope` so caller controls lifetime explicitly via the returned `StopHandle`.
 *
 * @example
 * ```ts
 * const stop = subscribe(user.profile, () => {
 *   console.log('Latest snapshot:', peek(user.profile));
 * });
 * stop();
 * ```
 *
 * @public
 */
export function subscribe(node: ReadableState<any>, listener: () => void): StopHandle {
  const internal = getInternalNode(node);
  const sub = new SubscriptionNode(internal, listener);
  return () => sub.stop();
}
