#!/usr/bin/env node
import { createCounter } from '../dist/index.js';

const counter = createCounter(1);
counter.increase(2);
console.log(`count=${counter.count()}, double=${counter.double()}`);
