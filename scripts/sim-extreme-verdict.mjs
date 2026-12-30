#!/usr/bin/env node
/**
 * Simulates the keep rule of `xm extreme` (xm/lib/x-extreme-cli.mjs `judge`).
 * falseKeep: the change did nothing, but the rule keeps it. trueKeep: the change
 * reached the stated speedup, and the rule keeps it. Noise is multiplicative and
 * right-skewed, because background load only ever slows a run down.
 */
import { judge } from '../xm/lib/x-extreme-cli.mjs';

let seed = 42;
const random = () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return (seed + 0.5) / 2 ** 32;
};
const sample = (runs, mean, noise) => Array.from({ length: runs }, () => mean * (1 - noise * Math.log(random())));
const TRIALS = 20_000;
const rate = (runs, speedup, noise) => {
  let kept = 0;
  for (let i = 0; i < TRIALS; i++) {
    if (judge(sample(runs, 1000, noise), sample(runs, 1000 / speedup, noise)).keep) kept++;
  }
  return `${((kept / TRIALS) * 100).toFixed(1)}%`;
};

const rows = [];
for (const runs of [1, 3, 5]) {
  for (const noise of [0.02, 0.1, 0.3]) {
    rows.push({ runs, noise, falseKeep: rate(runs, 1, noise), 'trueKeep 1.1x': rate(runs, 1.1, noise), 'trueKeep 1.5x': rate(runs, 1.5, noise), 'trueKeep 2x': rate(runs, 2, noise) });
  }
}
console.table(rows);
