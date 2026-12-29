import { describe, expect, it } from 'vitest';
import { NODE_SYMBOL, computed, effect, patch, peek, state, subscribe } from '../src';

describe('computed', () => {
  it('revalidates when subscribed after upstream changed while detached', () => {
    const s = state(1);
    const c = computed(() => s() * 2);
    expect(peek(c)).toBe(2);
    s(5);
    let calls = 0;
    const stop = subscribe(c, () => calls++);
    expect(peek(c)).toBe(10);
    s(6);
    expect(calls).toBe(1);
    expect(peek(c)).toBe(12);
    stop();
  });

  it('evaluates lazily and caches until upstream changes', () => {
    const count = state(2);
    let computeCalls = 0;

    const squared = computed(() => {
      computeCalls++;
      return count() * count();
    });

    // Lazy: not evaluated before first read
    expect(computeCalls).toBe(0);

    expect(squared()).toBe(4);
    expect(computeCalls).toBe(1);

    // Cached on repeated reads
    expect(squared()).toBe(4);
    expect(computeCalls).toBe(1);

    // Upstream update while unsubscribed stays lazy until read
    count(3);
    expect(computeCalls).toBe(1);
    expect(squared()).toBe(9);
    expect(computeCalls).toBe(2);
  });

  it('short-circuits downstream effects when recomputed value is Object.is-equal', () => {
    const num = state(-2);
    let absRuns = 0;
    let effectRuns = 0;

    const abs = computed(() => {
      absRuns++;
      return Math.abs(num());
    });

    effect(() => {
      effectRuns++;
      abs();
    });

    expect([absRuns, effectRuns]).toEqual([1, 1]);

    // -2 -> 2 changes `num`, `abs` recomputes to 2 (equal to old 2), so `effect` does NOT re-run!
    num(2);
    expect([absRuns, effectRuns]).toEqual([2, 1]);

    num(5);
    expect([absRuns, effectRuns]).toEqual([3, 2]);
  });

  it('supports writable computed without invoking setter during getter initialization or updates', () => {
    const first = state('Ada');
    const last = state('Lovelace');
    let setCalls = 0;

    const fullName = computed({
      get: () => `${first()} ${last()}`,
      set: (val: string) => {
        setCalls++;
        const [f, l = ''] = val.split(' ');
        first(f);
        last(l);
      },
    });

    expect(fullName()).toBe('Ada Lovelace');
    expect(setCalls).toBe(0);

    first('Grace');
    expect(fullName()).toBe('Grace Lovelace');
    expect(setCalls).toBe(0); // Setter must NOT fire when upstream dependencies change!

    fullName('Alan Turing');
    expect(setCalls).toBe(1);
    expect(first()).toBe('Alan');
    expect(last()).toBe('Turing');
    expect(fullName()).toBe('Alan Turing');
  });

  it('throws on writing to a readonly computed and detects circular dependencies', () => {
    const c = computed(() => 1);
    expect(() => (c as any)(2)).toThrow(TypeError);

    const cycle: any = computed(() => cycle() + 1);
    expect(() => cycle()).toThrow(/Cycle detected/);
  });

  it('supports fine-grained child lens destructuring on computed objects', () => {
    const items = state([
      { price: 100, qty: 2 },
      { price: 50, qty: 1 },
    ]);

    const summary = computed(() => ({
      count: items.length(),
      total: items().reduce((acc, item) => acc + item.price * item.qty, 0),
    }));

    const { count, total } = summary;
    let totalRuns = 0;
    let countRuns = 0;

    effect(() => {
      totalRuns++;
      total();
    });
    effect(() => {
      countRuns++;
      count();
    });

    expect([count(), total(), countRuns, totalRuns]).toEqual([2, 250, 1, 1]);

    // Add a free item (price 0): `count` changes 2 -> 3, `total` remains 250!
    items.push({ price: 0, qty: 5 });
    expect([count(), total(), countRuns, totalRuns]).toEqual([3, 250, 2, 1]);
  });

  it('batches multi-writes in writable computed setter and supports patch() & JSON.stringify', () => {
    const a = state(0);
    const b = state(0);
    const pair = computed({
      get: () => ({ a: a(), b: b() }),
      set: (next) => {
        a(next.a);
        b(next.b);
      },
    });

    const snapshots: Array<[number, number]> = [];
    effect(() => {
      snapshots.push([a(), b()]);
    });
    expect(snapshots).toEqual([[0, 0]]);

    // Multi-signal setter must execute atomically without intermediate [5, 0] glitch
    pair({ a: 5, b: 10 });
    expect(snapshots).toEqual([
      [0, 0],
      [5, 10],
    ]);

    // patch() works on writable computed
    patch(pair, { b: 20 });
    expect(snapshots).toEqual([
      [0, 0],
      [5, 10],
      [5, 20],
    ]);
    expect(JSON.stringify({ pair })).toBe('{"pair":{"a":5,"b":20}}');
    expect(`${computed(() => a() + b())}`).toBe('25');
  });

  it('recovers cleanly after getter throws, supports try/catch inside effects, and rolls back failed initial subscribe', () => {
    const x = state(1);
    const risky = computed(
      () => {
        if (x() === 1) throw new Error('bad-x');
        return x() * 10;
      },
      { name: 'riskyComputed' },
    );

    // Re-entrant cycle during initial subscribe() throws with computed name and rolls back subCount to 0
    const cycleOnSub: any = computed(
      () => {
        subscribe(cycleOnSub, () => {});
        return 1;
      },
      { name: 'cycleSub' },
    );
    expect(() => cycleOnSub()).toThrow(/Cycle detected in computed state \(cycleSub\)/);
    expect((cycleOnSub as any)[NODE_SYMBOL].subCount).toBe(0);

    // subscribe() on an initially throwing computed attaches without crashing and notifies on recovery
    let subEvents = 0;
    const unsubRisky = subscribe(risky, () => {
      subEvents++;
    });
    expect(() => peek(risky)).toThrow('bad-x');
    x(2);
    expect(subEvents).toBe(1);
    expect(peek(risky)).toBe(20);
    x(1);
    expect(subEvents).toBe(2);
    expect(() => peek(risky)).toThrow('bad-x');
    unsubRisky();
    expect((risky as any)[NODE_SYMBOL].subCount).toBe(0);

    // Effect catching a throwing computed on initial run AND subsequent transitions (including 20 -> Error -> 20!)
    const caughtLog: string[] = [];
    const stopCaught = effect(() => {
      try {
        caughtLog.push(`ok:${risky()}`);
      } catch (err) {
        caughtLog.push(`err:${(err as Error).message}`);
      }
    });

    expect(caughtLog).toEqual(['err:bad-x']);

    x(2);
    expect(caughtLog).toEqual(['err:bad-x', 'ok:20']);

    x(1);
    expect(caughtLog).toEqual(['err:bad-x', 'ok:20', 'err:bad-x']);

    // Returning to the SAME pre-error value (20) must still notify and recover!
    x(2);
    expect(caughtLog).toEqual(['err:bad-x', 'ok:20', 'err:bad-x', 'ok:20']);
    stopCaught();

    // Uncaught throwing computed inside effect must NOT permanently wedge downstream updates
    const uncaughtLog: number[] = [];
    const stopUncaught = effect(() => {
      uncaughtLog.push(risky());
    });
    expect(uncaughtLog).toEqual([20]);
    expect(() => x(1)).toThrow('bad-x');

    x(3);
    expect(uncaughtLog).toEqual([20, 30]);
    stopUncaught();
  });

  it('intercepts array mutators on readonly & writable computed and preserves own toJSON / Symbol.toPrimitive methods', () => {
    const source = state([3, 1, 2]);
    const initialArrayRef = source();

    const roList = computed(() => source());
    expect(() => (roList as any).push(4)).toThrow(TypeError);
    expect(() => (roList as any).pop()).toThrow(TypeError);
    expect(() => (roList as any).splice(0, 1)).toThrow(TypeError);
    expect(() => (roList as any).sort()).toThrow(TypeError);
    expect(source()).toBe(initialArrayRef);
    expect(source()).toEqual([3, 1, 2]);

    const rwList = computed({
      get: () => source(),
      set: (next) => source(next),
    });
    expect((rwList as any).push(4)).toBe(4);
    expect(source()).toEqual([3, 1, 2, 4]);
    expect(initialArrayRef).toEqual([3, 1, 2]); // Copy-on-write preserved old snapshot

    const customSerializable = computed(() => ({
      amount: source.length(),
      toJSON() {
        return { customCount: this.amount };
      },
      [Symbol.toPrimitive](hint: string) {
        return hint === 'string' ? `items:${this.amount}` : this.amount * 100;
      },
    }));

    expect(JSON.stringify({ data: customSerializable })).toBe('{"data":{"customCount":4}}');
    expect(`${customSerializable as any}`).toBe('items:4');
    expect(Number(customSerializable)).toBe(400);

    // Non-function own `toJSON` data property on computed must serialize without throwing TypeError
    const literalToJsonComputed = computed(() => ({ toJSON: 'plain-string', ok: true }));
    expect(JSON.stringify(literalToJsonComputed)).toBe('{"toJSON":"plain-string","ok":true}');
    expect(JSON.stringify({ c: literalToJsonComputed })).toBe('{"c":{"toJSON":"plain-string","ok":true}}');

    // Destructuring child lenses from a currently throwing computed defers errors until child lens is read
    const ready = state(false);
    const pendingUser = computed(() => {
      if (!ready()) throw new Error('user-not-loaded');
      return { name: 'Grace' };
    });

    const { name } = pendingUser;
    const states: string[] = [];
    const stopEffect = effect(() => {
      try {
        states.push(`ready:${name()}`);
      } catch (err) {
        states.push(`err:${(err as Error).message}`);
      }
    });
    expect(states).toEqual(['err:user-not-loaded']);

    ready(true);
    expect(states).toEqual(['err:user-not-loaded', 'ready:Grace']);
    stopEffect();
  });
});
