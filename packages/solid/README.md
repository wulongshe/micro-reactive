# @micro-reactive/solid

Official SolidJS bindings for [`micro-reactive`](https://www.npmjs.com/package/micro-reactive), using shared ref-counted Solid signals and `onCleanup` lifecycle bridging.

## Install

```bash
pnpm add micro-reactive @micro-reactive/solid
```

## Usage

```tsx
import { state } from 'micro-reactive';
import { fromMicro, useMicroSignal } from '@micro-reactive/solid';

const counter = state({ count: 0 });

export function Counter() {
  const [count, setCount] = useMicroSignal(counter.count);
  const readCount = fromMicro(counter.count);

  return (
    <button onClick={() => setCount((c) => c + 1)}>
      {count()} / {readCount()}
    </button>
  );
}
```
