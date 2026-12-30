import {
  allocateSubscriberId,
  attachLinkToSource,
  batch,
  beginTrack,
  detachLinkFromSource,
  endTrack,
  getGlobalWriteEpoch,
  NodeState,
  notifySourceSubscribers,
  shouldRecompute,
  trackSource,
  type Link,
  type SourceNode,
  type SubscriberNode,
} from './graph';
import type { EqualityFn, ReadonlyState, State, StateOptions, WritableComputed, WritableComputedOptions } from './type';
import {
  ARRAY_MUTATORS,
  arraysShallowIdentical,
  createCleanCallableTarget,
  isCloneableArray,
  isOpaqueObject,
  isVueInternalFlag,
  NODE_SYMBOL,
  resolveEquals,
  toPrimitiveValue,
} from './utils';

interface WeakComputedToken {
  parentWeak: WeakRef<ComputedNode<any>>;
  key: PropertyKey;
}

const computedChildRegistry =
  typeof FinalizationRegistry !== 'undefined'
    ? new FinalizationRegistry<WeakComputedToken>(({ parentWeak, key }) => {
        const parent = parentWeak.deref();
        if (!parent) return;
        const ref = parent.weakChildren.get(key);
        if (ref && ref.deref() === undefined) {
          parent.weakChildren.delete(key);
        }
      })
    : null;

export class ComputedNode<T> implements SourceNode, SubscriberNode {
  readonly kind = 'computed' as const;
  readonly id = allocateSubscriberId();
  readonly getter: (prev?: T) => T;
  readonly setter?: (val: T) => void;
  readonly equals: EqualityFn<T>;
  readonly name?: string;
  readonly proxy: State<T> | ReadonlyState<T>;

  state: NodeState = NodeState.DIRTY;
  running = false;
  disposed = false;
  initialized = false;
  private hasValue = false;
  private hasError = false;
  private error: unknown = undefined;
  value: T = undefined as unknown as T;

  runId = 0;
  activeSubscription = false;
  private lastGlobalEpoch = -1;

  depsHead: Link | null = null;
  depsTail: Link | null = null;
  depsCursor: Link | null = null;
  needsCleanup = false;

  subsHead: Link | null = null;
  subsTail: Link | null = null;
  subCount = 0;
  version = 0;
  _activeLink: Link | null = null;

  readonly weakChildren = new Map<PropertyKey, WeakRef<ReadonlyState<any>>>();

  constructor(
    getter: (prev?: T) => T,
    setter: ((val: T) => void) | undefined,
    equals: EqualityFn<T>,
    name?: string,
  ) {
    this.getter = getter;
    this.setter = setter;
    this.equals = equals;
    this.name = name;
    this.proxy = createComputedProxy(this);
  }

  get writable(): boolean {
    return this.setter !== undefined;
  }

  onSubCountChange(count: number): void {
    if (count > 0) {
      // Revalidate in lazy (detached) mode first: no push notifications were delivered while
      // detached, so only the epoch/version check can detect upstream writes made since the last read.
      if (!this.activeSubscription) this.refresh();
      this.activeSubscription = true;
      // Attach all links to upstream sources
      let link = this.depsHead;
      while (link !== null) {
        attachLinkToSource(link);
        link = link.nextDep;
      }
    } else {
      this.activeSubscription = false;
      this.lastGlobalEpoch = this.state === NodeState.CLEAN ? getGlobalWriteEpoch() : -1;
      let link = this.depsHead;
      while (link !== null) {
        detachLinkFromSource(link);
        link = link.nextDep;
      }
    }
  }

  notify(flag: NodeState.CHECK | NodeState.DIRTY): void {
    if (this.state >= flag) return;
    const wasClean = this.state === NodeState.CLEAN;
    this.state = flag;
    if (wasClean && this.subsHead !== null) {
      notifySourceSubscribers(this, NodeState.CHECK);
    }
  }

  refresh(): void {
    if (this.running) {
      const label = this.name ? ` (${this.name})` : '';
      throw new Error(`Cycle detected in computed state${label}.`);
    }

    if (!this.initialized) {
      this.evaluate();
      return;
    }

    if (!this.activeSubscription) {
      // Unsubscribed lazy mode: fast-check global write epoch first
      const currentEpoch = getGlobalWriteEpoch();
      if (this.state === NodeState.CLEAN && this.lastGlobalEpoch === currentEpoch) {
        return;
      }
      // Inspect upstream versions without holding strong reverse references in `dep.subs`
      if (this.state === NodeState.CLEAN) {
        this.state = NodeState.CHECK;
      }
      if (!shouldRecompute(this)) {
        this.lastGlobalEpoch = currentEpoch;
        return;
      }
      this.evaluate();
      return;
    }

    if (shouldRecompute(this)) {
      this.evaluate();
    }
  }

  private evaluate(): void {
    const epochBefore = getGlobalWriteEpoch();
    this.state = NodeState.CLEAN;
    const prevSub = beginTrack(this);
    let nextValue!: T;
    let thrown = false;
    let caughtError: unknown;
    try {
      nextValue = this.getter(this.hasValue ? this.value : undefined);
    } catch (err) {
      thrown = true;
      caughtError = err;
    } finally {
      endTrack(this, prevSub);
    }

    if (thrown) {
      if (!this.hasError || !Object.is(this.error, caughtError)) {
        this.hasError = true;
        this.error = caughtError;
        if (this.initialized) {
          this.version++;
        }
      }
      this.initialized = true;
    } else {
      const wasError = this.hasError;
      this.hasError = false;
      this.error = undefined;
      if (wasError || !this.hasValue || !this.equals(this.value, nextValue)) {
        this.value = nextValue;
        this.hasValue = true;
        if (this.initialized) {
          this.version++;
        }
      }
      this.initialized = true;
    }

    if ((this.state as NodeState) === NodeState.CLEAN) {
      this.lastGlobalEpoch = epochBefore;
    }
  }

  peek(): T {
    this.refresh();
    if (this.hasError) {
      throw this.error;
    }
    return this.value;
  }

  read(): T {
    this.refresh();
    trackSource(this);
    if (this.hasError) {
      throw this.error;
    }
    return this.value;
  }

  write(arg: any): T {
    if (!this.setter) {
      throw new TypeError('Cannot write to a readonly computed state.');
    }
    const nextVal = typeof arg === 'function' ? arg(this.peek()) : arg;
    const setter = this.setter;
    batch(() => {
      setter(nextVal);
    });
    return this.peek();
  }

  getChildLens(key: PropertyKey): ReadonlyState<any> {
    const existingRef = this.weakChildren.get(key);
    if (existingRef !== undefined) {
      const existing = existingRef.deref();
      if (existing !== undefined) return existing;
    }

    const childComputed = computed(() => {
      const val = this.read() as any;
      return val != null ? val[key] : undefined;
    });

    this.weakChildren.set(key, new WeakRef(childComputed));
    if (computedChildRegistry !== null) {
      computedChildRegistry.register(childComputed, {
        parentWeak: new WeakRef(this),
        key,
      });
    }
    return childComputed;
  }
}

function createComputedProxy<T>(node: ComputedNode<T>): State<T> | ReadonlyState<T> {
  const target = createCleanCallableTarget();

  return new Proxy(target, {
    get(fnTarget, key) {
      if (key === NODE_SYMBOL) return node;
      if (key === 'then') return undefined;
      if (key === Symbol.toStringTag) return 'ComputedState';

      if (key === Symbol.toPrimitive) {
        return (hint: string) => {
          const tracked = node.read() as any;
          if (
            tracked != null &&
            typeof tracked === 'object' &&
            Object.prototype.hasOwnProperty.call(tracked, Symbol.toPrimitive) &&
            typeof tracked[Symbol.toPrimitive] === 'function'
          ) {
            return tracked[Symbol.toPrimitive](hint);
          }
          return toPrimitiveValue(tracked, hint);
        };
      }

      let currentVal: any;
      let peekFailed = false;
      try {
        currentVal = node.peek();
      } catch {
        peekFailed = true;
      }

      if (
        typeof key === 'string' &&
        isVueInternalFlag(key) &&
        (peekFailed ||
          !(currentVal != null && typeof currentVal === 'object' && Object.prototype.hasOwnProperty.call(currentVal, key)))
      ) {
        return key === '__v_skip' ? true : undefined;
      }

      if (typeof key === 'symbol') {
        if (!peekFailed && key === Symbol.iterator && isCloneableArray(currentVal)) {
          return function* () {
            const arr = node.read() as any;
            const len = isCloneableArray(arr) ? arr.length : 0;
            for (let i = 0; i < len; i++) {
              yield node.getChildLens(String(i));
            }
          };
        }

        if (!peekFailed && isOpaqueObject(currentVal)) {
          const tracked = node.read() as any;
          const prop = tracked[key];
          return typeof prop === 'function' ? prop.bind(tracked) : prop;
        }

        if (
          !peekFailed &&
          currentVal != null &&
          typeof currentVal === 'object' &&
          Object.prototype.hasOwnProperty.call(currentVal, key)
        ) {
          return node.getChildLens(key);
        }

        return Reflect.get(fnTarget, key);
      }

      if (key === 'toJSON' && (peekFailed || !isOpaqueObject(currentVal))) {
        if (
          !peekFailed &&
          currentVal != null &&
          typeof currentVal === 'object' &&
          Object.prototype.hasOwnProperty.call(currentVal, 'toJSON') &&
          typeof currentVal.toJSON === 'function'
        ) {
          return (...args: any[]) => {
            const tracked = node.read() as any;
            return typeof tracked?.toJSON === 'function' ? tracked.toJSON(...args) : tracked;
          };
        }
        return () => node.read();
      }

      if (!peekFailed && isCloneableArray(currentVal) && ARRAY_MUTATORS.has(key)) {
        if (!node.writable) {
          return () => {
            throw new TypeError(`Cannot call array mutator "${String(key)}" on a readonly computed state.`);
          };
        }
        return (...args: any[]) => {
          const curArr = node.peek() as any;
          if (!isCloneableArray(curArr)) {
            throw new TypeError(`Cannot call array mutator "${String(key)}" on non-array or raw state.`);
          }
          const copy = curArr.slice();
          const result = (Array.prototype as any)[key].apply(copy, args);
          if (!node.equals(curArr as T, curArr as T) || !arraysShallowIdentical(curArr, copy)) {
            node.write(copy);
          }
          return result;
        };
      }

      if (
        !peekFailed &&
        isCloneableArray(currentVal) &&
        key !== 'constructor' &&
        typeof (Array.prototype as any)[key] === 'function'
      ) {
        return (...args: any[]) => (Array.prototype as any)[key].apply(node.read(), args);
      }

      if (!peekFailed && isOpaqueObject(currentVal)) {
        const tracked = node.read() as any;
        const prop = tracked[key];
        return typeof prop === 'function' ? prop.bind(tracked) : prop;
      }

      return node.getChildLens(key);
    },

    apply(_fnTarget, _thisArg, argArray) {
      if (argArray.length === 0) {
        return node.read();
      }
      return node.write(argArray[0]);
    },

    has(_fnTarget, key) {
      if (key === NODE_SYMBOL) return true;
      const currentVal = node.read() as any;
      return currentVal != null && typeof currentVal === 'object' ? key in currentVal : false;
    },

    deleteProperty() {
      throw new TypeError('Cannot delete property on a computed state.');
    },

    ownKeys() {
      const currentVal = node.read() as any;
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
      const currentVal = node.read() as any;
      if (currentVal == null || typeof currentVal !== 'object') return undefined;
      const desc = Object.getOwnPropertyDescriptor(currentVal, key);
      if (!desc) return undefined;
      const value = isOpaqueObject(currentVal) ? currentVal[key] : node.getChildLens(key);
      return {
        configurable: true,
        enumerable: desc.enumerable,
        writable: false,
        value,
      };
    },
  }) as unknown as State<T> | ReadonlyState<T>;
}

/**
 * Creates a lazily-evaluated, memoized derived reactive state.
 * Pass a getter function for a `ReadonlyState<T>`, or `{ get, set }` for a writable `WritableComputed<T>`.
 * Also supports deep property destructuring (`const { total } = summary`) as fine-grained child computed lenses.
 *
 * @example
 * ```ts
 * import { state, computed } from 'micro-reactive';
 *
 * const items = state([{ price: 100, qty: 2 }]);
 * const summary = computed(() => ({
 *   count: items.length(),
 *   total: items().reduce((acc, item) => acc + item.price * item.qty, 0),
 * }));
 * const { total } = summary;
 * console.log(total()); // 200
 * ```
 *
 * @public
 */
export function computed<T>(getter: (prev?: T) => T, options?: StateOptions<T>): ReadonlyState<T>;
export function computed<T>(accessor: WritableComputedOptions<T>, options?: StateOptions<T>): WritableComputed<T>;
export function computed<T>(
  getterOrAccessor: ((prev?: T) => T) | WritableComputedOptions<T>,
  options?: StateOptions<T>,
): ReadonlyState<T> | WritableComputed<T> {
  const equals = resolveEquals(options?.equals);
  if (typeof getterOrAccessor === 'function') {
    return new ComputedNode(getterOrAccessor, undefined, equals, options?.name).proxy as ReadonlyState<T>;
  }
  return new ComputedNode(getterOrAccessor.get, getterOrAccessor.set, equals, options?.name)
    .proxy as unknown as WritableComputed<T>;
}
