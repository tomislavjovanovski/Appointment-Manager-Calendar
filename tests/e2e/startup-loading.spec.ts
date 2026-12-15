import { test, expect } from '../fixtures/base';
import type { Page, Route } from '@playwright/test';
import { E2E_USER } from '../utils/authHelper';

const MONDAY = '2026-10-26';
const settings = { locale: 'en', startTime: '08:00', endTime: '18:00', workingDays: [1, 2, 3, 4, 5], timeSlotMinutes: 30 };
const patient = {
  id: 'p-alice', firstName: 'Alice', lastName: 'Example', email: 'alice@example.test', phone: '+38970111222',
  createdAt: '2026-01-01T00:00:00.000Z',
};
const appointment = (overrides: Record<string, unknown> = {}) => ({
  id: 'a-alice', patientId: patient.id, patientName: 'Alice Example', title: 'Visit', notes: '', type: 'procedure',
  duration: 30, status: 'scheduled', startTime: new Date(`${MONDAY}T10:00:00`).toISOString(),
  endTime: new Date(`${MONDAY}T10:30:00`).toISOString(), createdAt: '2026-10-01T00:00:00.000Z', ...overrides,
});

async function mockApi(page: Page, appointments: unknown[], directory: (route: Route) => Promise<void> | void) {
  await page.clock.setFixedTime(new Date(`${MONDAY}T09:10:00`));
  await page.route('**/api/settings', (route) => route.fulfill({ json: settings }));
  await page.route('**/api/appointments', (route) => route.fulfill({ json: appointments }));
  await page.route('**/api/patients', directory);
}

test.describe('startup loading', () => {
  test('the login page requests no date-picker, calendar or booking code', async ({ page }) => {
    const urls: string[] = [];
    page.on('request', (request) => urls.push(request.url()));
    await page.route('**/api/auth/me', (route) => route.fulfill({ status: 401, json: { error: 'Authentication required.' } }));
    await page.goto('/');
    await expect(page.getByTestId('login-form')).toBeVisible();
    await page.waitForLoadState('networkidle');
    expect(urls.filter((url) => /x-date-pickers|AppointmentDialog|WeeklyScheduler|MobileAgenda|pages\/Index/.test(url))).toEqual([]);
  });

  test('dashboard code is requested only after the session is confirmed', async ({ page }) => {
    const log: string[] = [];
    page.on('request', (request) => {
      if (/pages\/Index|WeeklyScheduler/.test(request.url())) log.push(request.url().includes('Index') ? 'index-code' : 'scheduler-code');
    });
    let releaseSession: () => void = () => {};
    const pendingSession = new Promise<void>((resolve) => { releaseSession = resolve; });
    await mockApi(page, [], (route) => route.fulfill({ json: [patient] }));
    await page.route('**/api/auth/me', async (route) => {
      await pendingSession;
      log.push('session-confirmed');
      await route.fulfill({ json: { user: E2E_USER, csrfToken: 't' } });
    });
    await page.goto('/');
    await expect(page.getByRole('status')).toBeVisible();
    await page.waitForTimeout(300);
    expect(log).toEqual([]);
    releaseSession();
    await expect(page.getByTestId('rs-wrapper')).toBeVisible();
    expect(log[0]).toBe('session-confirmed');
    expect(log).toEqual(expect.arrayContaining(['index-code', 'scheduler-code']));
    expect(log.filter((entry) => entry === 'index-code')).toHaveLength(1);
    expect(log.filter((entry) => entry === 'scheduler-code')).toHaveLength(1);
  });

  test('the booking dialog loads after the calendar data, opens repeatedly and is requested once', async ({ page }) => {
    const log: string[] = [];
    page.on('request', (request) => {
      if (/WeeklyScheduler/.test(request.url())) log.push('scheduler-code');
      if (/AppointmentDialog/.test(request.url())) log.push('dialog-code');
    });
    page.on('response', (response) => {
      if (response.url().endsWith('/api/appointments')) log.push('appointments');
    });
    await mockApi(page, [appointment()], (route) => route.fulfill({ json: [patient] }));
    await page.goto('/');
    await expect(page.getByTestId('appointment-block')).toBeVisible();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await page.getByTestId('new-appointment-btn').click();
      await expect(page.getByTestId('booking-dialog')).toBeVisible();
      await page.getByTestId('cancel-booking-btn').click();
      await expect(page.getByTestId('booking-dialog')).toBeHidden();
    }
    await page.getByTestId('appointment-block').click();
    await expect(page.getByTestId('booking-dialog')).toBeVisible();
    expect(log.filter((entry) => entry === 'dialog-code')).toHaveLength(1);
    expect(log.indexOf('dialog-code')).toBeGreaterThan(log.indexOf('appointments'));
    expect(log.indexOf('dialog-code')).toBeGreaterThan(log.indexOf('scheduler-code'));
  });

  // Browsers remember a failed module download for that URL, so recovery needs a page reload.
  test('a booking dialog that cannot be downloaded is reported while the calendar stays usable', async ({ page }) => {
    await mockApi(page, [appointment()], (route) => route.fulfill({ json: [patient] }));
    await page.route('**/AppointmentDialog.tsx*', (route) => route.abort());
    await page.goto('/');
    await expect(page.getByTestId('appointment-block')).toBeVisible();
    await page.waitForLoadState('networkidle');
    const message = page.getByText('Unable to open the appointment form. Check your connection and reload the page.');
    // The background load fails silently; the user is told only once they ask for the form.
    await expect(message).toHaveCount(0);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await page.getByTestId('new-appointment-btn').click();
      await expect(message.first()).toBeVisible();
      await expect(page.getByTestId('booking-dialog')).toHaveCount(0);
      await expect(page.getByTestId('rs-wrapper')).toBeVisible();
      await page.getByTestId('appointment-block').click();
      await expect(page.getByTestId('booking-dialog')).toHaveCount(0);
    }

    await page.unroute('**/AppointmentDialog.tsx*');
    await page.reload();
    await expect(page.getByTestId('appointment-block')).toBeVisible();
    await page.getByTestId('new-appointment-btn').click();
    await expect(page.getByTestId('booking-dialog')).toBeVisible();
  });
});

test.describe('desktop calendar and the patient directory', () => {
  test('appointments appear without waiting for the directory; the phone is added when it arrives', async ({ page }) => {
    let releaseDirectory: () => void = () => {};
    const gate = new Promise<void>((resolve) => { releaseDirectory = resolve; });
    await mockApi(page, [appointment()], async (route) => {
      await gate;
      await route.fulfill({ json: [patient] });
    });
    await page.goto('/');
    const block = page.getByTestId('appointment-block');
    await expect(block).toBeVisible();
    await expect(block).toContainText('Alice Example');
    await expect(block).toHaveAttribute('title', /^Alice Example\n/);
    await expect(block).not.toHaveAttribute('title', /Phone unavailable|\+38970111222/);
    releaseDirectory();
    await expect(block).toHaveAttribute('title', /\+38970111222/);
    await expect(block).toContainText('Alice Example');
  });

  test('a directory failure keeps the names and reports the phone as unavailable', async ({ page }) => {
    await mockApi(page, [appointment()], (route) => route.fulfill({ status: 500, json: { error: 'Internal server error.' } }));
    await page.goto('/');
    const block = page.getByTestId('appointment-block');
    await expect(block).toContainText('Alice Example');
    await expect(block).toHaveAttribute('title', /Phone unavailable/);
  });

  test('a stored name that is missing waits for the directory instead of showing a placeholder', async ({ page }) => {
    let releaseDirectory: () => void = () => {};
    const gate = new Promise<void>((resolve) => { releaseDirectory = resolve; });
    await mockApi(page, [appointment({ patientName: undefined })], async (route) => {
      await gate;
      await route.fulfill({ json: [patient] });
    });
    await page.goto('/');
    await expect(page.getByText('Loading scheduler...')).toBeVisible();
    await expect(page.getByTestId('appointment-block')).toHaveCount(0);
    releaseDirectory();
    await expect(page.getByTestId('appointment-block')).toContainText('Alice Example');
    await expect(page.getByTestId('appointment-block')).not.toContainText(/Unknown/);
  });

  test('editing an appointment shows the stored patient and saves it unchanged without the calendar directory', async ({ page }) => {
    let saved: Record<string, unknown> | null = null;
    let releaseDirectory: () => void = () => {};
    const gate = new Promise<void>((resolve) => { releaseDirectory = resolve; });
    await mockApi(page, [appointment()], async (route) => {
      await gate;
      await route.fulfill({ json: [patient] });
    });
    await page.route('**/api/patients/directory?*', (route) => route.fulfill({ json: {
      patients: [{ ...patient, appointmentCount: 1, lastAppointmentAt: null }], page: 1, pageSize: 100, total: 1, totalPages: 1,
      patientsWithVisits: 0, totalAppointments: 0,
    } }));
    await page.route('**/api/appointments/a-alice', (route) => {
      saved = JSON.parse(route.request().postData() ?? '{}');
      return route.fulfill({ json: { ...appointment(), ...saved } });
    });
    await page.goto('/');
    await page.getByTestId('appointment-block').click();
    await expect(page.getByTestId('booking-dialog')).toBeVisible();
    releaseDirectory();
    await expect(page.getByTestId('booking-dialog')).toContainText('Alice Example');
    await page.getByTestId('booking-submit-btn').click();
    await expect.poll(() => saved).not.toBeNull();
    expect(saved).toMatchObject({ patientId: patient.id, patientName: 'Alice Example' });
  });
});
