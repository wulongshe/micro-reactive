# micro-reactive (V3)

[![npm version](https://img.shields.io/npm/v/micro-reactive.svg)](https://www.npmjs.com/package/micro-reactive)
[![CI](https://github.com/wulongshe/micro-reactive/actions/workflows/ci.yml/badge.svg)](https://github.com/wulongshe/micro-reactive/actions/workflows/ci.yml)
[![GitMCP](https://img.shields.io/badge/MCP-gitmcp.io-blue)](https://gitmcp.io/wulongshe/micro-reactive)
[![llms.txt](https://img.shields.io/badge/AI-llms.txt-6f42c1)](./llms-full.txt)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](./LICENSE.md)

**English** | [简体中文](./README.zh-CN.md)

> Zero-dependency fine-grained reactive state management built on **Callable Path-Lens `Proxy`**, **Spine Copy-on-Write** immutable snapshots, and an **O(1) Push-Pull Signal Graph** — with official first-party bindings for **React 18/19**, **Vue 3**, and **SolidJS**.

---

## ✨ Key Highlights

- **Unified Callable Lenses (`Function` + `Proxy`)**: Read with `s()`, write with `s(next)` or `s(prev => next)`. Uniform ergonomics across primitives, deeply nested objects, and arrays — no `.value` mental split.
- **Arbitrary Destructuring Without Losing Reactivity**: Freely destructure nested properties (`const { age } = user.profile`) or array elements (`const [first] = items`). Child lenses remain two-way reactive even when the root object `user(nextUser)` is replaced, firing **only** if that leaf value actually changed.
- **Spine Copy-on-Write (Immutable Snapshots Out of the Box)**: Deep mutations (`user.profile.age(20)` or `items.push(x)`) automatically shallow-clone ancestor spine containers while preserving `===` reference identity on untouched sibling subtrees — zero-boilerplate compatibility with React 18/19 Concurrent Mode (`useSyncExternalStore`).
- **Glitch-Free O(1) Push-Pull Signal Graph**: Three-state (`CLEAN` / `CHECK` / `DIRTY`) doubly-linked dependency graph eliminates diamond-dependency double evaluations and cleans up dead conditional branches automatically.
- **Zero Global State & Automatic Memory Reclamation**: Path Trie nodes pin strongly **only** while actively observed and release via `WeakRef` / `FinalizationRegistry`; unsubscribed `computed` nodes automatically detach upstream links to prevent SPA memory leaks.
- **Share One Store Across React, Vue 3 & SolidJS**: Write business state and `defineStore` logic once in pure TypeScript and consume it natively across micro-frontends or multi-framework monorepos.

---

## 📊 How `micro-reactive` Compares

| Capability | `micro-reactive` V3 | Zustand | Jotai | Valtio | Preact Signals | Pinia |
| --- | :---: | :---: | :---: | :---: | :---: | :---: |
| **Zero runtime dependencies** | ✅ | ✅ | ✅ | ❌ (`proxy-compare`) | ✅ | ❌ (`vue`) |
| **Fine-grained O(1) signal graph** | ✅ | ❌ (selector scan) | ✅ (atoms) | ❌ (render tracking) | ✅ | ✅ (Vue reactivity) |
| **Deep nested destructuring stays reactive** | ✅ (`const { a } = s.b`) | ❌ | ❌ | ❌ (loses proxy on primitive) | ❌ (`.value` primitive) | ❌ (requires `storeToRefs`) |
| **Auto immutable snapshots (React Concurrent safe)** | ✅ (Spine CoW) | Manual `...spread` | Per-atom | Snapshot proxy | ❌ (mutable `.value`) | N/A |
| **First-party React + Vue 3 + SolidJS bindings** | ✅ All 3 | React / Vanilla | React | React / Vanilla | React / Preact | Vue only |
| **Structured Store (`$reset`, `$patch`, `$subscribe`)** | ✅ (`micro-reactive/store`) | Middleware | Manual | Manual | ❌ | ✅ |

---

## 📦 Installation

```bash
pnpm add micro-reactive

# Official framework bindings (install as needed)
pnpm add @micro-reactive/react
pnpm add @micro-reactive/vue
pnpm add @micro-reactive/solid
```

Or scaffold a ready-to-run project (React / Vue 3 / SolidJS / Native TS / NPM Package) via CLI:

```bash
npx micro-reactive-cli create my-app
```

---

## 🦄 Quick Start

### 1. Core Reactive Primitives (`micro-reactive`)

```ts
import { state, computed, effect, batch, patch } from 'micro-reactive';

const user = state({
  name: 'Alice',
  profile: { count: 1, city: 'Hangzhou' },
  tags: ['core'],
});

// Destructure at any depth — child lenses stay live & two-way reactive!
const { count } = user.profile;
const double = computed(() => count() * 2);

const stop = effect(() => {
  console.log(`${user.name()} (${user.profile.city()}): double = ${double()}`);
});
// -> "Alice (Hangzhou): double = 2"

batch(() => {
  count((c) => c + 2);
  patch(user.profile, { city: 'Shanghai' });
  user.tags.push('v3'); // Array mutators perform Spine Copy-on-Write automatically
});
// -> "Alice (Shanghai): double = 6"

stop();
```

### 2. Structured Stores (`micro-reactive/store`)

Supports both Composition Setup Stores (`defineStore(id, setup)`) and Declarative Options Stores (`defineStore({ id, state, getters, actions })`):

```ts
import { state, computed } from 'micro-reactive';
import { defineStore } from 'micro-reactive/store';

export const counterStore = defineStore('counter', () => {
  const count = state(0);
  const double = computed(() => count() * 2);
  const increment = (step = 1) => count((c) => c + step);
  return { count, double, increment };
});

// `defineStore` returns a live singleton store proxy — destructure freely!
const { count, double, increment } = counterStore;
increment(2);
console.log(count(), double()); // 2, 4
counterStore.$reset();
```

---

## 🧩 Framework Integrations

### React 18 & 19 (`@micro-reactive/react`)

Built on `useSyncExternalStore` + Spine Copy-on-Write snapshots (Concurrent Mode & StrictMode tear-free):

```tsx
import { useValue, useMicroState, useMicroComputed } from '@micro-reactive/react';
import { counterStore } from './store';

export function Counter({ factor = 2 }: { factor?: number }) {
  const count = useValue(counterStore.count);
  const local = useMicroState({ step: 1 });
  const step = useValue(local.step);
  const scaled = useMicroComputed(() => counterStore.count() * factor, [factor]);
  const scaledVal = useValue(scaled);

  return (
    <button onClick={() => counterStore.increment(step)}>
      {count} (x{factor} = {scaledVal})
    </button>
  );
}
```

### Vue 3 (`@micro-reactive/vue`)

Built on `customRef` + `onScopeDispose` with automatic SSR passive mode (zero server subscription leaks):

```vue
<script setup lang="ts">
import { useMicroRef } from '@micro-reactive/vue';
import { counterStore } from './store';

const count = useMicroRef(counterStore.count);
const double = useMicroRef(counterStore.double);
</script>

<template>
  <button @click="count++">Count: {{ count }} (Double: {{ double }})</button>
</template>
```

### SolidJS (`@micro-reactive/solid`)

Zero compiler plugins required — bridges directly to Solid `Accessor<T>` with `solidBatch` flush coalescing:

```tsx
import { fromMicro, useMicroSignal } from '@micro-reactive/solid';
import { counterStore } from './store';

export function SolidCounter() {
  const [count, setCount] = useMicroSignal(counterStore.count);
  const double = fromMicro(counterStore.double);

  return (
    <button onClick={() => setCount((c) => c + 1)}>
      Count: {count()} (Double: {double()})
    </button>
  );
}
```

---

## 🤖 AI & Coding Agent Ready

`micro-reactive` ships first-class context artifacts so AI coding assistants (Claude Code, Cursor, GitHub Copilot, Windsurf, Antigravity, Codex) generate idiomatic V3 code with zero hallucinations:

- **Install Official Agent Skill**:
  ```bash
  npx skills add wulongshe/micro-reactive
  ```
  *(Source: [`skills/micro-reactive/SKILL.md`](./skills/micro-reactive/SKILL.md))*
- **LLM Documentation Standard**:
  - Concise index: [`llms.txt`](./llms.txt)
  - Full single-file SDK + adapter reference: [`llms-full.txt`](./llms-full.txt) (also bundled inside `node_modules/micro-reactive/llms-full.txt`)
- **Zero-Config Remote MCP Server (GitMCP)**:
  Add `https://gitmcp.io/wulongshe/micro-reactive` as a remote MCP server URL in Cursor, Claude Desktop, or Windsurf.
- **Scaffolded `AGENTS.md`**: Every project generated with `micro create` includes a framework-specific `AGENTS.md` rule file out of the box.

---

## 📚 Documentation & Packages

- [Complete Core & Store API Reference](./packages/core/API.md)
- [Full LLM Reference (`llms-full.txt`)](./llms-full.txt)
- [Changelog & V2 → V3 Migration Guide](./CHANGELOG.md)
- Monorepo Packages:
  - [`micro-reactive`](./packages/core) — Core reactive engine & `micro-reactive/store`
  - [`@micro-reactive/react`](./packages/react) — React 18/19 bindings
  - [`@micro-reactive/vue`](./packages/vue) — Vue 3 bindings
  - [`@micro-reactive/solid`](./packages/solid) — SolidJS bindings
  - [`micro-reactive-cli`](./packages/cli) — Project scaffolding CLI

## 📄 License

[MIT License](./LICENSE.md) © 2023-2026 [shewulong](https://github.com/wulongshe)
