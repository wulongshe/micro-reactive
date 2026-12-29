# MICRO REACTIVE V3 API

## 1. 状态原语

### `state(initialValue, options?)`（别名：`reactive`）

创建可读写、可链式访问、可任意解构的响应式状态透镜 `State<T>`。

```ts
function state<T>(initialValue: T, options?: StateOptions<T>): State<T>;
```

- **读取**：`s()`（无参调用，自动在 `effect` / `computed` / `watch` 中建立依赖追踪）
- **直接写入**：`s(nextValue)`（严格按参数个数区分读写，支持 `s(undefined)`；若 `T` 本身为函数类型，可通过 `s(() => fnValue)` 写入函数值）
- **函数式更新**：`s((prev) => nextValue)`（不触发当前副作用对 `s` 的读取追踪）
- **属性、剩余参数与数组解构**：`const { a, ...rest } = objState`、`const [first] = arrState` 得到的均是独立 `State` 透镜
- **对象操作符拦截**：原生支持 `'key' in objState`、`Object.keys(objState)`（自动建立依赖追踪）以及 `delete objState.optionalKey`（自动执行写时复制删除）
- **数组变异方法**：非空数组 `State<T[]>` 上的 `arrState.push(...)` / `splice(...)` 等自动执行写时复制并精准触发变更（可空数组 `State<T[] | null>` 仅暴露索引透镜与 `State<number | undefined>` 类型的 `.length`，避免空值下误调用数组方法）
- **序列化与类型注意事项**：
  - 透镜上的 `.toJSON` 保留给 `JSON.stringify` 序列化（若目标对象自身定义了函数型 `toJSON()` 方法则自动绑定调用；若包含同名非函数数据字段 `{ toJSON: 'str' }`，请通过 `s().toJSON` 读取、`patch(s, { toJSON: ... })` 更新）。
  - 由于所有透镜本身均为可调用函数，在 TypeScript 中接口不可避免会继承 `Function` 的自有属性类型（如 `name: string`、`length: number`），因此对业务字段 `user.name` 请始终记得加括号调用 `user.name()` 以获取实际值。

### `peek(node)` / `patch(node, partial)` / `raw(obj)` / `isRaw(val)` / `isState(val)` / `isComputed(val)`

- `peek(node)`：不收集依赖地读取 `State`、`WritableComputed`、`ReadonlyState` 或 `Store` 当前值。
- `patch(node, partial | (prev => partial))`：对普通对象 `State`、`WritableComputed` 或 `Store` 进行浅合并更新（若所有字段值均未变化则自动跳过；编译期与运行期均拒绝数组及非纯对象）。
- `raw(obj)` / `isRaw(val)`：标记或检测自定义类实例 / 第三方重型对象为不透明原子值 `Raw<T>`，在运行期与 TypeScript 编译期同时跳过深层透镜代理与写时复制。
- `isState(val)`：判断任意值是否为 `micro-reactive` 状态节点（含 `state`、`computed`、Options/Setup Store）。
- `isComputed(val)`：判断任意值是否为 `computed` 衍生计算节点（含其子属性透镜；对 `defineStore` Store 实例恒返回 `false`）。

---

## 2. 衍生计算：`computed`

惰性求值、带缓存的衍生响应式状态，支持只读 getter 与可写 `{ get, set }`，且返回值同样支持子属性只读透镜解构。

```ts
function computed<T>(getter: (prev?: T) => T, options?: StateOptions<T>): ReadonlyState<T>;
function computed<T>(
  accessor: { get: (prev?: T) => T; set: (value: T) => void },
  options?: StateOptions<T>,
): WritableComputed<T>;
```

```ts
const items = state([{ price: 100, qty: 2 }]);
const summary = computed(() => ({
  count: items.length(),
  total: items().reduce((s, i) => s + i.price * i.qty, 0),
}));

// 子属性细粒度透镜解构
const { total } = summary;
console.log(total()); // 200
```

---

## 3. 副作用与作用域：`effect` / `watch` / `effectScope` / `getCurrentScope` / `onScopeDispose`

### `effect(fn, options?)`

立即执行一次并在依赖变化时按拓扑序无闪烁重跑，支持 `onCleanup`、可选配置 `EffectOptions`（`{ scheduler?: (run: () => void) => void; name?: string; detached?: boolean }`）与返回 `StopHandle` 销毁函数。

```ts
const stop = effect((onCleanup) => {
  const timer = setInterval(() => console.log(count()), 1000);
  onCleanup(() => clearInterval(timer));
});
stop(); // 停止监听并触发最后一次 cleanup
```

### `watch(source, cb, options?)`

显式监听单个状态、getter 函数或状态元组 `[s1, s2] as const`。**默认惰性（`immediate: false`）**，支持 `{ immediate?: boolean, flush?: 'sync' | 'microtask', once?: boolean }`。

```ts
const stop = watch(
  [firstName, lastName] as const,
  ([newFirst, newLast], [oldFirst, oldLast], onCleanup) => {
    console.log(`${oldFirst} ${oldLast} -> ${newFirst} ${newLast}`);
  },
  { flush: 'microtask' },
);
```

### `effectScope(detached?)` / `getCurrentScope()` / `onScopeDispose(fn, failSilently?)`

批量收集作用域内创建的 `effect` 与 `watch`，调用 `scope.stop()` 一键释放全部订阅；可通过 `getCurrentScope()` 查询当前激活的 `EffectScope`，通过 `onScopeDispose(fn, failSilently?)` 注册作用域销毁回调。

---

## 4. 调度与跨框架订阅：`batch` / `untrack` / `subscribe` / `registerBatcher`

- `batch(fn)`：合并块内多次状态写入，在块结束时仅触发一次拓扑更新冲刷。
- `untrack(fn)`：在函数执行期间暂停依赖追踪。
- `subscribe(node, listener)`：底层无侵入变化订阅函数，供 React `useSyncExternalStore`、Vue `customRef`、SolidJS 等外部系统桥接使用（注：`subscribe` 与 `store.$subscribe` 均独立于当前 `effectScope`，需显式调用返回的 `StopHandle` 解绑）。
- `registerBatcher(batcher)`：供外部响应式运行时（如 `@micro-reactive/solid`）将整个通知冲刷周期包裹进宿主框架的 `batch` 中，返回注销函数。

---

## 5. 可选结构化 Store：`micro-reactive/store`

支持 **Options 对象风格**、**上下文工厂风格 `defineStore((ctx) => options)`** 与 **Setup 组合式风格 `defineStore(id, () => ({ ... }))`**，内置 `$id`、`$reset()`（深克隆恢复初始状态）、`$patch(partial)` 与 `$subscribe(listener)`，同时本身也是兼容 `isState` / `peek` / `patch` / `subscribe` 的响应式节点：

```ts
import { computed, state } from 'micro-reactive';
import { defineStore } from 'micro-reactive/store';

// 1. Options Store
export const userStore = defineStore({
  id: 'user',
  state: () => ({ count: 1, name: 'Alice' }),
  getters: {
    double() {
      return this.count() * 2;
    },
  },
  actions: {
    increment(step = 1) {
      this.count((c) => c + step);
    },
  },
});

// 2. Composition / Setup Store
export const counterStore = defineStore('counter', () => {
  const count = state(0);
  const double = computed(() => count() * 2);
  const increment = (step = 1) => count((c) => c + step);
  return { count, double, increment };
});

counterStore.$patch({ count: 10 });
const unsub = counterStore.$subscribe((snapshot) => console.log(snapshot));
```

---

## 6. 官方框架适配器

- **`@micro-reactive/react`**：`useValue(node, selector?, isEqual?)`、`useMicroState(init, options?)`、`useMicroComputed(getter, deps?, options?)`、`useMicroEffect(fn, deps?)`
- **`@micro-reactive/vue`**：`useMicroRef(nodeOrGetter)`（支持传入状态或 `() => props.count` / `() => users[selectedId()].name` 动态切换订阅）、`useMicroEffect(fn)`（内置 Vue SSR 订阅防泄漏与 `onScopeDispose` 自动清理；同时原生 `State` / `Computed` / `Store` 已内置 `__v_skip` 兼容，可安全直传 Vue `ref()` / `markRaw()`）
- **`@micro-reactive/solid`**：`fromMicro(node)`、`useMicroSignal(node)`（跨组件共享版本触发器防撕裂、SSR / 无 Owner 安全读取与微任务防抖自动销毁）
