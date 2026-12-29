import { computed, state } from 'micro-reactive';

export const count = state(0);

export const double = computed(() => count() * 2);

export const message = computed(() => `double is ${double()}`);

export function increase() {
  count((c) => c + 1);
}

export function reset() {
  count(0);
}

export default {
  count,
  double,
  message,
  increase,
  reset,
};
