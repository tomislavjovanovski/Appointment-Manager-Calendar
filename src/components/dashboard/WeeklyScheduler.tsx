import { useState, useEffect, useMemo, useRef } from 'react';
import { Scheduler } from '@aldabil/react-scheduler';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Calendar } from '@/components/ui/calendar';
import { CalendarIcon, ChevronDown, ChevronLeft, ChevronRight, Clock, Pencil, RefreshCw, X } from 'lucide-react';
import { addWeeks, endOfWeek, format, isSameDay, startOfWeek } from 'date-fns';
import { Appointment, BlockedSlot, Patient } from '@/types/appointment';
import { appointmentsStorage, patientsStorage, settingsStorage } from '@/lib/storage';
import { getDayHours, isBlockedSlot, parseTimeMinutes } from '@/lib/appointmentAvailability';
import { useToast } from '@/hooks/use-toast';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';
import { useSchedulerClock } from '@/hooks/use-scheduler-clock';
import { useScheduleUpdates } from '@/hooks/use-schedule-sync';
import { appointmentTimes } from '@/lib/documentationReminders';
import { getAppointmentTypes, getAppointmentType, appointmentTypeLabel, appointmentBackgroundColor, darkenHexColor } from '@/lib/appointmentTypes';

const SCHEDULER_ZOOM = 44 / 60;

interface WeeklySchedulerProps {
  onCreateAppointment: (date: Date) => void;
  onAppointmentClick: (appointment: Appointment) => void;
  refreshTrigger?: number;
  blockedSlots?: BlockedSlot[];
  onUnblockSlot?: (slot: BlockedSlot) => Promise<void>;
  documentationReminderIds?: ReadonlySet<string>;
  onAppointmentsChanged?: (saved: Appointment) => void;
}

export function WeeklyScheduler({ onCreateAppointment, onAppointmentClick, refreshTrigger = 0, blockedSlots, onUnblockSlot, documentationReminderIds, onAppointmentsChanged }: WeeklySchedulerProps) {
  const { toast } = useToast();
  const { t, dateFnsLocale, initialSettings } = useI18n();
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [patients, setPatients] = useState<Patient[] | null>(null);
  const [patientsFailed, setPatientsFailed] = useState(false);
  const [draggingEventId, setDraggingEventId] = useState<string | null>(null);
  const [settings, setSettings] = useState<any>(settingsStorage.getCached() ?? initialSettings ?? {
    startTime: '08:00',
    endTime: '18:00',
    timeSlotMinutes: 30
  });
  const [loading, setLoading] = useState(true);
  const hasLoaded = useRef(false);
  const [loadError, setLoadError] = useState(false);
  const [retry, setRetry] = useState(0);
  const versions = useScheduleUpdates(setAppointments, setSettings);

  useEffect(() => {
    if (blockedSlots) setSettings((current: any) => ({ ...current, blockedSlots }));
  }, [blockedSlots]);
  const currentSettings = blockedSlots ? { ...settings, blockedSlots } : settings;
  const step = typeof currentSettings.timeSlotMinutes === 'number' ? currentSettings.timeSlotMinutes : 30;
  const [viewDate, setViewDate] = useState<Date>(() => new Date());

  const weekStart = useMemo(
    () => startOfWeek(viewDate, { weekStartsOn: 1 }),
    [viewDate]
  );
  const weekEnd = useMemo(
    () => endOfWeek(viewDate, { weekStartsOn: 1 }),
    [viewDate]
  );

  const weekRangeLabel = useMemo(
    () =>
      `${format(weekStart, 'd MMM', { locale: dateFnsLocale })} – ${format(weekEnd, 'd MMM yyyy', { locale: dateFnsLocale })}`,
    [weekStart, weekEnd, dateFnsLocale]
  );
  const workingDays = useMemo<number[]>(
    () =>
      Array.isArray(currentSettings.workingDays) && currentSettings.workingDays.length > 0
        ? currentSettings.workingDays
        : [1, 2, 3, 4, 5],
    [currentSettings.workingDays]
  );

  const isWorkingDay = (date: Date) => workingDays.includes(date.getDay());
  const schedulerStyle: React.CSSProperties & { '--calendar-columns': string } = {
    zoom: `var(--scheduler-zoom, ${SCHEDULER_ZOOM})`,
    width: '100%',
    '--calendar-columns': `72px ${[1, 2, 3, 4, 5, 6, 0].map((day) =>
      workingDays.includes(day) ? 'minmax(0, 1fr)' : 'minmax(0, var(--calendar-closed-day-width, 1fr))'
    ).join(' ')}`,
  };

  useEffect(() => {
    let isMounted = true;
    const started = { ...versions.current };

    const loadData = async () => {
      // The grid does not wait for the patient directory: appointments carry the patient name the server
      // keeps in sync, and the directory only adds the phone number shown in the appointment tooltip.
      void patientsStorage.getAll().then((patientsData) => {
        if (!isMounted) return;
        setPatients(patientsData);
        setPatientsFailed(false);
      }, () => {
        if (!isMounted) return;
        setPatients(null);
        setPatientsFailed(true);
      });

      try {
        if (!hasLoaded.current) setLoading(true);
        const [appointmentsData, settingsData] = await Promise.all([
          appointmentsStorage.getAll(),
          settingsStorage.get(true),
        ]);

        if (isMounted) {
          hasLoaded.current = true;
          setLoadError(false);
          if (versions.current.appointments === started.appointments) setAppointments(appointmentsData);
          if (versions.current.settings === started.settings) setSettings(settingsData);
        }
      } catch (error) {
        console.warn('Scheduler: failed to load data.', error);
        if (isMounted) {
          setLoadError(true);
        }
      } finally {
        if (isMounted) {
          setLoading(false);
        }
      }
    };

    loadData();

    return () => {
      isMounted = false;
    };
  }, [refreshTrigger, initialSettings, retry, versions]);

  const patientsById = useMemo(() => {
    const result = new Map<string, Patient>();
    for (const patient of patients ?? []) {
      if (!result.has(patient.id)) result.set(patient.id, patient);
    }
    return result;
  }, [patients]);

  const intervals = useMemo(() => appointments.map((appointment) => ({
    appointment, ...appointmentTimes(appointment),
  })), [appointments]);
  const weekAppointments = useMemo(() => {
    const from = weekStart.getTime();
    const until = weekEnd.getTime();
    return intervals.filter(({ start, end }) => start <= until && end >= from)
      .map(({ appointment }) => appointment);
  }, [intervals, weekStart, weekEnd]);
  const { isCurrentAppointment } = useSchedulerClock(weekAppointments, step);
  const visibleAppointments = weekAppointments
    .map((apt: any) => {
      try {
        // Handle both startTime/endTime (new) and start/end (old) field names
        const startStr = apt.startTime || apt.start;
        const endStr = apt.endTime || apt.end;
        
        if (!startStr || !endStr) {
          console.warn('Skipping appointment with missing dates:', apt);
          return null;
        }
        
        const start = new Date(startStr);
        const end = new Date(endStr);
        
        // Validate dates are finite before creating event
        if (!isFinite(start.getTime()) || !isFinite(end.getTime())) {
          console.warn('Skipping appointment with invalid dates:', apt);
          return null;
        }
        
        const patientName = apt.patientName || 'Unknown Patient';
        const definition = getAppointmentType(apt.type, settings);
        const typeTranslation = appointmentTypeLabel(definition, t);
        const title = t('dashboard.eventTitle', {
          name: patientName,
          type: typeTranslation,
        });
        
        return {
          ...apt,
          event_id: apt.id,
          title: title || `${patientName} — ${typeTranslation}`,
          start: start,
          end: end,
          color: definition.color,
          typeLabel: typeTranslation,
          appointment: apt,
          // The scheduler keeps its first eventRenderer, so patient data must travel with the event.
          patient: patientsById.get(apt.patientId),
          patientsLoaded: !patientsFailed,
          documentationReminder: documentationReminderIds?.has(apt.id) === true,
          isCurrent: isCurrentAppointment(apt),
          isDragging: draggingEventId === apt.id,
        };
      } catch (e) {
        console.warn('Failed to map appointment:', apt, e);
        return null;
      }
    })
    .filter((e: any) => e !== null);

  const dayHourRanges = workingDays.map((weekday) => {
    const hours = getDayHours(currentSettings, weekday);
    return { start: parseTimeMinutes(hours.startTime), end: parseTimeMinutes(hours.endTime) };
  }).filter((range) => Number.isFinite(range.start) && Number.isFinite(range.end));
  const earliestStart = dayHourRanges.length ? Math.min(...dayHourRanges.map((range) => range.start)) : 9 * 60;
  const latestEnd = dayHourRanges.length ? Math.max(...dayHourRanges.map((range) => range.end)) : 17 * 60;
  const startHour = Math.floor(earliestStart / 60);
  const endHour = Math.ceil(latestEnd / 60);
  const visibleStartHour = Math.min(startHour, ...visibleAppointments.map((event) =>
    event.start.toDateString() === event.end.toDateString() ? event.start.getHours() : 0
  ));
  const visibleEndHour = Math.max(endHour, ...visibleAppointments.map((event) =>
    event.start.toDateString() === event.end.toDateString()
      ? Math.ceil(event.end.getHours() + event.end.getMinutes() / 60)
      : 24
  ));
  const schedulerHeight = 600;
  const rowCount = Math.ceil((visibleEndHour - visibleStartHour) * 60 / step);
  const slotHeight = Math.ceil(Math.max(schedulerHeight / rowCount, 60));
  // The scheduler keeps its initial grid renderers; remount only when grid configuration changes.
  const gridConfigKey = JSON.stringify([
    weekStart.toISOString(), workingDays, currentSettings.startTime, currentSettings.endTime,
    currentSettings.dailyHours, currentSettings.timeSlotMinutes, blockedSlots,
    visibleStartHour, visibleEndHour, dateFnsLocale.code,
  ]);

  const handleEventClick = (event: any) => {
    const appointment = event?.appointment ?? event;
    if (appointment?.id) {
      onAppointmentClick(appointment);
    }
  };

  const handleCellClick = (start: Date, end: Date) => {
    if (start.getTime() < Date.now() || !isWorkingDay(start)) {
      return;
    }

    console.log('Calendar cell clicked:', start, end);
    onCreateAppointment(start);
  };

  const handleEventDrop = async (
    _dragEvent: React.DragEvent<HTMLButtonElement>,
    _droppedOn: Date,
    updatedEvent: any,
    originalEvent: any
  ) => {
    const apt = (originalEvent?.appointment ?? originalEvent) as Appointment;
    try {
      if (updatedEvent.start.getTime() < Date.now()) {
        toast({ title: t('common.error'), description: t('appointment.pastStart'), variant: 'destructive' });
        return originalEvent;
      }
      if (!isWorkingDay(updatedEvent.start)) {
        toast({
          title: t('common.error'),
          description: 'Appointments can only be scheduled on working days.',
          variant: 'destructive',
        });
        return originalEvent;
      }

      const newStartISO = updatedEvent.start.toISOString();
      const newEndISO = updatedEvent.end.toISOString();

      // Conflict prevention: disallow dropping onto an occupied slot.
      const all = await appointmentsStorage.getAll();
      const conflict = all.some(a => a.id !== apt.id && a.status !== 'cancelled' && a.startTime === newStartISO);
      if (conflict) {
        toast({
          title: t('toast.syncFailedTitle'),
          description: 'Slot already occupied',
          variant: 'destructive',
        });
        return originalEvent;
      }

      const saved = await appointmentsStorage.update(apt.id, { startTime: newStartISO, endTime: newEndISO });
      if (onAppointmentsChanged) onAppointmentsChanged(saved);
      else setAppointments(current => current.map(record => record.id === saved.id ? saved : record));
      setDraggingEventId(null);
      toast({ title: t('settings.savedTitle') ?? 'Saved' });
      return { ...updatedEvent, appointment: saved };
    } catch (err) {
      setDraggingEventId(null);
      console.error('Failed to update appointment on drop', err);
      toast({
        title: 'Unable to reschedule',
        description: 'Please try again',
        variant: 'destructive',
      });
      return originalEvent;
    }
  };

  // Appointments store the patient's name, kept in sync by the server, so the grid does not wait for the
  // directory. A record without a stored name (legacy data) is the only case that needs it to show a name.
  const needsDirectoryForNames = patients === null && !patientsFailed &&
    visibleAppointments.some((event) => !String(event.appointment?.patientName ?? '').trim());

  if (loading || needsDirectoryForNames) {
    return (
      <Card className="overflow-hidden border-border/80 shadow-soft">
        <CardContent className="flex h-96 flex-col items-center justify-center gap-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/10">
            <Clock className="h-6 w-6 animate-spin text-primary" />
          </div>
          <p className="text-sm font-medium text-muted-foreground">{t('dashboard.loadingScheduler')}</p>
        </CardContent>
      </Card>
    );
  }

  const loadErrorCard = (
    <Card><CardContent className="flex h-96 flex-col items-center justify-center gap-3" role="alert">
      <p className="text-sm text-destructive">{t('dashboard.loadFailed')}</p>
      <Button variant="outline" onClick={() => setRetry((value) => value + 1)}>
        <RefreshCw className="mr-2 h-4 w-4" />{t('settings.retry')}
      </Button>
    </CardContent></Card>
  );

  return (
      loadError ? loadErrorCard : <Card className="overflow-hidden rounded-xl border-border/60 shadow-sm">
        <CardContent className="p-0">
          <div data-testid="calendar-date-controls" className="flex flex-wrap items-center gap-1 border-b border-border/60 bg-background px-3 py-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-8 gap-1.5 rounded-lg border border-primary/30 bg-primary/10 px-2.5 text-xs font-medium text-primary hover:bg-primary/15 hover:text-primary"
                onClick={() => setViewDate(new Date())}
                title={t('dashboard.goToThisWeek')}
              >
                <CalendarIcon className="h-3.5 w-3.5" />
                {t('scheduler.nav.today')}
              </Button>
              <div className="inline-flex items-center">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 shrink-0 rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
                  onClick={() => setViewDate((d) => addWeeks(d, -1))}
                  aria-label={t('dashboard.previousWeek')}
                  title={t('dashboard.previousWeek')}
                >
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 shrink-0 rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
                  onClick={() => setViewDate((d) => addWeeks(d, 1))}
                  aria-label={t('dashboard.nextWeek')}
                  title={t('dashboard.nextWeek')}
                >
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </div>
              <Popover>
                <PopoverTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-8 gap-2 rounded-lg px-2.5 text-sm font-semibold tabular-nums text-foreground hover:bg-muted hover:text-foreground"
                    title={t('dashboard.pickWeek')}
                    aria-label={`${weekRangeLabel}, ${t('dashboard.pickWeek')}`}
                  >
                    {weekRangeLabel}
                    <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-auto p-0 shadow-medium" align="start">
                  <Calendar
                    mode="single"
                    weekStartsOn={1}
                    locale={dateFnsLocale}
                    selected={viewDate}
                    onSelect={(d) => d && isWorkingDay(d) && setViewDate(d)}
                    disabled={(date) => !isWorkingDay(date)}
                    initialFocus
                    className={cn('p-3 pointer-events-auto')}
                  />
                </PopoverContent>
              </Popover>
          </div>
          <div className="weekly-scheduler bg-muted/5" style={schedulerStyle}>
            <Scheduler
              key={gridConfigKey}
              view="week"
              height={schedulerHeight}
              events={visibleAppointments}
              selectedDate={viewDate}
              navigation={false}
              disableViewNavigator
              onSelectedDateChange={setViewDate}
              onEventClick={handleEventClick}
              onCellClick={handleCellClick}
              hourFormat="24"
              editable={false}
              draggable
              onEventDrop={handleEventDrop}
              disableViewer
              customEditor={() => null}
              eventRenderer={(props: any) => {
                const schedulerEvent = props?.event ?? props;
                const durationMinutes = (schedulerEvent.end.getTime() - schedulerEvent.start.getTime()) / 60000;
                const blockHeight = durationMinutes / step * (slotHeight + 1) - 1 - 6 + 2;

                if (schedulerEvent?.google) {
                  return (
                    <div
                      data-testid="gcal-event-block"
                      data-source="google"
                      className="h-full w-full overflow-hidden rounded-md px-2 py-1 text-xs font-medium text-foreground"
                      style={{
                        backgroundColor: appointmentBackgroundColor(schedulerEvent.color || '#9333ea'),
                        borderLeft: `${4 / SCHEDULER_ZOOM}px solid ${schedulerEvent.color || '#9333ea'}`,
                        height: blockHeight,
                      }}
                    >
                      {schedulerEvent.title || 'Google Event'}
                    </div>
                  );
                }

                const apt: Appointment | undefined = schedulerEvent?.appointment ?? schedulerEvent;
                const patient: Patient | undefined = schedulerEvent?.patient;
                const patientName =
                  (patient ? `${patient.firstName} ${patient.lastName}`.trim() : undefined) ||
                  apt?.patientName ||
                  (typeof schedulerEvent?.title === 'string' && schedulerEvent.title.includes('—')
                    ? schedulerEvent.title.split('—')[0].trim()
                    : undefined) ||
                  apt?.patientId ||
                  'Unknown';
                const displayTitle = patientName;
                const status = apt?.status ?? 'scheduled';
                const statusLabel = t(`appointment.status.${status === 'no-show' ? 'noShow' : status}`);
                const patientPhone = patient?.phone?.trim() || (schedulerEvent?.patientsLoaded === false ? t('dashboard.phoneUnavailable') : '');
                const renderedHeight = blockHeight * SCHEDULER_ZOOM;
                const cardLayout = renderedHeight >= 60 ? 'tall' : renderedHeight >= 40 ? 'medium' : 'compact';
                const typeLabel = schedulerEvent?.typeLabel ?? '';
                const timeLabel = `${format(schedulerEvent.start, 'HH:mm')} – ${format(schedulerEvent.end, 'HH:mm')}`;
                const bgColor = schedulerEvent?.color || '#3b82f6';
                const isDragging = schedulerEvent.isDragging;
                const isCurrent = schedulerEvent.isCurrent;
                
                return (
                  <div
                    data-testid="appointment-block"
                    data-status={status}
                    data-source="local"
                    data-appointment-id={apt?.id}
                    data-current={isCurrent ? 'true' : 'false'}
                    data-card-layout={cardLayout}
                    className={cn(
                      'visit-card relative h-full w-full overflow-hidden rounded-lg border text-left text-foreground [container-type:inline-size] transition-[box-shadow,border-color] duration-150 hover:shadow-sm focus:outline-none focus:ring-2 focus:ring-primary/70 focus:ring-inset focus-visible:ring-primary',
                      isDragging ? 'pointer-events-none opacity-60 ring-1 ring-primary/30' : 'cursor-pointer'
                    )}
                    style={{
                      backgroundColor: appointmentBackgroundColor(bgColor, isCurrent),
                      height: blockHeight,
                    }}
                    title={[displayTitle, typeLabel, timeLabel, statusLabel, patientPhone, t('dashboard.dragAppointment')].filter(Boolean).join('\n')}
                    role="button"
                    tabIndex={0}
                    aria-label={[displayTitle, typeLabel, timeLabel, statusLabel].filter(Boolean).join(', ')}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        event.stopPropagation();
                        handleEventClick(schedulerEvent);
                      }
                    }}
                    draggable={props?.draggable}
                    onDragStart={(event) => {
                      setDraggingEventId(apt?.id ?? null);
                      props?.onDragStart?.(event);
                    }}
                    onDragEnd={(event) => {
                      setDraggingEventId(null);
                      props?.onDragEnd?.(event);
                    }}
                    onDragOver={props?.onDragOver}
                    onDragEnter={props?.onDragEnter}
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      handleEventClick(schedulerEvent);
                    }}
                  >
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute rounded-full"
                      style={{
                        left: 8 / SCHEDULER_ZOOM,
                        top: 6 / SCHEDULER_ZOOM,
                        bottom: 6 / SCHEDULER_ZOOM,
                        width: 4 / SCHEDULER_ZOOM,
                        backgroundColor: isCurrent ? darkenHexColor(bgColor) : bgColor,
                      }}
                    />
                    {isCurrent && (
                      <span className="pointer-events-none absolute right-1 top-1 z-10" role="img" aria-label={t('dashboard.currentAppointment')}>
                        <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                      </span>
                    )}
                    {!isCurrent && schedulerEvent.documentationReminder && (
                      <span data-testid="previous-documentation-reminder"
                        className="pointer-events-none absolute right-1 top-1 z-10 text-attention"
                        role="img" aria-label={t('documentation.missing')}>
                        <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                      </span>
                    )}
                    <div className={cn(
                      'flex h-full min-w-0 flex-col gap-[3px] pr-2',
                      cardLayout === 'compact' ? 'justify-center' : 'py-1'
                    )} style={{ paddingLeft: 20 / SCHEDULER_ZOOM }}>
                      <div className={cn(
                        'min-w-0 shrink-0 text-[18.5px] font-semibold leading-[22px] text-heading',
                        cardLayout === 'tall' ? '[display:-webkit-box] [-webkit-line-clamp:2] [-webkit-box-orient:vertical] overflow-hidden [overflow-wrap:anywhere]' : 'truncate',
                        isCurrent && 'pr-5'
                      )}>
                        {displayTitle}
                      </div>
                      {cardLayout !== 'compact' && (
                        <div className="flex min-w-0 shrink-0 items-baseline gap-1 text-[15px] leading-[18px] text-muted-foreground">
                          {typeLabel && <span className="min-w-0 truncate">{typeLabel}</span>}
                          {cardLayout === 'tall' && (
                            <span className="appointment-card-time shrink-0 text-[14.5px] tabular-nums text-foreground/85">
                              {typeLabel && <span aria-hidden="true">· </span>}{timeLabel}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                );
              }}
              week={{
                weekDays: [0, 1, 2, 3, 4, 5, 6],
                weekStartOn: 1,
                startHour: visibleStartHour as any,
                endHour: visibleEndHour as any,
                step: step as any,
                navigation: false,
                headRenderer: ({ day }: { day: Date }) => (
                  <time
                    dateTime={format(day, 'yyyy-MM-dd')}
                    data-calendar-working-day={isWorkingDay(day) ? 'true' : 'false'}
                    aria-current={isSameDay(day, new Date()) ? 'date' : undefined}
                    className={cn('flex h-full w-full items-center justify-center gap-2 whitespace-nowrap px-1 text-[17px] leading-none',
                      isSameDay(day, new Date()) ? 'bg-primary text-primary-foreground' :
                        isWorkingDay(day) ? 'bg-primary/10 text-heading' : 'bg-muted text-muted-foreground')}
                  >
                    <span className="font-semibold tabular-nums">{format(day, 'dd')}</span>
                    <span className="text-[16px]">{format(day, 'EEE', { locale: dateFnsLocale })}</span>
                  </time>
                ),
                disableGoToDay: true
                ,
                cellRenderer: (props: any) => {
                  const start: Date | undefined = props?.start;
                  const end: Date | undefined = props?.end;
                  const onClick: ((s: Date, e: Date) => void) | undefined = props?.onClick;
                  const onDrop = props?.onDrop;
                  const onDragOver = props?.onDragOver;
                  const onDragEnter = props?.onDragEnter;
                  const onDragLeave = props?.onDragLeave;

                  const label = start ? format(start, 'H:mm') : 'unknown';
                  const day = start?.getDay();
                  // Keep legacy `time-slot-{hour}:00` testid only for the week
                  // start column so Playwright strict mode has a single match.
                  const weekStartDay = weekStart.getDay();
                  const testId = day === weekStartDay ? `time-slot-${label}` : undefined;
                  const slotMinutes = start ? start.getHours() * 60 + start.getMinutes() : Number.NaN;
                  const dayHours = start ? getDayHours(currentSettings, start.getDay()) : undefined;
                  const isWithinHours = Boolean(dayHours) && Number.isFinite(slotMinutes) &&
                    slotMinutes >= parseTimeMinutes(dayHours!.startTime) &&
                    slotMinutes < parseTimeMinutes(dayHours!.endTime);
                  const isBlocked = Boolean(start && end && isBlockedSlot(currentSettings, start, end));
                  const blockedSlot = isBlocked && start && end
                    ? blockedSlots?.find((slot) => new Date(slot.startTime).getTime() === start.getTime() && new Date(slot.endTime).getTime() === end.getTime())
                    : undefined;
                  const isWorkingSlot = Boolean(start && end && isWorkingDay(start) && isWithinHours && !isBlocked);
                  const isPast = isWorkingSlot && start && start.getTime() < Date.now();
                  const isEnabled = Boolean(isWorkingSlot && !isPast && onClick);

                  return (
                    <div
                      {...(testId ? { 'data-testid': testId } : {})}
                      data-slot-day={start?.getDay()}
                      data-slot-time={label}
                      data-booking-label={isEnabled ? t('dashboard.addAppointment') : undefined}
                      data-past-label={isPast ? t('dashboard.pastSlot') : undefined}
                      data-hour-boundary={end?.getMinutes() === 0 ? 'true' : undefined}
                      data-half-hour-boundary={end?.getMinutes() === 30 ? 'true' : undefined}
                      data-working-day={isEnabled ? 'true' : 'false'}
                      data-blocked={isBlocked ? 'true' : 'false'}
                      aria-disabled={isEnabled ? 'false' : 'true'}
                      onDrop={isEnabled ? onDrop : undefined}
                      onDragOver={(event) => {
                        if (!isEnabled) {
                          return;
                        }
                        onDragOver?.(event);
                        event.currentTarget.classList.add('bg-primary/10');
                      }}
                      onDragEnter={(event) => {
                        if (!isEnabled) {
                          return;
                        }
                        onDragEnter?.(event);
                        event.currentTarget.classList.add('bg-primary/10');
                      }}
                      onDragLeave={(event) => {
                        onDragLeave?.(event);
                        event.currentTarget.classList.remove('bg-primary/10');
                      }}
                      onClick={() => {
                        if (isEnabled && start && start.getTime() >= Date.now() && end && onClick) onClick(start, end);
                      }}
                      className={cn(
                        'relative h-full w-full transition-colors',
                        isEnabled
                          ? 'booking-slot cursor-pointer bg-transparent'
                          : isBlocked
                            ? 'cursor-not-allowed bg-destructive/20 hover:bg-destructive/20'
                            : 'cursor-not-allowed bg-muted/35 hover:bg-muted/35'
                      )}
                    >
                      {blockedSlot && onUnblockSlot && (
                        <button
                          type="button"
                          data-testid="unblock-slot-btn"
                          aria-label={t('appointment.unblockSlot')}
                          onClick={(event) => {
                            event.stopPropagation();
                            void onUnblockSlot(blockedSlot);
                          }}
                          className="absolute right-1 top-1 z-10 flex h-6 w-6 items-center justify-center rounded-full bg-background/90 text-destructive shadow-sm hover:bg-background"
                        >
                          <X className="h-4 w-4" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  );
                }
              }}
              translations={{
                navigation: {
                  month: t('scheduler.nav.month'),
                  week: t('scheduler.nav.week'),
                  day: t('scheduler.nav.day'),
                  today: t('scheduler.nav.today'),
                  agenda: t('scheduler.nav.agenda')
                },
                form: {
                  addTitle: t('scheduler.form.addTitle'),
                  editTitle: t('scheduler.form.editTitle'),
                  confirm: t('scheduler.form.confirm'),
                  delete: t('scheduler.form.delete'),
                  cancel: t('scheduler.form.cancel')
                },
                event: {
                  title: t('scheduler.event.title'),
                  subtitle: t('scheduler.event.subtitle'),
                  start: t('scheduler.event.start'),
                  end: t('scheduler.event.end'),
                  allDay: t('scheduler.event.allDay')
                },
                moreEvents: t('scheduler.moreEvents'),
                noDataToDisplay: t('scheduler.noData'),
                loading: t('scheduler.loading')
              }}
            />
          </div>
          <section className="flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-border/60 bg-background px-4 py-3"
            aria-label={t('dashboard.appointmentTypes')} data-testid="calendar-appointment-type-legend">
            {Object.entries(getAppointmentTypes(settings)).map(([type, definition]) => (
              <span key={type} data-appointment-type={type} className="inline-flex items-center gap-2 text-xs font-medium text-muted-foreground">
                <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ backgroundColor: definition.color }} aria-hidden="true" />
                {appointmentTypeLabel(definition, t)}
              </span>
            ))}
          </section>
        </CardContent>
      </Card>
  );
}
