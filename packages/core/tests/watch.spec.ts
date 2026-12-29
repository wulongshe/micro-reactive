import { describe, expect, it } from 'vitest';
import { NODE_SYMBOL, effectScope, getCurrentScope, state, watch } from '../src';

describe('watch', () => {
  it('is lazy by default and supports single state, getter, and tuple sources', () => {
    const num = state(1);
    const str = state('a');

    const singleLog: Array<[number, number]> = [];
    watch(num, (val, oldVal) => {
      singleLog.push([val, oldVal]);
    });

    const tupleLog: Array<[[number, string], [number, string]]> = [];
    watch([num, str] as const, (val, oldVal) => {
      tupleLog.push([val, oldVal]);
    });

    // Lazy: nothing logged before change
    expect(singleLog).toEqual([]);
    expect(tupleLog).toEqual([]);

    num(2);
    expect(singleLog).toEqual([[2, 1]]);
    expect(tupleLog).toEqual([
      [
        [2, 'a'],
        [1, 'a'],
      ],
    ]);

    str('b');
    expect(tupleLog).toEqual([
      [
        [2, 'a'],
        [1, 'a'],
      ],
      [
        [2, 'b'],
        [2, 'a'],
      ],
    ]);
  });

  it('supports immediate: true, once: true, and flush: "microtask"', async () => {
    const count = state(10);
    const immediateLog: Array<[number, number | undefined]> = [];

    watch(
      count,
      (val, oldVal) => {
        immediateLog.push([val, oldVal]);
      },
      { immediate: true },
    );

    expect(immediateLog).toEqual([[10, undefined]]);
    count(20);
    expect(immediateLog).toEqual([
      [10, undefined],
      [20, 10],
    ]);

    // once: true stops after first trigger
    const onceLog: number[] = [];
    watch(
      count,
      (val) => {
        onceLog.push(val);
      },
      { once: true },
    );
    count(30);
    count(40);
    expect(onceLog).toEqual([30]);

    // flush: 'microtask' coalesces multiple synchronous updates in the same tick
    const asyncLog: Array<[number, number]> = [];
    let cleanups = 0;
    watch(
      count,
      (val, oldVal, onCleanup) => {
        onCleanup(() => {
          cleanups++;
        });
        asyncLog.push([val, oldVal]);
      },
      { flush: 'microtask' },
    );

    count(50);
    count(60);
    count(70);
    expect(asyncLog).toEqual([]); // Not flushed synchronously

    await Promise.resolve();
    expect(asyncLog).toEqual([[70, 40]]);
    expect(cleanups).toBe(0);

    count(80);
    await Promise.resolve();
    expect(asyncLog).toEqual([
      [70, 40],
      [80, 70],
    ]);
    expect(cleanups).toBe(1);
  });

  it('supports multiple onCleanup registrations, once + immediate, and effectScope microtask cancellation', async () => {
    const val = state(1);
    const cleanupOrder: string[] = [];

    const stopMulti = watch(val, (_v, _ov, onCleanup) => {
      onCleanup(() => cleanupOrder.push('c1'));
      onCleanup(() => cleanupOrder.push('c2'));
    });

    val(2);
    expect(cleanupOrder).toEqual([]);
    val(3);
    expect(cleanupOrder).toEqual(['c1', 'c2']);
    stopMulti();
    expect(cleanupOrder).toEqual(['c1', 'c2', 'c1', 'c2']);

    // once + immediate fires immediately once and disposes
    const onceImmediate: number[] = [];
    watch(val, (v) => onceImmediate.push(v), { immediate: true, once: true });
    val(4);
    expect(onceImmediate).toEqual([3]);

    // effectScope.stop() runs user cleanups and cancels queued microtask callbacks
    const asyncSig = state(10);
    const fired: number[] = [];
    let scopeCleaned = false;
    const scope = effectScope();
    scope.run(() => {
      watch(
        asyncSig,
        (v, _ov, onCleanup) => {
          fired.push(v);
          onCleanup(() => {
            scopeCleaned = true;
          });
        },
        { immediate: true, flush: 'microtask' },
      );
    });

    expect(fired).toEqual([10]);
    asyncSig(20); // Queues microtask
    scope.stop(); // Must run cleanup from initial call AND cancel queued microtask!
    expect(scopeCleaned).toBe(true);

    await Promise.resolve();
    expect(fired).toEqual([10]);
  });

  it('leaves zero leaked _activeLink on once: true, unlinks manual stop() from effectScope, isolates callback scope, and aggregates cleanup errors', async () => {
    const s = state(1);
    watch(s, () => {}, { once: true });
    s(2);
    expect((s as any)[NODE_SYMBOL]._activeLink).toBeNull();
    expect((s as any)[NODE_SYMBOL].subsHead).toBeNull();

    // Manual stop() inside a long-lived EffectScope removes disposer immediately
    const longScope = effectScope();
    const seenScopes: Array<ReturnType<typeof getCurrentScope>> = [];
    longScope.run(() => {
      const stopSync = watch(s, () => {
        seenScopes.push(getCurrentScope());
      });
      stopSync();
    });
    expect((longScope as any).disposers).toHaveLength(0);

    // Watch callbacks run with isolated activeScope/activeOwner consistently across sync & microtask
    longScope.run(() => {
      watch(s, () => {
        seenScopes.push(getCurrentScope());
      });
      watch(
        s,
        () => {
          seenScopes.push(getCurrentScope());
        },
        { flush: 'microtask' },
      );
    });

    s(3);
    await Promise.resolve();
    expect(seenScopes).toEqual([null, null]);
    longScope.stop();

    // Multiple throwing onCleanup callbacks inside watch all run and throw AggregateError
    const errSig = state(0);
    let thirdCleanupRan = false;
    const stopErrWatch = watch(
      errSig,
      (_v, _ov, onCleanup) => {
        onCleanup(() => {
          throw new Error('wc1');
        });
        onCleanup(() => {
          throw new Error('wc2');
        });
        onCleanup(() => {
          thirdCleanupRan = true;
        });
      },
      { immediate: true },
    );

    expect(() => stopErrWatch()).toThrow(AggregateError);
    expect(thirdCleanupRan).toBe(true);

    // `{ immediate: true, once: true }` mutating its own source inside the immediate callback skips wasted re-read
    const selfMutating = state(1);
    let sourceReads = 0;
    const immediateObserved: number[] = [];
    watch(
      () => {
        sourceReads++;
        return selfMutating();
      },
      (v) => {
        immediateObserved.push(v);
        selfMutating(2);
      },
      { immediate: true, once: true },
    );
    expect(immediateObserved).toEqual([1]);
    expect(sourceReads).toBe(1);

    // `{ flush: 'microtask' }` skips callback if value reverts back to original in the same tick (`1 -> 2 -> 1`)
    const bounce = state(1);
    const bounceCalls: number[] = [];
    const stopBounce = watch(bounce, (v) => bounceCalls.push(v), { flush: 'microtask' });
    bounce(2);
    bounce(1);
    await Promise.resolve();
    expect(bounceCalls).toEqual([]);
    stopBounce();

    // P1-5: `{ once: true }` still disposes watcher even if callback throws on its single invocation
    const onceThrowSig = state(0);
    let onceThrowCalls = 0;
    watch(
      onceThrowSig,
      () => {
        onceThrowCalls++;
        throw new Error('once-cb-boom');
      },
      { once: true },
    );
    expect(() => onceThrowSig(1)).toThrow('once-cb-boom');
    onceThrowSig(2);
    expect(onceThrowCalls).toBe(1);
    expect((onceThrowSig as any)[NODE_SYMBOL].subsHead).toBeNull();

    // P1-5: `{ flush: 'microtask', once: true }` detaches tracking effect BEFORE callback runs so self-write skips re-read
    const microOnceSig = state(1);
    let microOnceReads = 0;
    const microOnceSeen: number[] = [];
    watch(
      () => {
        microOnceReads++;
        return microOnceSig();
      },
      (v) => {
        microOnceSeen.push(v);
        microOnceSig(99);
      },
      { flush: 'microtask', once: true },
    );
    expect(microOnceReads).toBe(1);
    microOnceSig(2);
    expect(microOnceReads).toBe(2);
    await Promise.resolve();
    expect(microOnceSeen).toEqual([2]);
    expect(microOnceReads).toBe(2); // Self-write `microOnceSig(99)` inside callback did NOT trigger a 3rd read!

    // P1-5: Throwing `onCleanup` still executes `cb` with accurate `(newVal, oldVal)` before rethrowing
    const cleanThrowSig = state(0);
    const transitions: Array<[number, number | undefined]> = [];
    const stopCleanThrow = watch(
      cleanThrowSig,
      (v, ov, onCleanup) => {
        transitions.push([v, ov]);
        if (v === 0) {
          onCleanup(() => {
            throw new Error('watch-clean-boom');
          });
        }
      },
      { immediate: true },
    );
    expect(() => cleanThrowSig(1)).toThrow('watch-clean-boom');
    cleanThrowSig(2);
    expect(transitions).toEqual([
      [0, undefined],
      [1, 0],
      [2, 1],
    ]);
    stopCleanThrow();
  });
});
