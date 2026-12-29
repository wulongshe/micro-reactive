import { describe, expect, it } from 'vitest';
import {
  NODE_SYMBOL,
  batch,
  computed,
  effect,
  effectScope,
  getCurrentScope,
  onScopeDispose,
  registerBatcher,
  state,
  subscribe,
  untrack,
} from '../src';

describe('effect, Push-Pull scheduling & effectScope', () => {
  it('evaluates diamond dependencies glitch-free (exactly once per batch)', () => {
    const a = state(1);
    const b = computed(() => a() * 2);
    const c = computed(() => a() * 3);

    let dComputes = 0;
    const d = computed(() => {
      dComputes++;
      return b() + c();
    });

    const observed: number[] = [];
    effect(() => {
      observed.push(d());
    });

    expect(observed).toEqual([5]);
    expect(dComputes).toBe(1);

    a(2);
    expect(observed).toEqual([5, 10]);
    expect(dComputes).toBe(2);

    batch(() => {
      a(3);
      a(4);
    });
    expect(observed).toEqual([5, 10, 20]);
    expect(dComputes).toBe(3);
  });

  it('cleans up stale conditional branch dependencies and handles duplicate/reordered reads', () => {
    const toggle = state(true);
    const a = state('A1');
    const b = state('B1');

    let runs = 0;
    let output = '';

    effect(() => {
      runs++;
      // Duplicate read on `a` when toggle is true, switched to `b` when false
      output = toggle() ? `${a()}-${a()}` : b();
    });

    expect([runs, output]).toEqual([1, 'A1-A1']);

    // `b` is not currently tracked
    b('B2');
    expect(runs).toBe(1);

    // Switch branch to `b`
    toggle(false);
    expect([runs, output]).toEqual([2, 'B2']);

    // `a` was pruned! Mutating `a` must NOT trigger effect
    a('A2');
    expect(runs).toBe(2);

    // `b` is now active
    b('B3');
    expect([runs, output]).toEqual([3, 'B3']);
  });

  it('executes onCleanup before re-runs and on stop(), and supports untrack()', () => {
    const count = state(0);
    const secret = state(100);
    const events: string[] = [];

    const stop = effect((onCleanup) => {
      const c = count();
      const s = untrack(() => secret());
      events.push(`run:${c}:${s}`);
      onCleanup(() => {
        events.push(`clean:${c}`);
      });
    });

    expect(events).toEqual(['run:0:100']);

    // Mutating untracked state does not trigger
    secret(200);
    expect(events).toEqual(['run:0:100']);

    count(1);
    expect(events).toEqual(['run:0:100', 'clean:0', 'run:1:200']);

    stop();
    expect(events).toEqual(['run:0:100', 'clean:0', 'run:1:200', 'clean:1']);

    // Further updates after stop() do nothing
    count(2);
    expect(events).toEqual(['run:0:100', 'clean:0', 'run:1:200', 'clean:1']);
  });

  it('protects against infinite synchronous self-trigger loops without wedging the scheduler', () => {
    const bad = state(0);
    expect(() => {
      effect(() => {
        bad(bad() + 1);
      });
    }).toThrow(/Maximum reactive effect update depth exceeded/);

    // Scheduler remains healthy afterwards
    const good = state(1);
    let observed = 0;
    effect(() => {
      observed = good() * 10;
    });
    good(2);
    expect(observed).toBe(20);
  });

  it('manages nested and detached effectScopes and subscribe()', () => {
    const a = state(1);
    const b = state(10);
    let aVal = 0;
    let bVal = 0;
    let disposedCount = 0;

    const parent = effectScope();
    let detachedChild!: ReturnType<typeof effectScope>;

    parent.run(() => {
      expect(getCurrentScope()).toBe(parent);
      onScopeDispose(() => {
        disposedCount++;
      });

      effect(() => {
        aVal = a();
      });

      const child = effectScope();
      child.run(() => {
        onScopeDispose(() => {
          disposedCount++;
        });
      });

      detachedChild = effectScope(true);
      detachedChild.run(() => {
        effect(() => {
          bVal = b();
        });
      });
    });

    expect(getCurrentScope()).toBe(null);
    a(2);
    b(20);
    expect([aVal, bVal]).toEqual([2, 20]);

    // Stopping parent stops nested child scopes and effects, but NOT detachedChild
    parent.stop();
    expect(disposedCount).toBe(2);

    a(3);
    b(30);
    expect([aVal, bVal]).toEqual([2, 30]);

    detachedChild.stop();
    b(40);
    expect(bVal).toBe(30);

    // Low-level subscribe() fires only on subsequent changes
    let subCalls = 0;
    const unsub = subscribe(a, () => {
      subCalls++;
    });
    expect(subCalls).toBe(0);
    a(4);
    expect(subCalls).toBe(1);
    unsub();
    a(5);
    expect(subCalls).toBe(1);
  });
});

describe('effect error resilience', () => {
  it('a throwing effect does not wedge other effects in the same wave', () => {
    const s = state(0);
    const out: number[] = [];
    effect(() => {
      if (s() === 1) throw new Error('boom');
    });
    effect(() => {
      out.push(s());
    });
    expect(() => s(1)).toThrow('boom');
    s(2);
    expect(out).toEqual([0, 1, 2]);
  });

  it('does not re-enter an effect that writes to its own dependency during first run', () => {
    const s = state(0);
    let depth = 0;
    let maxDepth = 0;
    effect(() => {
      depth++;
      maxDepth = Math.max(maxDepth, depth);
      if (s() < 3) s(s() + 1);
      depth--;
    });
    expect(maxDepth).toBe(1);
    expect(s()).toBe(3);
  });

  it('stops an effect whose first run throws', () => {
    const s = state(0);
    let runs = 0;
    expect(() =>
      effect(() => {
        runs++;
        s();
        throw new Error('first');
      }),
    ).toThrow('first');
    s(1);
    expect(runs).toBe(1);
  });
});

describe('state misc', () => {
  it('rejects direct property assignment with a clear error and keeps the lens usable', () => {
    const s = state({ a: 1 });
    expect(() => {
      (s as any).a = 5;
    }).toThrow(TypeError);
    expect(s.a()).toBe(1);
  });

  it('read-only array methods do not write to state', () => {
    const s = state({ list: [1, 2, 3] });
    expect((s.list as any).includes(2)).toBe(true);
    expect(Object.keys(s.list())).toEqual(['0', '1', '2']);
  });

  it('automatically owns and disposes nested effects across outer re-runs and stop()', () => {
    const outerSig = state(1);
    const innerSig = state(10);
    let innerRuns = 0;

    const stopOuter = effect(() => {
      outerSig();
      effect(() => {
        innerRuns++;
        innerSig();
      });
    });

    expect(innerRuns).toBe(1);

    // Re-running outer effect disposes previous inner effect before creating the new one
    outerSig(2);
    outerSig(3);
    expect(innerRuns).toBe(3);

    // Changing innerSig must run ONLY the single active inner effect (not 3 leaked copies!)
    innerSig(20);
    expect(innerRuns).toBe(4);

    // Stopping outer also stops active inner effect
    stopOuter();
    innerSig(30);
    expect(innerRuns).toBe(4);
  });

  it('preserves original batch() error, collects scope stop errors, and unlinks manually stopped children from long-lived scopes', () => {
    const s = state(0);
    effect(() => {
      if (s() === 1) throw new Error('effect-err');
    });

    expect(() =>
      batch(() => {
        s(1);
        throw new Error('batch-orig');
      }),
    ).toThrow('batch-orig');

    const longScope = effectScope();
    longScope.run(() => {
      const stopChildEffect = effect(() => {
        s();
      });
      const childScope = effectScope();
      stopChildEffect();
      childScope.stop();
    });
    // Internal arrays in longScope should have pruned manually stopped children
    expect((longScope as any).disposers).toHaveLength(0);
    expect((longScope as any).scopes).toHaveLength(0);

    // Multiple throwing disposers in a scope still run all disposers and throw AggregateError
    let ranThird = false;
    const errScope = effectScope();
    errScope.run(() => {
      onScopeDispose(() => {
        throw new Error('d1');
      });
      onScopeDispose(() => {
        throw new Error('d2');
      });
      onScopeDispose(() => {
        ranThird = true;
      });
    });
    expect(() => errScope.stop()).toThrow(AggregateError);
    expect(ranThird).toBe(true);
  });

  it('cleans up _activeLink and preserves outer tracking when effects self-stop mid-execution', () => {
    const a = state(1);
    const b = state(10);

    // Self-stopping effect during re-run
    const selfHolder: { stop?: () => void } = {};
    let selfRuns = 0;
    selfHolder.stop = effect(() => {
      selfRuns++;
      if (a() === 2) {
        selfHolder.stop?.();
      }
    });
    expect(selfRuns).toBe(1);
    a(2);
    expect(selfRuns).toBe(2);
    expect((a as any)[NODE_SYMBOL]._activeLink).toBeNull();
    expect((a as any)[NODE_SYMBOL].subsHead).toBeNull();
    a(3);
    expect(selfRuns).toBe(2);

    // Nested inner effect reading the SAME signal `a()` and stopping itself during initial run
    // must NOT corrupt the outer effect's `_activeLink` stack!
    let outerRuns = 0;
    let observedSum = 0;
    const stopOuter = effect(() => {
      outerRuns++;
      const firstRead = a();
      const innerHolder: { stop?: () => void } = {};
      let shouldStopNow = false;
      innerHolder.stop = effect(() => {
        a();
        if (innerHolder.stop) innerHolder.stop();
        else shouldStopNow = true;
      });
      if (shouldStopNow) innerHolder.stop();
      observedSum = firstRead + a() + b();
    });

    expect((a as any)[NODE_SYMBOL]._activeLink).toBeNull();
    expect([outerRuns, observedSum]).toEqual([1, 16]);

    a(5);
    expect([outerRuns, observedSum]).toEqual([2, 20]);
    b(20);
    expect([outerRuns, observedSum]).toEqual([3, 30]);

    stopOuter();
    expect((a as any)[NODE_SYMBOL].subsHead).toBeNull();
    expect((b as any)[NODE_SYMBOL].subsHead).toBeNull();
  });

  it('aborts re-run when onCleanup calls stop(), batches custom scheduler jobs, and preserves getCurrentScope()', () => {
    const trigger = state(0);
    let bodyRuns = 0;
    const cleanupHolder: { stop?: () => void } = {};

    cleanupHolder.stop = effect((onCleanup) => {
      bodyRuns++;
      const current = trigger();
      onCleanup(() => {
        if (current === 0) {
          cleanupHolder.stop?.();
        }
      });
    });

    expect(bodyRuns).toBe(1);
    // Re-run triggers cleanup -> cleanup calls stop() -> effect body MUST NOT run a second time!
    trigger(1);
    expect(bodyRuns).toBe(1);

    // Custom scheduler executing job asynchronously batches multi-signal writes atomically
    const src = state(1);
    const outA = state(0);
    const outB = state(0);
    const queue: Array<() => void> = [];

    const stopScheduled = effect(
      () => {
        const v = src();
        outA(v * 2);
        outB(v * 3);
      },
      {
        scheduler(job) {
          queue.push(job);
        },
      },
    );

    const observedPairs: Array<[number, number]> = [];
    const stopObserver = effect(() => {
      observedPairs.push([outA(), outB()]);
    });
    expect(observedPairs).toEqual([[2, 3]]);

    src(5);
    expect(queue).toHaveLength(1);
    expect(observedPairs).toEqual([[2, 3]]);

    queue.shift()!();
    // Must observe [10, 15] in a single atomic batch without intermediate [10, 3] glitch!
    expect(observedPairs).toEqual([
      [2, 3],
      [10, 15],
    ]);
    stopScheduled();
    stopObserver();

    // getCurrentScope() stays bound to enclosing EffectScope across effect re-runs
    const scopeSig = state(1);
    const seenScopes: Array<ReturnType<typeof getCurrentScope>> = [];
    const scope = effectScope();
    scope.run(() => {
      effect(() => {
        scopeSig();
        seenScopes.push(getCurrentScope());
      });
    });

    scopeSig(2);
    expect(seenScopes).toEqual([scope, scope]);
    scope.stop();
  });

  it('never wedges queued effects when registerBatcher throws and isolates activeSub during flushEffects()', () => {
    const s = state(0);
    const observed: number[] = [];
    const stopEff = effect(() => {
      observed.push(s());
    });
    expect(observed).toEqual([0]);

    // Case 1: external batcher throws BEFORE calling `next()`
    const unregPre = registerBatcher(() => {
      throw new Error('batcher-pre-boom');
    });
    expect(() => s(1)).toThrow('batcher-pre-boom');
    unregPre();

    // `stopEff` must NOT remain stuck with `queued === true`
    s(2);
    expect(observed).toEqual([0, 2]);

    // Case 2: external batcher throws AFTER calling `next()` when wave 1 enqueued wave 2
    const cascade = state(0);
    const cascadeObserved: number[] = [];
    const stopCascadeDriver = effect(() => {
      const v = s();
      if (v === 3) cascade(30);
    });
    const stopCascadeReader = effect(() => {
      cascadeObserved.push(cascade());
    });
    expect(cascadeObserved).toEqual([0]);

    let batchCalls = 0;
    const unregPost = registerBatcher((run) => {
      batchCalls++;
      run();
      if (batchCalls === 1) {
        throw new Error('batcher-post-boom');
      }
    });
    expect(() => s(3)).toThrow('batcher-post-boom');
    unregPost();

    // Wave-2 reader must still update normally on subsequent writes
    cascade(40);
    expect(cascadeObserved[cascadeObserved.length - 1]).toBe(40);
    stopEff();
    stopCascadeDriver();
    stopCascadeReader();

    // P1-1: Synchronous write inside computed evaluation must NOT leak scheduler/batcher reads into computed deps
    const trigger = state(0);
    const side = state(0);
    const unrelatedSecret = state(100);

    const stopScheduled = effect(
      () => {
        side();
      },
      {
        scheduler(run) {
          unrelatedSecret();
          run();
        },
      },
    );

    let compEvaluations = 0;
    const isolatedComputed = computed(() => {
      compEvaluations++;
      const v = trigger();
      if (v > 0) side(v);
      return v * 10;
    });

    expect(isolatedComputed()).toBe(0);
    expect(compEvaluations).toBe(1);

    trigger(1);
    expect(isolatedComputed()).toBe(10);
    expect(compEvaluations).toBe(2);

    // Mutating `unrelatedSecret` (which was only read inside `scheduler`) must NOT dirty `isolatedComputed`
    unrelatedSecret(200);
    expect(isolatedComputed()).toBe(10);
    expect(compEvaluations).toBe(2);
    stopScheduled();
  });

  it('recovers Computed->Effect chains on batcher exit throws & cleanup throws, reorders out-of-order deps, and blocks stopped-scope leaks', () => {
    // P0-3a: Wave-2 `State -> Computed -> Effect` queued during batcher exit before throw must NOT stay wedged at DIRTY
    const triggerSig = state(0);
    const otherState = state(1);
    const otherComp = computed(() => otherState() * 2);
    const compObserved: number[] = [];
    const stopCompObserver = effect(() => {
      compObserved.push(otherComp());
    });
    let triggerSeen = 0;
    const stopTriggerObserver = effect(() => {
      triggerSeen = triggerSig();
    });
    expect(compObserved).toEqual([2]);

    let exitThrowArmed = true;
    const unregExitThrow = registerBatcher((run) => {
      run();
      if (exitThrowArmed && triggerSeen === 1) {
        exitThrowArmed = false;
        otherState(20); // Marks `otherComp` DIRTY and queues `stopCompObserver` for wave 2
        throw new Error('batch-exit-error');
      }
    });
    expect(() => triggerSig(1)).toThrow('batch-exit-error');
    unregExitThrow();

    expect(compObserved).toEqual([2, 40]);
    otherState(30);
    expect(compObserved).toEqual([2, 40, 60]);
    stopCompObserver();
    stopTriggerObserver();

    // P0-3b: Throwing `onCleanup` inside `effect` must NOT wedge upstream `ComputedNode` at DIRTY
    const a = state(0);
    const b = state(0);
    const c = computed(() => b() * 10);
    const pairs: Array<[number, number]> = [];
    const stopCleanupThrower = effect((onCleanup) => {
      const va = a();
      const vc = c();
      pairs.push([va, vc]);
      onCleanup(() => {
        if (va === 0) throw new Error('cleanup-boom');
      });
    });

    expect(() =>
      batch(() => {
        a(1);
        b(1);
      }),
    ).toThrow('cleanup-boom');

    expect(pairs).toEqual([
      [0, 0],
      [1, 10],
    ]);
    b(2);
    expect(pairs).toEqual([
      [0, 0],
      [1, 10],
      [1, 20],
    ]);
    stopCleanupThrower();

    // P1-1: Out-of-order dependency reuse splices links into chronological order so `shouldRecompute` skips dead branches
    const orderFlip = state(true);
    const mode = state<'on' | 'off'>('on');
    const data = state<{ name: string } | null>({ name: 'Ada' });
    const modeComp = computed(() => mode());
    let guardedEvaluations = 0;
    const guardedBranch = computed(() => {
      guardedEvaluations++;
      return data()!.name.toUpperCase();
    });

    const stopOrdered = effect(() => {
      if (orderFlip()) {
        void guardedBranch();
        void modeComp();
      } else {
        if (modeComp() === 'off') return;
        void guardedBranch();
      }
    });
    expect(guardedEvaluations).toBe(1);

    // Flip read order from [guardedBranch, modeComp] -> [modeComp, guardedBranch]
    orderFlip(false);
    expect(guardedEvaluations).toBe(1);

    // Turn guard off AND null out `data` in the same batch: `modeComp` MUST refresh before `guardedBranch`!
    batch(() => {
      mode('off');
      data(null);
    });
    expect(guardedEvaluations).toBe(1);
    stopOrdered();

    // P1-2 & P2-2: Mid-run `scope.stop()` blocks orphaned child effects/scopes and `detached: true` escapes ambient owner
    const leakSig = state(0);
    let leakedRuns = 0;
    let immediateDisposedCleanup = 0;
    const abortScope = effectScope();
    abortScope.run(() => {
      abortScope.stop();
      expect(getCurrentScope()).toBeNull();
      effect(() => {
        leakedRuns++;
        leakSig();
      });
      const deadChildScope = effectScope();
      expect(deadChildScope.active).toBe(false);
    });
    leakSig(1);
    expect(leakedRuns).toBe(0);

    // Registering onCleanup after self-stop executes cleanup immediately
    const selfStopHolder: { stop?: () => void } = {};
    const triggerSelfStop = state(0);
    selfStopHolder.stop = effect((onCleanup) => {
      if (triggerSelfStop() === 1) {
        selfStopHolder.stop?.();
        onCleanup(() => {
          immediateDisposedCleanup++;
        });
      }
    });
    triggerSelfStop(1);
    expect(immediateDisposedCleanup).toBe(1);

    // `{ detached: true }` prevents parent effect re-run from disposing a framework-managed effect
    const parentDriver = state(0);
    const detachedDriver = state(10);
    const detachedSeen: number[] = [];
    let stopDetached!: () => void;
    const stopParent = effect(() => {
      if (parentDriver() === 0) {
        stopDetached = effect(
          () => {
            detachedSeen.push(detachedDriver());
          },
          { detached: true },
        );
      }
    });
    parentDriver(1); // Re-runs parent effect -> must NOT dispose `stopDetached`
    detachedDriver(20);
    expect(detachedSeen).toEqual([10, 20]);
    stopParent();
    detachedDriver(30);
    expect(detachedSeen).toEqual([10, 20, 30]);
    stopDetached();
  });
});
