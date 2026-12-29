<%#hasStore%>
import { useValue } from '@micro-reactive/react';
import store from '../store';

const { count, message, increase, reset } = store;

export default function Counter() {
  const countVal = useValue(count);
  const messageVal = useValue(message);

  return (
    <div>
      <div className="counter-actions">
        <button type="button" onClick={increase}>
          count is {countVal}
        </button>
        <button type="button" onClick={reset}>
          Reset
        </button>
      </div>
      <p className="derived-badge">{messageVal}</p>
    </div>
  );
}
<%/hasStore%>
<%^hasStore%>
import { useMicroComputed, useMicroState, useValue } from '@micro-reactive/react';

export default function Counter() {
  const count = useMicroState(0);
  const message = useMicroComputed(() => `double is ${count() * 2}`);
  const countVal = useValue(count);
  const messageVal = useValue(message);

  return (
    <div>
      <div className="counter-actions">
        <button type="button" onClick={() => count((c) => c + 1)}>
          count is {countVal}
        </button>
        <button type="button" onClick={() => count(0)}>
          Reset
        </button>
      </div>
      <p className="derived-badge">{messageVal}</p>
    </div>
  );
}
<%/hasStore%>
