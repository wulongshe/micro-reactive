import { performance } from 'node:perf_hooks';
import { batch, computed, effect, state, subscribe } from '../dist/index.js';

function runBench(name, iterations, fn) {
  // Warmup
  fn(Math.min(1000, Math.max(10, Math.floor(iterations / 20))));

  const start = performance.now();
  fn(iterations);
  const elapsedMs = performance.now() - start;
  const opsPerSec = Math.round((iterations / elapsedMs) * 1000);

  return {
    Scenario: name,
    Iterations: iterations.toLocaleString('en-US'),
    'Time (ms)': elapsedMs.toFixed(2),
    'Ops/sec': opsPerSec.toLocaleString('en-US'),
  };
}

const results = [
  runBench('Primitive state write + effect', 100_000, (n) => {
    const count = state(0);
    let sink = 0;
    const stop = effect(() => {
      sink = count();
    });
    for (let i = 1; i <= n; i++) {
      count(i);
    }
    stop();
    if (sink !== n) throw new Error('Unexpected sink');
  }),

  runBench('Deep 4-level lens Spine CoW write', 50_000, (n) => {
    const app = state({ a: { b: { c: { d: 0 } } }, untouched: { ok: true } });
    const leaf = app.a.b.c.d;
    let sink = 0;
    const stop = effect(() => {
      sink = leaf();
    });
    for (let i = 1; i <= n; i++) {
      leaf(i);
    }
    stop();
    if (sink !== n) throw new Error('Unexpected sink');
  }),

  runBench('Diamond computed graph (1->2->1)', 50_000, (n) => {
    const src = state(0);
    const left = computed(() => src() * 2);
    const right = computed(() => src() * 3);
    const sum = computed(() => left() + right());
    let sink = 0;
    const stop = effect(() => {
      sink = sum();
    });
    for (let i = 1; i <= n; i++) {
      src(i);
    }
    stop();
    if (sink !== n * 5) throw new Error('Unexpected sink');
  }),

  runBench('1,000-component subscribe() fan-out', 1_000, (n) => {
    const s = state(0);
    let notifications = 0;
    const stops = [];
    for (let k = 0; k < 1000; k++) {
      stops.push(
        subscribe(s, () => {
          notifications++;
        }),
      );
    }
    for (let i = 1; i <= n; i++) {
      s(i);
    }
    for (let k = 0; k < stops.length; k++) {
      stops[k]();
    }
    if (notifications !== n * 1000) throw new Error('Unexpected notifications');
  }),

  runBench('Batched updates (100 writes/batch)', 5_000, (n) => {
    const s = state(0);
    let flushes = 0;
    const stop = effect(() => {
      s();
      flushes++;
    });
    for (let b = 0; b < n; b++) {
      batch(() => {
        for (let j = 1; j <= 100; j++) {
          s(b * 100 + j);
        }
      });
    }
    stop();
    if (flushes !== n + 1) throw new Error('Unexpected flushes');
  }),
];

console.table(results);
