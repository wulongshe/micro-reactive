import { computed, state } from 'micro-reactive';

export function createCounter(initial = 0) {
  const count = state(initial);
  const double = computed(() => count() * 2);

  function increase(step = 1) {
    return count((c) => c + step);
  }

  function reset() {
    return count(initial);
  }

  return {
    count,
    double,
    increase,
    reset,
  };
}
