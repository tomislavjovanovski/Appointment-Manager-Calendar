import { useEffect, useReducer } from 'react';
import type { Appointment } from '@/types/appointment';

const scheduled = (appointment: Appointment) =>
  appointment.status == null || appointment.status === 'scheduled';

export function useSchedulerClock(appointments: readonly Appointment[], stepMinutes: number) {
  const [, tick] = useReducer(value => value + 1, 0);
  const now = Date.now();

  useEffect(() => {
    let timer: number | undefined;
    const update = () => {
      if (!document.hidden) tick();
      schedule();
    };
    const schedule = () => {
      window.clearTimeout(timer);
      if (document.hidden) return;
      const time = Date.now();
      const nextDay = new Date(time);
      nextDay.setHours(24, 0, 0, 0);
      const step = Math.max(1, stepMinutes || 15) * 60_000;
      const midnight = new Date(time).setHours(0, 0, 0, 0);
      // Slots remain bookable at their exact start, unlike appointment ends.
      const elapsed = time - midnight;
      let next = Math.min(nextDay.getTime(), midnight + Math.ceil(elapsed / step) * step + 1);
      for (const appointment of appointments) {
        if (!scheduled(appointment)) continue;
        const start = Date.parse(appointment.startTime);
        const end = Date.parse(appointment.endTime);
        if (start > time && start < next) next = start;
        if (end > time && end < next) next = end;
      }
      timer = window.setTimeout(update, Math.max(100, next - Date.now()));
    };
    schedule();
    document.addEventListener('visibilitychange', update);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, [appointments, stepMinutes]);

  const isCurrentAppointment = (appointment: Appointment) =>
    scheduled(appointment) && Date.parse(appointment.startTime) <= now && now < Date.parse(appointment.endTime);
  return { now, isCurrentAppointment };
}
