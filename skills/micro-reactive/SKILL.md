---
name: micro-reactive
description: Build and maintain fine-grained reactive state, computed derivations, effects, watchers, and cross-framework stores using micro-reactive V3 and its official @micro-reactive/react, @micro-reactive/vue, and @micro-reactive/solid adapters. Activate whenever a project imports micro-reactive, micro-reactive/store, or @micro-reactive/*.
---

# micro-reactive (V3) Skill Guide

Use this skill whenever writing, reviewing, refactoring, or debugging code that uses `micro-reactive`, `micro-reactive/store`, `@micro-reactive/react`, `@micro-reactive/vue`, or `@micro-reactive/solid`.

## 1. Non-Negotiable V3 Rules (Check Every Time)

1. **Always call lenses with `()` to read**:
   - Every `State<T>` and `ReadonlyState<T>` is a callable function proxy.
   - Correct: `user.name()`, `items.length()`, `summary.total()`.
   - Bug: `user.name` without `()` returns the child lens function (and TypeScript will NOT always flag `user.name === 'Alice'` because `Function.prototype.name` is also `string`!).
2. **Write by calling the lens — never assign properties or `.value`**:
   - Correct: `user.name('Bob')`, `count((prev) => prev + 1)`, `patch(user, { name: 'Bob' })`.
   - Bug: `user.name = 'Bob'` (throws `TypeError`) or `count.value = 1` (core lenses have no `.value`).
3. **Wrap function values in a thunk when writing**:
   - Single-argument functions passed to `s(fn)` are executed as `updater(prev)`.
   - To store a function inside `State<(...args: any[]) => any>`, write `fnState(() => nextCallback)`.
   - Same rule applies to `useMicroState(() => initialCallback)` in React.
4. **Never use removed V2 APIs**:
   - V2 `signal()`, `memo()`, Vue `v-micro` directive, and Solid `vite-plugin-track-effect` do not exist in V3.
   - Use `state()`, `computed()`, `effect()`, `watch()`, `effectScope()`, `defineStore()`, and `@micro-reactive/{react,vue,solid}`.
5. **`defineStore` returns a singleton store proxy, NOT a `useStore()` hook**:
   - Correct: `export const userStore = defineStore('user', () => ({ ... }));` then `userStore.login()` or `const { name } = userStore;`.
   - Bug: Calling `const store = userStore()` with 0 arguments reads the plain state snapshot `{ name: 'Alice' }`, not the store instance!

## 2. Core Patterns (`micro-reactive` & `micro-reactive/store`)

```ts
import { state, computed, effect, watch, batch, patch, peek, raw } from 'micro-reactive';
import { defineStore } from 'micro-reactive/store';

// 1. Deep reactive state with destructuring-safe child lenses
const app = state({
  user: { name: 'Alice', roles: ['editor'] },
  engine: raw(new ThirdPartyEngine()), // raw() skips deep proxying & CoW cloning
});

const { name, roles } = app.user;
roles.push('admin'); // Array mutators perform Spine Copy-on-Write automatically
patch(app.user, { name: 'Ada' }); // Shallow partial merge (no-op if unchanged)

// 2. Memoized derived state (also supports child lens destructuring)
const summary = computed(() => ({
  label: `${name()} (${roles.length()})`,
  isAdmin: roles().includes('admin'),
}));
const { isAdmin } = summary;

// 3. Auto-tracked side effect with cleanup
const stopEffect = effect((onCleanup) => {
  const timer = setInterval(() => console.log(peek(name), isAdmin()), 1000);
  onCleanup(() => clearInterval(timer));
});

// 4. Explicit watcher (lazy by default; supports immediate, flush: 'microtask', once)
const stopWatch = watch(
  [name, roles.length] as const,
  ([nextName, nextLen], [prevName, prevLen]) => {
    console.log(`${prevName}(${prevLen}) -> ${nextName}(${nextLen})`);
  },
  { flush: 'microtask' },
);

// 5. Structured singleton store
export const counterStore = defineStore('counter', () => {
  const count = state(0);
  const double = computed(() => count() * 2);
  const increment = (step = 1) => count((c) => c + step);
  return { count, double, increment };
});
```

## 3. Framework Adapter Patterns

### React 18 / 19 (`@micro-reactive/react`)

- **Always** read lenses during render via `useValue(lens)` (or `useValue(lens, selector, isEqual)`). Never call `lens()` bare inside a React component render body expecting re-renders.
- Pass a React `deps` array to `useMicroComputed(getter, deps)` and `useMicroEffect(fn, deps)` whenever the callback closes over React `props` or React `useState` values.

```tsx
import { useValue, useMicroState, useMicroComputed, useMicroEffect } from '@micro-reactive/react';

export function CounterView({ multiplier }: { multiplier: number }) {
  const count = useValue(counterStore.count);
  const local = useMicroState({ step: 1 });
  const step = useValue(local.step);
  const scaled = useMicroComputed(() => counterStore.count() * multiplier, [multiplier]);
  const scaledVal = useValue(scaled);

  useMicroEffect(() => {
    document.title = `Scaled: ${scaled()}`;
  }, [scaled]);

  return (
    <button onClick={() => counterStore.increment(step)}>
      {count} -> {scaledVal}
    </button>
  );
}
```

### Vue 3 (`@micro-reactive/vue`)

- Wrap lenses with `useMicroRef(lens)` so `<template>` auto-unwraps `.value` and `v-model` mutates the underlying `micro-reactive` state.
- When the target lens depends on Vue `props` or dynamic keys, pass a getter: `useMicroRef(() => users[props.id].name)`.
- In `async setup()`, call `useMicroRef` and `useMicroEffect` synchronously **before** the first `await`.

```vue
<script setup lang="ts">
import { useMicroRef, useMicroEffect } from '@micro-reactive/vue';

const props = defineProps<{ step: number }>();
const count = useMicroRef(counterStore.count);

useMicroEffect(() => {
  console.log('Current count:', counterStore.count());
});
</script>

<template>
  <button @click="count += props.step">{{ count }}</button>
</template>
```

### SolidJS (`@micro-reactive/solid`)

- Bridge lenses to Solid `Accessor<T>` with `fromMicro(lens)` or `[get, set]` tuple with `useMicroSignal(lens)`. No Vite compiler plugin is needed.

```tsx
import { fromMicro, useMicroSignal } from '@micro-reactive/solid';

export function SolidCounter() {
  const [count, setCount] = useMicroSignal(counterStore.count);
  const double = fromMicro(counterStore.double);
  return <button onClick={() => setCount((c) => c + 1)}>{count()} ({double()})</button>;
}
```
