# AGENTS.md — micro-reactive Monorepo & SDK Guide

This repository contains **micro-reactive V3**, a zero-dependency fine-grained reactive core built on Callable Path-Lens `Proxy`, Spine Copy-on-Write snapshots, and an O(1) Push-Pull Signal Graph, along with official React, Vue 3, SolidJS bindings and the `micro-reactive-cli` scaffolder.

- Full single-file SDK & adapter reference for LLMs: [`./llms-full.txt`](./llms-full.txt)
- Installable Agent Skill: [`./skills/micro-reactive/SKILL.md`](./skills/micro-reactive/SKILL.md)

---

## 1. Using `micro-reactive` V3 (Critical Rules for Code Generation)

1. **Always call lenses with `()` to read**:
   - Every `State<T>` and `ReadonlyState<T>` is a callable function proxy.
   - Read via `user.name()`, `items.length()`, `summary.total()`.
   - **Never** read `user.name` without `()` — in TypeScript, `Function.prototype.name` is typed `string`, so `user.name === 'Alice'` compiles without errors while reading the function's name property instead of state!
2. **Write via function call or `patch()` — never assign properties or `.value`**:
   - Write via `user.name('Bob')`, `count((c) => c + 1)`, or `patch(user, { name: 'Bob' })`.
   - Direct assignment (`user.name = 'Bob'`) throws `TypeError`. Core lenses have no `.value`.
3. **Wrap function values in a thunk**:
   - Single-argument functions passed to `s(fn)` run as `updater(prev)`. To store a function inside `State<(...args: any[]) => any>`, write `fnState(() => myFn)`.
4. **`defineStore` (`micro-reactive/store`) returns a live singleton store proxy**:
   - Access members or destructure directly: `const { count, increment } = counterStore;`.
   - Calling `counterStore()` with 0 arguments returns the plain state snapshot, NOT the store object.
5. **Framework adapter boundaries**:
   - **React (`@micro-reactive/react`)**: Always subscribe during render with `useValue(lens)` (never bare `lens()` in JSX). Pass `deps` to `useMicroComputed(fn, deps)` and `useMicroEffect(fn, deps)` whenever closing over React `props` or local `useState`.
   - **Vue 3 (`@micro-reactive/vue`)**: Bridge lenses with `useMicroRef(lens)` (or `useMicroRef(() => props.lens)`) for `<template>` auto-unwrapping and `v-model`. Call `useMicroRef` / `useMicroEffect` synchronously before the first `await` in `async setup()`.
   - **SolidJS (`@micro-reactive/solid`)**: Bridge lenses with `fromMicro(lens)` or `useMicroSignal(lens)`.
6. **Do not use removed V2 APIs**:
   - `signal()`, `memo()`, Vue `v-micro`, and Solid `vite-plugin-track-effect` no longer exist in V3.

---

## 2. Monorepo Structure & Engineering Commands

| Path | Package Name | Purpose |
| --- | --- | --- |
| `packages/core` | `micro-reactive` | Zero-dep reactive core (`.`) + structured store (`./store`) + VitePress docs |
| `packages/react` | `@micro-reactive/react` | React 18/19 bindings (`useSyncExternalStore`) |
| `packages/vue` | `@micro-reactive/vue` | Vue 3 bindings (`customRef` + `onScopeDispose`, SSR-safe) |
| `packages/solid` | `@micro-reactive/solid` | SolidJS bindings (`fromMicro`, `useMicroSignal`, `solidBatch`) |
| `packages/template` | `micro-reactive-template` | Bundled `.tgz` frame & store project templates + TarSlip-safe extractor |
| `packages/cli` | `micro-reactive-cli` | `micro create <app>` CLI scaffolder |

### Verification Commands (Run from Repository Root)

```bash
pnpm run lint        # ESLint across .js, .mjs, .ts, .tsx
pnpm run build       # Build core -> adapters (@micro-reactive/*) & template archives
pnpm run typecheck   # tsc --noEmit across core, react, vue, solid
pnpm run test        # Vitest suite across core (incl. 16x template matrix & SSR bundling) + adapters
pnpm run bench       # Throughput benchmarks (packages/core/benchmarks/bench.mjs)
pnpm --filter micro-reactive docs:build # Build VitePress documentation site
```

### Packaging & Architecture Invariants

- **Dual-Package Hazard Prevention**:
  - `packages/core` emits pure ESM (`dist/*.js`), CJS (`dist/*.cjs`), and static-re-export Node ESM wrappers (`dist/*.node.mjs`). Its `exports.import` places `"module": "./dist/*.js"` **before** `"node": "./dist/*.node.mjs"` so ESM SSR bundlers (Vite/esbuild/Rollup/Nitro) consume pure tree-shakeable ESM while native Node.js unifies ESM `import` and CJS `require()` onto a single runtime instance.
  - Framework adapters (`@micro-reactive/{react,vue,solid}`) emit **only** pure ESM (`dist/index.js`) and CJS (`dist/index.cjs`) without `.node.mjs`, preventing `Dynamic require of "react"/"vue"/"solid-js"` errors in ESM SSR bundles.
- **Syncing `llms.txt`**:
  - Whenever updating root `llms.txt` or `llms-full.txt`, keep `packages/core/llms*.txt` and `packages/core/public/llms*.txt` in sync.
