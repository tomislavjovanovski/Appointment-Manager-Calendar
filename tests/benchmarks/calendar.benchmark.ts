import { test, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { preview } from 'vite';
import { PATIENTS } from '../test-data/seed';
import { E2E_USER } from '../utils/authHelper';

const origin = 'http://127.0.0.1:4173';
const iterations = Number(process.env.BENCHMARK_ITERATIONS ?? 20);
if (![3, 20].includes(iterations)) throw new Error('Expected 3 or 20 benchmark iterations');
const tail = iterations === 3 ? 'max' : 'p95';
const now = '2026-10-26T09:00:00Z';
const settings = {
  locale: 'en', startTime: '08:00', endTime: '18:00', workingDays: [1, 2, 3, 4, 5], timeSlotMinutes: 30,
};

function dataset(size: number) {
  const patients = Array.from({ length: size }, (_, i) => ({
    ...PATIENTS.alice, id: `p${i}`, firstName: i === size - 1 ? 'Alice' : 'Test',
    lastName: `Patient${i}`, phone: '', email: '',
  }));
  const appointments = Array.from({ length: size }, (_, i) => {
    // Keep the visible workload fixed: two full work weeks, then historical visits.
    const day = Math.floor(i / 10);
    const offset = day < 10 ? day + 2 * Math.floor(day / 5) : 9 - day;
    // Pair the first two visits so the finder has a 09:00–10:00 opening.
    const slot = i % 10;
    const start = Date.UTC(2026, 9, 26 + offset, 8, slot === 1 ? 30 : slot * 60);
    return {
      id: `a${i}`, patientId: patients[i].id, patientName: `Test Patient${i}`,
      title: 'Visit', type: 'procedure', duration: 30, notes: '',
      startTime: new Date(start).toISOString(), endTime: new Date(start + 30 * 60_000).toISOString(),
      createdAt: patients[i].createdAt, status: offset < 0 ? 'completed' : 'scheduled',
    };
  });
  return { patients, appointments };
}

// Serve the production bundle and mocks together. Playwright routing would disable
// Chromium's HTTP cache and make the warm navigation misleading.
async function serve(size: number) {
  const { patients, appointments } = dataset(size);
  const responses = new Map(Object.entries({
    '/api/auth/me': { user: E2E_USER, csrfToken: 'benchmark' },
    '/api/google/status': { connected: false },
    '/api/schedule/revision': { appointmentsRevision: 'benchmark', settingsRevision: 'benchmark' },
    '/api/patients/summary': { total: size, newThisMonth: 0 },
    '/api/settings': settings,
    '/api/patients': patients,
    '/api/appointments': appointments,
  }).map(([path, value]) => [path, JSON.stringify(value)]));
  let saved = '';
  const server = await preview({
    configFile: false,
    preview: { host: '127.0.0.1', port: 4173, strictPort: true },
    plugins: [{
      name: 'synthetic-calendar',
      configurePreviewServer(server) {
        server.middlewares.use((req, res, next) => {
          const path = req.url?.split('?')[0] ?? '';
          res.setHeader('Content-Security-Policy', "connect-src 'self'; font-src 'self' data:; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'");
          if (!path.startsWith('/api/')) return next();
          res.setHeader('Content-Type', 'application/json');
          res.setHeader('Cache-Control', 'no-store');
          if (path === '/api/appointments' && req.method === 'POST') {
            let body = '';
            req.on('data', chunk => { body += chunk; });
            req.on('end', () => {
              const created = { ...JSON.parse(body), id: 'saved', createdAt: now };
              saved = JSON.stringify([...appointments, created]);
              res.writeHead(201).end(JSON.stringify(created));
            });
            return;
          }
          const json = req.method === 'GET' && responses.get(path);
          if (!json) return res.writeHead(404).end('{}');
          res.end(path === '/api/appointments' && saved ? saved : json);
        });
      },
    }],
  });
  return { server, reset: () => { saved = ''; } };
}

type Sample = { mode: string; operation: string; ms: number; requests: string[]; wallMs?: number };

// Installed only in the synthetic benchmark, before the application starts.
function installTiming(fixedTime: number) {
  // Playwright's clock also replaces Performance, hiding marks and resource timings.
  window.Date = new Proxy(Date, {
    apply: NativeDate => new NativeDate(fixedTime).toString(),
    construct: (NativeDate, args, target) =>
      Reflect.construct(NativeDate, args.length ? args : [fixedTime], target),
    get: (NativeDate, key, receiver) =>
      key === 'now' ? () => fixedTime : Reflect.get(NativeDate, key, receiver),
  });
  performance.setResourceTimingBufferSize(1000);
  function observe(selector: string, start: number) {
    performance.mark('interaction-start', { startTime: start });
    const check = () => {
      const target = document.querySelector<HTMLElement>(selector);
      if (!target?.getClientRects().length || !target.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) {
        requestAnimationFrame(check);
        return;
      }
      // Allow the frame containing the visible result to be painted.
      requestAnimationFrame(() => performance.mark('interaction-end'));
    };
    requestAnimationFrame(check);
  }
  window.addEventListener('benchmark-arm', event => {
    const { selector, input } = (event as CustomEvent<{ selector: string; input: string }>).detail;
    performance.clearMarks('interaction-start');
    performance.clearMarks('interaction-end');
    window.addEventListener(input, e => observe(selector, e.timeStamp), { capture: true, once: true });
  });
  observe('[data-testid="appointment-block"][data-appointment-id="a2"]', 0);
}

async function journey(page: Page, size: number, samples: Sample[], reset: () => void) {
  await page.addInitScript(installTiming, Date.parse(now));
  const id = (name: string) => page.getByTestId(name);
  const event = (key: string) => page.locator(`[data-testid="appointment-block"][data-appointment-id="${key}"]`);
  const cancel = async () => {
    await id('cancel-booking-btn').click();
    await id('booking-dialog').waitFor({ state: 'hidden' });
  };
  for (const mode of ['cold', 'warm']) {
    const measure = async (operation: string, selector: string, action: () => Promise<void>, input = 'click') => {
      if (input !== 'navigation') {
        await page.evaluate(detail => {
          window.dispatchEvent(new CustomEvent('benchmark-arm', { detail }));
        }, { selector, input });
      }
      const start = performance.now();
      await action();
      await page.waitForFunction(() => performance.getEntriesByName('interaction-end').length > 0, undefined, { timeout: 15_000 });
      const timing = await page.evaluate(() => {
        const from = performance.getEntriesByName('interaction-start')[0].startTime;
        const to = performance.getEntriesByName('interaction-end')[0].startTime;
        const resources = (performance.getEntriesByType('resource') as PerformanceResourceTiming[])
          .filter(r => r.startTime >= from && r.startTime <= to && new URL(r.name).pathname.startsWith('/api/'));
        const post = resources.find(r => r.responseStatus === 201 && new URL(r.name).pathname === '/api/appointments');
        return { from, to, saved: post?.responseEnd, calls: resources.map(r => ({
          at: r.startTime, name: `${r === post ? 'POST' : 'GET'} ${new URL(r.name).pathname}`,
        })) };
      });
      const wallMs = performance.now() - start;
      const { from, to, saved, calls } = timing;
      if (operation === 'Save to POST response') {
        if (saved === undefined || saved < from || saved > to) throw new Error('Missing or invalid POST response timing');
        samples.push({ mode, operation, ms: saved - from, requests: calls.filter(r => r.at <= saved).map(r => r.name) });
        samples.push({ mode, operation: 'Refresh after save', ms: to - saved, requests: calls.filter(r => r.at > saved).map(r => r.name) });
      } else {
        samples.push({ mode, operation, ms: to - from, wallMs, requests: calls.map(r => r.name) });
      }
    };
    await measure('Calendar load', '', async () => {
      await page.goto(origin, { waitUntil: 'domcontentloaded' });
    }, 'navigation');
    await measure('Next week', '[data-appointment-id="a52"]', async () => {
      await page.getByRole('button', { name: 'Next week', exact: true }).click();
    });
    await page.getByRole('button', { name: 'Previous week', exact: true }).click();
    await event('a2').waitFor();
    await measure('New appointment', '[data-testid="patient-first-name"]:enabled', async () => {
      await id('new-appointment-btn').click();
    });
    await page.locator('[data-testid="available-starts"][aria-busy="false"]').waitFor();
    await cancel();
    await measure('Existing appointment', '[data-testid="appointment-notes"]', async () => {
      await event('a2').click();
    });
    await cancel();
    const result = id('find-available-result').first();
    await measure('Find available', '[data-testid="find-available-result"]', async () => {
      await id('find-available-btn').click();
    });
    await result.click();
    await page.locator('[data-testid="available-starts"][aria-busy="false"]').waitFor();
    await measure('Patient search', `[data-testid="patient-name-match-p${size - 1}"]`, async () => {
      await id('patient-first-name').fill('Alice');
    }, 'input');
    await id(`patient-name-match-p${size - 1}`).click();
    await measure('Save to POST response', '[data-testid="appointment-block"][data-appointment-id="saved"]', async () => {
      await id('booking-submit-btn').click();
    });
    await id('booking-dialog').waitFor({ state: 'hidden' });
    reset();
  }
}

function percentiles(values: number[]) {
  values.sort((a, b) => a - b);
  return { p50: values[Math.ceil(values.length * .5) - 1], p95: values[Math.ceil(values.length * .95) - 1] };
}

for (const size of [1000, 5000, 20000]) {
  test(`${size} synthetic appointments`, async ({ browser }) => {
    const { server, reset } = await serve(size);
    const samples: Sample[] = [];
    try {
      for (let i = 0; i < iterations; i++) {
        const page = await browser.newPage();
        try {
          await journey(page, size, samples, reset);
        } finally {
          await page.close();
        }
      }
    } finally {
      await server.close();
    }
    const summary = samples.slice(0, samples.length / iterations).map(({ mode, operation }) => {
      const group = samples.filter(s => s.mode === mode && s.operation === operation);
      return { mode, operation, ms: percentiles(group.map(s => s.ms)), requests: percentiles(group.map(s => s.requests.length)) };
    });
    mkdirSync('benchmark-results', { recursive: true });
    writeFileSync(`benchmark-results/${size}.json`, JSON.stringify({
      timingVersion: 2, size, iterations, chromium: browser.version(), commit: process.env.BENCHMARK_SHA ?? process.env.GITHUB_SHA, summary, samples,
    }, null, 2));
    const report = [
      `### ${size} appointments (${iterations} paired runs)`,
      `| Run | Interaction | p50 ms | ${tail} ms | p50 API calls | ${tail} API calls |`,
      '|---|---|---:|---:|---:|---:|',
      ...summary.map(({ mode, operation, ms, requests }) =>
        `| ${mode} | ${operation} | ${ms.p50.toFixed(1)} | ${ms.p95.toFixed(1)} | ${requests.p50} | ${requests.p95} |`),
      '', '',
    ].join('\n');
    console.log(report);
  });
}
