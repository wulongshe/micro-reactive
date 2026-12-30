# AGENTS.md — micro-reactive (TypeScript) Project Guide

This project uses **`micro-reactive` V3** for zero-dependency fine-grained reactive state management.

## Essential Rules for AI Coding Assistants

1. **Callable Lenses (`State<T>` & `ReadonlyState<T>`)**:
   - **Read**: Always invoke with `()` — `user.name()`, `items.length()`. Never read `user.name` without `()` (`Function.name` is typed `string` in TypeScript and will silently return the function name!).
   - **Write**: `user.name('Bob')`, `count((c) => c + 1)`, or `patch(user, { name: 'Bob' })`. Never assign `user.name = 'Bob'` or `count.value = 1`.
   - **Destructuring**: `const { name } = user.profile` and `const [first] = items` return live reactive lenses that stay bound even when `user` is replaced at the root.
   - **Function values**: To store a function in `State<(...args: any[]) => any>`, wrap it in a thunk: `fnState(() => myCallback)`.
2. **Core Primitives & Stores**:
   - Import `state`, `computed`, `effect`, `watch`, `effectScope`, `batch`, `untrack`, `patch`, `peek`, `raw`, `subscribe` from `'micro-reactive'`.
   - Import `defineStore` from `'micro-reactive/store'`. Note: `defineStore` returns the live singleton store proxy directly (calling `store()` with 0 args reads its plain state snapshot).
   - Do not use removed V2 APIs (`signal`, `memo`).
