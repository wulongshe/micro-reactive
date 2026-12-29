import { describe, expect, it } from 'vitest';
import { createCounter } from '../src';

describe('createCounter', () => {
  it('tracks count and computed double reactively', () => {
    const counter = createCounter(2);
    expect(counter.count()).toBe(2);
    expect(counter.double()).toBe(4);

    counter.increase(3);
    expect(counter.count()).toBe(5);
    expect(counter.double()).toBe(10);

    counter.reset();
    expect(counter.count()).toBe(2);
    expect(counter.double()).toBe(4);
  });
});
