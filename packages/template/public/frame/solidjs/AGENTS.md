# AGENTS.md — micro-reactive (SolidJS) Project Guide

This project uses **`micro-reactive` V3** and **`@micro-reactive/solid`** for fine-grained reactive state management.

## Essential Rules for AI Coding Assistants

1. **Read & Write Callable Lenses Properly**:
   - Every `State<T>` and `ReadonlyState<T>` is a callable function proxy.
   - **Read (outside Solid reactive tracking)**: `user.name()`, `items.length()` — **never** `user.name` without `()`.
   - **Write**: `user.name('Bob')`, `count((c) => c + 1)`, or `patch(user, { name: 'Bob' })` — **never** `user.name = 'Bob'` or `count.value = 1`.
   - **Function values**: To store a function in `State<(...args: any[]) => any>`, wrap it in a thunk: `fnState(() => myCallback)`.
2. **SolidJS JSX & Effect Bridging (`@micro-reactive/solid`)**:
   - Bridge lenses into Solid `Accessor<T>` with `const count = fromMicro(counter.count)` or `[count, setCount] = useMicroSignal(counter.count)` so Solid JSX (`{count()}`) and `createEffect` track updates natively (no compiler plugin needed).
3. **Stores (`micro-reactive/store`)**:
   - `defineStore(...)` returns a live singleton store proxy directly. Destructure state lenses and actions freely: `const { count, increment } = counterStore;`.
   - Do not use removed V2 APIs (`signal`, `memo`, `vite-plugin-track-effect`). Use `state`, `computed`, `effect`, `watch`, `patch`, `peek`, and `raw` from `'micro-reactive'`.
