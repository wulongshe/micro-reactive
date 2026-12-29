import { defineStore } from 'micro-reactive/store';

export default defineStore({
  id: 'counter',
  state: () => ({
    count: 0,
  }),
  getters: {
    double(): number {
      return this.count() * 2;
    },
    message(): string {
      return `double is ${this.double()}`;
    },
  },
  actions: {
    increase() {
      this.count((c) => c + 1);
    },
    reset() {
      this.$reset();
    },
  },
});
