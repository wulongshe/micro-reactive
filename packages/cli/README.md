# MICRO REACTIVE CLI & FRAMEWORK ADAPTERS

## 快速创建项目

```bash
pnpm i -g micro-reactive-cli
micro create my-app
cd my-app
pnpm i
pnpm dev
```

## 官方零侵入框架适配

### React 18/19 (`@micro-reactive/react`)

基于 `useSyncExternalStore` 与底层 Spine Copy-on-Write，天然支持并发渲染与组件级细粒度订阅：

```tsx
import { state } from 'micro-reactive';
import { useValue, useMicroState, useMicroComputed } from '@micro-reactive/react';

const globalCount = state(0);

export default function Counter() {
  const local = useMicroState({ step: 1 });
  const double = useMicroComputed(() => globalCount() * 2);
  const value = useValue(double);
  const step = useValue(local.step);

  return <button onClick={() => globalCount((c) => c + step)}>double is {value}</button>;
}
```

### Vue 3 (`@micro-reactive/vue`)

基于官方 `customRef` 与 `onScopeDispose`，无缝配合 `v-model` 与 `<template>` 自动解包：

```vue
<script setup lang="ts">
import { state } from 'micro-reactive';
import { useMicroRef } from '@micro-reactive/vue';

const count = state(0);
const countRef = useMicroRef(count);
</script>

<template>
  <button type="button" @click="countRef++">count is {{ countRef }}</button>
</template>
```

### SolidJS (`@micro-reactive/solid`)

无需任何编译期插件，直接桥接为原生 Solid Accessor：

```tsx
import { state } from 'micro-reactive';
import { fromMicro } from '@micro-reactive/solid';

const count = state(0);

export default function Counter() {
  const countVal = fromMicro(count);
  return <button onClick={() => count((c) => c + 1)}>count is {countVal()}</button>;
}
```
