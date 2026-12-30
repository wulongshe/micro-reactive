# AGENTS.md — micro-reactive (React) Project Guide

This project uses **`micro-reactive` V3** and **`@micro-reactive/react`** for fine-grained reactive state management.

## Essential Rules for AI Coding Assistants

1. **Read & Write Callable Lenses Properly**:
   - Every `State<T>` and `ReadonlyState<T>` is a callable function proxy.
   - **Read (outside React render)**: `user.name()`, `items.length()` — **never** `user.name` without `()` (`Function.name` is typed `string` in TypeScript and will silently return the function name!).
   - **Write**: `user.name('Bob')`, `count((c) => c + 1)`, or `patch(user, { name: 'Bob' })` — **never** `user.name = 'Bob'` or `count.value = 1`.
   - **Function values**: To store a function in `State<(...args: any[]) => any>` or `useMicroState`, wrap it in a thunk: `fnState(() => myCallback)`.
2. **React Component Rendering (`@micro-reactive/react`)**:
   - **Always** subscribe in components using `useValue(lens)` (or `useValue(lens, selector, isEqual)`).
   - **Never** call `lens()` bare inside JSX/render expecting the component to re-render!
   - Pass child lenses (`<Child nameLens={user.profile.name} />`) to subscribe leaf components without re-rendering parents.
   - Pass a React `deps` array to `useMicroComputed(() => ..., [prop])` and `useMicroEffect(() => ..., [prop])` whenever closing over React `props` or React `useState`.
3. **Stores (`micro-reactive/store`)**:
   - `defineStore(...)` returns a live singleton store proxy directly (not a Pinia `useStore()` hook). Destructure state lenses and actions freely: `const { count, increment } = counterStore;`.
   - Do not use removed V2 APIs (`signal`, `memo`). Use `state`, `computed`, `effect`, `watch`, `patch`, `peek`, and `raw` from `'micro-reactive'`.
