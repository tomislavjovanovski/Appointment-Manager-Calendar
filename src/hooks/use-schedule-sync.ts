import { useEffect, useLayoutEffect, useRef, type Dispatch, type SetStateAction } from 'react';
import {
  getScheduleRevision, readUpdatedAppointments, readUpdatedSettings, type ScheduleRevision,
} from '@/lib/storage';
import type { Appointment, AppointmentSettings } from '@/types/appointment';

interface ScheduleReceiver {
  onAppointments: (appointments: Appointment[]) => void;
  onSettings: (settings: AppointmentSettings) => void;
}

export interface ScheduleSyncOptions extends ScheduleReceiver {
  enabled: boolean;
  onError?: (error: unknown) => void;
}

const receivers = new Set<ScheduleReceiver & { onSaved: (record: Appointment) => void }>();
const interval = 60_000;

export function mergeAppointment(records: Appointment[], saved: Appointment) {
  const index = records.findIndex(record => record.id === saved.id);
  if (index < 0) return [...records, saved];
  const next = records.slice();
  next[index] = saved;
  return next;
}

export function publishSavedAppointment(saved: Appointment) {
  receivers.forEach(receiver => receiver.onSaved(saved));
}

// The grid and agenda also load independently on mount/manual refresh. A slower
// initial response must not overwrite a newer publication for either resource.
export function useScheduleUpdates(
  setAppointments: Dispatch<SetStateAction<Appointment[]>>,
  setSettings: ScheduleReceiver['onSettings'],
) {
  const versions = useRef({ appointments: 0, settings: 0 });
  useEffect(() => {
    const receiver = {
      onSaved(saved: Appointment) {
        versions.current.appointments++;
        setAppointments(records => mergeAppointment(records, saved));
      },
      onAppointments(data: Appointment[]) {
        versions.current.appointments++;
        setAppointments(data);
      },
      onSettings(data: AppointmentSettings) {
        versions.current.settings++;
        setSettings(data);
      },
    };
    receivers.add(receiver);
    return () => { receivers.delete(receiver); };
  }, [setAppointments, setSettings]);
  return versions;
}

export function useScheduleSync(options: ScheduleSyncOptions) {
  const callbacks = useRef(options);
  useLayoutEffect(() => { callbacks.current = options; });
  const applied = useRef<Partial<ScheduleRevision>>({});

  useEffect(() => {
    if (!options.enabled) return;
    let disposed = false;
    let busy = false;
    let timer: number | undefined;
    // Initial calendar reads already run on mount. Keep reconciliation off the startup path.
    let nextCheck = applied.current.appointmentsRevision === undefined ? Date.now() + interval : 0;
    let failures = 0;
    const active = () => !disposed && !document.hidden && navigator.onLine !== false;

    const check = async () => {
      window.clearTimeout(timer);
      if (!active() || busy) return;
      const delay = nextCheck - Date.now();
      if (delay > 0) {
        timer = window.setTimeout(check, delay);
        return;
      }

      busy = true;
      nextCheck = Date.now() + interval;
      try {
        const revision = await getScheduleRevision();
        if (!active()) {
          nextCheck = 0;
          return;
        }
        // Initial reads may predate our first revision. Reconcile each unknown
        // resource once, then acknowledge only successfully delivered changes.
        const updates: Promise<void>[] = [];
        if (revision.appointmentsRevision !== applied.current.appointmentsRevision) {
          updates.push(readUpdatedAppointments().then(data => {
            if (!active()) {
              nextCheck = 0;
              return;
            }
            callbacks.current.onAppointments(data);
            receivers.forEach(receiver => receiver.onAppointments(data));
            applied.current.appointmentsRevision = revision.appointmentsRevision;
          }));
        }
        if (revision.settingsRevision !== applied.current.settingsRevision) {
          updates.push(readUpdatedSettings().then(data => {
            if (!active()) {
              nextCheck = 0;
              return;
            }
            callbacks.current.onSettings(data);
            receivers.forEach(receiver => receiver.onSettings(data));
            applied.current.settingsRevision = revision.settingsRevision;
          }));
        }
        const failed = (await Promise.allSettled(updates)).find(result => result.status === 'rejected');
        if (failed?.status === 'rejected') throw failed.reason;
        failures = 0;
      } catch (error) {
        if (!disposed) {
          console.warn('Schedule sync failed', error);
          if (++failures === 3) callbacks.current.onError?.(error);
        }
      } finally {
        busy = false;
        if (active()) timer = window.setTimeout(check, Math.max(0, nextCheck - Date.now()));
      }
    };

    const reconnect = () => {
      nextCheck = 0;
      void check();
    };
    void check();
    document.addEventListener('visibilitychange', check);
    window.addEventListener('focus', check);
    window.addEventListener('online', reconnect);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('focus', check);
      window.removeEventListener('online', reconnect);
    };
  }, [options.enabled]);
}
