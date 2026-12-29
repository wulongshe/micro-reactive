import { state, effect } from 'micro-reactive';

const data = state(1);
let double = NaN;

const stop = effect(() => {
  double = data() * 2;
});

console.log(double); // 2

data((prev) => prev + 2);
console.log(double); // 6

stop();
