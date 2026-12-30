# AGENTS.md — micro-reactive (NPM Package) Project Guide

This library uses **`micro-reactive` V3** for zero-dependency fine-grained reactive state management.

## Essential Rules for AI Coding Assistants

1. **Callable Lenses (`State<T>` & `ReadonlyState<T>`)**:
   - **Read**: Always invoke with `()` — `user.name()`, `items.length()`. Never read `user.name` without `()` (`Function.name` is typed `string` in TypeScript and will silently return the function name!).
   - **Write**: `user.name('Bob')`, `count((c) => c + 1)`, or `patch(user, { name: 'Bob' })`. Never assign `user.name = 'Bob'` or `count.value = 1`.
   - **Destructuring**: `const { name } = user.profile` and `const [first] = items` return live reactive lenses.
   - **Function values**: To store a function in `State<(...args: any[]) => any>`, wrap it in a thunk: `fnState(() => myCallback)`.
2. **Core Primitives & Stores**:
   - Import `state`, `computed`, `effect`, `watch`, `effectScope`, `batch`, `untrack`, `patch`, `peek`, `raw`, `subscribe` from `'micro-reactive'`.
   - Import `defineStore` from `'micro-reactive/store'` (returns a live singleton store proxy directly).
   - Always dispose internal long-lived `effect()` / `watch()` subscriptions via `effectScope()` or returned `StopHandle` disposers to keep consumer apps leak-free.
