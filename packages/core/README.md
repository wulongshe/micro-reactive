# micro-reactive

[![npm version](https://img.shields.io/npm/v/micro-reactive.svg)](https://www.npmjs.com/package/micro-reactive)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](https://github.com/wulongshe/micro-reactive/blob/master/LICENSE.md)

> Zero-dependency fine-grained reactive core (V3) built on **Callable Path-Lens `Proxy`**, **Spine Copy-on-Write** immutable snapshots, and an **O(1) Push-Pull Signal Graph**, with official React 18/19, Vue 3, and SolidJS adapters.

## Install

```bash
pnpm add micro-reactive

# Optional official framework bindings
pnpm add @micro-reactive/react
pnpm add @micro-reactive/vue
pnpm add @micro-reactive/solid
```

## Quick Usage

```ts
import { state, computed, effect, watch, batch, patch, peek, raw } from 'micro-reactive';
import { defineStore } from 'micro-reactive/store';

const data = state({
  id: 1,
  profile: { name: 'Alice', count: 0 },
  tags: ['v3'],
});

// 1. Destructure at any depth — child lenses stay live & two-way reactive
const { name, count } = data.profile;

// 2. Read with 0 args `s()`, write with 1 arg `s(next)` or `s(prev => next)`
count((n) => n + 1);
patch(data.profile, { name: 'Ada' });
data.tags.push('signals'); // Array mutators perform Spine Copy-on-Write automatically

// 3. Memoized derived state (also supports child lens destructuring)
const summary = computed(() => ({
  label: `${name()}: ${count()}`,
  tagCount: data.tags.length(),
}));
const { label } = summary;

// 4. Glitch-free side effects & explicit watchers
const stop = effect(() => {
  console.log(label(), peek(data.id));
});

// 5. Structured singleton store (`micro-reactive/store`)
export const counterStore = defineStore('counter', () => {
  const value = state(0);
  const double = computed(() => value() * 2);
  const increment = (step = 1) => value((v) => v + step);
  return { value, double, increment };
});

stop();
```

## Important Rules (For Developers & AI Agents)

- **Always call lenses with `()` to read**: Write `user.name()`, **never** `user.name` (`user.name` is a callable `Function` proxy whose `Function.name` property is typed `string` in TypeScript).
- **Never assign properties or `.value` on core lenses**: Write `user.name('Bob')` or `patch(user, { name: 'Bob' })`, never `user.name = 'Bob'`.
- **Storing functions as values**: Wrap function values in a thunk `fnState(() => myCallback)` so single-arg calls are not treated as `updater(prev)`.
- **Singleton Store**: `defineStore(...)` returns the live `Store` proxy directly; calling `store()` with 0 arguments reads its plain state snapshot.

## Documentation & AI Reference Files (Included in Package)

- Full API Reference (Chinese/TypeScript): [`./API.md`](./API.md)
- LLM Concise Index: [`./llms.txt`](./llms.txt)
- LLM Complete SDK + React/Vue/Solid Reference: [`./llms-full.txt`](./llms-full.txt)
- Repository & Agent Skill (`npx skills add wulongshe/micro-reactive`): <https://github.com/wulongshe/micro-reactive>
