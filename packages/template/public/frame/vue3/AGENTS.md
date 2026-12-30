# AGENTS.md — micro-reactive (Vue 3) Project Guide

This project uses **`micro-reactive` V3** and **`@micro-reactive/vue`** for fine-grained reactive state management.

## Essential Rules for AI Coding Assistants

1. **Read & Write Callable Lenses Properly**:
   - Every `State<T>` and `ReadonlyState<T>` is a callable function proxy.
   - **Read (in JS/TS logic)**: `user.name()`, `items.length()` — **never** `user.name` without `()` (`Function.name` is typed `string` in TypeScript and will silently return the function name!).
   - **Write (in JS/TS logic)**: `user.name('Bob')`, `count((c) => c + 1)`, or `patch(user, { name: 'Bob' })` — **never** `user.name = 'Bob'`.
   - **Function values**: To store a function in `State<(...args: any[]) => any>`, wrap it in a thunk: `fnState(() => myCallback)`.
2. **Vue 3 `<script setup>` & `<template>` Bridging (`@micro-reactive/vue`)**:
   - Bridge lenses with `const name = useMicroRef(user.name)` so `<template>` auto-unwraps `{{ name }}` and `v-model="name"` two-way binds cleanly.
   - For dynamic props or signal-keyed lookups, pass a getter: `useMicroRef(() => users[props.id].name)`.
   - In `async setup()`, call `useMicroRef` and `useMicroEffect` synchronously **before** the first `await`.
3. **Stores (`micro-reactive/store`)**:
   - `defineStore(...)` returns a live singleton store proxy directly (not a Pinia `useStore()` hook). Destructure state lenses and actions freely: `const { count, increment } = counterStore;`.
   - Do not use removed V2 APIs (`signal`, `memo`, `v-micro`). Use `state`, `computed`, `effect`, `watch`, `patch`, `peek`, and `raw` from `'micro-reactive'`.
