import { useEffect, useRef, useState } from 'react';
import { addDays, addMinutes, addMonths, format, isToday, isTomorrow, startOfDay, parseISO } from 'date-fns';
import { Loader2, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useI18n } from '@/i18n';
import { getAvailableStarts } from '@/lib/appointmentAvailability';
import { APPOINTMENT_DURATIONS, type AppointmentDuration } from '@/lib/appointmentTypes';
import { appointmentsStorage, settingsStorage } from '@/lib/storage';

const SEARCH_DAYS = 60;
const MAX_RESULTS = 10;

export function FindNextAvailableButton({ onClick }: Readonly<{
  onClick: (trigger: HTMLButtonElement) => void;
}>) {
  const { t } = useI18n();
  return (
    <Button type="button" variant="outline" size="sm" data-testid="find-available-btn" className="gap-1.5 border-success/60 bg-success/5 text-success hover:border-success hover:bg-success/10 hover:text-success active:bg-success/15 md:h-8 md:text-xs" onClick={(event) => onClick(event.currentTarget)}>
      <Search className="h-4 w-4" />{t('availability.find')}
    </Button>
  );
}

export function FindNextAvailable({ open, onOpenChange, onSelect, triggerRef, followUp, refreshTrigger }: Readonly<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (date: Date, duration: AppointmentDuration) => void;
  triggerRef: React.RefObject<HTMLButtonElement>;
  followUp?: { name: string; notBefore: number };
  refreshTrigger?: number;
}>) {
  const { t, dateFnsLocale } = useI18n();
  const [duration, setDuration] = useState<AppointmentDuration>(45);
  const minimum = Math.max(Date.now(), followUp?.notBefore ?? 0);
  const minDate = format(minimum, 'yyyy-MM-dd');
  const [from, setFrom] = useState(minDate);
  const invalidDate = Boolean(followUp && (!from || from < minDate));
  const chooseDate = (date: string) => {
    if (date === from) return;
    setResults([]);
    setState('loading');
    setFrom(date);
  };
  const [state, setState] = useState<'loading' | 'error' | 'empty' | 'found'>('loading');
  const [results, setResults] = useState<Date[]>([]);
  const [retry, setRetry] = useState(0);
  const handingOff = useRef(false);

  useEffect(() => {
    if (!open || invalidDate) return;
    let active = true;
    setState('loading');
    setResults([]);
    const search = async () => {
      try {
        const [settings, appointments] = await Promise.all([settingsStorage.get(true), appointmentsStorage.getAll()]);
        if (!active) return;
        const now = new Date(Math.max(Date.now(), followUp?.notBefore ?? 0));
        const today = followUp ? parseISO(from) : startOfDay(now);
        const available: Date[] = [];
        for (let offset = 0; offset < SEARCH_DAYS && available.length < MAX_RESULTS; offset += 1) {
          const starts = getAvailableStarts(addDays(today, offset), duration, settings, appointments)
            .filter((candidate) => candidate >= now);
          available.push(...starts.slice(0, MAX_RESULTS - available.length));
        }
        setResults(available);
        setState(available.length ? 'found' : 'empty');
      } catch (error) {
        if (!active) return;
        console.warn('Unable to find the next available appointment.', error);
        setState('error');
      }
    };
    void search();
    return () => { active = false; };
  }, [open, duration, retry, followUp, from, invalidDate, refreshTrigger]);

  const groups = new Map<number, Date[]>();
  for (const result of results) {
    const day = startOfDay(result).getTime();
    const times = groups.get(day);
    if (times) times.push(result);
    else groups.set(day, [result]);
  }

  const selectResult = (result: Date) => {
    if (result.getTime() < Math.max(Date.now(), followUp?.notBefore ?? 0)) {
      setResults([]);
      setState('loading');
      setRetry((value) => value + 1);
      return;
    }
    handingOff.current = true;
    onSelect(result, duration);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto" onCloseAutoFocus={(event) => {
        event.preventDefault();
        if (handingOff.current) {
          handingOff.current = false;
        } else {
          triggerRef.current?.focus();
        }
      }}>
        <DialogHeader>
          <DialogTitle>{t(followUp ? 'appointment.scheduleNext' : 'availability.find')}</DialogTitle>
          <DialogDescription className={followUp ? 'font-semibold text-success' : undefined}>
            {followUp ? followUp.name : t('availability.description', { days: SEARCH_DAYS })}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          {followUp && (
            <div className="space-y-2">
              <label className="flex items-center justify-between gap-2 text-sm font-medium">
                {t('availability.from')}
                <input type="date" min={minDate} value={from} data-testid="follow-up-from"
                  onChange={(event) => chooseDate(event.target.value)}
                  className="min-w-0 rounded-md border border-input bg-background px-2 py-1.5" />
              </label>
              <div className="flex flex-wrap gap-1.5">
                {([
                  ['availability.tomorrow', addDays(minimum, 1)],
                  ['availability.week', addDays(minimum, 7)],
                  ['availability.twoWeeks', addDays(minimum, 14)],
                  ['availability.month', addMonths(minimum, 1)],
                ] as const).map(([key, day]) => {
                  const date = format(day, 'yyyy-MM-dd');
                  return <Button key={key} type="button" size="sm" variant={from === date ? 'secondary' : 'outline'}
                    className="h-8 px-2 text-xs" aria-pressed={from === date} onClick={() => chooseDate(date)}>{t(key)}</Button>;
                })}
              </div>
            </div>
          )}
          <fieldset className="space-y-1.5">
            <legend className="text-sm font-medium">{t('availability.duration')}</legend>
            <div className="flex flex-wrap gap-2">
              {APPOINTMENT_DURATIONS.map((value) => (
                <Button
                  key={value}
                  type="button"
                  size="sm"
                  variant={duration === value ? 'default' : 'outline'}
                  aria-pressed={duration === value}
                  aria-label={t('settings.minutes', { n: value })}
                  autoFocus={value === 45}
                  data-testid={`find-available-duration-${value}`}
                  className="rounded-full"
                  onClick={() => {
                    if (value === duration) return;
                    setDuration(value);
                    setResults([]);
                    setState('loading');
                  }}
                >
                  {t('appointment.durationShort', { n: value })}
                </Button>
              ))}
            </div>
          </fieldset>
          {invalidDate && <p role="alert" className="text-sm text-destructive">{t('availability.invalidFrom', { date: format(minimum, 'dd/MM/yyyy') })}</p>}
          {!invalidDate && state === 'loading' && (
            <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
              {t('availability.searching')}
            </p>
          )}
          {state === 'error' && (
            <div role="alert" className="space-y-2 text-sm text-destructive">
              <p>{t('availability.failed')}</p>
              <Button type="button" variant="outline" size="sm" data-testid="find-available-retry" onClick={() => setRetry((value) => value + 1)}>
                {t('settings.retry')}
              </Button>
            </div>
          )}
          {state === 'empty' && <output className="block text-sm text-muted-foreground">{t('availability.empty', { days: SEARCH_DAYS })}</output>}
          {!invalidDate && state === 'found' && (
            <div className="space-y-3" data-testid="find-available-results">
              <output className="block text-sm font-medium">{t('availability.results', { count: results.length })}</output>
              <p className="text-xs text-muted-foreground">{t('availability.notReserved')}</p>
              <div className="max-h-64 space-y-3 overflow-y-auto p-1">
                {Array.from(groups, ([day, times]) => {
                  const relative = isToday(day) ? t('scheduler.nav.today') : isTomorrow(day) ? t('availability.tomorrow') : '';
                  const date = format(day, 'EEE, d MMM yyyy', { locale: dateFnsLocale });
                  return (
                    <fieldset key={day} className="min-w-0">
                      <legend className="mb-1.5 text-xs font-medium text-muted-foreground">
                        {relative && <span className="font-semibold text-heading">{relative} · </span>}{date}
                      </legend>
                      <div className="grid gap-2 sm:grid-cols-2">
                        {times.map((result) => (
                          <Button
                            key={result.getTime()}
                            type="button"
                            variant="outline"
                            data-testid="find-available-result"
                            data-start={result.toISOString()}
                            className={`min-w-0 justify-start px-2 font-semibold tabular-nums ${
                              result === results[0] ? 'border-success/60 bg-success/5 text-success hover:border-success hover:bg-success/10 hover:text-success' : ''
                            }`}
                            onClick={() => selectResult(result)}
                          >
                            {format(result, 'HH:mm')} – {format(addMinutes(result, duration), 'HH:mm')}
                            {result === results[0] && <span className="ml-auto text-xs font-medium">{t('availability.earliest')}</span>}
                          </Button>
                        ))}
                      </div>
                    </fieldset>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
