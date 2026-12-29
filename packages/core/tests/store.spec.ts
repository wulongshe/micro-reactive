import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { computed, effect, isComputed, isState, patch, peek, state, subscribe } from '../src';
import { defineStore } from '../src/store';

type ListNode = { id: number; pid: number; value: number };
type TreeNode = { value: number; children?: TreeNode[] };

function transform(list: ListNode[], pid = 0): TreeNode[] | undefined {
  const ret = list.filter((item) => pid === item.pid);
  if (ret.length === 0) return undefined;
  return ret.map(({ id, value }) => {
    const node = { value } as TreeNode;
    node.children = transform(list, id);
    return node;
  });
}

describe('defineStore (micro-reactive/store)', () => {
  it('supports options store with destructuring, `name` state key, and $reset()', () => {
    const store = defineStore({
      id: 'user',
      state: () => ({
        name: 'Alice',
        count: 1,
      }),
      getters: {
        double() {
          return this.count() * 2;
        },
        message() {
          return `${this.name()}: double is ${this.double()}`;
        },
      },
      actions: {
        increase(step = 1) {
          this.count((c) => c + step);
        },
      },
    });

    const { name, count, double, message, increase } = store;

    expect(store.$id).toBe('user');
    expect(store()).toEqual({ name: 'Alice', count: 1 });
    expect(name()).toBe('Alice');
    expect(count()).toBe(1);

    count(2);
    expect(double()).toBe(4);

    name('Bob');
    increase(3);
    expect(message()).toBe('Bob: double is 10');

    store.$reset();
    expect(store()).toEqual({ name: 'Alice', count: 1 });
    expect(message()).toBe('Alice: double is 2');
  });

  it('supports setup store and deep computed lens access on arrays/trees', async () => {
    const store = defineStore((ctx) => ({
      id: 'tree',
      state: () => ({
        count: 1,
        list: [
          { id: 1, pid: 0, value: 1 },
          { id: 2, pid: 1, value: 2 },
          { id: 3, pid: 1, value: 3 },
        ] as ListNode[],
      }),
      getters: {
        tree: () => transform(ctx.list()),
      },
      actions: {
        async add(node: ListNode) {
          ctx.list.push(node);
        },
      },
    }));

    expect(store.tree()).toEqual([
      {
        value: 1,
        children: [{ value: 2 }, { value: 3 }],
      },
    ]);

    await store.add({ id: 4, pid: 2, value: 4 });
    store.list.push({ id: 5, pid: 3, value: 5 });

    expect(store.tree()).toEqual([
      {
        value: 1,
        children: [
          { value: 2, children: [{ value: 4 }] },
          { value: 3, children: [{ value: 5 }] },
        ],
      },
    ]);
    expect((store.tree as any)[0].value()).toBe(1);
  });

  it('supports deep literal $reset(), $patch(), $subscribe(), and CJS singleton sharing', () => {
    const store = defineStore({
      id: 'settings',
      // Object literal state (not a factory) must still deep-clone on init & $reset()
      state: {
        theme: 'light',
        nested: { fontSize: 14 },
      },
      getters: {
        summary() {
          return `${this.theme()}-${this.nested.fontSize()}`;
        },
      },
    });

    const snapshots: Array<{ theme: string; nested: { fontSize: number } }> = [];
    const unsub = store.$subscribe((snap) => {
      snapshots.push(snap);
    });

    expect('summary' in store).toBe(true);
    expect('theme' in store).toBe(true);

    store.nested.fontSize(18);
    store.$patch({ theme: 'dark' });
    expect(store.summary()).toBe('dark-18');
    expect(snapshots).toHaveLength(2);

    store.$reset();
    expect(store()).toEqual({ theme: 'light', nested: { fontSize: 14 } });
    expect(store.summary()).toBe('light-14');
    expect(snapshots).toHaveLength(3);

    unsub();
    store.$patch({ theme: 'sepia' });
    expect(snapshots).toHaveLength(3);

    // Verify CommonJS dist/index.cjs and dist/store.cjs share the exact same reactive graph singleton
    const cjsCorePath = resolve(__dirname, '../dist/index.cjs');
    const cjsStorePath = resolve(__dirname, '../dist/store.cjs');
    if (existsSync(cjsCorePath) && existsSync(cjsStorePath)) {
      const req = createRequire(import.meta.url);
      const cjsCore = req(cjsCorePath);
      const cjsStoreMod = req(cjsStorePath);
      const cjsInstance = cjsStoreMod.defineStore({
        id: 'cjs-check',
        state: () => ({ count: 10 }),
      });

      expect(cjsCore.isState(cjsInstance.count)).toBe(true);
      const seen: number[] = [];
      const stop = cjsCore.effect(() => {
        seen.push(cjsInstance.count());
      });
      cjsInstance.count(25);
      stop();
      expect(seen).toEqual([10, 25]);
    }
  });

  it('batches multi-state store actions, rejects duplicate/reserved keys, and unifies mixed ESM + CJS in Node', () => {
    const store = defineStore({
      id: 'batched',
      state: () => ({ a: 1, b: 2 }),
      actions: {
        setBoth(nextA: number, nextB: number) {
          this.a(nextA);
          this.b(nextB);
        },
      },
    });

    const observed: Array<[number, number]> = [];
    effect(() => {
      observed.push([store.a(), store.b()]);
    });
    expect(observed).toEqual([[1, 2]]);

    store.setBoth(10, 20);
    expect(observed).toEqual([
      [1, 2],
      [10, 20],
    ]);

    // Reject duplicate keys across state/getters/actions and reserved $ keys
    expect(() =>
      defineStore({
        id: 'dup1',
        state: () => ({ count: 1 }),
        getters: { count: () => 2 },
      }),
    ).toThrow(/Duplicate or reserved/);

    expect(() =>
      defineStore({
        id: 'dup2',
        state: () => ({ $id: 'bad' } as any),
      }),
    ).toThrow(/reserved key/);

    // Verify Vue 3 packaging strategy: pure ESM for bundlers + unified CJS runtime in Node mixed ESM/CJS
    const esmStorePath = resolve(__dirname, '../dist/store.js');
    const nodeEsmEntry = resolve(__dirname, '../dist/index.node.mjs');
    if (existsSync(esmStorePath) && existsSync(nodeEsmEntry)) {
      const esmContent = readFileSync(esmStorePath, 'utf-8');
      expect(esmContent).toContain('./index.js');

      const pkgRoot = resolve(__dirname, '..');
      const script = `
        import { createRequire } from 'node:module';
        import * as esmCore from 'micro-reactive';
        import * as esmStore from 'micro-reactive/store';
        const req = createRequire(import.meta.url);
        const cjsCore = req('micro-reactive');
        const cjsStore = req('micro-reactive/store');

        const s1 = cjsStore.defineStore({ id: 'mixed-1', state: () => ({ n: 1 }) });
        if (!esmCore.isState(s1.n)) throw new Error('ESM isState failed on CJS store');
        const log1 = [];
        esmCore.effect(() => log1.push(s1.n()));
        s1.n(7);
        if (log1.join(',') !== '1,7') throw new Error('ESM effect failed on CJS store: ' + log1.join(','));

        const s2 = esmStore.defineStore({ id: 'mixed-2', state: () => ({ n: 10 }) });
        if (!cjsCore.isState(s2.n)) throw new Error('CJS isState failed on ESM store');
        const log2 = [];
        cjsCore.effect(() => log2.push(s2.n()));
        s2.n(20);
        if (log2.join(',') !== '10,20') throw new Error('CJS effect failed on ESM store: ' + log2.join(','));
      `;
      execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: pkgRoot, stdio: 'pipe' });
    }
  });

  it('supports Pinia-style composition setup stores defineStore(id, () => ({ ... })) with full TS inference', () => {
    const store = defineStore('composition-counter', () => {
      const count = state(1);
      const profile = state({ name: 'Alice' });
      const double = computed(() => count() * 2);
      const message = computed(() => `${profile.name()}: ${double()}`);

      function incrementBoth(step = 1, nextName = 'Bob') {
        count((c) => c + step);
        profile.name(nextName);
      }

      return {
        count,
        profile,
        double,
        message,
        incrementBoth,
      };
    });

    expect(store.$id).toBe('composition-counter');
    expect(isState(store.count)).toBe(true);
    expect(isComputed(store.count)).toBe(false);
    expect(isState(store.double)).toBe(true);
    expect(isComputed(store.double)).toBe(true);

    const { count, profile, double, message, incrementBoth } = store;
    expect(store()).toEqual({ count: 1, profile: { name: 'Alice' } });
    expect(double()).toBe(2);
    expect(message()).toBe('Alice: 2');

    const snapshots: Array<{ count: number; profile: { name: string } }> = [];
    const unsub = store.$subscribe((snap) => {
      snapshots.push(snap);
    });

    // Action automatically batches multiple signal writes into a single $subscribe notification
    incrementBoth(4, 'Carol');
    expect(count()).toBe(5);
    expect(profile.name()).toBe('Carol');
    expect(message()).toBe('Carol: 10');
    expect(snapshots).toEqual([{ count: 5, profile: { name: 'Carol' } }]);

    store.$patch({ count: 9 });
    expect(snapshots).toHaveLength(2);
    expect(store().count).toBe(9);

    store.$reset();
    expect(store()).toEqual({ count: 1, profile: { name: 'Alice' } });
    expect(message()).toBe('Alice: 2');
    expect(snapshots).toHaveLength(3);

    unsub();
    count(100);
    expect(snapshots).toHaveLength(3);
  });

  it('supports isState/peek/patch/subscribe on SetupStore, circular $reset(), function state values, and id validation', () => {
    const setupStore = defineStore('interop-store', () => {
      const count = state(1);
      const handler = state<() => string>(() => 'initial');
      const double = computed(() => count() * 2);
      return { count, handler, double };
    });

    expect(isState(setupStore)).toBe(true);
    expect(isComputed(setupStore)).toBe(false);
    expect(peek(setupStore).count).toBe(1);
    expect(peek(setupStore).handler()).toBe('initial');

    let subCount = 0;
    const stopSub = subscribe(setupStore, () => {
      subCount++;
    });

    patch(setupStore, { count: 10 });
    expect(setupStore.count()).toBe(10);
    expect(setupStore.double()).toBe(20);
    expect(subCount).toBe(1);

    // Function value in $patch and $reset must NOT be invoked as a functional updater
    setupStore.$patch({ handler: () => 'patched' });
    expect(setupStore.handler()()).toBe('patched');
    expect(subCount).toBe(2);

    setupStore.$reset();
    expect(setupStore.count()).toBe(1);
    expect(setupStore.handler()()).toBe('initial');
    expect(subCount).toBe(3);
    stopSub();

    // Circular plain object in Options Store literal state must not stack-overflow on init or $reset()
    const circularInit: any = { count: 1 };
    circularInit.self = circularInit;
    const circStore = defineStore({
      id: 'circular-store',
      state: circularInit,
    });
    expect(circStore().count).toBe(1);
    expect(circStore().self).toBe(circStore());
    circStore.count(42);
    circStore.$reset();
    expect(circStore().count).toBe(1);
    expect(circStore().self).toBe(circStore());

    // Invalid store id and non-object root replacement throw TypeError
    expect(() => defineStore({ id: '', state: () => ({ a: 1 }) })).toThrow(TypeError);
    expect(() => (circStore as any)(null)).toThrow(TypeError);
    expect(() => patch(setupStore, new Date() as any)).toThrow(TypeError);

    // patch(setupStore, ...) delegates through store signals and honors per-signal custom `equals: false`
    const pulseStore = defineStore('pulse-store', () => {
      const pulse = state(0, { equals: false });
      return { pulse };
    });
    let pulseNotifications = 0;
    const stopPulse = subscribe(pulseStore.pulse, () => {
      pulseNotifications++;
    });
    patch(pulseStore, { pulse: 0 });
    expect(pulseNotifications).toBe(1);
    stopPulse();

    // P1-6 & P2-1: SetupStore 0-arg read returns memoized snapshot reference and supports String(setupStore)
    expect(setupStore()).toBe(setupStore());
    expect(setupStore()).toBe(peek(setupStore));
    expect(String(setupStore)).toBe('[object Object]');

    // P0-1 & P1-7: OptionsStore survives JSON.parse `__proto__` state and blocks `$id` / getter / action injection
    const jsonStore = defineStore({
      id: 'json-proto-store',
      state: () => JSON.parse('{"__proto__":{"polluted":1},"count":5}'),
      getters: {
        double() {
          return this.count() * 2;
        },
      },
      actions: {
        inc() {
          this.count((c: number) => c + 1);
        },
      },
    });
    expect(jsonStore.count()).toBe(5);
    expect(jsonStore.double()).toBe(10);
    expect(({} as any).polluted).toBeUndefined();

    expect(() => jsonStore.$patch({ $id: 'hacked' } as any)).toThrow(/reserved, getter, or action key/);
    expect(() => patch(jsonStore, { double: 999 } as any)).toThrow(/reserved, getter, or action key/);
    expect(() => jsonStore.$patch({ inc: 'bad' } as any)).toThrow(/reserved, getter, or action key/);
    expect(() => (jsonStore as any)({ count: 1, $id: 'hacked' })).toThrow(/reserved, getter, or action key/);
    expect(jsonStore.$id).toBe('json-proto-store');
    expect(jsonStore.double()).toBe(10);
  });

  it('infers SetupStoreState accurately across built dist/index.d.ts and dist/store.d.ts for external TS consumers', () => {
    const coreDts = resolve(__dirname, '../dist/index.d.ts');
    const storeDts = resolve(__dirname, '../dist/store.d.ts');
    if (!existsSync(coreDts) || !existsSync(storeDts)) return;

    const pkgRoot = resolve(__dirname, '..');
    const tmpConsumerDir = mkdtempSync(join(tmpdir(), 'micro-dts-consumer-'));
    try {
      const entryFile = join(tmpConsumerDir, 'consumer.ts');
      writeFileSync(
        entryFile,
        `
        import { computed, state } from 'micro-reactive';
        import { defineStore } from 'micro-reactive/store';

        const counter = defineStore('external-counter', () => {
          const count = state(0);
          const title = state('demo');
          const double = computed(() => count() * 2);
          const writableDerived = computed({
            get: () => count(),
            set: (v: number) => count(v),
          });
          const increment = (step = 1) => count((c) => c + step);
          return { count, title, double, writableDerived, increment };
        });

        const snap: { count: number; title: string } = counter();
        const exactCheck: keyof typeof snap extends 'count' | 'title'
          ? ('count' | 'title' extends keyof typeof snap ? true : never)
          : never = true;
        void exactCheck;

        counter.$patch({ count: 2 });
        counter.$subscribe((s) => {
          const n: number = s.count;
          const t: string = s.title;
          // @ts-expect-error computed getter must not be part of SetupStoreState snapshot
          void s.double;
          // @ts-expect-error WritableComputed must not be part of SetupStoreState snapshot
          void s.writableDerived;
          void n;
          void t;
        });
        `,
      );

      for (const moduleResolution of [ts.ModuleResolutionKind.Bundler, ts.ModuleResolutionKind.Node10]) {
        const compilerOptions: ts.CompilerOptions = {
          target: ts.ScriptTarget.ES2021,
          module: moduleResolution === ts.ModuleResolutionKind.Bundler ? ts.ModuleKind.ESNext : ts.ModuleKind.CommonJS,
          moduleResolution,
          strict: true,
          noEmit: true,
          skipLibCheck: true,
          baseUrl: tmpConsumerDir,
          paths:
            moduleResolution === ts.ModuleResolutionKind.Node10
              ? {
                  'micro-reactive': [join(pkgRoot, 'dist/index.d.ts')],
                  'micro-reactive/store': [join(pkgRoot, 'dist/store.d.ts')],
                }
              : {
                  'micro-reactive': [join(pkgRoot, 'dist/index.d.ts')],
                  'micro-reactive/store': [join(pkgRoot, 'dist/store.d.ts')],
                },
        };

        const program = ts.createProgram([entryFile], compilerOptions);
        const diagnostics = ts.getPreEmitDiagnostics(program);
        const formatted = diagnostics
          .map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'))
          .join('\n');
        expect(formatted).toBe('');
      }
    } finally {
      rmSync(tmpConsumerDir, { recursive: true, force: true });
    }
  });
});
