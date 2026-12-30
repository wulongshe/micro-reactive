# micro-reactive (V3)

[![npm version](https://img.shields.io/npm/v/micro-reactive.svg)](https://www.npmjs.com/package/micro-reactive)
[![CI](https://github.com/wulongshe/micro-reactive/actions/workflows/ci.yml/badge.svg)](https://github.com/wulongshe/micro-reactive/actions/workflows/ci.yml)
[![GitMCP](https://img.shields.io/badge/MCP-gitmcp.io-blue)](https://gitmcp.io/wulongshe/micro-reactive)
[![llms.txt](https://img.shields.io/badge/AI-llms.txt-6f42c1)](./llms-full.txt)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](./LICENSE.md)

[English](./README.md) | **简体中文**

> 零依赖细粒度响应式状态管理核心，基于 **可调用路径透镜（Callable Path-Lens `Proxy`）**、**路径脊柱写时复制（Spine Copy-on-Write）** 与 **O(1) Push-Pull 信号依赖图**，并提供官方 **React 18/19**、**Vue 3** 与 **SolidJS** 一等公民适配包。

---

## ✨ 核心特性

- **统一读写心智（`Function` + `Proxy`）**：`s()` 读取、`s(next)` 或 `s(prev => next)` 写入，无 `ref.value` 割裂感，基础类型、深层嵌套对象与数组操作完全一致。
- **任意解构 & 根对象替换不丢响应**：`const { age } = user.profile` 或 `const [first] = items` 任意层级解构后仍保持双向响应；替换根对象 `user(newUser)` 时，仅值实际变化的子节点精准触发。
- **路径脊柱写时复制（Spine Copy-on-Write）**：深层写入或数组变异方法（`items.push(x)`）自动维护祖先快照不可变与未修改兄弟子树引用共享（`===`），零样板代码无缝适配 React 18/19 并发渲染（`useSyncExternalStore`）。
- **Push-Pull 拓扑无闪烁调度**：借鉴 SolidJS / Alien Signals 的三态（`CLEAN` / `CHECK` / `DIRTY`）双向链表依赖图，彻底消除菱形依赖重复计算与条件分支遗留订阅。
- **零全局状态 & 自动内存回收**：局部路径前缀树（Path Trie）配合 `WeakRef` / `FinalizationRegistry` 与无订阅 `computed` 自动解绑机制，杜绝 SPA 内存泄漏。
- **跨框架共享同一份状态仓库**：用纯 TypeScript 编写一次领域状态或 `defineStore`，即可在 React、Vue 3、SolidJS 应用或微前端架构中原生细粒度消费。

---

## 📊 主流方案横向对比

| 能力维度 | `micro-reactive` V3 | Zustand | Jotai | Valtio | Preact Signals | Pinia |
| --- | :---: | :---: | :---: | :---: | :---: | :---: |
| **零运行时依赖** | ✅ | ✅ | ✅ | ❌ (`proxy-compare`) | ✅ | ❌ (`vue`) |
| **细粒度 O(1) 信号依赖图** | ✅ | ❌ (全量 selector 扫描) | ✅ (Atom 级) | ❌ (渲染期追踪) | ✅ | ✅ (依赖 Vue) |
| **深层属性解构仍保持双向响应** | ✅ (`const { a } = s.b`) | ❌ | ❌ | ❌ (基础类型解构丢失) | ❌ (`.value` 解构丢失) | ❌ (需 `storeToRefs`) |
| **自动生成不可变快照（React 并发安全）** | ✅ (Spine CoW) | 需手写 `...spread` | 单 Atom 粒度 | 快照代理 | ❌ (原地可变 `.value`) | 不适用 |
| **官方 React + Vue 3 + SolidJS 适配** | ✅ 三大框架全覆盖 | React / Vanilla | React | React / Vanilla | React / Preact | 仅 Vue |
| **内置结构化 Store (`$reset`/`$patch`)** | ✅ (`micro-reactive/store`) | 需中间件组合 | 需自行封装 | 需自行封装 | ❌ | ✅ |

---

## 📦 安装

```bash
pnpm add micro-reactive

# 按需安装官方框架绑定
pnpm add @micro-reactive/react
pnpm add @micro-reactive/vue
pnpm add @micro-reactive/solid
```

或使用脚手架一键初始化项目（支持 React / Vue 3 / SolidJS / Native TS / NPM 包模板）：

```bash
npx micro-reactive-cli create my-app
```

---

## 🦄 快速上手

### 1. 核心响应式原语 (`micro-reactive`)

```ts
import { state, computed, effect, batch, patch } from 'micro-reactive';

const user = state({
  name: 'Alice',
  profile: { count: 1, city: 'Hangzhou' },
  tags: ['core'],
});

// 任意深度解构不丢失响应性
const { count } = user.profile;
const double = computed(() => count() * 2);

const stop = effect(() => {
  console.log(`${user.name()} (${user.profile.city()}): double is ${double()}`);
});
// -> "Alice (Hangzhou): double is 2"

batch(() => {
  count((c) => c + 2);
  patch(user.profile, { city: 'Shanghai' });
  user.tags.push('v3'); // 数组变异方法自动执行写时复制
});
// -> "Alice (Shanghai): double is 6"

stop();
```

### 2. 结构化状态仓库 (`micro-reactive/store`)

同时支持 **Setup 组合式风格** 与 **Options 配置式风格**：

```ts
import { state, computed } from 'micro-reactive';
import { defineStore } from 'micro-reactive/store';

export const counterStore = defineStore('counter', () => {
  const count = state(0);
  const double = computed(() => count() * 2);
  const increment = (step = 1) => count((c) => c + step);
  return { count, double, increment };
});

// defineStore 直接返回单例 Store 透镜，可直接解构状态与 Action
const { count, double, increment } = counterStore;
increment(2);
console.log(count(), double()); // 2, 4
counterStore.$reset();
```

---

## 🧩 官方框架适配

### React 18 & 19 (`@micro-reactive/react`)

```tsx
import { useValue, useMicroState, useMicroComputed } from '@micro-reactive/react';
import { counterStore } from './store';

export function Counter({ factor = 2 }: { factor?: number }) {
  const count = useValue(counterStore.count);
  const local = useMicroState({ step: 1 });
  const step = useValue(local.step);
  const scaled = useMicroComputed(() => counterStore.count() * factor, [factor]);
  const scaledVal = useValue(scaled);

  return (
    <button onClick={() => counterStore.increment(step)}>
      {count} (x{factor} = {scaledVal})
    </button>
  );
}
```

### Vue 3 (`@micro-reactive/vue`)

```vue
<script setup lang="ts">
import { useMicroRef } from '@micro-reactive/vue';
import { counterStore } from './store';

const count = useMicroRef(counterStore.count);
const double = useMicroRef(counterStore.double);
</script>

<template>
  <button @click="count++">Count: {{ count }} (Double: {{ double }})</button>
</template>
```

### SolidJS (`@micro-reactive/solid`)

```tsx
import { fromMicro, useMicroSignal } from '@micro-reactive/solid';
import { counterStore } from './store';

export function SolidCounter() {
  const [count, setCount] = useMicroSignal(counterStore.count);
  const double = fromMicro(counterStore.double);

  return (
    <button onClick={() => setCount((c) => c + 1)}>
      Count: {count()} (Double: {double()})
    </button>
  );
}
```

---

## 🤖 AI 与 Coding Agent 友好支持

`micro-reactive` 内置了完善的 AI 上下文规范，方便 Claude Code、Cursor、GitHub Copilot、Windsurf、Antigravity、Codex 等 AI 助手零幻觉编写 V3 代码：

- **一键安装官方 Agent Skill**：
  ```bash
  npx skills add wulongshe/micro-reactive
  ```
  *（源码位于 [`skills/micro-reactive/SKILL.md`](./skills/micro-reactive/SKILL.md)）*
- **标准 `llms.txt` 文档支持**：
  - 精简导航索引：[`llms.txt`](./llms.txt)
  - 单文件全量 API 与避坑速查：[`llms-full.txt`](./llms-full.txt)（同时随 `micro-reactive` npm 包内置分发）
- **免部署远程 MCP 接入（GitMCP）**：
  在支持远程 MCP 的客户端中直接填入 `https://gitmcp.io/wulongshe/micro-reactive` 即可实时检索最新仓库文档与源码。
- **脚手架自带 `AGENTS.md`**：使用 `micro create` 生成的任意框架模板均自带针对该框架定制的 `AGENTS.md` 规则文件。

---

## 📚 文档与子包目录

- [Core & Store 完整 API 文档](./packages/core/API.md)
- [AI 单文件全量速查 (`llms-full.txt`)](./llms-full.txt)
- [更新日志与 V2 → V3 迁移指南 (`CHANGELOG.md`)](./CHANGELOG.md)
- [CLI 与框架接入说明](./packages/cli/README.md)

## 📄 开源协议

[MIT License](./LICENSE.md) © 2023-2026 [shewulong](https://github.com/wulongshe)
