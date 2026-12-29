import { describe, expect, it } from 'vitest';
import {
  computed,
  isComputed,
  patch,
  raw,
  state,
  type Raw,
  type ReadonlyState,
  type State,
  type WritableComputed,
} from '../src';
import { defineStore, type ExtractSetupStateValue } from '../src/store';

describe('type system guarantees', () => {
  it('keeps lens access on nullable objects, readonly arrays, opaque built-ins, and any', () => {
    const n = state<{ x: number } | null>({ x: 1 });
    const xVal: number | undefined = n.x();
    expect(xVal).toBe(1);
    n(null);
    const xAfterNull: number | undefined = n.x();
    expect(xAfterNull).toBeUndefined();

    const ro = state<readonly number[]>([10, 20]);
    expect(ro[0]()).toBe(10);
    expect(ro.length()).toBe(2);

    const d = state(new Date(1000));
    expect(d().getTime()).toBe(1000);

    const a = state<any>(1);
    a(5);
    expect(a()).toBe(5);
  });

  it('supports function-containing unions, nullable opaque objects, tuples, readonly array methods, and WritableComputed', () => {
    // Function-containing union SetterArg<(() => string) | null>
    const fnOrNull = state<(() => string) | null>(null);
    fnOrNull(() => () => 'hello');
    expect(fnOrNull()?.()).toBe('hello');
    fnOrNull((prev) => (prev ? null : () => 'fallback'));
    expect(fnOrNull()).toBeNull();

    // Nullable opaque objects must NOT distribute into broken object child lenses
    const maybeDate: State<Date | null> = state<Date | null>(new Date(2000));
    expect(maybeDate()?.getTime()).toBe(2000);
    maybeDate(null);
    expect(maybeDate()).toBeNull();

    const maybeBytes: State<Uint8Array | null> = state<Uint8Array | null>(new Uint8Array([1, 2, 3]));
    expect(maybeBytes()?.byteLength).toBe(3);

    // Tuple positional lens types
    const tuple = state<[string, number]>(['ok', 200]);
    const labelLens: State<string> = tuple[0];
    const codeLens: State<number> = tuple[1];
    expect(labelLens()).toBe('ok');
    expect(codeLens()).toBe(200);
    codeLens(201);
    expect(tuple()).toEqual(['ok', 201]);

    // Typed readonly array methods directly on State<T[]> and ReadonlyState<T[]>
    const nums = state([1, 2, 3, 4]);
    const evens: number[] = nums.filter((v) => v % 2 === 0);
    const doubled: string[] = nums.map((v) => `#${v * 2}`);
    expect(evens).toEqual([2, 4]);
    expect(doubled).toEqual(['#2', '#4', '#6', '#8']);
    expect(nums.includes(3)).toBe(true);

    const roNums = computed(() => nums());
    expect(roNums.slice(1, 3)).toEqual([2, 3]);

    // WritableComputed<T> allows top-level write, while child lenses are ReadonlyState
    const backing = state({ count: 10 });
    const wc: WritableComputed<{ count: number }> = computed({
      get: () => backing(),
      set: (next) => backing(next),
    });
    const childLens: ReadonlyState<number> = wc.count;
    expect(childLens()).toBe(10);
    wc({ count: 25 });
    expect(childLens()).toBe(25);

    // @ts-expect-error WritableComputed child lenses are readonly at runtime and compile time
    const _illegalWrite = () => wc.count(99);
    expect(() => _illegalWrite()).toThrow(TypeError);

    // Nullable arrays propagate `| undefined` to `.length` and reject direct array method calls on nullable containers
    const nullableList = state<number[] | null>([10, 20]);
    const lenBeforeNull: number | undefined = nullableList.length();
    expect(lenBeforeNull).toBe(2);
    nullableList(null);
    const lenAfterNull: number | undefined = nullableList.length();
    expect(lenAfterNull).toBeUndefined();

    const roNullableList = computed<number[] | null>(() => nullableList());
    const roLen: number | undefined = roNullableList.length();
    expect(roLen).toBeUndefined();

    // Optional tuple elements strip `?` from the lens property while preserving `| undefined` on the value
    const optTuple = state<[string, number?]>(['only-first']);
    const secondElemLens: State<number | undefined> = optTuple[1];
    expect(secondElemLens()).toBeUndefined();
    secondElemLens(42);
    expect(optTuple()).toEqual(['only-first', 42]);

    // `raw()` brands custom class instances as `Raw<T>` so deep child lenses & `patch()` are rejected at compile time
    class CustomService {
      value = 7;
      greet() {
        return `v:${this.value}`;
      }
    }
    const rawSvc: Raw<CustomService> = raw(new CustomService());
    const asPlainSvc: CustomService = rawSvc;
    expect(asPlainSvc.greet()).toBe('v:7');
    const svcState = state(rawSvc);
    expect(svcState().greet()).toBe('v:7');

    const compileTimeRejections = () => {
      // @ts-expect-error Cannot call `.push()` directly on nullable `State<number[] | null>`
      nullableList.push(1);
      // @ts-expect-error Cannot call `.slice()` directly on nullable `ReadonlyState<number[] | null>`
      roNullableList.slice(0);
      // @ts-expect-error `raw()` class instance does not expose deep `State` property lenses
      svcState.value(99);
      // @ts-expect-error `patch()` rejects array states at compile time
      patch(nums, { 0: 99 });
      // @ts-expect-error `patch()` rejects `raw()` opaque states at compile time
      patch(svcState, { value: 10 });
    };
    void compileTimeRejections;

    // P1-8 & P2-1: `isComputed` preserves `WritableComputed<T>` (not `never`), `flat`/`flatMap` are typed, and `ExtractSetupStateValue<any>` is `never`
    if (isComputed(wc)) {
      const stillWritable: WritableComputed<{ count: number }> = wc;
      expect(stillWritable().count).toBe(25);
    }

    const nestedMatrix = state([[1, 2], [3]]);
    const flattened: number[] = nestedMatrix.flat();
    const flatMapped: number[] = nestedMatrix.flatMap((row) => row.map((n) => n * 10));
    expect(flattened).toEqual([1, 2, 3]);
    expect(flatMapped).toEqual([10, 20, 30]);

    const anyExtractedIsNever: [ExtractSetupStateValue<any>] extends [never] ? true : never = true;
    void anyExtractedIsNever;
    const setupWithAnyHelper = defineStore('any-helper-store', () => {
      const count = state(1);
      const untypedHelper: any = 'not-a-state';
      return { count, untypedHelper };
    });
    const snapOnlyCount: { count: number } = setupWithAnyHelper();
    expect(snapOnlyCount).toEqual({ count: 1 });
  });
});
