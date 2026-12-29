import { describe, expect, it } from 'vitest';
import { computed, effect, isRaw, isState, patch, peek, raw, reactive, state, subscribe } from '../src';

describe('state & Path-Trie lens engine', () => {
  it('supports primitive read, direct write, functional update, and equality bailout', () => {
    const count = state(1);
    let runs = 0;
    let doubled = 0;

    effect(() => {
      runs++;
      doubled = count() * 2;
    });

    expect(isState(count)).toBe(true);
    expect(isState(123)).toBe(false);
    expect(count()).toBe(1);
    expect(doubled).toBe(2);
    expect(runs).toBe(1);

    // Same value write should bail out via Object.is
    count(1);
    expect(runs).toBe(1);

    // Direct write
    count(3);
    expect(count()).toBe(3);
    expect(doubled).toBe(6);
    expect(runs).toBe(2);

    // Functional update
    count((prev) => prev + 2);
    expect(count()).toBe(5);
    expect(doubled).toBe(10);
    expect(runs).toBe(3);
  });

  it('properly writes undefined without mistaking it for a read operation', () => {
    const token = state<string | undefined>('abc');
    const history: Array<string | undefined> = [];

    effect(() => {
      history.push(token());
    });

    expect(token()).toBe('abc');
    token(undefined);
    expect(token()).toBe(undefined);
    expect(history).toEqual(['abc', undefined]);

    token('xyz');
    expect(token()).toBe('xyz');
    expect(history).toEqual(['abc', undefined, 'xyz']);
  });

  it('resolves `.name` and `.length` as business data lenses without Function.prototype collisions', () => {
    const user = state({ name: 'Alice', length: 42 });
    const { name, length } = user;

    expect(isState(name)).toBe(true);
    expect(isState(length)).toBe(true);
    expect(name()).toBe('Alice');
    expect(length()).toBe(42);

    name('Bob');
    length(100);
    expect(user()).toEqual({ name: 'Bob', length: 100 });
  });

  it('supports arbitrary destructuring, root replacement, and Spine Copy-on-Write structural sharing', () => {
    const app = reactive({
      user: { profile: { name: 'Alice', age: 20 } },
      settings: { theme: 'dark' },
    });

    const initialSnapshot = app();
    const initialSettings = app.settings();

    const { name, age } = app.user.profile;

    let rootRuns = 0;
    let nameRuns = 0;
    let ageRuns = 0;
    let themeRuns = 0;

    effect(() => {
      rootRuns++;
      app();
    });
    effect(() => {
      nameRuns++;
      name();
    });
    effect(() => {
      ageRuns++;
      age();
    });
    effect(() => {
      themeRuns++;
      app.settings.theme();
    });

    expect([rootRuns, nameRuns, ageRuns, themeRuns]).toEqual([1, 1, 1, 1]);

    // Deep child mutation triggers child AND ancestors via Spine Copy-on-Write, leaving sibling untouched
    age(21);
    expect([rootRuns, nameRuns, ageRuns, themeRuns]).toEqual([2, 1, 2, 1]);
    expect(app()).not.toBe(initialSnapshot);
    expect(app.settings()).toBe(initialSettings); // Structural sharing preserved!

    // Root replacement only triggers descendants whose values actually changed
    app({
      user: { profile: { name: 'Alice', age: 30 } },
      settings: { theme: 'dark' },
    });
    expect([rootRuns, nameRuns, ageRuns, themeRuns]).toEqual([3, 1, 3, 1]);
    expect(age()).toBe(30);
    expect(name()).toBe('Alice');
  });

  it('handles keys with dots, Symbol keys, and null/undefined intermediate parents safely', () => {
    const sym = Symbol('secret');
    const obj = state<any>({
      'a.b.c': 10,
      [sym]: 'hidden',
      nested: { title: 'hello' },
    });

    const dotted = obj['a.b.c'];
    const symLens = obj[sym];
    const { title } = obj.nested;

    expect(dotted()).toBe(10);
    expect(symLens()).toBe('hidden');
    expect(title()).toBe('hello');

    dotted(20);
    symLens('updated');
    expect(obj()['a.b.c']).toBe(20);
    expect(obj()[sym]).toBe('updated');

    // Setting parent to null should NOT crash destructured child lens reads
    obj.nested(null);
    expect(title()).toBe(undefined);

    // Writing through destructured child lens auto-vivifies missing optional parent object
    title('revived');
    expect(obj.nested()).toEqual({ title: 'revived' });
  });

  it('supports array index lenses, array destructuring, length tracking, and copy-on-write mutators', () => {
    const list = state([10, 20, 30]);
    const firstSnapshot = list();

    const [first, second] = list;
    expect(first()).toBe(10);
    expect(second()).toBe(20);

    const lenHistory: number[] = [];
    effect(() => {
      lenHistory.push(list.length());
    });
    expect(lenHistory).toEqual([3]);

    first(100);
    expect(list()).toEqual([100, 20, 30]);
    expect(firstSnapshot).toEqual([10, 20, 30]); // Previous snapshot remains immutable!
    expect(lenHistory).toEqual([3]); // Length did not change

    list.push(40);
    expect(list()).toEqual([100, 20, 30, 40]);
    expect(lenHistory).toEqual([3, 4]);

    // Out-of-bounds index lens assignment also updates length lens
    list[5](60);
    expect(list.length()).toBe(6);
    expect(lenHistory).toEqual([3, 4, 6]);
  });

  it('supports patch(), peek(), raw() on frozen objects, and async return (non-Thenable)', async () => {
    const frozen = Object.freeze({ instanceId: 99 });
    const s = state({ a: 1, b: 2, ext: raw(frozen) });

    let runs = 0;
    effect(() => {
      runs++;
      s.a();
    });

    // patch with unchanged values does nothing
    patch(s, { a: 1 });
    expect(runs).toBe(1);

    // patch shallow-merges changed fields
    patch(s, (prev) => ({ b: prev.b + 10 }));
    expect(s()).toEqual({ a: 1, b: 12, ext: frozen });
    expect(runs).toBe(1); // `a` did not change!
    expect(peek(s.b)).toBe(12);

    // raw property access returns raw value rather than a State proxy
    expect(isRaw(frozen)).toBe(true);
    expect(isRaw({ plain: true })).toBe(false);
    expect(isState((s.ext as any).instanceId)).toBe(false);
    expect((s.ext as any).instanceId).toBe(99);

    // Returning State from an async function does not trigger Promise assimilation
    const asyncFactory = async () => state({ ok: true });
    const resolved = await asyncFactory();
    expect(isState(resolved)).toBe(true);
    expect(resolved()).toEqual({ ok: true });
  });

  it('supports `in`, `Object.keys`, object rest destructuring, `delete`, and lightweight `subscribe` on computed', () => {
    const user = state<{ id: number; name: string; bio?: string }>({
      id: 1,
      name: 'Alice',
      bio: 'Engineer',
    });

    // Object rest destructuring yields reactive child lenses
    const { id, ...profile } = user;
    expect(isState(id)).toBe(true);
    expect(isState(profile.name)).toBe(true);
    expect(profile.name()).toBe('Alice');

    let hasBio = false;
    let keysSnapshot: string[] = [];
    let nameRuns = 0;
    let bioSnapshot: string | undefined;

    effect(() => {
      hasBio = 'bio' in user;
      keysSnapshot = Object.keys(user);
    });
    effect(() => {
      nameRuns++;
      profile.name();
    });
    effect(() => {
      bioSnapshot = user.bio();
    });

    expect(hasBio).toBe(true);
    expect(keysSnapshot).toEqual(['id', 'name', 'bio']);
    expect(bioSnapshot).toBe('Engineer');
    expect(nameRuns).toBe(1);

    // Spine Copy-on-Write property deletion
    const beforeDelete = user();
    delete (user as any).bio;

    expect(hasBio).toBe(false);
    expect(keysSnapshot).toEqual(['id', 'name']);
    expect(bioSnapshot).toBe(undefined);
    expect(nameRuns).toBe(1); // Sibling `name` lens was untouched!
    expect(beforeDelete).toEqual({ id: 1, name: 'Alice', bio: 'Engineer' });

    // Lightweight subscribe() on lazy uninitialized computed only fires when output actually changes
    const num = state(-3);
    const abs = computed(() => Math.abs(num()));
    let notifications = 0;
    const stopSub = subscribe(abs, () => {
      notifications++;
    });

    expect(notifications).toBe(0);
    num(3); // Math.abs(3) === 3 (unchanged)
    expect(notifications).toBe(0);

    num(7); // Math.abs(7) === 7 (changed)
    expect(notifications).toBe(1);

    stopSub();
    num(10);
    expect(notifications).toBe(1);
  });

  it('treats Date, Map, custom class instances, and raw arrays as opaque and prevents in-place CoW aliasing', () => {
    class CounterBox {
      #secret = 7;
      label = 'box';
      readSecret() {
        return `${this.label}:${this.#secret}`;
      }
    }

    const box = new CounterBox();
    const rawArr = raw([1, 2]);
    const store = state({
      createdAt: new Date(1700000000000),
      tags: new Map([['env', 'prod']]),
      box,
      rawArr,
    });

    // Typed unwrap `lens()` AND untyped direct method access on opaque objects both work safely
    let snapshot = '';
    effect(() => {
      snapshot = `${store.createdAt().getTime()}-${store.tags().get('env')}-${(store.box as any).readSecret()}`;
    });
    expect(snapshot).toBe('1700000000000-prod-box:7');
    expect((store.createdAt as any).getTime()).toBe(1700000000000);
    expect((store.tags as any).get('env')).toBe('prod');

    // Atomic replacement triggers reactive subscribers
    store.createdAt(new Date(1800000000000));
    expect(snapshot).toBe('1800000000000-prod-box:7');

    // Pre-existing lens created before parent became opaque cannot mutate raw/class object in-place
    const dynamic = state<any>({ item: { x: 1 } });
    const xLens = dynamic.item.x;
    dynamic.item(box);
    expect(() => xLens('hacked')).toThrow(TypeError);
    expect(() => {
      delete (dynamic.item as any).label;
    }).toThrow(TypeError);
    expect(box.label).toBe('box');

    // raw() array is not intercepted by CoW mutators
    let rawRuns = 0;
    effect(() => {
      rawRuns++;
      store.rawArr();
    });
    expect(rawRuns).toBe(1);
    store.rawArr.push(3);
    expect(rawArr).toEqual([1, 2, 3]);
    expect(rawRuns).toBe(1);
  });

  it('skips notifications on no-op array mutators and supports Symbol.toPrimitive & JSON.stringify safely', () => {
    const empty = state<number[]>([]);
    const sorted = state([1, 2, 3]);
    let emptyRuns = 0;
    let sortedRuns = 0;

    effect(() => {
      emptyRuns++;
      empty();
    });
    effect(() => {
      sortedRuns++;
      sorted();
    });

    expect([emptyRuns, sortedRuns]).toEqual([1, 1]);

    // No-op mutators must not trigger subscribers
    expect(empty.pop()).toBeUndefined();
    expect(empty.shift()).toBeUndefined();
    expect(empty.push()).toBe(0);
    expect(empty.splice(0, 0)).toEqual([]);
    sorted.sort((a, b) => a - b);
    expect([emptyRuns, sortedRuns]).toEqual([1, 1]);

    // Symbol.toPrimitive & JSON.stringify
    const count = state(42);
    const user = state({ name: 'Ada' });
    expect(`${count}`).toBe('42');
    expect(Number(count) + 8).toBe(50);
    expect(JSON.stringify({ count, user })).toBe('{"count":42,"user":{"name":"Ada"}}');
    // Ensure JSON.stringify did NOT write a `toJSON` property onto `user`!
    expect(user()).toEqual({ name: 'Ada' });
  });

  it('notifies truncated index lenses on arr.length(n) and auto-vivified .length lenses on box.list[i](v)', () => {
    const arr = state([10, 20, 30]);
    const second = arr[1];
    const third = arr[2];
    const seenSecond: Array<number | undefined> = [];
    const seenThird: Array<number | undefined> = [];

    effect(() => {
      seenSecond.push(second());
    });
    effect(() => {
      seenThird.push(third());
    });

    expect([seenSecond, seenThird]).toEqual([[20], [30]]);

    arr.length(1);
    expect(arr()).toEqual([10]);
    expect(seenSecond).toEqual([20, undefined]);
    expect(seenThird).toEqual([30, undefined]);

    // Auto-vivifying an undefined array property via index write must notify pre-subscribed `.length` lens
    const box = state<{ list?: number[] }>({});
    const lenLens = (box as any).list.length;
    const lenObserved: Array<number | undefined> = [];
    effect(() => {
      lenObserved.push(lenLens());
    });
    expect(lenObserved).toEqual([undefined]);

    (box as any).list[2](99);
    expect(box.list?.()).toHaveLength(3);
    expect(box.list?.[2]()).toBe(99);
    expect(lenObserved).toEqual([undefined, 3]);
  });

  it('preserves own toJSON / Symbol.toPrimitive methods, re-entrant updaters, patch() edge cases, and sparse array fill', () => {
    const rich = state({
      value: 7,
      toJSON() {
        return { serialized: this.value };
      },
      [Symbol.toPrimitive](hint: string) {
        return hint === 'string' ? `rich:${this.value}` : this.value * 10;
      },
    });

    expect(JSON.stringify({ rich })).toBe('{"rich":{"serialized":7}}');
    expect(typeof rich().toJSON).toBe('function');
    expect(`${rich as any}`).toBe('rich:7');
    expect(Number(rich)).toBe(70);
    expect(typeof rich()[Symbol.toPrimitive]).toBe('function');

    // Re-entrant sibling write inside functional updater must not be clobbered by stale root snapshot
    const pair = state({ a: 1, b: 1 });
    pair.a((prev) => {
      pair.b(20);
      return prev + 1;
    });
    expect(pair()).toEqual({ a: 2, b: 20 });

    patch(pair, (prev) => {
      pair.b(99);
      return { a: prev.a + 10 };
    });
    expect(pair()).toEqual({ a: 12, b: 99 });

    // patch() rejects arrays and detects newly added `{ key: undefined }` properties
    const nums = state([1, 2, 3]);
    expect(() => patch(nums as any, { 0: 99 })).toThrow(TypeError);

    const dict = state<Record<string, number | undefined>>({});
    let hasOptionalKey = false;
    effect(() => {
      hasOptionalKey = 'optionalKey' in dict;
    });
    expect(hasOptionalKey).toBe(false);
    patch(dict, { optionalKey: undefined });
    expect(hasOptionalKey).toBe(true);
    expect('optionalKey' in dict()).toBe(true);

    // Sparse array holes filled with `undefined` must not be treated as identical to empty holes
    const sparse = state(new Array<number | undefined>(3));
    let sparseRuns = 0;
    effect(() => {
      sparseRuns++;
      sparse();
    });
    expect(sparseRuns).toBe(1);
    expect(0 in sparse()).toBe(false);

    sparse.fill(undefined);
    expect(sparseRuns).toBe(2);
    expect(0 in sparse()).toBe(true);

    // Non-function own `toJSON` data property must serialize without mutating state
    const plainWithToJsonData = state({ toJSON: 'literal-value', count: 3 });
    expect(JSON.stringify(plainWithToJsonData)).toBe('{"toJSON":"literal-value","count":3}');
    expect(JSON.stringify({ s: plainWithToJsonData })).toBe('{"s":{"toJSON":"literal-value","count":3}}');
    expect(plainWithToJsonData().toJSON).toBe('literal-value');

    // patch() rejects non-plain object deltas (e.g. Date, Map) at runtime
    expect(() => patch(pair, new Date() as any)).toThrow(TypeError);
    expect(() => patch(pair, new Map() as any)).toThrow(TypeError);
  });

  it('prevents __proto__ prototype hijacking, avoids Promise assimilation on State<Promise>, tracks Object.hasOwn, and honors custom equals', async () => {
    // P0-1: Dynamic `__proto__` lens write & JSON.parse patch must NEVER hijack [[Prototype]] or brick State
    const dict = state<Record<string, any>>({});
    dict['__proto__']({ admin: true });
    expect(Object.getPrototypeOf(dict())).toBe(Object.prototype);
    expect(Object.prototype.hasOwnProperty.call(dict(), '__proto__')).toBe(true);
    expect((dict() as any).admin).toBeUndefined();
    expect(({} as any).admin).toBeUndefined();

    // Subsequent child lenses remain healthy writable State functions
    dict.alice({ admin: false });
    expect(dict.alice()).toEqual({ admin: false });
    delete (dict as any)['__proto__'];
    expect(Object.prototype.hasOwnProperty.call(dict(), '__proto__')).toBe(false);

    const jsonTarget = state<Record<string, any>>({ normal: 1 });
    patch(jsonTarget, JSON.parse('{"__proto__":{"polluted":true},"normal":2}'));
    expect(Object.getPrototypeOf(jsonTarget())).toBe(Object.prototype);
    expect(({} as any).polluted).toBeUndefined();
    patch(jsonTarget, { normal: 3 });
    expect(jsonTarget().normal).toBe(3);

    // P1-3: Returning State<Promise<T>> or ReadonlyState<Promise<T>> from an async function must NOT unwrap the signal
    const asyncStateFactory = async () => state(Promise.resolve('inner-state'));
    const asyncComputedFactory = async () => computed(() => Promise.resolve('inner-computed'));
    const stateRes = await asyncStateFactory();
    const compRes = await asyncComputedFactory();
    expect(typeof stateRes).toBe('function');
    expect(await stateRes()).toBe('inner-state');
    expect(typeof compRes).toBe('function');
    expect(await compRes()).toBe('inner-computed');

    // P1-4: `Object.hasOwn` / `hasOwnProperty` (which hit `getOwnPropertyDescriptor`) track reactively
    const profile = state<{ name: string; bio?: string }>({ name: 'Ada', bio: 'Math' });
    const hasBioHistory: boolean[] = [];
    const stopHasOwn = effect(() => {
      hasBioHistory.push(Object.prototype.hasOwnProperty.call(profile, 'bio'));
    });
    expect(hasBioHistory).toEqual([true]);
    delete (profile as any).bio;
    expect(hasBioHistory).toEqual([true, false]);
    patch(profile, { bio: 'Computing' });
    expect(hasBioHistory).toEqual([true, false, true]);
    stopHasOwn();

    // P2-1: `{ equals: false }` and custom `equals` consistency + OrdinaryToPrimitive `valueOf` order
    const pulseObj = state({ a: 1 }, { equals: false });
    let pulseObjRuns = 0;
    const stopPulseObj = subscribe(pulseObj, () => {
      pulseObjRuns++;
    });
    patch(pulseObj, { a: 1 });
    expect(pulseObjRuns).toBe(1);
    stopPulseObj();

    const pulseArr = state([1, 2], { equals: false });
    let pulseArrRuns = 0;
    const stopPulseArr = subscribe(pulseArr, () => {
      pulseArrRuns++;
    });
    pulseArr.sort((x, y) => x - y);
    expect(pulseArrRuns).toBe(1);
    stopPulseArr();

    const entity = state({ id: 1, meta: 0 }, { equals: (prev, next) => prev.id === next.id });
    let rootEntityNotifications = 0;
    let metaNotifications = 0;
    const stopRootEntity = subscribe(entity, () => {
      rootEntityNotifications++;
    });
    const stopMeta = subscribe(entity.meta, () => {
      metaNotifications++;
    });
    entity.meta(1);
    expect(metaNotifications).toBe(1);
    expect(rootEntityNotifications).toBe(0);
    entity.id(2);
    expect(rootEntityNotifications).toBe(1);
    stopRootEntity();
    stopMeta();

    const numericBox = state({ valueOf: () => 10 });
    expect((numericBox as any) + 5).toBe(15);
  });
});
