import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

const source = await readFile(new URL('../../src/lib/appointmentAvailability.ts', import.meta.url), 'utf8');
const exports = {};
const code = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
new Function('exports', code)(exports);

test('booking excludes previous dates and elapsed starts but keeps future choices', () => {
  const today = new Date(2026, 10, 10, 10, 0, 1);
  const yesterday = new Date(2026, 10, 9);
  const tomorrow = new Date(2026, 10, 11);
  const settings = { workingDays: [1, 2, 3], startTime: '09:00', endTime: '12:00' };
  const starts = day => exports.getAvailableStarts(day, 30, settings, [], undefined, today.getTime());
  assert.deepEqual(starts(yesterday), []);
  assert.equal(starts(today)[0].getTime(), new Date(2026, 10, 10, 10, 15).getTime());
  assert.equal(starts(tomorrow)[0].getHours(), 9);
  const durations = exports.getAvailableStartDurations(today, 60, settings, [], undefined, today.getTime());
  assert.equal(durations.has(new Date(2026, 10, 10, 10).getTime()), false);
  assert.equal(durations.get(new Date(2026, 10, 10, 10, 15).getTime()), 60);
});

test('a cancelled visit releases its slot but a replacement occupies it', () => {
  const start = new Date(2026, 9, 26, 9);
  const settings = { workingDays: [1], startTime: '09:00', endTime: '09:30' };
  const visit = { id: 'a', startTime: start.toISOString(), endTime: new Date(2026, 9, 26, 9, 30).toISOString(), status: 'cancelled' };
  assert.deepEqual(exports.getAvailableStarts(start, 30, settings, [visit]), [start]);
  const replacement = { ...visit, id: 'b', status: 'scheduled' };
  assert.deepEqual(exports.getAvailableStarts(start, 30, settings, [visit, replacement]), []);
});

test('availability ignores unrelated history without changing overlaps, exclusions, or local-time boundaries', () => {
  const originalTimezone = process.env.TZ;
  try {
    for (const timezone of ['Europe/Skopje', 'America/Los_Angeles']) {
      process.env.TZ = timezone;
      for (const day of [new Date(2026, 2, 29, 12), new Date(2026, 9, 25, 12)]) {
        const time = (date, hour, minute = 0) => {
          const value = new Date(date);
          value.setHours(hour, minute, 0, 0);
          return value.toISOString();
        };
        const settings = {
          workingDays: [day.getDay()], startTime: '00:00', endTime: '04:00',
          blockedSlots: [{ startTime: time(day, 1, 15), endTime: time(day, 1, 30) }],
        };
        const before = new Date(day);
        before.setDate(before.getDate() - 1);
        const after = new Date(day);
        after.setDate(after.getDate() + 1);
        const appointments = [
          { id: 'old', startTime: time(before, 8), endTime: time(before, 9) },
          { id: 'overnight', startTime: time(before, 23), endTime: time(day, 0, 30) },
          { id: 'edited', startTime: time(day, 2), endTime: time(day, 3) },
          { startTime: time(day, 3), endTime: time(day, 3, 30) },
          { id: 'future', startTime: time(after, 8), endTime: time(after, 9) },
          { id: 'invalid', startTime: 'invalid', endTime: 'invalid' },
        ];
        const occupied = appointments.map((appointment) => ({
          ...appointment,
          start: new Date(appointment.startTime).getTime(),
          end: new Date(appointment.endTime).getTime(),
        }));
        for (const duration of [30, 45, 60, 90, 120]) {
          for (const excludedId of [undefined, 'edited']) {
            const expected = exports.getWorkingTimeSlots(day, settings, duration).filter((start) => {
              const end = new Date(start);
              end.setMinutes(end.getMinutes() + duration);
              return !exports.isBlockedSlot(settings, start, end) && !occupied.some((appointment) =>
                appointment.id !== excludedId && start.getTime() < appointment.end && end.getTime() > appointment.start);
            });
            assert.deepEqual(exports.getAvailableStarts(day, duration, settings, appointments, excludedId), expected);
          }
        }

        const notBefore = new Date(day);
        notBefore.setHours(0, 30, 0, 0);
        const expected = [];
        for (const slot of exports.getWorkingTimeSlots(day, settings)) {
          const slotEnd = slot.getTime() + 15 * 60_000;
          const free = slot >= notBefore && !exports.isBlockedSlot(settings, slot, new Date(slotEnd)) &&
            !occupied.some((appointment) => slot.getTime() < appointment.end && slotEnd > appointment.start);
          const last = expected[expected.length - 1];
          if (free && last?.end.getTime() === slot.getTime()) last.end = new Date(slotEnd);
          else if (free) expected.push({ start: slot, end: new Date(slotEnd) });
        }
        assert.deepEqual(exports.getFreeGaps(day, settings, appointments, notBefore),
          expected.filter((gap) => gap.end.getTime() - gap.start.getTime() >= 30 * 60_000));
      }
    }
  } finally {
    if (originalTimezone === undefined) delete process.env.TZ;
    else process.env.TZ = originalTimezone;
  }
});
