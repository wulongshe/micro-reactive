import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { describe, expect, it } from 'vitest';
import { effect, state, type ReadonlyState, type State } from 'micro-reactive';
import { useMicroComputed, useMicroEffect, useMicroState, useValue } from '../src';

describe('@micro-reactive/react', () => {
  it('re-renders only components subscribed to changed child lenses without re-rendering parents', () => {
    const globalUser = state({ profile: { name: 'Alice' }, other: 0 });
    let parentRenders = 0;
    let childRenders = 0;

    function NameChild({ nameLens }: { nameLens: State<string> }) {
      childRenders++;
      const name = useValue(nameLens);
      return React.createElement('span', null, name);
    }

    function Parent() {
      parentRenders++;
      const local = useMicroState(2);
      const doubled = useMicroComputed(() => local() * 2);
      const doubledVal = useValue(doubled);
      return React.createElement(
        'div',
        null,
        React.createElement(NameChild, { nameLens: globalUser.profile.name }),
        React.createElement('em', null, String(doubledVal)),
      );
    }

    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(React.createElement(Parent));
    });

    expect([parentRenders, childRenders]).toEqual([1, 1]);
    expect(renderer.toJSON()).toMatchObject({
      children: [
        { type: 'span', children: ['Alice'] },
        { type: 'em', children: ['4'] },
      ],
    });

    // Mutating `other` re-renders NEITHER Parent nor NameChild!
    act(() => {
      globalUser.other(99);
    });
    expect([parentRenders, childRenders]).toEqual([1, 1]);

    // Mutating `profile.name` ONLY re-renders NameChild, NOT Parent!
    act(() => {
      globalUser.profile.name('Bob');
    });
    expect([parentRenders, childRenders]).toEqual([1, 2]);
    expect(renderer.toJSON()).toMatchObject({
      children: [
        { type: 'span', children: ['Bob'] },
        { type: 'em', children: ['4'] },
      ],
    });
  });

  it('disposes useMicroEffect subscriptions cleanly on unmount', () => {
    const counter = state(0);
    const seen: number[] = [];

    function EffectComp() {
      useMicroEffect(() => {
        seen.push(counter());
      });
      return null;
    }

    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(React.createElement(EffectComp));
    });
    expect(seen).toEqual([0]);

    act(() => {
      counter(1);
    });
    expect(seen).toEqual([0, 1]);

    act(() => {
      renderer.unmount();
    });

    act(() => {
      counter(2);
    });
    expect(seen).toEqual([0, 1]);
  });

  it('recomputes useMicroComputed when React deps change while preserving lens identity across unrelated renders', () => {
    const base = state(10);
    const seenLenses: Array<ReadonlyState<number>> = [];

    function Multiplier({ factor, label }: { factor: number; label: string }) {
      const product = useMicroComputed(() => base() * factor, [factor]);
      seenLenses.push(product);
      const value = useValue(product);
      return React.createElement('div', null, `${label}:${value}`);
    }

    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(React.createElement(Multiplier, { factor: 2, label: 'A' }));
    });
    expect(renderer.toJSON()).toMatchObject({ children: ['A:20'] });

    // Unrelated prop `label` changes while `factor` stays 2 -> computed lens identity stays identical
    act(() => {
      renderer.update(React.createElement(Multiplier, { factor: 2, label: 'B' }));
    });
    expect(renderer.toJSON()).toMatchObject({ children: ['B:20'] });
    expect(seenLenses[1]).toBe(seenLenses[0]);

    // `factor` prop changes 2 -> 5 -> computed updates synchronously in the same render
    act(() => {
      renderer.update(React.createElement(Multiplier, { factor: 5, label: 'B' }));
    });
    expect(renderer.toJSON()).toMatchObject({ children: ['B:50'] });
    expect(seenLenses[2]).not.toBe(seenLenses[1]);

    // Signal update continues working with latest factor
    act(() => {
      base(3);
    });
    expect(renderer.toJSON()).toMatchObject({ children: ['B:15'] });
  });

  it('remains tear-free and closure-fresh under React.StrictMode, dynamic lens switching, and deps updates', () => {
    const store = state({ a: 1, b: 100, tick: 0 });
    const latestClosureObserved: string[] = [];
    const depsEffectObserved: string[] = [];

    function StrictHarness({ pickA, prefix }: { pickA: boolean; prefix: string }) {
      const local = useMicroState(() => 5);
      const localVal = useValue(local);
      const activeVal = useValue(pickA ? store.a : store.b);
      const derived = useMicroComputed(() => activeVal + localVal, [activeVal, localVal]);
      const derivedVal = useValue(derived);

      useMicroEffect(() => {
        latestClosureObserved.push(`${prefix}:${store.tick()}`);
      });

      useMicroEffect(() => {
        depsEffectObserved.push(`${prefix}:${store.tick()}`);
      }, [prefix]);

      return React.createElement('div', null, `${prefix}:${activeVal}:${derivedVal}`);
    }

    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(
        React.createElement(React.StrictMode, null, React.createElement(StrictHarness, { pickA: true, prefix: 'P1' })),
      );
    });

    expect(renderer.toJSON()).toMatchObject({ children: ['P1:1:6'] });
    expect(latestClosureObserved[latestClosureObserved.length - 1]).toBe('P1:0');
    expect(depsEffectObserved[depsEffectObserved.length - 1]).toBe('P1:0');

    // Switch dynamic lens from `store.a` to `store.b` AND update `prefix` simultaneously
    act(() => {
      renderer.update(
        React.createElement(React.StrictMode, null, React.createElement(StrictHarness, { pickA: false, prefix: 'P2' })),
      );
    });
    expect(renderer.toJSON()).toMatchObject({ children: ['P2:100:105'] });
    expect(depsEffectObserved[depsEffectObserved.length - 1]).toBe('P2:0');

    // Signal write triggers zero-deps `useMicroEffect` with the freshly synced `prefix === 'P2'` closure
    act(() => {
      store.tick(2);
    });
    expect(latestClosureObserved[latestClosureObserved.length - 1]).toBe('P2:2');

    // Unsubscribed `store.a` updates do not disturb `store.b` view
    act(() => {
      store.a(50);
    });
    expect(renderer.toJSON()).toMatchObject({ children: ['P2:100:105'] });

    act(() => {
      renderer.unmount();
    });
  });

  it('supports function-valued useMicroState, runs useMicroEffect onCleanup on deps change/unmount, and recovers from useMicroComputed errors', () => {
    const stepSignal = state(0);
    const cleanups: string[] = [];

    function CleanupAndFnHarness({ tag }: { tag: string }) {
      const fnSig = useMicroState<() => string>(() => () => 'init-fn');
      const currentFn = useValue(fnSig);

      useMicroEffect(
        (onCleanup) => {
          const n = stepSignal();
          onCleanup(() => {
            cleanups.push(`${tag}:${n}`);
          });
        },
        [tag],
      );

      return React.createElement(
        'button',
        {
          onClick: () => fnSig(() => () => `updated-${tag}`),
        },
        currentFn(),
      );
    }

    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(React.createElement(CleanupAndFnHarness, { tag: 'T1' }));
    });
    expect(renderer.toJSON()).toMatchObject({ children: ['init-fn'] });

    // Signal update runs previous micro-effect cleanup
    act(() => {
      stepSignal(1);
    });
    expect(cleanups).toEqual(['T1:0']);

    // Function-valued state updates without invoking function as an updater
    act(() => {
      (renderer.toJSON() as any).props.onClick();
    });
    expect(renderer.toJSON()).toMatchObject({ children: ['updated-T1'] });

    // React deps change disposes old effect (running cleanup) and mounts new effect
    act(() => {
      renderer.update(React.createElement(CleanupAndFnHarness, { tag: 'T2' }));
    });
    expect(cleanups).toEqual(['T1:0', 'T1:1']);

    act(() => {
      renderer.unmount();
    });
    expect(cleanups).toEqual(['T1:0', 'T1:1', 'T2:1']);

    // ErrorBoundary recovery when `useMicroComputed` transitions from throwing -> valid
    const numerator = state(0);
    class Boundary extends React.Component<{ resetKey: number; children?: React.ReactNode }, { err: string | null }> {
      state: { err: string | null } = { err: null };
      static getDerivedStateFromError(error: Error) {
        return { err: error.message };
      }
      componentDidUpdate(prevProps: { resetKey: number }) {
        if (prevProps.resetKey !== this.props.resetKey && this.state.err !== null) {
          this.setState({ err: null });
        }
      }
      render() {
        if (this.state.err) return React.createElement('span', null, `err:${this.state.err}`);
        return this.props.children;
      }
    }

    function RiskyReader() {
      const safeReciprocal = useMicroComputed(() => {
        const n = numerator();
        if (n === 0) throw new Error('div-zero');
        return 100 / n;
      });
      return React.createElement('span', null, `val:${useValue(safeReciprocal)}`);
    }

    let errRenderer!: TestRenderer.ReactTestRenderer;
    const consoleErrSpy = (() => {
      const orig = console.error;
      console.error = () => {};
      return () => {
        console.error = orig;
      };
    })();
    try {
      act(() => {
        errRenderer = TestRenderer.create(
          React.createElement(Boundary, { resetKey: 0 }, React.createElement(RiskyReader)),
        );
      });
      expect(errRenderer.toJSON()).toMatchObject({ children: ['err:div-zero'] });

      act(() => {
        numerator(4);
        errRenderer.update(React.createElement(Boundary, { resetKey: 1 }, React.createElement(RiskyReader)));
      });
      expect(errRenderer.toJSON()).toMatchObject({ children: ['val:25'] });
      act(() => {
        errRenderer.unmount();
      });
    } finally {
      consoleErrSpy();
    }
  });

  it('supports useValue(node, selector, isEqual), InitializerArg safety, undefined deps options, and detached useMicroEffect', () => {
    const appState = state({ a: 1, b: 2, unrelated: 0 });
    let sliceRenders = 0;

    function SliceReader() {
      sliceRenders++;
      const summary = useValue(
        appState,
        (s) => ({ sum: s.a + s.b }),
        (prev, next) => prev.sum === next.sum,
      );
      const customEqComp = useMicroComputed(
        () => ({ parity: appState.a() % 2 }),
        undefined as any,
        { equals: (x, y) => x.parity === y.parity },
      );
      const parityObj = useValue(customEqComp);
      return React.createElement('span', null, `${summary.sum}:${parityObj.parity}`);
    }

    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(React.createElement(SliceReader));
    });
    expect(renderer.toJSON()).toMatchObject({ children: ['3:1'] });
    expect(sliceRenders).toBe(1);

    // Mutating `unrelated` does NOT re-render `SliceReader` because `prev.sum === next.sum`
    act(() => {
      appState.unrelated(99);
    });
    expect(sliceRenders).toBe(1);

    // Mutating `a` and `b` keeping `sum === 3` and `parity === 1` (`1+2` -> `3+0`) also skips re-render!
    act(() => {
      appState({ a: 3, b: 0, unrelated: 99 });
    });
    expect(sliceRenders).toBe(1);

    // Changing `sum` triggers re-render cleanly
    act(() => {
      appState.b(7);
    });
    expect(renderer.toJSON()).toMatchObject({ children: ['10:1'] });
    expect(sliceRenders).toBe(2);
    act(() => {
      renderer.unmount();
    });

    // Compile-time check: bare function passed to explicit function-typed `useMicroState<Fn>` is rejected
    const typeCheckBareFn = () => {
      // @ts-expect-error Function-typed state requires lazy initializer wrapper `() => fn`
      useMicroState<(x: number) => number>((x) => x + 1);
      // @ts-expect-error 0-arg function-typed state requires `() => () => 'ok'`
      useMicroState<() => string>(() => 'ok');
    };
    void typeCheckBareFn;

    // Ambient micro-reactive `effect` wrapping synchronous React mount must NOT prematurely dispose `useMicroEffect`
    const outerSig = state(0);
    const innerSig = state(10);
    const innerObserved: number[] = [];

    function InnerEffectComp() {
      useMicroEffect(() => {
        innerObserved.push(innerSig());
      });
      return null;
    }

    let detachedRenderer!: TestRenderer.ReactTestRenderer;
    const stopOuter = effect(() => {
      if (outerSig() === 0) {
        act(() => {
          detachedRenderer = TestRenderer.create(React.createElement(InnerEffectComp));
        });
      }
    });
    outerSig(1); // Re-runs outer effect -> must NOT dispose `InnerEffectComp`'s `useMicroEffect`
    act(() => {
      innerSig(20);
    });
    expect(innerObserved).toEqual([10, 20]);
    stopOuter();
    act(() => {
      detachedRenderer.unmount();
    });
  });
});
