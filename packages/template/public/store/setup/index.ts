import { computed, state } from 'micro-reactive';
import { defineStore } from 'micro-reactive/store';

export default defineStore('counter', () => {
  const count = state(0);
  const double = computed(() => count() * 2);
  const message = computed(() => `double is ${double()}`);

  function increase() {
    count((c) => c + 1);
  }

  function reset() {
    count(0);
  }

  return {
    count,
    double,
    message,
    increase,
    reset,
  };
});
