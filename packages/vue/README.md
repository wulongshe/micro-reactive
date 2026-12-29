# @micro-reactive/vue

Official Vue 3 bindings for [`micro-reactive`](https://www.npmjs.com/package/micro-reactive), built on `customRef`, `onScopeDispose`, and SSR-safe lazy subscriptions.

## Install

```bash
pnpm add micro-reactive @micro-reactive/vue
```

## Usage

```vue
<script setup lang="ts">
import { state } from 'micro-reactive';
import { useMicroRef, useMicroEffect } from '@micro-reactive/vue';

const counter = state({ count: 0 });
// Pass a lens directly, or pass `() => props.count` to reactively track dynamic prop lenses.
// (In `async setup()`, call `useMicroRef` / `useMicroEffect` before the first `await`.)
const count = useMicroRef(counter.count);

useMicroEffect(() => {
  console.log('count changed:', counter.count());
});
</script>

<template>
  <button @click="count++">Count: {{ count }}</button>
</template>
```
