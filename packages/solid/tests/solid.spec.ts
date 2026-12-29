import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createEffect, createMemo, createRoot, getOwner } from 'solid-js';
import { describe, expect, it } from 'vitest';
import { NODE_SYMBOL, batch, computed, state } from 'micro-reactive';
import { fromMicro, useMicroSignal } from '../src';

describe('@micro-reactive/solid', () => {
  it('bridges State into SolidJS reactive graph and disposes on root cleanup', () => {
    const store = state({ count: 2 });
    const observed: number[] = [];

    let disposeRoot!: () => void;
    let setCount!: (next: number | ((prev: number) => number)) => number;

    createRoot((dispose) => {
      disposeRoot = dispose;
      const [count, set] = useMicroSignal(store.count);
      setCount = set;

      const tripled = createMemo(() => count() * 3);
      const readonlyBridge = fromMicro(store.count);

      createEffect(() => {
        observed.push(tripled() + readonlyBridge());
      });
    });

    expect(observed).toEqual([8]);

    // Mutate via micro-reactive lens
    store.count(5);
    expect(observed).toEqual([8, 20]);

    // Mutate via Solid setter tuple
    setCount((c) => c + 1);
    expect(store.count()).toBe(6);
    expect(observed).toEqual([8, 20, 24]);

    // Dispose Solid root -> unsubscribes from micro-reactive
    disposeRoot();
    store.count(10);
    expect(observed).toEqual([8, 20, 24]);
  });

  it('does not leak subscriptions when fromMicro is called outside a Solid Owner', async () => {
    const base = state(3);
    let computeRuns = 0;
    const derived = computed(() => {
      computeRuns++;
      return base() * 2;
    });

    // Unowned module-scope call: attaches zero subscriptions!
    const topLevelAccessor = fromMicro(derived);
    expect(computeRuns).toBe(0);
    expect(topLevelAccessor()).toBe(6);
    expect(computeRuns).toBe(1);

    // Since unsubscribed, mutating `base` does NOT eagerly evaluate `derived`
    base(4);
    expect(computeRuns).toBe(1);

    // When read inside an active Solid Owner, it dynamically subscribes and cleans up after disposal
    const seen: number[] = [];
    let dispose!: () => void;
    createRoot((d) => {
      dispose = d;
      createEffect(() => {
        seen.push(topLevelAccessor());
      });
    });

    expect(seen).toEqual([8]);
    base(5);
    expect(seen).toEqual([8, 10]);

    dispose();
    await Promise.resolve(); // Flush deferred microtask cleanup

    const runsBeforeAfterDispose = computeRuns;
    base(6);
    expect(seen).toEqual([8, 10]);
    expect(computeRuns).toBe(runsBeforeAfterDispose); // Detached cleanly!
  });

  it('eliminates cross-signal glitches and double flushes across state+computed and batch()', () => {
    const count = state(1);
    const double = computed(() => count() * 2);
    const first = state('Ada');
    const last = state('Lovelace');

    const ratioLog: string[] = [];
    const nameLog: string[] = [];
    let dispose!: () => void;

    createRoot((d) => {
      dispose = d;
      const c = fromMicro(count);
      const dbl = fromMicro(double);
      const f = fromMicro(first);
      const l = fromMicro(last);

      createEffect(() => {
        ratioLog.push(`${c()}:${dbl()}`);
      });

      createEffect(() => {
        nameLog.push(`${f()} ${l()}`);
      });
    });

    expect(ratioLog).toEqual(['1:2']);
    expect(nameLog).toEqual(['Ada Lovelace']);

    // Updating `count` updates BOTH `c` and `dbl` in a single tear-free Solid flush (no '2:2' glitch!)
    count(2);
    expect(ratioLog).toEqual(['1:2', '2:4']);

    // `batch()` updating multiple bridged signals flushes Solid effects exactly once
    batch(() => {
      first('Grace');
      last('Hopper');
    });
    expect(nameLog).toEqual(['Ada Lovelace', 'Grace Hopper']);

    dispose();
  });

  it('deduplicates onCleanup per Solid Owner, returns live value after disposal, ignores UNOWNED roots, and is SSR-safe in Node', async () => {
    const num = state(10);
    const topAcc = fromMicro(num);

    // Unowned 0-arg `createRoot(() => ...)` (Solid's UNOWNED singleton) must not attach permanent subscriptions
    const unownedVal = createRoot(() => {
      const innerAcc = fromMicro(num);
      return innerAcc() + topAcc();
    });
    expect(unownedVal).toBe(20);
    expect((num as any)[NODE_SYMBOL].subsHead).toBeNull();

    // Multiple reads of topAcc inside the same Owner register only ONE cleanup function
    let cleanupCount = 0;
    let dispose!: () => void;
    createRoot((d) => {
      dispose = d;
      createEffect(() => {
        // Read 5 times inside the same effect owner
        void (topAcc() + topAcc() + topAcc() + topAcc() + topAcc());
        const owner = getOwner() as any;
        cleanupCount = Array.isArray(owner?.cleanups) ? owner.cleanups.length : 0;
      });
    });

    expect(cleanupCount).toBe(1);
    num(25);
    expect(cleanupCount).toBe(1);

    dispose();
    await Promise.resolve();
    expect((num as any)[NODE_SYMBOL].subsHead).toBeNull();

    // Post-disposal reads still return live current value rather than a stale frozen signal snapshot
    num(99);
    expect(topAcc()).toBe(99);

    // Verify Node SSR zero-leak behavior and shared global bridge state across ESM & CJS when built
    const esmEntry = resolve(__dirname, '../dist/index.js');
    const cjsEntry = resolve(__dirname, '../dist/index.cjs');
    if (existsSync(esmEntry) && existsSync(cjsEntry)) {
      const pkgRoot = resolve(__dirname, '..');
      const script = `
        import { createRequire } from 'node:module';
        import { NODE_SYMBOL, state } from 'micro-reactive';
        import * as esmSolid from '@micro-reactive/solid';
        const req = createRequire(import.meta.url);
        const cjsSolid = req('@micro-reactive/solid');

        if (typeof esmSolid.fromMicro !== 'function' || typeof cjsSolid.fromMicro !== 'function') {
          throw new Error('Missing fromMicro export in ESM or CJS build');
        }
        if (!globalThis[Symbol.for('@micro-reactive/solid.bridge')]) {
          throw new Error('Missing shared @micro-reactive/solid global bridge singleton');
        }

        const s = state(7);
        for (let i = 0; i < 10; i++) {
          const accEsm = esmSolid.fromMicro(s);
          const accCjs = cjsSolid.fromMicro(s);
          if (accEsm() !== 7 || accCjs() !== 7) throw new Error('Unexpected SSR read value');
        }
        if (s[NODE_SYMBOL].subsHead !== null) {
          throw new Error('SSR leaked subscription onto global state!');
        }
      `;
      execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: pkgRoot, stdio: 'pipe' });
    }
  });

  it('rolls back batcher registration if subscribe() throws and cancels microtask disposal on synchronous re-acquire', async () => {
    const cyclic: any = computed(() => cyclic());

    // Failing subscribe() inside `fromMicro` must not leak `activeBridgeCount` or leave `solidBatch` permanently registered
    createRoot((dispose) => {
      createEffect(() => {
        try {
          fromMicro(cyclic)();
        } catch {
          /* expected cycle error */
        }
      });
      dispose();
    });
    expect((cyclic as any)[NODE_SYMBOL].subCount).toBe(0);

    // Rapid dispose + re-mount BEFORE microtask runs must preserve active subscription without premature disposal
    const counter = state(1);
    const sharedAcc = fromMicro(counter);

    let disposeFirst!: () => void;
    createRoot((d) => {
      disposeFirst = d;
      createEffect(() => {
        sharedAcc();
      });
    });
    expect((counter as any)[NODE_SYMBOL].subCount).toBe(1);

    // Dispose first root (schedules microtask) and immediately mount second root in the same tick
    disposeFirst();
    const secondSeen: number[] = [];
    let disposeSecond!: () => void;
    createRoot((d) => {
      disposeSecond = d;
      createEffect(() => {
        secondSeen.push(sharedAcc());
      });
    });

    await Promise.resolve(); // Let pending microtask from `disposeFirst` run
    expect((counter as any)[NODE_SYMBOL].subCount).toBe(1);

    counter(42);
    expect(secondSeen).toEqual([1, 42]);

    disposeSecond();
    await Promise.resolve();
    expect((counter as any)[NODE_SYMBOL].subCount).toBe(0);

    // P0-3: Uncaught error in a Solid createEffect after mutating a micro-reactive state must NOT wedge downstream computed->effect
    const solidTrigger = state(0);
    const downstreamState = state(1);
    const downstreamComputed = computed(() => downstreamState() * 10);
    const downstreamObserved: number[] = [];
    const stopDownstream = createRoot((dispose) => {
      const trig = fromMicro(solidTrigger);
      createEffect(() => {
        if (trig() === 1) {
          downstreamState(20);
          throw new Error('solid-effect-boom');
        }
      });
      return dispose;
    });
    const { effect: microEffect } = await import('micro-reactive');
    const stopMicroObserver = microEffect(() => {
      downstreamObserved.push(downstreamComputed());
    });
    expect(downstreamObserved).toEqual([10]);

    expect(() => solidTrigger(1)).toThrow('solid-effect-boom');
    stopDownstream();

    expect(downstreamObserved).toEqual([10, 200]);
    downstreamState(3);
    expect(downstreamObserved).toEqual([10, 200, 30]);
    stopMicroObserver();
  });
});
