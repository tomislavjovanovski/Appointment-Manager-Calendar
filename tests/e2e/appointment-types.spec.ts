import { test, expect } from '../fixtures/base';
import { PATIENTS } from '../test-data/seed';
import type { AppointmentSettings } from '../../src/types/appointment';
import { getAppointmentType, getAppointmentTypes, appointmentTypeLabel, getAppointmentTypeDuration } from '../../src/lib/appointmentTypes';
import { addDays } from 'date-fns';
import { E2E_USER } from '../utils/authHelper';

test('type resolution preserves translations and supports custom names, colors and durations', () => {
  const settings = {
    appointmentTypes: { procedure: { color: '#123456' }, 'custom-test': { name: 'Custom', color: '#654321' } },
    appointmentTypeDurations: { 'custom-test': 90 as const },
  };
  const translate = (key: string) => `translated:${key}`;
  expect(Object.keys(getAppointmentTypes(settings))).toHaveLength(7);
  expect(appointmentTypeLabel(getAppointmentType('procedure', settings), translate)).toBe('translated:appointment.types.procedure');
  expect(getAppointmentType('procedure', settings).color).toBe('#123456');
  expect(appointmentTypeLabel(getAppointmentType('custom-test', settings), translate)).toBe('Custom');
  expect(getAppointmentTypeDuration('custom-test', settings)).toBe(90);
  expect(getAppointmentTypeDuration('custom-without-duration', settings)).toBe(30);
  expect(getAppointmentType('unknown', settings)).toEqual({ name: 'unknown', color: '#64748b' });
});

test('a remote booking invalidates an open slot without discarding patient input', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-10-26T09:10:00') });
  let booked = false;
  let checks = 0;
  let reads = 0;
  await page.route('**/api/schedule/revision', (route) => {
    checks++;
    return route.fulfill({ json: { appointmentsRevision: booked ? '2' : '1', settingsRevision: '1' } });
  });
  await page.route('**/api/settings', (route) => route.fulfill({ json: {
    locale: 'en', startTime: '08:00', endTime: '18:00', workingDays: [1, 2, 3, 4, 5], timeSlotMinutes: 30,
  } }));
  await page.route('**/api/patients', (route) => route.fulfill({ json: [PATIENTS.alice] }));
  await page.route('**/api/appointments', (route) => {
    reads++;
    return route.fulfill({ json: booked ? [{
      id: 'remote', patientId: PATIENTS.alice.id, patientName: 'Alice Thornton', title: 'Remote',
      startTime: new Date('2026-10-26T11:00:00').toISOString(), endTime: new Date('2026-10-26T11:30:00').toISOString(),
      type: 'procedure', duration: 30, status: 'scheduled',
    }] : [] });
  });
  await page.goto('/');
  await page.locator('[data-slot-day="1"][data-slot-time="11:00"]').click();
  await page.getByTestId('patient-first-name').fill('Draft');
  const save = page.getByTestId('booking-submit-btn');
  await expect(save).toBeEnabled();
  const before = reads;
  await page.clock.fastForward(61_000);
  await expect.poll(() => reads).toBeGreaterThan(before);
  await page.waitForLoadState('networkidle');
  const after = reads;
  await page.clock.fastForward(61_000);
  await expect.poll(() => checks).toBeGreaterThanOrEqual(2);
  booked = true;
  await page.clock.fastForward(61_000);
  await expect(save).toBeDisabled();
  await expect(page.getByTestId('patient-first-name')).toHaveValue('Draft');
  await expect(page.getByTestId('appointment-block')).toHaveCount(1);
  expect(reads).toBe(after + 1);
});

test('reads started after an appointment update do not reuse an older in-flight response', async ({ page }) => {
  await page.route('**/api/settings', (route) => route.fulfill({ json: {
    locale: 'en', startTime: '08:00', endTime: '18:00', workingDays: [1, 2, 3, 4, 5],
  } }));
  await page.route('**/api/patients', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/appointments', (route) => route.fulfill({ json: [] }));
  await page.goto('/');
  await expect(page.getByTestId('scheduler-grid')).toBeVisible();
  await page.waitForLoadState('networkidle');

  let reads = 0;
  let releaseOld: () => void = () => {};
  let releaseFresh: () => void = () => {};
  const oldGate = new Promise<void>((resolve) => { releaseOld = resolve; });
  const freshGate = new Promise<void>((resolve) => { releaseFresh = resolve; });
  await page.route('**/api/appointments', async (route) => {
    reads += 1;
    const read = reads;
    if (read === 1) await oldGate;
    else await freshGate;
    await route.fulfill({ json: [{ id: read === 1 ? 'old' : 'updated' }] });
  });
  await page.route('**/api/appointments/example', (route) => route.fulfill({ json: { id: 'updated' } }));
  const result = page.evaluate(async () => {
    const path = '/src/lib/storage.ts';
    const { appointmentsStorage } = await import(/* @vite-ignore */ path);
    const old = appointmentsStorage.getAll();
    await appointmentsStorage.update('example', { notes: 'Updated' });
    const fresh = appointmentsStorage.getAll();
    const oldResult = await old;
    const shared = appointmentsStorage.getAll();
    document.documentElement.dataset.sharedReadStarted = 'true';
    return [oldResult, await fresh, await shared].map((records) => records[0].id);
  });
  await expect.poll(() => reads).toBe(2);
  releaseOld();
  await expect(page.locator('html')).toHaveAttribute('data-shared-read-started', 'true');
  expect(reads).toBe(2);
  releaseFresh();
  expect(await result).toEqual(['old', 'updated', 'updated']);
});

test('dashboard header and sidebar remain in place while the calendar loads', async ({ page }) => {
  let releaseAuth: () => void = () => {};
  let releaseAppointments: () => void = () => {};
  const authGate = new Promise<void>((resolve) => { releaseAuth = resolve; });
  const appointmentsGate = new Promise<void>((resolve) => { releaseAppointments = resolve; });
  await page.route('**/api/auth/me', async (route) => {
    await authGate;
    await route.fulfill({ json: { user: E2E_USER, csrfToken: 'e2e-csrf-token' } });
  });
  await page.route('**/api/settings', (route) => route.fulfill({ json: {
    locale: 'en', startTime: '08:00', endTime: '18:00', workingDays: [1, 2, 3, 4, 5],
  } }));
  await page.route('**/api/patients', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/appointments', async (route) => {
    await appointmentsGate;
    await route.fulfill({ json: [] });
  });
  await page.goto('/');
  await expect(page.getByTestId('workspace-loading')).toBeVisible();
  await expect(page.getByTestId('desktop-sidebar')).toHaveCount(0);
  releaseAuth();

  const header = page.getByTestId('dashboard-header');
  const sidebar = page.getByTestId('desktop-sidebar');
  const nav = header.getByTestId('nav-scheduler');
  await expect(header).toBeVisible();
  await expect(sidebar).toBeVisible();
  await expect(page.getByTestId('rs-wrapper')).toHaveCount(0);
  const before = await nav.boundingBox();
  const logo = await header.getByRole('heading', { level: 2 }).boundingBox();
  expect(before!.x).toBeGreaterThan(logo!.x + logo!.width);
  await header.evaluate((element) => element.setAttribute('data-test-stable', 'header'));
  await sidebar.evaluate((element) => element.setAttribute('data-test-stable', 'sidebar'));
  releaseAppointments();
  await expect(page.getByTestId('rs-wrapper')).toBeVisible();
  await expect(header).toHaveAttribute('data-test-stable', 'header');
  await expect(sidebar).toHaveAttribute('data-test-stable', 'sidebar');
  const after = await nav.boundingBox();
  expect(Math.abs(after!.x - before!.x)).toBeLessThan(1);

  for (const width of [1024, 768]) {
    await page.setViewportSize({ width, height: 900 });
    const headerBox = await header.boundingBox();
    const buttonBox = await header.getByTestId('new-appointment-btn').boundingBox();
    expect(Math.abs(headerBox!.x + headerBox!.width - buttonBox!.x - buttonBox!.width)).toBeLessThan(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
});

test('calendar keeps overlapping and adjacent-week appointments when navigating', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-10-26T09:10:00'));
  await page.route('**/api/settings', (route) => route.fulfill({ json: {
    locale: 'en', startTime: '08:00', endTime: '18:00', workingDays: [1, 2, 3, 4, 5], timeSlotMinutes: 30,
  } }));
  await page.route('**/api/patients', (route) => route.fulfill({ json: [] }));
  const record = (id: string, start: string, end: string) => ({
    id, patientId: id, patientName: id, title: id, notes: '', type: 'procedure', duration: 30,
    status: 'scheduled', startTime: new Date(start).toISOString(), endTime: new Date(end).toISOString(),
    createdAt: new Date(start).toISOString(),
  });
  await page.route('**/api/appointments', (route) => route.fulfill({ json: [
    record('overlap', '2026-10-25T23:30:00', '2026-10-26T08:30:00'),
    record('this-week', '2026-10-26T10:00:00', '2026-10-26T10:30:00'),
    record('next-week', '2026-11-02T10:00:00', '2026-11-02T10:30:00'),
  ] }));
  await page.goto('/');
  const event = (id: string) => page.locator(`[data-testid="appointment-block"][data-appointment-id="${id}"]`);
  const overlap = page.getByRole('button', { name: /overlap — Procedure/ });
  await expect(overlap).toBeVisible();
  await expect(event('this-week')).toBeVisible();
  await expect(event('next-week')).toHaveCount(0);
  await page.getByRole('button', { name: 'Next week', exact: true }).click();
  await expect(event('next-week')).toBeVisible();
  await expect(event('this-week')).toHaveCount(0);
  await page.getByRole('button', { name: 'Previous week', exact: true }).click();
  await expect(overlap).toBeVisible();
  await expect(event('this-week')).toBeVisible();
});

for (const mobile of [false, true]) {
  test(`automatically searches the selected duration on ${mobile ? 'mobile' : 'desktop'}`, async ({ page }) => {
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    await page.clock.setFixedTime(new Date('2026-10-26T09:10:00'));
    let holdSettings = false;
    let settingsHeld = false;
    let releaseSettings: () => void = () => {};
    const settingsGate = new Promise<void>((resolve) => { releaseSettings = resolve; });
    await page.route('**/api/settings', async (route) => {
      if (holdSettings) {
        settingsHeld = true;
        await settingsGate;
      }
      await route.fulfill({ json: {
        locale: 'en', startTime: '08:00', endTime: '18:00', workingDays: [1, 2, 3, 4, 5], timeSlotMinutes: 30,
      } });
    });
    await page.route('**/api/patients', (route) => route.fulfill({ json: [PATIENTS.alice] }));
    await page.route('**/api/appointments', (route) => route.fulfill({ json: [] }));
    await page.goto('/');

    const calendar = page.getByTestId(mobile ? 'mobile-agenda' : 'scheduler-grid');
    await calendar.getByTestId('find-available-btn').click();
    const results = page.getByTestId('find-available-result');
    await expect(page.getByTestId('find-available-duration-45')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('find-available-duration-45')).toBeFocused();
    await expect(results).toHaveCount(10);
    await expect(results.first()).toContainText('09:15 – 10:00');
    holdSettings = true;
    await page.getByTestId('find-available-duration-60').click();
    await expect.poll(() => settingsHeld).toBe(true);
    await page.getByTestId('find-available-duration-90').click();
    await expect(page.getByTestId('find-available-duration-90')).toHaveAttribute('aria-pressed', 'true');
    await expect(results).toHaveCount(0);
    holdSettings = false;
    releaseSettings();
    await expect(results.first()).toContainText('09:15 – 10:45');
    await page.getByTestId('find-available-duration-60').click();
    await expect(page.getByTestId('find-available-duration-60')).toHaveAttribute('aria-pressed', 'true');
    await expect(results.first()).toContainText('09:15 – 10:15');
    await results.nth(1).click();
    const booking = page.getByTestId('booking-dialog');
    await expect(booking).toBeVisible();
    await expect(page.getByRole('dialog', { name: 'Find next available' })).toBeHidden();
    await expect.poll(() => page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]')?.querySelector('[data-testid="booking-dialog"]')))).toBe(true);
    await expect(booking.getByTestId('duration-option-60')).toHaveAttribute('aria-pressed', 'true');
    await expect(booking.getByTestId('appointment-start-input')).toHaveValue('26/10/2026 09:30');
    await expect(booking.getByTestId('appointment-end-input')).toHaveValue('26/10/2026 10:30');
    await expect(booking.getByTestId('back-to-available-times')).toHaveCount(0);
    await booking.getByTestId('cancel-booking-btn').click();
    await expect(booking).toBeHidden();
    await expect(page.getByTestId('find-available-results')).toBeHidden();
    const trigger = calendar.getByTestId('find-available-btn');
    await trigger.click();
    await expect(page.getByTestId('find-available-duration-45')).toHaveAttribute('aria-pressed', 'true');
    await expect(results.first()).toContainText('09:15 – 10:00');
    await page.clock.setFixedTime(new Date('2026-10-26T09:16:00'));
    await results.first().click();
    await expect(results.first()).toContainText('09:30 – 10:15');
    await expect(booking).toBeHidden();
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
  });

  test(`free slots open booking with the selected date and time on ${mobile ? 'mobile' : 'desktop'}`, async ({ page }) => {
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    await page.clock.setFixedTime(new Date('2026-10-26T07:00:00'));
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route('**/api/settings', (route) => route.fulfill({ json: {
      locale: 'en', startTime: '08:00', endTime: '18:00', workingDays: [1, 2, 3, 4, 5],
      timeSlotMinutes: 30, defaultAppointmentType: 'procedure', appointmentTypeDurations: { procedure: 45 },
    } }));
    await page.route('**/api/patients', (route) => route.fulfill({ json: [PATIENTS.alice] }));
    await page.route('**/api/appointments', (route) => route.fulfill({ json: [] }));
    await page.goto('/');

    for (const { day, time, end } of [
      { day: 26, time: '10:30', end: '11:15' },
      { day: 27, time: '11:00', end: '11:45' },
    ]) {
      const slot = mobile
        ? page.locator(`[data-testid="mobile-agenda-day"][data-date="2026-10-${day}"]`)
          .getByTestId('mobile-free-slot').filter({ hasText: `${time} -` })
        : page.locator(`[data-slot-day="${day - 25}"][data-slot-time="${time}"]`);
      await slot.click();
      const dialog = page.getByTestId('booking-dialog');
      await expect(dialog).toBeVisible();
      await expect(dialog.getByTestId('appointment-start-input')).toHaveValue(`${day}/10/2026 ${time}`);
      await expect(dialog.getByTestId('appointment-end-input')).toHaveValue(`${day}/10/2026 ${end}`);
      await expect(dialog.getByTestId('duration-option-45')).toHaveAttribute('aria-pressed', 'true');
      await expect(dialog.getByTestId('available-starts').getByRole('button', { name: `${time}, 45 minutes`, exact: true }))
        .toHaveAttribute('aria-pressed', 'true');
      await dialog.getByTestId('cancel-booking-btn').click();
      await expect(dialog).toBeHidden();
    }
    expect(errors).toEqual([]);
  });

  test(`schedule loading failures can be retried on ${mobile ? 'mobile' : 'desktop'}`, async ({ page }) => {
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    await page.clock.setFixedTime(new Date('2026-10-26T09:00:00'));
    let failAppointments = true;
    await page.route('**/api/settings', (route) => route.fulfill({
      json: { locale: 'en', startTime: '08:00', endTime: '18:00', workingDays: [1, 2, 3, 4, 5] },
    }));
    await page.route('**/api/patients', (route) => route.fulfill({ json: [] }));
    await page.route('**/api/appointments', (route) => route.fulfill(failAppointments
      ? { status: 500, json: { error: 'Unavailable' } }
      : { json: [] }));
    await page.goto('/');
    const error = page.getByRole('alert').filter({ hasText: 'Unable to load the schedule' });
    await expect(error).toBeVisible();
    await expect(page.getByTestId(mobile ? 'mobile-free-slot' : 'rs-wrapper')).toHaveCount(0);
    failAppointments = false;
    await error.getByRole('button', { name: 'Retry' }).click();
    await expect(page.getByTestId(mobile ? 'mobile-free-slot' : 'scheduler-grid').first()).toBeVisible();

  });

  test(`keeps the calendar stable while booking and refreshing on ${mobile ? 'mobile' : 'desktop'}`, async ({ page }) => {
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    await page.clock.setFixedTime(new Date('2026-10-26T09:00:00'));
    const records: Record<string, unknown>[] = [];
    let appointmentReads = 0;
    let saved = false;
    let refreshStarted = false;
    let failSettings = false;
    let releaseRefresh: () => void = () => {};
    const refreshGate = new Promise<void>((resolve) => { releaseRefresh = resolve; });
    await page.route('**/api/settings', (route) => route.fulfill(failSettings
      ? { status: 500, json: { error: 'Unavailable' } }
      : { json: {
        locale: 'en', startTime: '08:00', endTime: '18:00', workingDays: [1, 2, 3, 4, 5], timeSlotMinutes: 30,
      } }));
    await page.route('**/api/patients', (route) => route.fulfill({ json: [PATIENTS.alice] }));
    await page.route('**/api/appointments', async (route) => {
      if (route.request().method() === 'POST') {
        const created = { ...route.request().postDataJSON(), id: 'smooth-booking', createdAt: '2026-10-26' };
        records.push(created);
        saved = true;
        await route.fulfill({ status: 201, json: created });
      } else {
        appointmentReads += 1;
        if (saved) {
          refreshStarted = true;
          await refreshGate;
        }
        await route.fulfill({ json: records });
      }
    });
    await page.route('**/api/appointments/smooth-booking', async (route) => {
      records[0] = { ...records[0], ...route.request().postDataJSON() };
      failSettings = true;
      await route.fulfill({ json: records[0] });
    });
    await page.goto('/');
    const calendar = page.getByTestId(mobile ? 'mobile-agenda' : 'scheduler-grid');
    const header = page.getByTestId(mobile ? 'mobile-agenda-controls' : 'calendar-date-controls');
    const findButton = calendar.getByTestId('find-available-btn');
    const grid = mobile ? page.getByTestId('mobile-agenda-day').first() : page.getByTestId('rs-wrapper');
    await expect(grid).toBeVisible();
    await page.waitForLoadState('networkidle');
    await header.evaluate((element) => element.setAttribute('data-test-stable', 'header'));
    await findButton.evaluate((element) => element.setAttribute('data-test-stable', 'find'));
    await grid.evaluate((element) => element.setAttribute('data-test-stable', 'grid'));
    const openBooking = async () => {
      const slot = mobile
        ? calendar.locator('[data-testid="mobile-agenda-day"][data-date="2026-10-26"]').getByTestId('mobile-free-slot').filter({ hasText: '10:30 -' })
        : calendar.locator('[data-slot-day="1"][data-slot-time="10:30"]');
      await slot.click();
      await expect(page.getByTestId('available-starts')).toHaveAttribute('aria-busy', 'false');
    };
    await openBooking();
    await page.waitForLoadState('networkidle');
    const readsBeforeCancel = appointmentReads;
    await page.getByTestId('cancel-booking-btn').click();
    await expect(page.getByTestId('booking-dialog')).toBeHidden();
    await page.waitForLoadState('networkidle');
    expect(appointmentReads).toBe(readsBeforeCancel);
    await expect(header).toHaveAttribute('data-test-stable', 'header');
    await expect(grid).toHaveAttribute('data-test-stable', 'grid');
    await expect(findButton).toHaveAttribute('data-test-stable', 'find');

    await openBooking();
    expect(appointmentReads).toBeGreaterThan(readsBeforeCancel);
    await page.getByTestId('patient-first-name').fill('Alice');
    await page.getByTestId(`patient-name-match-${PATIENTS.alice.id}`).click();
    await page.getByTestId('booking-submit-btn').click();
    await expect.poll(() => refreshStarted).toBe(true);
    await expect(page.getByTestId('booking-dialog')).toBeHidden();
    await expect(header).toHaveAttribute('data-test-stable', 'header');
    await expect(grid).toHaveAttribute('data-test-stable', 'grid');
    releaseRefresh();
    await expect(calendar.getByTestId(mobile ? 'mobile-appointment' : 'appointment-block').filter({ hasText: 'Alice' })).toBeVisible();
    await expect(header).toHaveAttribute('data-test-stable', 'header');
    await expect(grid).toHaveAttribute('data-test-stable', 'grid');

    await calendar.getByTestId(mobile ? 'mobile-appointment' : 'appointment-block').filter({ hasText: 'Alice' }).click();
    await page.getByTestId('appointment-notes').fill('Updated note');
    await page.getByTestId('booking-submit-btn').click();
    const error = page.getByRole('alert').filter({ hasText: 'Unable to load the schedule' });
    await expect(error).toBeVisible();
    if (!mobile) await expect(findButton).toHaveAttribute('data-test-stable', 'find');
    failSettings = false;
    await error.getByRole('button', { name: 'Retry' }).click();
    await expect(calendar.getByTestId(mobile ? 'mobile-appointment' : 'appointment-block').filter({ hasText: 'Alice' })).toBeVisible();
  });

  test(`a follow-up keeps the patient but not clinical notes on ${mobile ? 'mobile' : 'desktop'}`, async ({ page }) => {
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    await page.clock.setFixedTime(new Date('2026-10-26T09:10:00'));
    let source = {
      id: 'original', patientId: PATIENTS.alice.id, patientName: 'Alice Thornton', type: 'procedure',
      title: 'Original', notes: 'Original notes', duration: 30, status: 'scheduled',
      startTime: new Date('2026-10-26T11:00:00').toISOString(),
      endTime: new Date('2026-10-26T11:30:00').toISOString(), createdAt: '2026-10-01',
    };
    const created: Record<string, unknown>[] = [];
    await page.route('**/api/settings', (route) => route.fulfill({ json: {
      locale: 'en', startTime: '08:00', endTime: '18:00', workingDays: [1, 2, 3, 4, 5], timeSlotMinutes: 30,
    } }));
    await page.route('**/api/patients', (route) => route.fulfill({ json: [PATIENTS.alice] }));
    await page.route('**/api/appointments/original', (route) => {
      source = { ...source, ...route.request().postDataJSON() };
      return route.fulfill({ json: source });
    });
    await page.route('**/api/appointments', (route) => {
      if (route.request().method() === 'POST') {
        created.push({ ...route.request().postDataJSON(), id: 'follow-up' });
        return route.fulfill({ status: 201, json: created[0] });
      }
      return route.fulfill({ json: [source, ...created] });
    });
    await page.goto('/');
    await page.getByTestId(mobile ? 'mobile-appointment' : 'appointment-block').click();
    await page.getByTestId('schedule-next').click();
    const first = page.getByTestId('find-available-result').first();
    await expect(first).toHaveAttribute('data-start', source.endTime);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('appointment-notes')).toHaveValue('Original notes');
    await page.getByTestId('appointment-notes').fill('Saved only on original');
    await page.getByTestId('schedule-next').click();
    await page.getByTestId('confirm-booking-changes').click();
    await page.getByRole('button', { name: '+1 week', exact: true }).click();
    await expect(page.getByTestId('follow-up-from')).toHaveValue('2026-11-02');
    const startTime = new Date('2026-11-02T08:00:00').toISOString();
    await expect(first).toHaveAttribute('data-start', startTime);
    await first.click();
    await expect(page.getByTestId('selected-patient')).toContainText('Alice Thornton');
    await expect(page.getByTestId('appointment-notes')).toHaveValue('');
    await page.getByTestId('booking-submit-btn').click();
    await expect(page.getByTestId('booking-dialog')).toBeHidden();
    expect(source.notes).toBe('Saved only on original');
    expect(created).toEqual([expect.objectContaining({
      patientId: source.patientId, type: 'follow-up', duration: 45, status: 'scheduled', startTime, notes: '',
    })]);
  });

  test(`finds and books the next available duration on ${mobile ? 'mobile' : 'desktop'}`, async ({ page }) => {
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    await page.clock.setFixedTime(new Date('2026-10-26T09:10:00'));
    let failSearch = false;
    let blockedEnd = new Date('2026-10-26T10:30:00');
    let shortFinalDay = false;
    let shortToday = false;
    const records = [{
      id: 'existing', patientId: PATIENTS.alice.id, patientName: 'Alice Thornton', title: 'Booked', notes: '',
      startTime: new Date('2026-10-26T09:15:00').toISOString(), endTime: new Date('2026-10-26T10:00:00').toISOString(),
      type: 'procedure', duration: 45, status: 'scheduled', createdAt: '2026-10-01',
    }];
    await page.route('**/api/settings', (route) => route.fulfill({ json: {
      locale: 'en', startTime: '08:00', endTime: '18:00', workingDays: [1, 2, 3, 4, 5], timeSlotMinutes: 30,
      dailyHours: shortFinalDay ? { 4: { startTime: '08:00', endTime: '09:00' } }
        : shortToday ? { 1: { startTime: '08:00', endTime: '12:00' } } : undefined,
      blockedSlots: [{ id: 'blocked', startTime: new Date('2026-10-26T10:00:00').toISOString(), endTime: blockedEnd.toISOString() }],
    } }));
    await page.route('**/api/patients', (route) => route.fulfill({ json: [PATIENTS.alice] }));
    await page.route('**/api/appointments', async (route) => {
      if (route.request().method() === 'POST') {
        const created = { ...route.request().postDataJSON(), id: 'new', createdAt: '2026-10-26' };
        records.push(created);
        await route.fulfill({ status: 201, json: created });
      } else {
        await route.fulfill(failSearch ? { status: 500, json: { error: 'Unavailable' } } : { json: records });
      }
    });
    await page.goto('/');
    const calendar = page.getByTestId(mobile ? 'mobile-agenda' : 'scheduler-grid');
    await expect(calendar.getByTestId('find-available-btn')).toBeVisible();
    failSearch = true;
    await calendar.getByTestId('find-available-btn').click();
    await expect(page.getByRole('alert').filter({ hasText: 'Unable to search availability' })).toBeVisible();
    failSearch = false;
    await page.getByTestId('find-available-retry').click();
    await page.getByTestId('find-available-duration-60').click();
    await expect(page.getByTestId('find-available-duration-60')).toHaveAttribute('aria-pressed', 'true');
    const results = page.getByTestId('find-available-result');
    await expect(results).toHaveCount(10);
    await expect(results.first()).toContainText('10:30');
    await expect(results.nth(1)).toContainText('10:45');
    await expect(results.last()).toContainText('12:45');
    shortToday = true;
    await page.getByTestId('find-available-duration-90').click();
    await page.getByTestId('find-available-duration-60').click();
    await expect(results).toHaveCount(10);
    await expect(results.nth(2)).toHaveAttribute('data-start', new Date('2026-10-26T11:00:00').toISOString());
    await expect(results.nth(3)).toHaveAttribute('data-start', new Date('2026-10-27T08:00:00').toISOString());
    shortToday = false;
    await page.getByTestId('find-available-duration-90').click();
    await page.getByTestId('find-available-duration-60').click();
    await expect(results).toHaveCount(10);
    blockedEnd = new Date('2026-10-26T11:30:00');
    await results.first().click();
    await expect(page.getByTestId('booking-dialog')).toContainText('Choose an available start time for this duration.');
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    blockedEnd = new Date('2026-10-26T10:30:00');
    await calendar.getByTestId('find-available-btn').click();
    await page.getByTestId('find-available-duration-60').click();
    await expect(results).toHaveCount(10);
    await expect(results.nth(1)).toContainText('10:45');
    await results.nth(1).click();
    await expect(page.getByTestId('duration-option-60')).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('patient-first-name').fill('Alice');
    await page.getByTestId(`patient-name-match-${PATIENTS.alice.id}`).click();
    blockedEnd = new Date('2026-10-26T11:30:00');
    await page.getByTestId('booking-submit-btn').click();
    await expect(page.getByTestId('error-slot-conflict')).toContainText('Choose an available start time for this duration.');
    await expect(page.getByTestId('available-starts')).toHaveAttribute('aria-busy', 'false');
    await expect(page.getByTestId('booking-submit-btn')).toBeDisabled();
    expect(records).toHaveLength(1);
    blockedEnd = new Date('2026-10-26T10:30:00');
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(page.getByTestId('booking-submit-btn')).toBeEnabled();
    await expect(page.getByTestId('selected-patient')).toContainText('Alice Thornton');
    await expect(page.getByTestId('appointment-start-input')).toHaveValue('26/10/2026 10:45');
    await page.getByTestId('booking-submit-btn').click();
    await expect(page.getByTestId('booking-dialog')).toBeHidden();
    expect(records[1].startTime).toBe(new Date('2026-10-26T10:45:00').toISOString());
    expect(records[1].duration).toBe(60);

    blockedEnd = addDays(new Date('2026-10-26T00:00:00'), 60);
    await calendar.getByTestId('find-available-btn').click();
    await page.getByTestId('find-available-duration-60').click();
    await expect(page.getByTestId('find-available-result')).toHaveCount(0);
    await expect(page.getByText('No matching time found in the next 60 days, including today.')).toBeVisible();
    blockedEnd = addDays(new Date('2026-10-26T00:00:00'), 59);
    shortFinalDay = true;
    await page.getByTestId('find-available-duration-90').click();
    await expect(page.getByText('No matching time found in the next 60 days, including today.')).toBeVisible();
    await page.getByTestId('find-available-duration-60').click();
    await expect(results).toHaveCount(1);
    const finalDay = page.getByTestId('find-available-results').getByRole('group', { name: /24 Dec 2026/ });
    await expect(finalDay.locator('legend')).toBeVisible();
    const finalSlot = finalDay.getByTestId('find-available-result');
    await expect(finalSlot).toContainText('08:00 – 09:00');
    await expect(finalSlot).toHaveAttribute('data-start', new Date('2026-12-24T08:00:00').toISOString());
  });
}

for (const mobile of [false, true]) {
  test(`editable appointment types persist and appear throughout ${mobile ? 'mobile' : 'desktop'} UI`, async ({ page }) => {
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    await page.clock.setFixedTime(new Date('2026-10-26T07:00:00'));
    let settings: Partial<AppointmentSettings> = {
      locale: 'en', startTime: '08:00', endTime: '18:00', workingDays: [1, 2, 3, 4, 5], timeSlotMinutes: 30,
    };
    const records = [{
      id: 'existing', patientId: PATIENTS.alice.id, patientName: 'Alice Thornton', title: 'Original title', notes: '',
      startTime: new Date('2026-10-26T10:00:00').toISOString(), endTime: new Date('2026-10-26T10:30:00').toISOString(),
      type: 'procedure', duration: 30, status: 'scheduled', createdAt: '2026-10-01',
    }];
    await page.route('**/api/settings', async (route) => {
      if (route.request().method() === 'PUT') settings = route.request().postDataJSON();
      await route.fulfill({ json: settings });
    });
    await page.route('**/api/patients', (route) => route.fulfill({ json: [PATIENTS.alice] }));
    await page.route('**/api/appointments', async (route) => {
      if (route.request().method() === 'POST') {
        const created = { ...route.request().postDataJSON(), id: 'custom-booking', createdAt: '2026-10-26' };
        records.push(created);
        await route.fulfill({ status: 201, json: created });
      } else {
        await route.fulfill({ json: records });
      }
    });
    await page.goto('/');
    const navigate = async (tab: string) => {
      if (mobile) await page.getByRole('button', { name: 'Open navigation' }).click();
      await (mobile ? page.getByTestId('mobile-sidebar') : page).getByTestId(`nav-${tab}`).click();
    };
    await navigate('settings');
    await page.getByRole('tab', { name: 'Appointments & activities' }).click();
    await page.getByTestId('settings-type-name-procedure').fill('Treatment');
    await page.getByTestId('settings-type-color-procedure').fill('#123456');
    await page.getByTestId('settings-add-type').click();
    const customName = page.locator('[data-testid^="settings-type-name-custom-"]');
    await customName.fill('Implants');
    const customId = (await customName.getAttribute('data-testid'))!.replace('settings-type-name-', '');
    expect(customId).toMatch(/^custom-[0-9a-f]{32}$/);
    await page.getByTestId(`settings-type-color-${customId}`).fill('#abcdef');
    await page.getByTestId(`settings-type-duration-${customId}`).click();
    await page.getByTestId('settings-duration-option-90').click();
    await page.getByTestId(`settings-default-type-${customId}`).click();
    await page.getByTestId('save-settings-btn').click();
    await expect(page.getByText('Settings saved', { exact: true })).toBeVisible();
    expect(settings.appointmentTypes?.[customId]).toEqual({ name: 'Implants', color: '#abcdef' });
    expect(settings.appointmentTypeDurations?.[customId]).toBe(90);
    expect(settings.defaultAppointmentType).toBe(customId);
    expect(records[0].type).toBe('procedure');
    expect(records[0].duration).toBe(30);

    await page.reload();
    const existing = page.getByTestId(mobile ? 'mobile-appointment' : 'appointment-block').filter({ hasText: 'Alice' });
    await expect(existing).toContainText('Treatment');
    if (mobile) await expect(existing.locator(':scope > div').first()).toHaveCSS('background-color', 'rgb(18, 52, 86)');
    if (!mobile) {
      await expect(page.getByTestId('calendar-appointment-type-legend')).toContainText('Implants');
    }

    await existing.click();
    await expect(page.getByTestId('appointment-type-select')).toContainText('Treatment');
    await expect(page.getByTestId('appointment-title-input')).toHaveValue('Original title');
    await page.getByTestId('appointment-history-tab').click();
    await expect(page.getByTestId('patient-history-type')).toHaveText('Treatment');
    await page.getByRole('button', { name: 'Close', exact: true }).click();

    await (mobile ? page.getByRole('button', { name: 'New Appointment', exact: true }) : page.getByTestId('new-appointment-btn')).click();
    await expect(page.getByTestId('appointment-type-select')).toContainText('Implants');
    await expect(page.getByTestId('duration-option-90')).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('available-starts').getByRole('button', { name: '08:00, 90 minutes', exact: true }).click();
    await page.getByTestId('patient-first-name').fill('Alice');
    await page.getByTestId(`patient-name-match-${PATIENTS.alice.id}`).click();
    await page.getByTestId('booking-submit-btn').click();
    await expect(page.getByTestId('booking-dialog')).toBeHidden();
    expect(records[1].type).toBe(customId);
    expect(records[1].duration).toBe(90);
    expect(records[1].title).toBe('Implants');

    await navigate('statistics');
    const customRow = page.getByTestId(`type-row-${customId}`);
    await expect(customRow).toContainText('Implants');
    await expect(customRow.getByTestId('type-count')).toHaveText('1');
    await expect(customRow.getByTestId('type-hours')).toHaveText('1 h 30 min');
    await expect(page.getByTestId('type-row-other')).toHaveCount(0);
    await navigate('settings');
    await page.getByRole('tab', { name: 'Appointments & activities' }).click();
    await expect(page.getByTestId(`settings-type-name-${customId}`)).toHaveValue('Implants');
    await expect(page.getByTestId(`settings-type-color-${customId}`)).toHaveValue('#abcdef');
    await expect(page.getByTestId(`settings-default-type-${customId}`)).toBeChecked();
    if (mobile) expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
}

test('empty names block saving and failed saves retain the editable draft', async ({ page }) => {
  let saves = 0;
  let failSave = true;
  await page.route('**/api/settings', async (route) => {
    if (route.request().method() === 'PUT') {
      saves += 1;
      await route.fulfill(failSave
        ? { status: 500, json: { error: 'Unable to save settings.' } }
        : { json: route.request().postDataJSON() });
    } else {
      await route.fulfill({ json: { locale: 'en', workingDays: [1, 2, 3, 4, 5], startTime: '08:00', endTime: '18:00' } });
    }
  });
  await page.route('**/api/patients', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/appointments', (route) => route.fulfill({ json: [] }));
  await page.goto('/');
  await page.getByTestId('nav-settings').click();
  await page.getByTestId('settings-tab-appointments').click();
  const name = page.getByTestId('settings-type-name-procedure');
  await name.fill('   ');
  await page.getByTestId('save-settings-btn').click();
  await expect(page.getByText('Enter a name for every appointment type.', { exact: true })).toBeVisible();
  expect(saves).toBe(0);
  await name.fill('Treatment');
  await page.getByTestId('save-settings-btn').click();
  await expect(page.getByTestId('toast-error').last()).toContainText('Failed to save settings. Please try again.');
  await expect(name).toHaveValue('Treatment');
  expect(saves).toBe(1);
  failSave = false;
  await page.getByTestId('save-settings-btn').click();
  await expect(page.getByText('Settings saved', { exact: true })).toBeVisible();
  expect(saves).toBe(2);
});
