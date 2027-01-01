#!/usr/bin/env node
/**
 * Simulates the keep rule of `xm extreme` (xm/lib/x-extreme-cli.mjs `judge`).
 * falseKeep: the change did nothing, but the rule keeps it. trueKeep: the change
 * reached the stated speedup, and the rule keeps it. Noise is multiplicative and
 * right-skewed, because background load only ever slows a run down.
 */
import { judge } from '../xm/lib/x-extreme-cli.mjs';
import { judgeBreak, recheckRuns } from '../xm/lib/x-extreme/evidence.mjs';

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

/**
 * The break rule. falseReproduced: the worst rate over tests that fail equally
 * often with and without the stress. The other columns: a real defect that fails
 * at the stated rate under stress and never in the control run.
 */
const count = (runs, probability) => Array.from({ length: runs }, random).filter((value) => value < probability).length;
const reproduced = (runs, stressRate, controlRate) => {
  let total = 0;
  for (let i = 0; i < TRIALS; i++) {
    if (judgeBreak({ hits: count(runs, stressRate), controlFailures: count(runs, controlRate) }).verdict === 'reproduced') total++;
  }
  return total / TRIALS;
};
const percent = (value) => `${(value * 100).toFixed(1)}%`;
const breakRows = [];
for (const runs of [3, 10, 30, 100]) {
  const flaky = [0.01, 0.015, 0.02, 0.03, 0.05, 0.07, 0.1, 0.15, 0.2, 0.3, 0.5].map((rate) => reproduced(runs, rate, rate));
  breakRows.push({ runs, falseReproduced: percent(Math.max(...flaky)), 'real 10%': percent(reproduced(runs, 0.1, 0)), 'real 30%': percent(reproduced(runs, 0.3, 0)), 'real 50%': percent(reproduced(runs, 0.5, 0)), 'real 100%': percent(reproduced(runs, 1, 0)) });
}
console.table(breakRows);

/**
 * The recheck rule. hidden: a claim was accepted with these hits, the defect is
 * unchanged, and no recheck run shows it. The real rate is unknown, so it is
 * averaged over rates from 0.1% to 100%, each weighted by how well it explains the hits.
 */
const RATES = Array.from({ length: 2000 }, (_, i) => 10 ** (-3 + (3 * (i + 0.5)) / 2000));
const hidden = (runs, hits, reruns) => {
  const weights = RATES.map((rate) => rate ** hits * (1 - rate) ** (runs - hits));
  return RATES.reduce((sum, rate, i) => sum + weights[i] * (1 - rate) ** reruns, 0) / weights.reduce((a, b) => a + b);
};
const recheckRows = [];
for (const runs of [3, 10, 40, 100]) {
  for (const hits of [3, 4, 5, 10].filter((value) => value <= runs)) {
    const reruns = recheckRuns({ runs, hits });
    recheckRows.push({ runs, hits, 'hidden, same runs': percent(hidden(runs, hits, runs)), reruns, hidden: percent(hidden(runs, hits, reruns)) });
  }
}
console.table(recheckRows);
