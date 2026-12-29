<%#hasStore%>
import { fromMicro } from '@micro-reactive/solid';
import store from '../store';

const { count, message, increase, reset } = store;

export default function Counter() {
  const countVal = fromMicro(count);
  const messageVal = fromMicro(message);

  return (
    <div>
      <div class="counter-actions">
        <button id="counter" type="button" onClick={increase}>
          count is {countVal()}
        </button>
        <button id="reset" type="button" onClick={reset}>
          Reset
        </button>
      </div>
      <p class="derived-badge">{messageVal()}</p>
    </div>
  );
}
<%/hasStore%>
<%^hasStore%>
import { computed, state } from 'micro-reactive';
import { fromMicro } from '@micro-reactive/solid';

export default function Counter() {
  const count = state(0);
  const message = computed(() => `double is ${count() * 2}`);
  const countVal = fromMicro(count);
  const messageVal = fromMicro(message);

  return (
    <div>
      <div class="counter-actions">
        <button id="counter" type="button" onClick={() => count((c) => c + 1)}>
          count is {countVal()}
        </button>
        <button id="reset" type="button" onClick={() => count(0)}>
          Reset
        </button>
      </div>
      <p class="derived-badge">{messageVal()}</p>
    </div>
  );
}
<%/hasStore%>
