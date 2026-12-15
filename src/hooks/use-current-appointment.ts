import { useEffect, useState } from 'react';
import type { Appointment } from '@/types/appointment';

export function useCurrentAppointment(appointments: readonly Appointment[]) {
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    const update = () => setNow(Date.now());
    update();
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, [appointments]);

  useEffect(() => {
    const nextBoundary = appointments.reduce((next, appointment) => {
      if (appointment.status != null && appointment.status !== 'scheduled') return next;
      return [appointment.startTime, appointment.endTime].reduce((nearest, time) => {
        const boundary = Date.parse(time);
        return boundary > now ? Math.min(nearest, boundary) : nearest;
      }, next);
    }, now + 60_000);
    const timeout = window.setTimeout(() => setNow(Date.now()), Math.max(0, nextBoundary - Date.now()));
    return () => window.clearTimeout(timeout);
  }, [appointments, now]);

  return (appointment: Appointment) =>
    (appointment.status == null || appointment.status === 'scheduled') &&
    Date.parse(appointment.startTime) <= now &&
    now < Date.parse(appointment.endTime);
}
