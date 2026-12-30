# Changelog

All notable changes to `micro-reactive` and its official ecosystem packages are documented in this file.

## [3.0.2] - 2026-12-29

### Enhancements & Tooling

- **Context7 MCP Configuration (`context7.json`)**:
  - Added root `context7.json` with anti-hallucination V3 coding agent rules so Context7 MCP injects callable-lens invariants automatically.
- **Sequential Monorepo Release & CI Publish Workflow**:
  - Updated `pnpm run release` to publish packages sequentially (`--workspace-concurrency=1`), preventing concurrent npm 2FA staging conflicts, and aligned all 6 ecosystem packages (`micro-reactive`, `@micro-reactive/react`, `@micro-reactive/vue`, `@micro-reactive/solid`, `micro-reactive-template`, `micro-reactive-cli`) at `3.0.2`.
  - Added `.github/workflows/release.yml` for automated sequential npm publishing via `NPM_TOKEN` on GitHub Release.

## [3.0.1] - 2026-12-29

### Enhancements

- **AI & Coding Agent Integration (`micro-reactive`, `micro-reactive-template`)**:
  - Bundled `API.md`, `llms.txt`, and `llms-full.txt` inside the `micro-reactive` npm package alongside an expanded self-contained `README.md` so AI coding agents inspecting `node_modules/micro-reactive/` get complete V3 API context offline.
  - Added framework-specific `AGENTS.md` guides into all 5 `micro-reactive-template` project scaffolds (`react`, `vue3`, `solidjs`, `native`, `pack`).
  - Added official installable Agent Skill (`skills/micro-reactive/SKILL.md`, installable via `npx skills add wulongshe/micro-reactive`) and VitePress AI / LLM integration guide (`/ai`).
- **TypeScript `.d.ts` JSDoc `@example` & Anti-Hallucination `@remarks`**:
  - Enriched `.d.ts` declarations across `micro-reactive`, `micro-reactive/store`, `@micro-reactive/react`, `@micro-reactive/vue`, and `@micro-reactive/solid` with inline `@example` snippets and callable-lens `@remarks` (`lens()` read rule, function-state thunk wrapping, React `useValue` subscription rule).
- **Documentation & Package Metadata**:
  - Added bilingual English / Simplified Chinese READMEs (`README.md` & `README.zh-CN.md`), comparison matrix, `homepage` / `bugs` links, and expanded search keywords across all published packages.

## [3.0.0] - 2026-12-29

### Highlights

- **V3 Reactive Core Rewrite (`micro-reactive`)**:
  - Unified `state()` (alias `reactive()`) based on Callable Path-Lens `Proxy` + Path Trie + Spine Copy-on-Write immutable snapshots.
  - O(1) Alien Signals-inspired three-state (`CLEAN` / `CHECK` / `DIRTY`) push-pull dependency graph with glitch-free diamond resolution and chronological branch tracking.
  - Automatic memory reclamation via `WeakRef` / `FinalizationRegistry` on unsubscribed child lenses and automatic upstream detachment on unobserved `computed()` nodes.
  - Added `watch()` (lazy by default, tuple sources, `immediate`, `flush: 'sync' | 'microtask'`, `once`), `effectScope()`, `getCurrentScope()`, `onScopeDispose()`, `patch()`, `peek()`, `raw()`, `isRaw()`, `isState()`, `isComputed()`, `subscribe()`, and `registerBatcher()`.
  - Redesigned `micro-reactive/store` (`defineStore`) supporting Setup Stores, Options Stores, and Context Factory Stores with `$id`, `$reset()`, `$patch()`, `$subscribe()`, and direct destructuring.
- **First-Party Framework Adapters**:
  - `@micro-reactive/react` (`3.0.0`): Concurrent-safe React 18/19 hooks (`useValue` with optional `selector` & `isEqual`, `useMicroState`, `useMicroComputed`, `useMicroEffect`) built on `useSyncExternalStore`.
  - `@micro-reactive/vue` (`3.0.0`): Vue 3 Composition API bridge (`useMicroRef` supporting static lenses & dynamic signal/prop getters, `useMicroEffect`) built on `customRef`, `onScopeDispose`, and SSR passive detection.
  - `@micro-reactive/solid` (`3.0.0`): Compiler-plugin-free SolidJS signal bridge (`fromMicro`, `useMicroSignal`) with `solidBatch` coalescing and per-`Owner` reference-counted cleanup.
- **Dual-Package Hazard Elimination & SSR Bundler Compatibility**:
  - Pure ESM + CJS builds with `"module"` condition for tree-shakeable ESM SSR bundlers (Vite, Rollup, esbuild, Nitro, Nuxt, Astro, SolidStart) and Node ESM/CJS instance unity on `micro-reactive`.
- **CLI & Templates (`micro-reactive-cli@3.0.0` & `micro-reactive-template@3.0.0`)**:
  - Upgraded all 16 `frame × store` templates (`react`, `vue3`, `solidjs`, `native`, `pack` × `none`, `module`, `options`, `setup`) to V3 with SRI `sha512`/`sha256` tarball integrity verification and TarSlip extraction protection.

### Breaking Changes (V2 → V3 Migration Guide)

| V2 API / Pattern | V3 Replacement | Notes |
| --- | --- | --- |
| `useSignal(initial)` / `signal(initial)` | `state(initial)` | Unified primitive & deep object/array lens |
| `useReactive(obj)` | `state(obj)` or `reactive(obj)` | Supports arbitrary destructuring & Spine CoW |
| `useMemo(fn, deps?)` / `memo(fn)` | `computed(fn)` | Auto-tracked lazy push-pull memoization |
| `useEffect(fn)` | `effect(fn)` or `watch(source, cb)` | Returns `StopHandle`; supports `onCleanup` |
| React `defineState` hack | `@micro-reactive/react` (`useValue`, `useMicroState`) | Official `useSyncExternalStore` integration |
| Vue `v-micro` directive | `@micro-reactive/vue` (`useMicroRef`) | Native `Ref<T>` working with `v-model` & `<template>` |
| Solid `vite-plugin-track-effect` | `@micro-reactive/solid` (`fromMicro`, `useMicroSignal`) | Zero compiler plugins required |
