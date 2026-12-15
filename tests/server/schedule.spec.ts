import { test, expect } from '@playwright/test';
import { promises as fs } from 'fs';
import type { AddressInfo } from 'net';
import path from 'path';
import { createApp } from '../../server/app.js';
import { createDataStore } from '../../server/dataStore.js';
import { login, makeAuth, TEST_EMAIL, TEST_PASSWORD } from './authHelpers';

async function clinic(dataDir: string) {
  const options = {
    dataDir, patientsFile: path.join(dataDir, 'patients.json'),
    appointmentsFile: path.join(dataDir, 'appointments.json'), settingsFile: path.join(dataDir, 'settings.json'),
    googleTokensFile: path.join(dataDir, 'tokens.json'),
  };
  const store = createDataStore(options);
  await store.initialize();
  const patient = await store.createPatient({ firstName: 'Synthetic', lastName: 'Patient' });
  const tomorrow = Date.now() + 86_400_000;
  const visit = (minutes: number) => ({
    patientId: patient.id, title: 'Visit', duration: 30,
    startTime: new Date(tomorrow + minutes * 60000).toISOString(),
    endTime: new Date(tomorrow + (minutes + 30) * 60000).toISOString(),
  });
  return { store, options, visit };
}

test('authenticated revision tracks independent files and detects same-size replacements', async ({}, info) => {
  const { store, options, visit } = await clinic(info.outputPath('clinic'));
  const other = createDataStore(options);
  const harness = await makeAuth({ authDir: info.outputPath('auth') });
  await harness.store.createUser({ email: TEST_EMAIL, password: TEST_PASSWORD });
  const app = createApp({ dataStore: store, dataDir: options.dataDir, auth: harness.auth });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const endpoint = `${url}/api/schedule/revision`;
    expect((await fetch(endpoint)).status).toBe(401);
    const { cookie, csrfToken } = await login(url);
    const headers = { Cookie: cookie, 'X-CSRF-Token': csrfToken!, 'Content-Type': 'application/json' };
    const revision = async () => {
      const response = await fetch(endpoint, { headers: { Cookie: cookie } });
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      return response.json();
    };
    const initial = await revision();
    expect(initial).toEqual({ appointmentsRevision: expect.any(String), settingsRevision: expect.any(String) });
    expect(await revision()).toEqual(initial);
    await other.updateSettings({ practiceName: 'Clinic' });
    const changed = await revision();
    expect(changed.settingsRevision).not.toBe(initial.settingsRevision);
    expect(changed.appointmentsRevision).toBe(initial.appointmentsRevision);

    const post = () => fetch(`${url}/api/appointments`, { method: 'POST', headers, body: JSON.stringify(visit(0)) });
    const results = await Promise.all([post(), post()]);
    expect(results.map((response) => response.status).sort()).toEqual([201, 409]);
    expect(await results.find((response) => response.status === 409)!.json()).toEqual({ error: expect.any(String) });
    expect(await other.getAppointments()).toHaveLength(1);
    const booked = await revision();
    expect(booked.appointmentsRevision).not.toBe(changed.appointmentsRevision);
    expect(booked.settingsRevision).toBe(changed.settingsRevision);

    const file = options.appointmentsFile;
    const fixed = new Date('2020-01-01T00:00:00Z');
    await fs.utimes(file, fixed, fixed);
    const before = await revision();
    await fs.writeFile(`${file}.new`, (await fs.readFile(file, 'utf8')).replace('Visit', 'Check'));
    await fs.utimes(`${file}.new`, fixed, fixed);
    await fs.rename(`${file}.new`, file);
    expect((await revision()).appointmentsRevision).not.toBe(before.appointmentsRevision);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('two stores serialize overlapping moves, cancellations, reactivation and blocks', async ({}, info) => {
  const { store, options, visit } = await clinic(info.outputPath('clinic'));
  const other = createDataStore(options);
  const now = Date.now();
  const conflict = { statusCode: 409 };
  const first = await store.createAppointment(visit(0), now);
  const second = await other.createAppointment(visit(30), now);
  await expect(store.updateAppointment(first.id, visit(15), now)).rejects.toMatchObject(conflict);
  expect((await other.getAppointments())[0]).toEqual(first);
  await other.updateAppointment(second.id, { status: 'cancelled' }, now);
  await store.updateAppointment(first.id, visit(15), now);
  await expect(other.updateAppointment(second.id, { status: 'scheduled' }, now)).rejects.toMatchObject(conflict);

  const results = await Promise.allSettled([
    store.createAppointment(visit(60), now),
    other.createAppointment(visit(75), now),
  ]);
  expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
  expect(results.find((result) => result.status === 'rejected')).toMatchObject({ reason: conflict });
  expect(await store.getAppointments()).toHaveLength(3);
  await expect(other.updateSettings({ blockedSlots: [visit(70)] })).rejects.toMatchObject(conflict);
  await other.updateSettings({ blockedSlots: [visit(120)] });
  await expect(store.createAppointment(visit(110), now)).rejects.toMatchObject(conflict);
  await expect(store.updateAppointment(first.id, visit(120), now)).rejects.toMatchObject(conflict);

  const historic = await store.createAppointment(visit(-3000));
  await other.createAppointment(visit(-3000));
  await expect(store.updateAppointment(historic.id, { notes: 'Correction', status: 'completed' }, now))
    .resolves.toMatchObject({ notes: 'Correction', status: 'completed' });
});
