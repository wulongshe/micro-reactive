import {
  computed as vueComputed,
  createSSRApp,
  effectScope as vueEffectScope,
  h,
  isProxy,
  isReactive,
  isReadonly,
  isShallow,
  markRaw,
  reactive as vueReactive,
  ref as vueRef,
  toRaw,
  watchSyncEffect,
  type Ref,
} from 'vue';
import { renderToString } from 'vue/server-renderer';
import { describe, expect, it } from 'vitest';
import { NODE_SYMBOL, computed, effect, state, type ReadonlyState, type State } from 'micro-reactive';
import { defineStore } from 'micro-reactive/store';
import { useMicroEffect, useMicroRef } from '../src';

describe('@micro-reactive/vue', () => {
  it('bridges State bidirectionally with Vue Ref and disposes automatically with Vue effectScope', () => {
    const user = state({ count: 1 });
    const readonlyDouble = computed(() => user.count() * 2);
    const vueObserved: number[] = [];
    const microObserved: number[] = [];

    const scope = vueEffectScope();
    let countRef!: Ref<number>;

    scope.run(() => {
      countRef = useMicroRef(user.count);
      const roRef = useMicroRef(readonlyDouble);
      const roGetterRef = useMicroRef(() => readonlyDouble);
      expect(roRef.value).toBe(2);
      expect(roGetterRef.value).toBe(2);
      const assertReadonlyTypes = () => {
        // @ts-expect-error ReadonlyState bridged Ref must be readonly
        roRef.value = 99;
        // @ts-expect-error ReadonlyState getter bridged Ref must be readonly
        roGetterRef.value = 99;
      };
      void assertReadonlyTypes;
      const doubled = vueComputed(() => countRef.value * 2);

      watchSyncEffect(() => {
        vueObserved.push(doubled.value);
      });

      useMicroEffect(() => {
        microObserved.push(user.count());
      });
    });

    expect(vueObserved).toEqual([2]);
    expect(microObserved).toEqual([1]);

    // Update from micro-reactive side -> triggers Vue computed & watchSyncEffect
    user.count(5);
    expect(countRef.value).toBe(5);
    expect(vueObserved).toEqual([2, 10]);
    expect(microObserved).toEqual([1, 5]);

    // Update from Vue Ref side -> updates micro-reactive state & triggers micro effect
    countRef.value = 8;
    expect(user()).toEqual({ count: 8 });
    expect(vueObserved).toEqual([2, 10, 16]);
    expect(microObserved).toEqual([1, 5, 8]);

    // Stopping Vue scope cleans up all subscriptions
    scope.stop();
    user.count(20);
    expect(vueObserved).toEqual([2, 10, 16]);
    expect(microObserved).toEqual([1, 5, 8]);
  });

  it('renders cleanly in Vue SSR without leaking persistent subscriptions on global state', async () => {
    const base = state(7);
    let derivedEvaluations = 0;
    const globalDerived = computed(() => {
      derivedEvaluations++;
      return base() * 10;
    });
    let ssrEffectRuns = 0;

    const App = createSSRApp({
      setup() {
        const valRef = useMicroRef(globalDerived);
        useMicroEffect(() => {
          ssrEffectRuns++;
          globalDerived();
        });
        return () => h('p', String(valRef.value));
      },
    });

    const html = await renderToString(App);
    expect(html).toBe('<p>70</p>');
    expect(ssrEffectRuns).toBe(0);
    expect(derivedEvaluations).toBe(1);

    // Because SSR did NOT attach any persistent subscribers, mutating `base` leaves `globalDerived` lazy (unsubscribed)
    base(9);
    expect(derivedEvaluations).toBe(1);
    expect(globalDerived()).toBe(90);
    expect(derivedEvaluations).toBe(2);
  });

  it('stores function values without executing them, switches dynamic prop lens getters, and guards post-await SSR', async () => {
    // P0-9: Writing a function value through Vue Ref must store the function, not invoke it as an updater
    const fnState = state<() => string>(() => 'first');
    const scope = vueEffectScope();
    let fnRef!: Ref<() => string>;

    const pair = state({ a: 10, b: 100 });
    const activeKey = vueRef<'a' | 'b'>('a');
    let dynamicRef!: Ref<number>;
    const observedDynamic: number[] = [];

    scope.run(() => {
      fnRef = useMicroRef(fnState);
      dynamicRef = useMicroRef(() => (activeKey.value === 'a' ? pair.a : pair.b));
      watchSyncEffect(() => {
        observedDynamic.push(dynamicRef.value);
      });
    });

    let secondFnCalls = 0;
    const secondFn = () => {
      secondFnCalls++;
      return 'second';
    };
    fnRef.value = secondFn;
    expect(secondFnCalls).toBe(0);
    expect(fnState()).toBe(secondFn);
    expect(fnRef.value()).toBe('second');

    // P1-10: Dynamic getter `useMicroRef(() => ...)` switches underlying subscription cleanly
    expect(observedDynamic).toEqual([10]);
    pair.a(20);
    expect(observedDynamic).toEqual([10, 20]);

    activeKey.value = 'b';
    expect(observedDynamic).toEqual([10, 20, 100]);
    expect((pair.a as any)[NODE_SYMBOL].subsHead).toBeNull(); // Detached from `pair.a`!

    dynamicRef.value = 250;
    expect(pair.b()).toBe(250);
    expect(observedDynamic).toEqual([10, 20, 100, 250]);

    // Mutating unsubscribed `pair.a` no longer triggers dynamicRef
    pair.a(99);
    expect(observedDynamic).toEqual([10, 20, 100, 250]);
    scope.stop();

    // P1-8: Async setup() after `await` in SSR (where current instance & scope are null) must not leak subscriptions
    const globalAsyncState = state(42);
    let postAwaitEffectRuns = 0;
    const { Suspense } = await import('vue');
    const AsyncComponent = {
      async setup() {
        await Promise.resolve();
        const valRef = useMicroRef(globalAsyncState);
        useMicroEffect(() => {
          postAwaitEffectRuns++;
          globalAsyncState();
        });
        return () => h('span', String(valRef.value));
      },
    };
    const SuspenseApp = createSSRApp({
      render: () => h(Suspense, null, { default: () => h(AsyncComponent) }),
    });
    const asyncHtml = await renderToString(SuspenseApp);
    expect(asyncHtml).toBe('<span>42</span>');
    expect(postAwaitEffectRuns).toBe(0);
    expect((globalAsyncState as any)[NODE_SYMBOL].subsHead).toBeNull();
  });

  it('recovers subscription after subscribe() throws during dynamic node switch and runs useMicroEffect cleanup', () => {
    const valid = state(1);
    const broken = state(true);
    const useValid = vueRef(true);

    const scope = vueEffectScope();
    let bridged!: Ref<number>;
    let cleanedUp = 0;

    const reentrantComputed: any = computed(() => {
      if (broken()) {
        // Re-enters `bridged.value` while `reentrantComputed.running === true`, causing `subscribe()` itself to throw!
        return bridged.value;
      }
      return valid() * 10;
    });

    scope.run(() => {
      bridged = useMicroRef(() => (useValid.value ? valid : reentrantComputed));
      useMicroEffect((onCleanup) => {
        valid();
        onCleanup(() => {
          cleanedUp++;
        });
      });
    });

    expect(bridged.value).toBe(1);

    // Switch to `reentrantComputed` and trigger re-entrant `subscribe()` throw while `running === true`
    useValid.value = false;
    expect(() => reentrantComputed()).toThrow(/Cycle detected/);

    // Clear cycle condition via reactive state -> reading `bridged.value` must re-establish subscription cleanly!
    broken(false);
    const seenAfterRecovery: number[] = [];
    scope.run(() => {
      watchSyncEffect(() => {
        seenAfterRecovery.push(bridged.value);
      });
    });
    expect(seenAfterRecovery).toEqual([10]);

    valid(5);
    expect(seenAfterRecovery).toEqual([10, 50]);
    expect(cleanedUp).toBe(1);

    scope.stop();
    expect(cleanedUp).toBe(2);
  });

  it('interoperates safely with Vue ref/toRaw/isReactive/markRaw, tracks micro-reactive signals in useMicroRef getters, and supports union lenses', () => {
    // P0-2: Passing State, Computed, Options Store, or Setup Store directly to Vue reactivity APIs never stack-overflows
    const s = state({ count: 3 });
    const c = computed(() => s.count() * 2);
    const optStore = defineStore({ id: 'vue-opt', state: () => ({ count: 3 }) });
    const setupStore = defineStore('vue-setup', () => ({ count: state(3) }));

    for (const target of [s, c, optStore, setupStore]) {
      expect(toRaw(target)).toBe(target);
      expect(isReactive(target)).toBe(false);
      expect(isReadonly(target)).toBe(false);
      expect(isShallow(target)).toBe(false);
      expect(isProxy(target)).toBe(false);
      expect(markRaw(target)).toBe(target);
      const wrappedInRef = vueRef(target);
      expect(wrappedInRef.value).toBe(target);
      const wrappedInReactive = vueReactive({ target });
      expect(wrappedInReactive.target).toBe(target);
    }

    // P0-5: `useMicroRef(() => users[selectedId()].name)` tracks `micro-reactive` signals read inside the getter
    const selectedId = state<'u1' | 'u2'>('u1');
    const users = state({
      u1: { name: 'Alice' },
      u2: { name: 'Bob' },
    });
    const observedNames: string[] = [];
    const scope = vueEffectScope();
    let currentName!: Ref<string>;

    // P1-9: Union `State<number> | ReadonlyState<number>` & `ReadableState<number>` compile cleanly as `Readonly<Ref<number>>`
    const unionToggle = vueRef(true);
    const writableNum: State<number> = state(10);
    const readonlyNum: ReadonlyState<number> = computed(() => writableNum() * 2);

    scope.run(() => {
      currentName = useMicroRef(() => users[selectedId()].name);
      const unionRef = useMicroRef(() => (unionToggle.value ? writableNum : readonlyNum));
      expect(unionRef.value).toBe(10);
      watchSyncEffect(() => {
        observedNames.push(currentName.value);
      });
    });

    expect(observedNames).toEqual(['Alice']);

    // Switching `selectedId` (a micro-reactive signal!) automatically switches subscription & triggers Vue
    selectedId('u2');
    expect(observedNames).toEqual(['Alice', 'Bob']);
    expect((users.u1.name as any)[NODE_SYMBOL].subsHead).toBeNull();

    // Writing `.value` writes to `u2` and notifies Vue cleanly
    currentName.value = 'Charlie';
    expect(users.u2.name()).toBe('Charlie');
    expect(observedNames).toEqual(['Alice', 'Bob', 'Charlie']);

    // P2-2: Ambient `micro-reactive` `effect` does NOT hijack component/scope `useMicroEffect` lifetime
    const outerDriver = state(0);
    const innerSig = state(1);
    const innerSeen: number[] = [];
    const stopOuter = effect(() => {
      if (outerDriver() === 0) {
        scope.run(() => {
          useMicroEffect(() => {
            innerSeen.push(innerSig());
          });
        });
      }
    });
    outerDriver(1); // Re-running outer micro-reactive effect must NOT dispose Vue scope's `useMicroEffect`
    innerSig(2);
    expect(innerSeen).toEqual([1, 2]);
    stopOuter();
    scope.stop();
    innerSig(3);
    expect(innerSeen).toEqual([1, 2]);

    // P1-9: Unscoped calls never leak subscriptions even when `document` is defined (e.g. JSDOM / Browser post-await)
    const unscopedState = state(5);
    const prevDoc = (globalThis as any).document;
    (globalThis as any).document = {};
    try {
      const unscopedRef = useMicroRef(unscopedState);
      expect(unscopedRef.value).toBe(5);
      let unscopedRuns = 0;
      useMicroEffect(() => {
        unscopedRuns++;
        unscopedState();
      });
      expect(unscopedRuns).toBe(0);
      expect((unscopedState as any)[NODE_SYMBOL].subsHead).toBeNull();
    } finally {
      if (prevDoc === undefined) {
        delete (globalThis as any).document;
      } else {
        (globalThis as any).document = prevDoc;
      }
    }
  });
});
