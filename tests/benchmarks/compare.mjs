import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function change(before, after) {
  if (![before, after].every(value => Number.isFinite(value) && value >= 0)) {
    throw new Error('Invalid benchmark timing');
  }
  if (!before) return 'No baseline';
  const percent = (after - before) / before * 100;
  const label = percent > 5 ? 'Slower' : percent < -5 ? 'Faster' : 'Stable';
  return `${label} (${percent > 0 ? '+' : ''}${percent.toFixed(1)}%)`;
}

export function compare(current, previous) {
  const rows = [];
  const warm = new Map();
  const counts = { Faster: 0, Stable: 0, Slower: 0 };
  for (const data of current) {
    const base = previous.find(item => item.timingVersion === data.timingVersion &&
      item.size === data.size && item.iterations === data.iterations &&
      item.chromium === data.chromium);
    for (const row of data.summary) {
      const old = base?.summary.find(item => item.mode === row.mode && item.operation === row.operation);
      const timing = key => {
        const ms = row.ms[key].toFixed(1);
        return old ? `${old.ms[key].toFixed(1)} → ${ms} ms · ${change(old.ms[key], row.ms[key])}` : `${ms} ms`;
      };
      const trend = old ? change(old.ms.p50, row.ms.p50).split(' ')[0] : null;
      if (trend && Object.hasOwn(counts, trend)) counts[trend]++;
      if (row.mode === 'warm') {
        if (!warm.has(row.operation)) warm.set(row.operation, new Map());
        const delta = trend ? change(old.ms.p50, row.ms.p50).split(' ')[1] : '';
        const indicator = trend === 'Slower' ? '🔴' : trend === 'Faster' ? '🟢' : '';
        warm.get(row.operation).set(data.size, `${indicator} ${Math.round(row.ms.p50)} ms ${delta}`.trim());
      }
      const calls = row.requests?.p50;
      const lastCalls = old?.requests?.p50;
      const api = lastCalls !== undefined && calls !== lastCalls ? `${lastCalls} → ${calls}` : calls ?? '—';
      rows.push(`| ${data.size} | ${row.mode} | ${row.operation} | ${timing('p50')} | ${timing('p95')} | ${api} |`);
    }
  }
  const compared = counts.Faster + counts.Stable + counts.Slower;
  return [
    `### ${current[0].commit.slice(0, 8)}${previous.length ? ` vs ${previous[0].commit.slice(0, 8)}` : ''}`,
    compared ? `**Median:** ${counts.Faster} faster · ${counts.Stable} stable · ${counts.Slower} slower` : '',
    compared < rows.length ? `${rows.length - compared} measurements without a comparable baseline.` : '',
    '',
    `| Warm median | ${current.map(data => data.size.toLocaleString('en-US')).join(' | ')} |`,
    `|---|${'---:|'.repeat(current.length)}`,
    ...Array.from(warm, ([name, values]) => `| ${name} | ${current.map(data => values.get(data.size) ?? '—').join(' | ')} |`),
    '', '<details><summary>All timings and API requests</summary>', '',
    `| Appointments | Run | Interaction | Median (p50) | ${current[0].iterations === 3 ? 'Max (3 samples)' : 'Tail (p95)'} | API calls (p50) |`,
    '|---:|---|---|---:|---:|---:|', ...rows, '', '</details>', '',
  ].join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const read = path => JSON.parse(readFileSync(path, 'utf8'));
  const load = (dir, sha) => [1000, 5000, 20000].map(size =>
    read(`${dir}/calendar-benchmarks-${sha}-${size}/${size}.json`));
  const { GITHUB_EVENT_PATH, GITHUB_SHA, PREVIOUS_RUN, GITHUB_SERVER_URL, GITHUB_REPOSITORY } = process.env;
  const { commits } = read(GITHUB_EVENT_PATH);
  let previous = PREVIOUS_RUN ? load('previous', process.env.PREVIOUS_SHA) : [];
  console.log('## Calendar performance\n\nPrevious → current. Lower is better. Within ±5% is stable.\n');
  if (PREVIOUS_RUN) console.log(`[Previous successful run](${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${PREVIOUS_RUN})\n`);
  for (const { id } of commits?.length ? commits : [{ id: GITHUB_SHA }]) {
    const current = load('results', id);
    console.log(compare(current, previous));
    previous = current;
  }
}
