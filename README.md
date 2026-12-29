# MICRO REACTIVE (V3)

## 💡 Description

> Zero-dependency fine-grained reactive core based on Callable Path-Lens `Proxy` + Push-Pull Signal Graph, with official React, Vue 3, and SolidJS adapters.

## 🚀 Features

- **统一读写心智（`Function` + `Proxy`）**：`s()` 读取、`s(next)` 或 `s(prev => next)` 写入，无 `ref.value` 割裂感，基础类型与深层对象操作完全一致。
- **任意解构 & 根对象替换不丢响应**：`const { age } = user.profile` 任意层级解构后仍保持双向响应；替换根对象 `user(newUser)` 时仅值实际变化的子节点精准触发。
- **零全局状态 & 自动内存回收**：局部路径前缀树（Path Trie）配合 `WeakRef` / `FinalizationRegistry` 与无订阅 `computed` 自动解绑，杜绝 SPA 内存泄漏。
- **Push-Pull 拓扑无闪烁调度**：借鉴 SolidJS / Preact Signals 三态依赖图与双向链表分支清理，彻底消除菱形依赖重复计算与条件分支遗留订阅。
- **路径脊柱写时复制（Spine Copy-on-Write）**：深层写入自动维护祖先快照不可变与兄弟子树引用共享（`===`），零侵入对接 `@micro-reactive/react`（`useSyncExternalStore`）、`@micro-reactive/vue`（`customRef`）与 `@micro-reactive/solid`。

## 📦 Install

```bash
pnpm add micro-reactive
# Framework bindings (optional)
pnpm add @micro-reactive/react
pnpm add @micro-reactive/vue
pnpm add @micro-reactive/solid
```

## 🦄 Quick Usage

```ts
import { state, computed, effect, batch, patch } from 'micro-reactive';

const user = state({
  name: 'Alice',
  profile: { count: 1, city: 'Hangzhou' },
});

// 任意解构不丢失响应性
const { count } = user.profile;
const double = computed(() => count() * 2);

const stop = effect(() => {
  console.log(`${user.name()}: double is ${double()}`);
});
// -> "Alice: double is 2"

batch(() => {
  count((c) => c + 2);
  patch(user.profile, { city: 'Shanghai' });
});
// -> "Alice: double is 6"

stop();
```

## 🔑 API Documentation

- [Core API Reference](./packages/core/API.md)
- [CLI & Framework Integration Guide](./packages/cli/README.md)

## 📄 License

[MIT License](./LICENSE.md) © 2023-2026 [shewulong](https://github.com/wulongshe)
