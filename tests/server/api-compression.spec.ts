import { test, expect } from '@playwright/test';
import { promises as fs } from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { gunzipSync } from 'zlib';
import type { AddressInfo } from 'net';
import { createDataStore } from '../../server/dataStore.js';
import { createApp } from '../../server/app.js';
import { makeAuth, login, TEST_EMAIL, TEST_PASSWORD } from './authHelpers';

// fetch() transparently decodes bodies, so raw bytes and headers are read with http.request instead.
function rawRequest(url: string, headers: Record<string, string>, method = 'GET', body?: string) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
    const request = http.request(url, { method, headers }, (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks) }));
    });
    request.on('error', reject);
    request.end(body);
  });
}

test('API JSON is gzipped only when the client allows it and the data is unchanged', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clinic-compression-'));
  const options = {
    dataDir: dir, patientsFile: path.join(dir, 'patients.json'), appointmentsFile: path.join(dir, 'appointments.json'),
    settingsFile: path.join(dir, 'settings.json'), googleTokensFile: path.join(dir, 'tokens.json'),
  };
  const store = createDataStore(options);
  const authHarness = await makeAuth();
  await authHarness.store.createUser({ email: TEST_EMAIL, password: TEST_PASSWORD });
  await store.initialize();
  const patient = await store.createPatient({ firstName: 'Compression', lastName: 'Test' });
  const start = Date.UTC(2026, 0, 5, 8);
  const appointments = Array.from({ length: 3000 }, (_, index) => ({
    id: `a${index}`, patientId: patient.id, patientName: 'Compression Test', title: 'Visit — Žељко',
    startTime: new Date(start + index * 3_600_000).toISOString(), endTime: new Date(start + index * 3_600_000 + 1_800_000).toISOString(),
    duration: 30, type: 'procedure', status: 'completed', notes: 'Нотација', createdAt: '2026-01-01T00:00:00.000Z',
  }));
  await fs.writeFile(options.appointmentsFile, JSON.stringify(appointments));
  const app = createApp({ dataStore: store, dataDir: dir, auth: authHarness.auth });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const { cookie, csrfToken } = await login(url);
    const get = (endpoint: string, acceptEncoding?: string) =>
      rawRequest(`${url}${endpoint}`, { Cookie: cookie, ...(acceptEncoding === undefined ? {} : { 'Accept-Encoding': acceptEncoding }) });

    const plain = await get('/api/appointments');
    expect(plain.status).toBe(200);
    expect(plain.headers['content-encoding']).toBeUndefined();
    expect(plain.headers['content-type']).toBe('application/json; charset=utf-8');
    expect(plain.headers.vary).toMatch(/Accept-Encoding/i);
    const expected = JSON.parse(plain.body.toString('utf8'));
    expect(expected).toEqual(appointments);

    const zipped = await get('/api/appointments', 'gzip, deflate, br');
    expect(zipped.status).toBe(200);
    expect(zipped.headers['content-encoding']).toBe('gzip');
    expect(zipped.headers['content-type']).toBe('application/json; charset=utf-8');
    expect(zipped.headers.vary).toMatch(/Accept-Encoding/i);
    expect(zipped.headers['cache-control']).toBe('no-store');
    expect(Number(zipped.headers['content-length'])).toBe(zipped.body.length);
    expect(zipped.body.length).toBeLessThan(plain.body.length / 5);
    expect(gunzipSync(zipped.body).toString('utf8')).toBe(plain.body.toString('utf8'));

    for (const header of ['identity', 'br', 'deflate', 'gzip;q=0', 'gzip;q=0, *;q=0', '']) {
      const response = await get('/api/appointments', header);
      expect(response.headers['content-encoding'], `Accept-Encoding: "${header}"`).toBeUndefined();
      expect(JSON.parse(response.body.toString('utf8'))).toEqual(expected);
    }
    expect((await rawRequest(`${url}/api/appointments`, { Cookie: cookie })).headers['content-encoding']).toBeUndefined();
    for (const header of ['*', 'gzip;q=0.5', 'GZIP', 'br, gzip;q=0.1']) {
      const response = await get('/api/appointments', header);
      expect(response.headers['content-encoding'], `Accept-Encoding: "${header}"`).toBe('gzip');
      expect(JSON.parse(gunzipSync(response.body).toString('utf8'))).toEqual(expected);
    }

    // Small bodies, errors and unauthenticated responses stay plain JSON.
    const health = await get('/api/health', 'gzip');
    expect(health.headers['content-encoding']).toBeUndefined();
    expect(JSON.parse(health.body.toString('utf8'))).toEqual({ ok: true });
    const missing = await get('/api/unknown', 'gzip');
    expect(missing.status).toBe(404);
    expect(missing.headers['content-type']).toBe('application/json; charset=utf-8');
    expect(missing.headers['content-encoding']).toBeUndefined();
    expect(JSON.parse(missing.body.toString('utf8'))).toEqual({ error: 'Not found.' });
    const anonymous = await rawRequest(`${url}/api/appointments`, { 'Accept-Encoding': 'gzip' });
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers['content-encoding']).toBeUndefined();
    expect(anonymous.headers['content-type']).toMatch(/application\/json/);

    // Compressed responses do not change what is stored: writes are plain JSON files with the same semantics.
    const future = Date.now() + 86_400_000;
    const created = await rawRequest(`${url}/api/appointments`, {
      Cookie: cookie, 'X-CSRF-Token': csrfToken!, 'Content-Type': 'application/json', 'Accept-Encoding': 'gzip',
    }, 'POST', JSON.stringify({
      patientId: patient.id, title: 'New', startTime: new Date(future).toISOString(), endTime: new Date(future + 1_800_000).toISOString(),
      duration: 30, type: 'procedure', status: 'scheduled',
    }));
    expect(created.status).toBe(201);
    expect(created.headers['content-encoding']).toBeUndefined();
    const createdBody = JSON.parse(created.body.toString('utf8'));
    const stored = await fs.readFile(options.appointmentsFile, 'utf8');
    expect(JSON.parse(stored)).toHaveLength(3001);
    expect(JSON.parse(stored).find((item: { id: string }) => item.id === createdBody.id)).toEqual(createdBody);
    const refreshed = JSON.parse(gunzipSync((await get('/api/appointments', 'gzip')).body).toString('utf8'));
    expect(refreshed).toEqual(JSON.parse(stored));

    const headers = { Cookie: cookie, 'X-CSRF-Token': csrfToken!, 'Content-Type': 'application/json' };
    const expired = Date.now() - 60_000;
    const past = { startTime: new Date(expired).toISOString(), endTime: new Date(expired + 1_800_000).toISOString() };
    const rejected = await rawRequest(`${url}/api/appointments`, headers, 'POST',
      JSON.stringify({ ...past, patientId: patient.id, title: 'Late booking', duration: 30, type: 'procedure' }));
    expect(rejected.status).toBe(400);
    expect(rejected.body.toString()).toContain('in the past');
    const moved = await rawRequest(`${url}/api/appointments/${createdBody.id}`, headers, 'PUT', JSON.stringify(past));
    expect(moved.status).toBe(400);
    expect(await fs.readFile(options.appointmentsFile, 'utf8')).toEqual(stored);
    const notes = await rawRequest(`${url}/api/appointments/a0`, headers, 'PUT', JSON.stringify({ notes: 'Correction' }));
    expect(notes.status).toBe(200);
    expect(JSON.parse(notes.body.toString())).toMatchObject({ notes: 'Correction', startTime: appointments[0].startTime });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(dir, { recursive: true, force: true });
    await fs.rm(authHarness.dir, { recursive: true, force: true });
  }
});
