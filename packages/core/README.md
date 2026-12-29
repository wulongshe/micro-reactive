# MICRO REACTIVE CORE

> Zero-dependency fine-grained reactive core based on Callable Path-Lens `Proxy` and Push-Pull Signal Graph.

## 核心特性

```ts
/* micro-reactive v3 */
import { state, computed, patch } from 'micro-reactive';

const data = state({ id: 1, value: 0 });
// 1. 直接替换根对象，已解构的子属性依然保持响应
data({ id: 2, value: 1 });
// 2. 链式写入与函数式更新
data.id((n) => n + 1);
// 3. 局部浅合并
patch(data, { value: 10 });
// 4. 直接解构，无需 toRefs()
const { value } = data;
value(-1);
const total = computed(() => data.id() + value());
console.log(data(), total()); // { id: 3, value: -1 } 2
```

## 安装与生态包

```bash
# 核心引擎（含可选状态仓库子路径 micro-reactive/store）
pnpm add micro-reactive

# 官方框架细粒度绑定（按需安装）
pnpm add @micro-reactive/react
pnpm add @micro-reactive/vue
pnpm add @micro-reactive/solid
```

## API 文档

详见 [API.md](./API.md)。
