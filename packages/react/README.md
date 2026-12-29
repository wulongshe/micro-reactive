# @micro-reactive/react

Official React 18/19 bindings for [`micro-reactive`](https://www.npmjs.com/package/micro-reactive), built on `useSyncExternalStore` for Concurrent Mode and StrictMode safety.

## Install

```bash
pnpm add micro-reactive @micro-reactive/react
```

## Usage

```tsx
import { state } from 'micro-reactive';
import { useValue, useMicroState, useMicroComputed, useMicroEffect } from '@micro-reactive/react';

const counter = state({ count: 0 });

export function Counter({ factor = 2 }: { factor?: number }) {
  const count = useValue(counter.count);
  // Pass a `deps` array whenever `getter` closes over React props or local React state (mirroring `useMemo`)
  const scaled = useMicroComputed(() => counter.count() * factor, [factor]);
  const scaledValue = useValue(scaled);
  const local = useMicroState(0);
  const localValue = useValue(local);

  // Pass a `deps` array whenever `fn` closes over React props or local React state; omit `deps` for pure signal effects
  useMicroEffect(() => {
    console.log('count changed:', counter.count());
  });

  return (
    <button onClick={() => counter.count((c) => c + 1)}>
      {count} (x{factor} = {scaledValue}, local = {localValue})
    </button>
  );
}
```
