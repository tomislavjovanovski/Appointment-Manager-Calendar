import assert from 'node:assert/strict';
import test from 'node:test';
import { change, compare } from '../benchmarks/compare.mjs';

test('timings within five percent are stable, lower timings are faster', () => {
  assert.equal(change(100, 95), 'Stable (-5.0%)');
  assert.equal(change(100, 105), 'Stable (+5.0%)');
  assert.equal(change(100, 94), 'Faster (-6.0%)');
  assert.equal(change(100, 106), 'Slower (+6.0%)');
  assert.equal(change(0, 10), 'No baseline');
});

test('summary distinguishes p50 improvements from p95 regressions and unmatched runs', () => {
  const sample = (commit, p50, p95) => ({
    commit, size: 1000, iterations: 20, chromium: '123',
    summary: [{ mode: 'warm', operation: 'Save', ms: { p50, p95 } }],
  });
  const current = sample('abc', 90, 240);
  const previous = sample('def', 100, 200);
  const report = compare([current], [previous]);
  assert.match(report, /Tail \(p95\)/);
  const quick = { ...current, iterations: 3 };
  const quickReport = compare([quick], [previous]);
  assert.match(quickReport, /Max \(3 samples\)/);
  assert.match(quickReport, /without a comparable baseline/);
  assert.doesNotMatch(quickReport, /p95/);
  assert.match(report, /abc vs def/);
  assert.match(report, /Warm median \| 1,000/);
  assert.match(report, /Save \| 🟢 90 ms \(-10\.0%\)/);
  assert.ok(report.indexOf('Warm median') < report.indexOf('<details>'));
  assert.match(report, /1 faster · 0 stable · 0 slower/);
  assert.match(report, /100\.0 → 90\.0 ms · Faster \(-10\.0%\).*Slower \(\+20\.0%\)/);
  for (const baseline of [[], [{ ...previous, chromium: '122' }], [{ ...previous, timingVersion: 1 }]]) {
    assert.match(compare([current], baseline), /without a comparable baseline/);
  }
});
