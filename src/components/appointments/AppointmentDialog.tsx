import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { addMinutes, format, isValid } from "date-fns";
import { DateTimePicker } from "@mui/x-date-pickers/DateTimePicker";
import type { DateTimePickerProps } from "@mui/x-date-pickers/DateTimePicker";
import useMediaQuery from "@mui/material/useMediaQuery";
import type { DialogProps as MuiDialogProps } from "@mui/material/Dialog";
import { PickersLayout, usePickerLayout } from "@mui/x-date-pickers/PickersLayout";
import type { PickersLayoutProps } from "@mui/x-date-pickers/PickersLayout";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";import { Switch } from '@/components/ui/switch';import { Textarea } from "@/components/ui/textarea";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { CalendarDays, Check, Clock3, ClipboardList, FileText, History, X } from "lucide-react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PickerLocalization } from "@/components/ui/picker-localization";
import { PatientAppointmentHistory } from "@/components/patients/PatientAppointmentHistory";
import { appointmentsStorage, patientsStorage, settingsStorage } from "@/lib/storage";
import { getAvailableStarts, getAvailableStartDurations, getWorkingTimeSlots } from "@/lib/appointmentAvailability";
import { createEmptyPatientForm, normalizePatientForm, validatePatientForm } from '@/lib/patientForm';
import { findExactPatients, normalizePatientName } from '../../../server/patientMatching.js';
import type { Appointment, AppointmentSettings, Patient as StoredPatient } from "@/types/appointment";
import { useToast } from "@/hooks/use-toast";
import { useScheduleUpdates } from '@/hooks/use-schedule-sync';
import { useI18n } from '@/i18n';
import { getAppointmentTypes, getAppointmentType, appointmentTypeLabel, getAppointmentTypeDuration, APPOINTMENT_DURATIONS } from '@/lib/appointmentTypes';

const appointmentSchema = z.object({
  title: z.string(),
  patientId: z.string().nullable(),
  syncToGoogle: z.boolean().optional(),
  type: z.string().min(1).optional(),
  status: z.enum(["scheduled", "completed", "cancelled", "no-show"]).optional(),
  duration: z.enum(["30", "45", "60", "90", "120"]).optional(),
  start: z.string().min(1),
  end: z.string().min(1),
  notes: z.string().optional(),
});

type FormData = z.infer<typeof appointmentSchema>;
type AppointmentDuration = NonNullable<FormData["duration"]>;
type AppointmentType = NonNullable<FormData["type"]>;
type AppointmentStatus = NonNullable<FormData["status"]>;

const PickerAvailabilityContext = createContext<(day: Date) => Date[]>(() => []);

function FreeStartTimes({ day, slots, starts, duration, availableDurations, loading, error, onSelect }: Readonly<{
  day: Date;
  slots: Date[];
  starts: Date[];
  duration: number;
  availableDurations: Map<number, number>;
  loading: boolean;
  error: boolean;
  onSelect: (date: Date, duration: number) => void;
}>) {
  const { t } = useI18n();
  const selectedIsAvailable = !loading && !error && starts.some((start) => start.getTime() === day.getTime());
  const selectedEnd = addMinutes(day, duration);
  return (
    <div className="w-full space-y-2 pb-1" data-testid="available-starts" aria-busy={loading}>
      <p className={cn('flex flex-wrap items-center justify-between gap-1 text-sm font-medium', error && 'text-destructive')} role={error ? 'alert' : loading ? 'status' : undefined}>
        {t(error ? 'appointment.availabilityFailed' : loading ? 'appointment.loadingAvailability' : 'appointment.availableTimes')}
        {selectedIsAvailable && (
          <span className="rounded-md bg-primary/10 px-2 py-1 text-xs font-semibold tabular-nums text-primary" data-testid="selected-time-range">
            {format(day, 'dd/MM/yyyy · HH:mm')} – {format(selectedEnd, 'HH:mm')}
          </span>
        )}
      </p>
      <div className="grid w-full grid-cols-[repeat(auto-fit,minmax(3.25rem,1fr))] gap-1.5">
        {slots.map((start) => {
          const fittingDuration = loading || error ? undefined : availableDurations.get(start.getTime());
          const isAvailable = fittingDuration !== undefined;
          const isSelected = selectedIsAvailable && start >= day && start < selectedEnd;
          return (
          <Button
            key={start.getTime()}
            type="button"
            size="sm"
            variant={isSelected ? 'default' : 'outline'}
            aria-pressed={isSelected}
            disabled={!isAvailable && !isSelected}
            className={cn(
              'h-10 w-full min-w-0 px-1 text-xs tabular-nums transition-[background-color,box-shadow] duration-100 sm:h-8 md:duration-100',
              isSelected ? 'font-semibold text-primary-foreground' : 'text-foreground',
              !isSelected && (isAvailable ? 'border-primary/40' : 'bg-muted'),
              isSelected && 'md:ring-2 md:ring-primary/30 md:ring-offset-1 md:ring-offset-background'
            )}
            title={fittingDuration === undefined ? undefined : t('settings.minutes', { n: fittingDuration })}
            aria-label={fittingDuration === undefined ? format(start, 'HH:mm') : `${format(start, 'HH:mm')}, ${t('settings.minutes', { n: fittingDuration })}`}
            onClick={() => { if (fittingDuration !== undefined) onSelect(start, fittingDuration); }}
          >
            {format(start, 'HH:mm')}
          </Button>
          );
        })}
        {!loading && !error && availableDurations.size === 0 && <p className="col-span-full text-sm text-muted-foreground">{t('appointment.noAvailableTimes')}</p>}
      </div>
    </div>
  );
}

function AppointmentPickerDialog({ open, onClose, children }: Readonly<MuiDialogProps>) {
  return (
    <Dialog open={open} onOpenChange={(isOpen) => {
      if (!isOpen) onClose?.({}, "backdropClick");
    }}>
      <DialogContent className="z-[2101] w-[calc(100%-2rem)] max-w-[320px] gap-0 overflow-y-auto p-0 max-h-[calc(100dvh-2rem)] [&>button]:hidden">
        <DialogTitle className="sr-only">Date and time</DialogTitle>
        {children}
      </DialogContent>
    </Dialog>
  );
}

function AppointmentPickerLayout(props: Readonly<PickersLayoutProps<Date | null, Date, NonNullable<DateTimePickerProps<Date>["view"]>>>) {
  const { content, actionBar } = usePickerLayout(props);
  const getStarts = useContext(PickerAvailabilityContext);
  const selectedDate = props.value && isValid(props.value) ? props.value : new Date();
  const available = getStarts(selectedDate);
  if (props.wrapperVariant === "desktop") return <PickersLayout {...props} />;

  const changeTime = (part: "hours" | "minutes", value: string) => {
    const date = available.find((start) => part === 'hours'
      ? start.getHours() === Number(value)
      : start.getHours() === selectedDate.getHours() && start.getMinutes() === Number(value));
    if (date) props.onChange(date);
  };

  return (
    <div className="flex w-[320px] max-w-full flex-col bg-background" data-testid="mobile-appointment-picker">
      {content}
      <div className="grid grid-cols-2 gap-3 border-t border-border px-4 py-3">
        <label className="space-y-1 text-sm font-medium">
          <span>HH</span>
          <select
            aria-label="Hour"
            value={selectedDate.getHours()}
            onChange={(event) => changeTime("hours", event.target.value)}
            className="h-11 w-full rounded-md border border-input bg-background px-3 text-base"
          >
            {Array.from({ length: 24 }, (_, hour) => (
              <option key={hour} value={hour} disabled={!available.some((start) => start.getHours() === hour)}>{String(hour).padStart(2, "0")}</option>
            ))}
          </select>
        </label>
        <label className="space-y-1 text-sm font-medium">
          <span>mm</span>
          <select
            aria-label="Minute"
            value={selectedDate.getMinutes()}
            onChange={(event) => changeTime("minutes", event.target.value)}
            className="h-11 w-full rounded-md border border-input bg-background px-3 text-base"
          >
            {[0, 15, 30, 45].map((minute) => (
              <option key={minute} value={minute} disabled={!available.some((start) => start.getHours() === selectedDate.getHours() && start.getMinutes() === minute)}>{String(minute).padStart(2, "0")}</option>
            ))}
          </select>
        </label>
      </div>
      {actionBar}
    </div>
  );
}

type PatientOption = { id: string; name: string; searchValue?: string };
type AppointmentDialogAppointment = Partial<Appointment> & {
  duration?: AppointmentDuration | number;
  start?: string;
  end?: string;
};
type AppointmentDialogSubmitData = FormData & {
  patientName?: string;
};

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  // optional explicit mode, otherwise inferred from `appointment`
  mode?: "create" | "edit";
  // legacy initial values
  initialValues?: Partial<FormData>;
  patients?: PatientOption[];
  onSubmit?: (data: FormData) => Promise<void> | void;
  saving?: boolean;
  // added compatibility props
  selectedDate?: Date | null;
  notBefore?: number;
  onAppointmentCreated?: (data: AppointmentDialogSubmitData) => void;
  onPatientCreated?: () => void;
  onUpdated?: (data: AppointmentDialogSubmitData) => void;
  onDelete?: () => Promise<void> | void;
  onReviewDocumentation?: () => Promise<void>;
  onBlockSlot?: (start: Date, end: Date) => Promise<void>;
  onScheduleNext?: (name: string, changes?: AppointmentDialogSubmitData) => Promise<void>;
  // if provided, dialog acts as edit form
  appointment?: AppointmentDialogAppointment;
  refreshTrigger?: number;
};

// helper to convert Date/ISO to datetime-local string (YYYY-MM-DDTHH:mm)
function toDateTimeLocal(value?: string | Date) {
  const d = value ? new Date(value) : new Date();
  const pad = (n: number) => n.toString().padStart(2, "0");
  const YYYY = d.getFullYear();
  const MM = pad(d.getMonth() + 1);
  const DD = pad(d.getDate());
  const hh = pad(d.getHours());
  const mm = pad(d.getMinutes());
  return `${YYYY}-${MM}-${DD}T${hh}:${mm}`;
}

// helper to round a date up to the next interval (minutes)
function roundToInterval(date: Date, minutes = 15) {
  const d = new Date(date);
  const ms = 1000 * 60 * minutes;
  return new Date(Math.ceil(d.getTime() / ms) * ms);
}

export default function AppointmentDialog({
  open,
  onOpenChange,
  mode,
  initialValues,
  patients,
  onSubmit,
  saving = false,
  selectedDate = null,
  notBefore = -Infinity,
  onAppointmentCreated,
  onPatientCreated,
  onUpdated,
  onDelete,
  onReviewDocumentation,
  onBlockSlot,
  onScheduleNext,
  appointment,
  refreshTrigger = 0,
}: Props) {
  const { t } = useI18n();
  const isMobilePicker = useMediaQuery("(max-width: 639px)");
  // Determine effective mode: explicit mode wins, otherwise presence of `appointment` means edit
  const effectiveMode: "create" | "edit" = mode ?? (appointment ? "edit" : "create");
  const [activeTab, setActiveTab] = useState('details');
  const [reviewingDocumentation, setReviewingDocumentation] = useState(false);

  useEffect(() => {
    setActiveTab('details');
  }, [open, appointment?.id, effectiveMode]);

  const mergedInitial = useMemo<Partial<FormData> | undefined>(() => {
    if (!appointment) return initialValues;

    const normalizedDuration = String(appointment.duration ?? "30") as AppointmentDuration;

    return {
      title: appointment.title,
      patientId: appointment.patientId ?? null,
      type: appointment.type ?? "consultation",
      status: appointment.status ?? "scheduled",
      duration: normalizedDuration,
      start: appointment.startTime ?? appointment.start,
      end: appointment.endTime ?? appointment.end,
      notes: appointment.notes ?? "",
    };
  }, [appointment, initialValues]);

  const defaultValues = useMemo<FormData>(() => {
    const rawDefaultStart =
      selectedDate ?? (mergedInitial?.start ? new Date(mergedInitial.start) : new Date());
    const defaultStart = appointment || selectedDate
      ? new Date(mergedInitial?.start ?? rawDefaultStart)
      : roundToInterval(rawDefaultStart, 15);
    const type = mergedInitial?.type ?? (effectiveMode === "create"
      ? settingsStorage.getCached()?.defaultAppointmentType ?? "procedure"
      : "consultation");
    const duration = String(mergedInitial?.duration ??
      (effectiveMode === "create"
        ? getAppointmentTypeDuration(type, settingsStorage.getCached())
        : 30)) as AppointmentDuration;

    return {
      title: mergedInitial?.title ?? "",
      patientId: mergedInitial?.patientId ?? null,
      type,
      status: (mergedInitial?.status ?? "scheduled") as AppointmentStatus,
      duration,
      start: mergedInitial?.start
        ? toDateTimeLocal(mergedInitial.start)
        : toDateTimeLocal(defaultStart),
      end: mergedInitial?.end
        ? toDateTimeLocal(mergedInitial.end)
        : toDateTimeLocal(addMinutes(defaultStart, Number(duration))),
      notes: mergedInitial?.notes ?? "",
      syncToGoogle: false,
    };
  }, [appointment, effectiveMode, mergedInitial, selectedDate]);

  const { register, handleSubmit, setValue, watch, formState, reset } = useForm<FormData>({
    resolver: zodResolver(appointmentSchema),
    mode: "onChange",
    defaultValues,
  });

  const startValue = watch("start");
  const durationValue = watch("duration");
  const endValue = watch("end");
  const patientIdValue = watch("patientId");
  // local patients state: prefer prop but fall back to the configured storage source
  const [localPatients, setLocalPatients] = useState<PatientOption[]>(patients ?? []);
  const [suggestionLimit, setSuggestionLimit] = useState(10);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [newPatientForm, setNewPatientForm] = useState(createEmptyPatientForm);
  const [suggestionQuery, setSuggestionQuery] = useState({ firstName: '', lastName: '' });
  const [patientRecords, setPatientRecords] = useState<StoredPatient[]>([]);
  const [patientLoadError, setPatientLoadError] = useState(false);
  const [patientsLoading, setPatientsLoading] = useState(true);
  const [savingNewPatient, setSavingNewPatient] = useState(false);
  const [blockingSlot, setBlockingSlot] = useState(false);
  const [confirmation, setConfirmation] = useState<'discard' | 'next' | 'block' | null>(null);
  const [baseline, setBaseline] = useState(defaultValues);
  const values = watch();
  // End is derived from start and duration; automatic fitting is not an edit.
  const changed = (['patientId', 'title', 'notes', 'status', 'type', 'start', 'duration'] as const)
    .some((key) => (values[key] ?? '') !== (baseline[key] ?? '')) ||
    Object.values(newPatientForm).some(Boolean);
  const busy = saving || savingNewPatient || formState.isSubmitting || blockingSlot || reviewingDocumentation;
  const requestClose = () => {
    if (busy) return;
    if (changed) setConfirmation('discard');
    else onOpenChange(false);
  };
  useEffect(() => {
    if (!open || !changed) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [open, changed]);
  const [submissionError, setSubmissionError] = useState<string | null>(null);
  const [submissionErrorId, setSubmissionErrorId] = useState<string | null>(null);
  const pickerContainerRef = useRef<HTMLDivElement>(null);
  const firstNameRef = useRef<HTMLInputElement>(null);
  const [openTimePicker, setOpenTimePicker] = useState<"start" | null>(null);
  const [availabilitySettings, setAvailabilitySettings] = useState<AppointmentSettings | null>(() => settingsStorage.getCached());
  const [occupiedAppointments, setOccupiedAppointments] = useState<Appointment[]>([]);
  const versions = useScheduleUpdates(setOccupiedAppointments, setAvailabilitySettings);
  const [availabilityLoading, setAvailabilityLoading] = useState(true);
  const [availabilityError, setAvailabilityError] = useState(false);
  const initialSlotSelectedRef = useRef(false);
  const { toast } = useToast();

  const blockSelectedSlot = async () => {
    if (!selectedDate || !onBlockSlot || !availabilitySettings) return;
    const end = new Date(selectedDate);
    end.setMinutes(end.getMinutes() + availabilitySettings.timeSlotMinutes);
    setBlockingSlot(true);
    try {
      await onBlockSlot(selectedDate, end);
      onOpenChange(false);
    } catch (error) {
      setSubmissionError(error instanceof Error ? error.message : t('appointment.blockFailed'));
    } finally {
      setBlockingSlot(false);
    }
  };

  const getStarts = useCallback((day: Date) => availabilitySettings && !availabilityLoading && !availabilityError
    ? getAvailableStarts(day, Number(durationValue ?? '30'), availabilitySettings, occupiedAppointments, appointment?.id, Math.max(Date.now(), notBefore))
    : [], [availabilitySettings, availabilityLoading, availabilityError, durationValue, occupiedAppointments, appointment?.id, notBefore]);
  const selectedStart = useMemo(() => new Date(startValue), [startValue]);
  const workingSlots = useMemo(() => availabilitySettings
    ? getWorkingTimeSlots(selectedStart, availabilitySettings) : [], [selectedStart, availabilitySettings]);
  const [cutoff, setCutoff] = useState(Date.now);
  useEffect(() => {
    if (!open) return;
    let timer: number | undefined;
    const refreshCutoff = () => {
      const now = Date.now();
      setCutoff(now);
      const next = workingSlots.find((slot) => slot.getTime() >= now);
      if (next && next.getTime() - now < 2_147_483_647) {
        timer = window.setTimeout(refreshCutoff, next.getTime() - now + 1);
      }
    };
    refreshCutoff();
    return () => window.clearTimeout(timer);
  }, [open, workingSlots]);
  const availableDurations = useMemo(() => availabilitySettings && !availabilityLoading && !availabilityError
    ? getAvailableStartDurations(selectedStart, Number(durationValue ?? '30'), availabilitySettings, occupiedAppointments, appointment?.id, Math.max(cutoff, notBefore))
    : new Map<number, number>(), [selectedStart, durationValue, availabilitySettings, occupiedAppointments, appointment?.id, availabilityLoading, availabilityError, cutoff, notBefore]);
  const selectedStarts = useMemo(() => workingSlots.filter((start) =>
    availableDurations.get(start.getTime()) === Number(durationValue ?? '30')
  ), [workingSlots, availableDurations, durationValue]);
  const unchangedSchedule = Boolean(appointment &&
    startValue === defaultValues.start && endValue === defaultValues.end &&
    Number(durationValue) === appointment.duration);
  const startIsAvailable = unchangedSchedule || selectedStarts.some((start) => start.getTime() === selectedStart.getTime());

  useEffect(() => {
    if (!open) return;
    let isMounted = true;
    const started = { ...versions.current };
    setAvailabilityLoading(true);
    setAvailabilityError(false);
    void Promise.all([
      settingsStorage.get(true).then((settings) => {
        if (isMounted && started.settings === versions.current.settings) setAvailabilitySettings(settings);
      }),
      appointmentsStorage.getAll(),
    ]).then(([, appointments]) => {
      if (isMounted && started.appointments === versions.current.appointments) {
        setOccupiedAppointments(appointments);
      }
    }).catch(() => {
      if (isMounted) setAvailabilityError(true);
    }).finally(() => {
      if (isMounted) setAvailabilityLoading(false);
    });
    return () => { isMounted = false; };
  }, [open, refreshTrigger, versions]);

  const resetNewPatientForm = () => {
    setNewPatientForm(createEmptyPatientForm());
  };

  const buildPatientOption = (patient: StoredPatient): PatientOption => ({
    id: patient.id,
    name: `${patient.firstName ?? ''} ${patient.lastName ?? ''}`.trim() || patient.email || t('common.unknown'),
    searchValue: [patient.firstName, patient.lastName, patient.email, patient.phone].filter(Boolean).join(' '),
  });

  const selectedPatient = localPatients.find((patient) => patient.id === patientIdValue);
  const selectedPatientRecord = patientRecords.find((patient) => patient.id === patientIdValue);
  const exactPatients = useMemo(() => findExactPatients(patientRecords, {
    firstName: newPatientForm.firstName, lastName: newPatientForm.lastName,
  }), [patientRecords, newPatientForm.firstName, newPatientForm.lastName]);
  const patientNameIndex = useMemo(() => patientRecords.map((patient) => ({
    patient, first: normalizePatientName(patient.firstName), last: normalizePatientName(patient.lastName),
  })), [patientRecords]);
  const patientNameCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const entry of patientNameIndex) {
      const key = JSON.stringify([entry.first, entry.last]);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  }, [patientNameIndex]);
  const patientDistinction = (patient: StoredPatient) => {
    const key = JSON.stringify([normalizePatientName(patient.firstName), normalizePatientName(patient.lastName)]);
    if ((patientNameCounts.get(key) ?? 0) < 2) return '';
    return patient.phone || patient.dateOfBirth || patient.email || `#${patient.id}`;
  };
  const suggestedPatients = useMemo(() => {
    const first = normalizePatientName(suggestionQuery.firstName);
    const last = normalizePatientName(suggestionQuery.lastName);
    if (!first && !last) return [];
    const exactMatches = findExactPatients(patientRecords, suggestionQuery);
    const exactIds = new Set(exactMatches.map((patient) => patient.id));
    return [...exactMatches, ...patientNameIndex.filter((entry) =>
      !exactIds.has(entry.patient.id) && entry.first.startsWith(first) && entry.last.startsWith(last)
    ).map((entry) => entry.patient)];
  }, [patientNameIndex, patientRecords, suggestionQuery]);
  const suggestionsPending = suggestionQuery.firstName !== newPatientForm.firstName ||
    suggestionQuery.lastName !== newPatientForm.lastName;
  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      setSuggestionQuery({ firstName: newPatientForm.firstName, lastName: newPatientForm.lastName });
      setSuggestionLimit(10);
    }, 500);
    return () => window.clearTimeout(timer);
  }, [open, newPatientForm.firstName, newPatientForm.lastName]);

  useEffect(() => {
    if (startValue && durationValue) {
      const startDate = new Date(startValue);
      const durationMinutes = Number(durationValue);
      if (Number.isFinite(startDate.getTime()) && [30, 45, 60, 90, 120].includes(durationMinutes)) {
        const expectedEnd = toDateTimeLocal(addMinutes(startDate, durationMinutes));
        if (expectedEnd !== endValue) {
          setValue("end", expectedEnd, { shouldDirty: true, shouldValidate: true });
        }
      }
    }
  }, [startValue, durationValue, endValue, setValue]);

  useEffect(() => {
    if (open) {
      reset(defaultValues);
      setBaseline(defaultValues);
    }
    setConfirmation(null);
    setSuggestionQuery({ firstName: '', lastName: '' });
    setSuggestionLimit(10);
    setSubmissionError(null);
    setSubmissionErrorId(null);
    setOpenTimePicker(null);
    initialSlotSelectedRef.current = false;
    resetNewPatientForm();
  }, [open, reset, defaultValues]);

  useEffect(() => {
    if (!open || effectiveMode !== 'create' || availabilityLoading ||
        availabilityError || !availabilitySettings || initialSlotSelectedRef.current) return;
    initialSlotSelectedRef.current = true;
    const type = mergedInitial?.type ?? availabilitySettings.defaultAppointmentType ?? 'procedure';
    if (!formState.dirtyFields.type) {
      setValue('type', type, { shouldValidate: true });
      setBaseline((current) => ({ ...current, type }));
    }
    if (mergedInitial?.duration || formState.dirtyFields.duration || formState.dirtyFields.type || formState.dirtyFields.start) return;
    const start = new Date(defaultValues.start);
    const preferredDuration = getAppointmentTypeDuration(type, availabilitySettings);
    const fittingDuration = selectedDate
      ? getAvailableStartDurations(start, preferredDuration, availabilitySettings, occupiedAppointments, undefined, Date.now()).get(start.getTime())
      : preferredDuration;
    if (fittingDuration === undefined) return;
    setBaseline((current) => ({ ...current, duration: String(fittingDuration) as AppointmentDuration }));
    setValue('duration', String(fittingDuration) as AppointmentDuration, { shouldValidate: true });
    setValue('start', toDateTimeLocal(start), { shouldValidate: true });
    setValue('end', toDateTimeLocal(addMinutes(start, fittingDuration)), { shouldValidate: true });
  }, [open, effectiveMode, selectedDate, availabilityLoading, availabilityError, availabilitySettings, occupiedAppointments, defaultValues, mergedInitial, formState.dirtyFields.duration, formState.dirtyFields.type, formState.dirtyFields.start, setValue]);

  useEffect(() => {
    if (!open) {
      return;
    }

    let isMounted = true;

    const loadPatients = async () => {
      setPatientsLoading(true);
      setPatientLoadError(false);
      try {
        const storedPatients = await patientsStorage.getAll();
        const mapped = storedPatients.map((p: StoredPatient & { _id?: string; patientId?: string; name?: string }) => {
          const id = p.id ?? p._id ?? p.patientId ?? String(p.email ?? p.name ?? Math.random());
          const fullName = `${p.firstName ?? ""} ${p.lastName ?? ""}`.trim();
          const name = (p.name ?? fullName) || p.email || t('common.unknown');
          return { id, name, searchValue: [p.firstName, p.lastName, p.email, p.phone].filter(Boolean).join(' ') };
        });

        if (isMounted) {
          setPatientRecords(storedPatients);
          setLocalPatients(mapped);
        }
      } catch (error) {
        if (isMounted) {
          setPatientLoadError(true);
          console.error('Unable to load patients for appointment booking:', error);
        }
      } finally {
        if (isMounted) setPatientsLoading(false);
      }
    };

    loadPatients();

    return () => {
      isMounted = false;
    };
  }, [patients, open, t]);

  const saveNewPatient = async () => {
    const patientForm = normalizePatientForm(newPatientForm);
    const validationErrors = validatePatientForm(patientForm);

    if (Object.keys(validationErrors).length > 0) {
      setSubmissionError(validationErrors.emailInvalid
        ? t('appointment.validEmail')
        : t('appointment.requiredName'));
      setSubmissionErrorId('new-patient-panel');
      return null;
    }

    setSavingNewPatient(true);
    setSubmissionError(null);
    setSubmissionErrorId(null);

    try {
      if (exactPatients.length > 1) {
        setSubmissionError(t('appointment.ambiguousPatient'));
        setSubmissionErrorId('new-patient-panel');
        return null;
      }
      const { patient: createdPatient, reused } = await patientsStorage.resolve(patientForm);
      if (!reused) onPatientCreated?.();

      const created = buildPatientOption(createdPatient);
      setLocalPatients((current) =>
        current.some((patient) => patient.id === created.id) ? current : [...current, created]
      );
      setValue('patientId', created.id, { shouldDirty: true, shouldValidate: true });
      resetNewPatientForm();

      toast({
        title: t(reused ? 'appointment.patientReused' : 'appointment.patientCreated'),
        description: t('appointment.patientReady', { name: created.name }),
      });

      return created;
    } catch (error) {
      const message = error instanceof Error ? error.message : t('appointment.createFailed');
      setSubmissionError(message);
      setSubmissionErrorId('new-patient-panel');
      return null;
    } finally {
      setSavingNewPatient(false);
    }
  };

  const submit = async (data: FormData, continueToFinder = false) => {
    setSubmissionError(null);
    const expired = !unchangedSchedule && new Date(data.start).getTime() < Date.now();
    if (expired || !startIsAvailable) {
      setSubmissionError(t(expired ? 'appointment.pastStart' : 'appointment.unavailableStart'));
      setSubmissionErrorId('error-slot-conflict');
      return;
    }
    const patient = localPatients.find((p) => p.id === data.patientId);
    const type = data.type ?? 'consultation';
    const enrichedData: AppointmentDialogSubmitData = {
      ...data,
      title: data.title.trim() || appointmentTypeLabel(getAppointmentType(type, availabilitySettings), t),
      patientName: patient ? patient.name : undefined,
      syncToGoogle: false,
    };

    if (!patient) {
      const created = await saveNewPatient();
      if (!created) {
        return;
      }

      enrichedData.patientId = created.id;
      enrichedData.patientName = created.name;
    }

    try {
      if (continueToFinder && onScheduleNext && patient) {
        await onScheduleNext(patient.name, enrichedData);
        return;
      }
      if (onSubmit) {
        await onSubmit(enrichedData);
      }
      if (effectiveMode === "create") {
        onAppointmentCreated?.(enrichedData);
      } else {
        onUpdated?.(enrichedData);
      }
      onOpenChange(false);
    } catch (error: unknown) {
      if (error instanceof Error && error.name === 'SlotConflictError') {
        setSubmissionError(error.message);
        setSubmissionErrorId('error-slot-conflict');
        return;
      }
      setSubmissionError(error instanceof Error ? error.message : t('appointment.createFailed'));
      setSubmissionErrorId('error-slot-conflict');
    }
  };

  const handleDelete = async () => {
    if (!onDelete) {
      return;
    }

    try {
      await onDelete();
      setDeleteConfirmOpen(false);
    } catch (error) {
      toast({
        title: t('appointment.deleteFailed'),
        description: error instanceof Error ? error.message : t('appointment.unableToDelete'),
        variant: "destructive",
      });
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) requestClose(); }}>
      <DialogContent
        ref={pickerContainerRef}
        className="border-border/70 p-0 shadow-2xl sm:max-w-[800px] md:shadow-medium"
        onOpenAutoFocus={(event) => {
          // Keep the keyboard closed on touch devices until the user taps a field.
          if (isMobilePicker || window.matchMedia('(pointer: coarse)').matches) {
            event.preventDefault();
            (event.currentTarget as HTMLElement | null)?.focus({ preventScroll: true });
          } else if (effectiveMode === "create" && firstNameRef.current && !firstNameRef.current.disabled) {
            event.preventDefault();
            firstNameRef.current.focus();
          }
        }}
        onInteractOutside={(event) => {
          if (openTimePicker) event.preventDefault();
        }}
        onEscapeKeyDown={(event) => {
          if (openTimePicker) {
            event.preventDefault();
            setOpenTimePicker(null);
          }
        }}
      >
        <div className="max-h-[calc(100dvh-1rem)] overflow-y-auto rounded-[inherit] sm:max-h-[calc(100vh-2rem)]" data-testid="booking-dialog">
          <div className="border-b border-border/60 bg-gradient-to-br from-primary/10 via-background to-background px-5 py-3 sm:px-6">
            <DialogHeader className="space-y-2 text-left">
              <div className="flex items-start gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-primary text-primary-foreground shadow-sm">
                  <ClipboardList className="h-4 w-4" />
                </div>
                <div className="space-y-1">
                  <DialogTitle className="text-lg font-semibold tracking-tight">
                    {effectiveMode === "create" ? t('createAppointment.title') : t('editAppointment.title')}
                  </DialogTitle>
                  <DialogDescription className="max-w-2xl text-xs leading-relaxed">
                    {t('createAppointment.description')}
                  </DialogDescription>
                </div>
              </div>
            </DialogHeader>
          </div>

          <Tabs value={activeTab} onValueChange={setActiveTab}>
            {effectiveMode === 'edit' && (
              <TabsList className="mx-5 my-2 grid h-auto min-h-10 grid-cols-2 items-stretch gap-1 rounded-lg border border-slate-300 bg-slate-100 p-1 sm:mx-6 md:border-border md:bg-muted/40">
                <TabsTrigger value="details" className="min-h-8 min-w-0 whitespace-normal rounded-md border border-transparent px-2 py-1.5 text-xs transition-colors hover:bg-background/70 data-[state=active]:border-primary/25 data-[state=active]:bg-background data-[state=active]:text-primary data-[state=active]:shadow-sm sm:text-sm" data-testid="appointment-details-tab">
                  <ClipboardList className="mr-1.5 h-3.5 w-3.5 shrink-0" />
                  {t('createAppointment.appointmentDetails')}
                </TabsTrigger>
                <TabsTrigger value="history" className="min-h-8 min-w-0 whitespace-normal rounded-md border border-transparent px-2 py-1.5 text-xs transition-colors hover:bg-background/70 data-[state=active]:border-primary/25 data-[state=active]:bg-background data-[state=active]:text-primary data-[state=active]:shadow-sm sm:text-sm" data-testid="appointment-history-tab">
                  <History className="mr-1.5 h-3.5 w-3.5 shrink-0" />
                  {t('patientHistory.title')}
                </TabsTrigger>
              </TabsList>
            )}
          <div className="grid">
          <TabsContent forceMount value="details" className="col-start-1 row-start-1 mt-0 data-[state=inactive]:invisible data-[state=inactive]:pointer-events-none">
          <form autoComplete="off" onSubmit={handleSubmit((data) => submit(data))}>
            <div className="space-y-3 px-5 py-4 sm:px-6">
              {/* Box 1: Title and Patient */}
                <div className="grid gap-3 sm:grid-cols-2">
                  <section aria-label={t('appointment.title')} className="min-w-0 space-y-1.5 rounded-2xl border border-slate-300 bg-slate-100 p-2.5 shadow-sm md:rounded-panel md:border-border md:bg-muted/30 md:p-3 md:shadow-none">
                    <div className="grid grid-cols-2 items-start gap-3 pt-2">
                      <div className="relative min-w-0">
                        <Label htmlFor="title" className="absolute left-3 top-0 z-10 -translate-y-1/2 bg-background px-1 text-xs leading-none text-muted-foreground">
                          {t('appointment.title')}
                        </Label>
                        <Input
                          id="title"
                          data-testid="appointment-title-input"
                          autoComplete="off"
                          {...register("title")}
                          placeholder={appointmentTypeLabel(getAppointmentType(watch("type") ?? 'procedure', availabilitySettings), t)}
                          className="h-10 border-border bg-background shadow-sm"
                        />
                      </div>
                      <div className="relative min-w-0">
                        <Label id="appointment-type-label" htmlFor="type" className="absolute left-3 top-0 z-10 -translate-y-1/2 bg-background px-1 text-xs leading-none text-muted-foreground">{t('createAppointment.type')}</Label>
                        <Select
                          disabled={availabilityLoading || availabilityError}
                          onValueChange={(val) => {
                            const type = Object.keys(getAppointmentTypes(availabilitySettings)).find((type) => type === val);
                            if (!type) throw new Error('Invalid appointment type');
                            setValue("type", type, { shouldDirty: true, shouldValidate: true });
                            const duration = getAppointmentTypeDuration(type, availabilitySettings);
                            setValue("duration", String(duration) as AppointmentDuration, { shouldDirty: true, shouldValidate: true });
                          }}
                          value={watch("type") ?? "procedure"}
                        >
                          <SelectTrigger id="type" aria-labelledby="appointment-type-label" data-testid="appointment-type-select" className="h-10 border-border bg-background shadow-sm">
                            <SelectValue placeholder={t('appointment.selectType')}>
                              <span className="inline-flex min-w-0 items-center gap-2">
                                <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: getAppointmentType(watch("type") ?? "procedure", availabilitySettings).color }} aria-hidden="true" />
                                <span className="truncate">{appointmentTypeLabel(getAppointmentType(watch("type") ?? "procedure", availabilitySettings), t)}</span>
                              </span>
                            </SelectValue>
                          </SelectTrigger>
                          <SelectContent>
                            {Object.entries(getAppointmentTypes(availabilitySettings)).map(([type, definition]) => (
                              <SelectItem key={type} value={type} data-testid={`appointment-type-option-${type}`} className="focus:bg-muted focus:text-foreground data-[highlighted]:bg-muted data-[highlighted]:text-foreground">
                                <span className="inline-flex items-center gap-2">
                                  <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: definition.color }} aria-hidden="true" />
                                  <span className="flex flex-col">
                                    <span>{appointmentTypeLabel(definition, t)}</span>
                                    {definition.descriptionKey && <span className="text-xs text-muted-foreground">{t(definition.descriptionKey)}</span>}
                                  </span>
                                </span>
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    </div>
                    <div className="space-y-1.5 pt-2">
                      <Label id="appointment-duration-label">{t('createAppointment.duration')}</Label>
                      <div role="group" aria-labelledby="appointment-duration-label" data-testid="duration-select" className="grid grid-cols-5 gap-1 rounded-lg border border-border bg-background p-1">
                        {APPOINTMENT_DURATIONS.map((minutes) => (
                          <Button
                            key={minutes}
                            type="button"
                            size="sm"
                            variant={Number(durationValue) === minutes ? 'default' : 'ghost'}
                            aria-pressed={Number(durationValue) === minutes}
                            aria-label={t('settings.minutes', { n: minutes })}
                            data-testid={`duration-option-${minutes}`}
                            className={cn(
                              'h-9 min-w-0 px-0.5 text-[11px] tabular-nums transition-[background-color,box-shadow] duration-100 sm:h-8 md:duration-100',
                              Number(durationValue) === minutes ? 'font-semibold text-primary-foreground shadow-sm' : 'text-foreground'
                            )}
                            onClick={() => setValue('duration', String(minutes) as AppointmentDuration, { shouldDirty: true, shouldValidate: true })}
                          >
                            {t('appointment.durationShort', { n: minutes })}
                          </Button>
                        ))}
                      </div>
                    </div>
                  </section>

                  <section aria-label={t('appointment.patient')} className="relative flex min-w-0 flex-col gap-1.5 rounded-2xl border border-primary/20 bg-primary/5 p-2.5 shadow-sm md:rounded-panel md:p-3 md:shadow-none">
                    <Label id="appointment-patient-label" htmlFor={selectedPatient ? undefined : 'patient-first-name'} className="text-sm font-medium">
                      {t('appointment.patient')}
                    </Label>
                    {selectedPatient ? (
                      <div className="space-y-2">
                        <div data-testid="selected-patient" role="status" className="flex items-center gap-2 rounded-md border border-success/30 bg-success/10 px-3 py-2 text-sm font-semibold text-success">
                          <Check className="h-4 w-4 shrink-0" />
                          <span className="min-w-0 break-words">
                            {selectedPatient.name}
                            {selectedPatientRecord && patientDistinction(selectedPatientRecord) && (
                              <span className="block text-xs font-normal text-muted-foreground">{patientDistinction(selectedPatientRecord)}</span>
                            )}
                          </span>
                        </div>
                        {effectiveMode === 'edit' && selectedPatientRecord && onScheduleNext && (
                          <Button type="button" variant="outline" data-testid="schedule-next"
                            className="w-full gap-2 border-success/50 bg-success/5 text-success hover:bg-success/10 hover:text-success"
                            disabled={busy || patientsLoading || patientLoadError}
                            onClick={() => changed ? setConfirmation('next') : void onScheduleNext(selectedPatient.name)}>
                            <CalendarDays className="h-4 w-4" />{t('appointment.scheduleNext')}
                          </Button>
                        )}
                        <Button
                          type="button"
                          variant="ghost"
                          data-testid="change-patient-btn"
                          className="h-10 w-full text-sm"
                          disabled={saving || savingNewPatient || formState.isSubmitting}
                          onClick={() => {
                            setValue('patientId', null, { shouldDirty: true, shouldValidate: true });
                            setSubmissionError(null);
                            resetNewPatientForm();
                            setSuggestionQuery({ firstName: '', lastName: '' });
                          }}
                        >
                          <X className="mr-2 h-4 w-4" />
                          {t('appointment.changePatient')}
                        </Button>
                      </div>
                    ) : (
                      <div data-testid="new-patient-panel" className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                        <Input
                          ref={firstNameRef}
                          id="patient-first-name"
                          className={effectiveMode === "create"
                            ? "placeholder-shown:border-primary/60 placeholder-shown:bg-primary/[0.08] placeholder-shown:placeholder:text-primary focus:placeholder-shown:border-primary"
                            : undefined}
                          data-testid="patient-first-name"
                          aria-label={t('appointment.firstName')}
                          aria-describedby="patient-search-hint"
                          autoComplete="given-name"
                          placeholder={t('appointment.firstName')}
                          value={newPatientForm.firstName}
                          disabled={saving || savingNewPatient || formState.isSubmitting}
                          onChange={(event) => setNewPatientForm((current) => ({ ...current, firstName: event.target.value }))}
                        />
                        <Input
                          id="patient-last-name"
                          data-testid="patient-last-name"
                          aria-label={t('appointment.lastName')}
                          aria-describedby="patient-search-hint"
                          autoComplete="family-name"
                          placeholder={t('appointment.lastName')}
                          value={newPatientForm.lastName}
                          disabled={saving || savingNewPatient || formState.isSubmitting}
                          onChange={(event) => setNewPatientForm((current) => ({ ...current, lastName: event.target.value }))}
                        />
                        <Input
                          id="patient-phone"
                          data-testid="patient-phone"
                          type="tel"
                          aria-label={t('createPatient.phone')}
                          autoComplete="tel"
                          placeholder={t('createPatient.phone')}
                          value={newPatientForm.phone}
                          disabled={saving || savingNewPatient || formState.isSubmitting}
                          onChange={(event) => setNewPatientForm((current) => ({ ...current, phone: event.target.value }))}
                          className="col-span-2 sm:col-span-1"
                        />
                      </div>
                    )}
                    {!selectedPatient && (
                      <p id="patient-search-hint" data-testid="patient-search-hint" role="status" aria-live="polite" className="text-xs text-muted-foreground">
                        {t(!newPatientForm.firstName.trim() && !newPatientForm.lastName.trim()
                          ? 'appointment.nameSearchHint'
                          : patientLoadError
                            ? 'appointment.patientLoadFailed'
                            : suggestionsPending || patientsLoading
                              ? 'appointment.searchingPatients'
                              : suggestedPatients.length > 0
                                ? 'appointment.nameMatchesFound'
                                : 'appointment.noNameMatches')}
                      </p>
                    )}
                    {patientLoadError && selectedPatient && (
                      <p role="alert" className="text-sm text-destructive">{t('appointment.patientLoadFailed')}</p>
                    )}
                    {!selectedPatient && !suggestionsPending && suggestedPatients.length > 0 && (
                      <div className="space-y-1" data-testid="patient-name-matches">
                        <div className="max-h-40 space-y-1 overflow-y-auto">
                          {suggestedPatients.slice(0, suggestionLimit).map((patient) => (
                            <Button
                              key={patient.id}
                              type="button"
                              variant="outline"
                              className="h-auto min-h-9 w-full justify-start whitespace-normal px-3 py-2 text-left text-sm"
                              data-testid={`patient-name-match-${patient.id}`}
                              disabled={saving || savingNewPatient || formState.isSubmitting}
                              onClick={() => {
                                setValue('patientId', patient.id, { shouldDirty: true, shouldValidate: true });
                                setSubmissionError(null);
                                resetNewPatientForm();
                              }}
                            >
                              <span>{`${patient.firstName} ${patient.lastName}`.trim()}</span>
                              {patientDistinction(patient) && <span className="text-xs text-muted-foreground">{patientDistinction(patient)}</span>}
                            </Button>
                          ))}
                          {suggestedPatients.length > suggestionLimit && (
                            <Button type="button" variant="ghost" data-testid="more-patient-matches" className="w-full whitespace-normal text-xs" onClick={() => setSuggestionLimit((limit) => limit + 10)}>
                              {t('appointment.morePatients', { shown: suggestionLimit, total: suggestedPatients.length })}
                            </Button>
                          )}
                        </div>
                      </div>
                    )}
                    {submissionError && submissionErrorId === 'new-patient-panel' && (
                      <p data-testid="new-patient-inline-error" role="alert" className="text-sm text-destructive">{submissionError}</p>
                    )}
                  </section>
                </div>

              {/* Box 3: Date (start/end) and Note */}
              <PickerAvailabilityContext.Provider value={getStarts}>
              <section className="space-y-3 rounded-2xl border border-slate-300 bg-slate-100 p-2.5 shadow-sm md:rounded-panel md:border-border md:bg-muted/30 md:p-3 md:shadow-none">
                    <FreeStartTimes
                      day={selectedStart}
                      starts={selectedStarts}
                      duration={Number(durationValue ?? '30')}
                      slots={workingSlots}
                      availableDurations={availableDurations}
                      loading={availabilityLoading}
                      error={availabilityError}
                      onSelect={(date, fittingDuration) => {
                        setValue('duration', String(fittingDuration) as AppointmentDuration, { shouldDirty: true, shouldValidate: true });
                        setValue('start', toDateTimeLocal(date), { shouldDirty: true, shouldValidate: true });
                        setValue('end', toDateTimeLocal(addMinutes(date, fittingDuration)), { shouldDirty: true, shouldValidate: true });
                      }}
                    />
                    {!availabilityLoading && !availabilityError && !startIsAvailable && <p role="alert" className="text-sm text-destructive">{t(selectedStart.getTime() < cutoff ? 'appointment.pastStart' : 'appointment.unavailableStart')}</p>}
                <div className="grid gap-3 sm:grid-cols-[minmax(210px,30fr)_minmax(145px,15fr)_minmax(0,65fr)]">
                    <div className="min-w-0 space-y-1.5">
                      <Label htmlFor="start" className="flex items-center gap-2">
                        <CalendarDays className="h-3.5 w-3.5 text-muted-foreground" />
                        {t('appointment.start')}
                      </Label>
                      <PickerLocalization>
                      <DateTimePicker
                        ampm={false}
                        format="dd/MM/yyyy HH:mm"
                        slots={{ layout: AppointmentPickerLayout, dialog: AppointmentPickerDialog }}
                        views={isMobilePicker ? ["year", "month", "day"] : undefined}
                        closeOnSelect={false}
                        minutesStep={15}
                        timeSteps={{ minutes: 15 }}
                        desktopModeMediaQuery="(min-width: 640px)"
                        disabled={availabilityLoading || availabilityError}
                        shouldDisableDate={(date) => date.getTime() < new Date().setHours(0, 0, 0, 0) || !availabilitySettings?.workingDays.includes(date.getDay())}
                        shouldDisableTime={(date, view) => {
                          const available = getStarts(date);
                          return !available.some((start) => start.getHours() === date.getHours() &&
                            (view === 'hours' || start.getMinutes() === date.getMinutes()));
                        }}
                        open={openTimePicker === "start"}
                        onOpen={() => setOpenTimePicker("start")}
                        onClose={() => setOpenTimePicker(null)}
                        value={startValue ? new Date(startValue) : null}
                        onChange={(date) => {
                          if (date && isValid(date)) {
                            setValue("start", toDateTimeLocal(date), {
                              shouldDirty: true,
                              shouldValidate: true,
                            });
                          }
                        }}
                        slotProps={{
                          textField: {
                            id: "start",
                            size: "small",
                            fullWidth: true,
                            onClick: (event) => {
                              if (!(event.target as HTMLElement).closest('button')) setOpenTimePicker("start");
                            },
                            onKeyDown: (event) => {
                              if ((event.target as HTMLElement).closest('button')) return;
                              if (event.key === "Enter" || event.key === "ArrowDown") {
                                event.preventDefault();
                                setOpenTimePicker("start");
                              }
                            },
                            inputProps: { "data-testid": "appointment-start-input", "aria-haspopup": "dialog" },
                          },
                          popper: { container: () => pickerContainerRef.current, sx: { zIndex: 2100 } },
                          desktopTrapFocus: { disableEnforceFocus: true },
                        }}
                      />
                      </PickerLocalization>
                    </div>

                    <div className="min-w-0 space-y-1.5">
                      <Label htmlFor="end" className="flex items-center gap-2">
                        <Clock3 className="h-3.5 w-3.5 text-muted-foreground" />
                        {t('appointment.end')}
                      </Label>
                      <Input
                        id="end"
                        data-testid="appointment-end-input"
                        readOnly
                        value={endValue && isValid(new Date(endValue)) ? format(new Date(endValue), "dd/MM/yyyy HH:mm") : ""}
                        className="h-10 border-border bg-muted/50 shadow-sm"
                      />
                    </div>

                  <div className="min-w-0 space-y-1.5">
                    <Label htmlFor="notes" className="flex items-center gap-2">
                      <FileText className="h-3.5 w-3.5 text-muted-foreground" />
                      {t('editAppointment.notes')}
                    </Label>
                    <Textarea
                      id="notes"
                      data-testid="appointment-notes"
                      {...register("notes")}
                      rows={1}
                      className="h-10 min-h-10 border-border bg-background shadow-sm"
                    />
                    {onReviewDocumentation && (
                      <Button type="button" variant="ghost" size="sm" className="h-auto whitespace-normal text-left"
                        data-testid="review-appointment-reminder" disabled={reviewingDocumentation || saving}
                        onClick={async () => {
                          setReviewingDocumentation(true);
                          setSubmissionError(null);
                          try {
                            await onReviewDocumentation();
                          } catch (error) {
                            setSubmissionError(error instanceof Error ? error.message : t('documentation.reviewFailed'));
                            setSubmissionErrorId('documentation-review-error');
                          } finally {
                            setReviewingDocumentation(false);
                          }
                        }}>
                        {t(reviewingDocumentation ? 'appointment.saving' : 'documentation.markReviewed')}
                      </Button>
                    )}
                    {submissionErrorId === 'documentation-review-error' && submissionError && (
                      <p role="alert" className="text-sm text-destructive">{submissionError}</p>
                    )}
                  </div>
                </div>
              </section>
              </PickerAvailabilityContext.Provider>

              {submissionError && submissionErrorId === 'error-slot-conflict' && (
                <div data-testid="error-slot-conflict" role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 p-2 text-sm text-destructive">
                  {submissionError}
                </div>
              )}
            </div>

            <DialogFooter className="sticky bottom-0 z-10 flex-row gap-2 border-t border-border/60 bg-background/95 px-4 pb-[calc(0.5rem+env(safe-area-inset-bottom))] pt-2 backdrop-blur [&>button]:flex-1 sm:gap-3 sm:space-x-0 sm:px-6 sm:py-3 sm:[&>button]:flex-none">
              {effectiveMode === "edit" && onDelete && (
                <Button
                  type="button"
                  variant="destructive"
                  data-testid="delete-appointment-btn"
                  onClick={() => setDeleteConfirmOpen(true)}
                  className="h-10"
                >
                  {t('appointment.delete')}
                </Button>
              )}
              {effectiveMode === "create" && selectedDate && onBlockSlot && (
                <Button
                  type="button"
                  variant="ghost"
                  data-testid="block-slot-btn"
                  disabled={busy || availabilityLoading}
                  onClick={() => changed ? setConfirmation('block') : void blockSelectedSlot()}
                  title={t('appointment.blockSlot')}
                  aria-label={t('appointment.blockSlot')}
                  className="h-10 min-w-0 justify-start truncate px-2 text-left text-destructive hover:bg-destructive/10 hover:text-destructive sm:mr-auto sm:px-3 md:hover:bg-destructive/10 md:hover:text-destructive"
                >
                  {blockingSlot ? t('appointment.blockingSlot') : t('appointment.blockSlotShort')}
                </Button>
              )}
              <Button type="button" variant="outline" disabled={busy} data-testid="cancel-booking-btn" onClick={requestClose} className="h-10 border-border/70">
                {t('editAppointment.cancel')}
              </Button>
              <Button
                type="submit"
                data-testid="booking-submit-btn"
                disabled={busy || !formState.isValid || !startIsAvailable ||
                  (!selectedPatient && !newPatientForm.firstName.trim())}
                className="h-10 px-5 shadow-sm"
              >
                {saving || savingNewPatient || formState.isSubmitting ? t('appointment.saving') : effectiveMode === "create" ? t('appointment.create') : t('appointment.save')}
              </Button>
            </DialogFooter>
          </form>
          </TabsContent>
          {effectiveMode === 'edit' && (
            <TabsContent forceMount value="history" className="col-start-1 row-start-1 mt-0 px-5 pb-4 pt-1 data-[state=inactive]:invisible data-[state=inactive]:pointer-events-none sm:px-6" data-testid="appointment-history">
              {selectedPatient && <p className="mb-3 break-words text-sm font-medium">{selectedPatient.name}</p>}
              <PatientAppointmentHistory
                key={patientIdValue}
                patientId={patientIdValue}
                active={open && activeTab === 'history'}
                currentAppointmentId={appointment?.id}
              />
            </TabsContent>
          )}
          </div>
          </Tabs>
        </div>
      </DialogContent>
      <AlertDialog open={confirmation !== null} onOpenChange={(next) => { if (!next) setConfirmation(null); }}>
        <AlertDialogContent data-testid="booking-changes">
          <AlertDialogHeader>
            <AlertDialogTitle>{t(confirmation === 'next' ? 'appointment.saveFirst' : 'appointment.discardTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t(confirmation === 'next' ? 'appointment.saveFirstDescription' : 'appointment.discardDescription')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="keep-editing">{t('appointment.keepEditing')}</AlertDialogCancel>
            <AlertDialogAction data-testid="confirm-booking-changes" disabled={busy}
              onClick={() => {
                if (confirmation === 'next') void handleSubmit((data) => submit(data, true))();
                else if (confirmation === 'block') void blockSelectedSlot();
                else onOpenChange(false);
              }}>
              {t(confirmation === 'next' ? 'appointment.saveContinue' : confirmation === 'block' ? 'appointment.discardBlock' : 'appointment.discard')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={deleteConfirmOpen} onOpenChange={setDeleteConfirmOpen}>
        <AlertDialogContent data-testid="delete-appointment-confirm-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>{t('appointment.deleteConfirmTitle')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('appointment.deleteConfirmDescription')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="cancel-delete-btn">{t('editAppointment.cancel')}</AlertDialogCancel>
            <AlertDialogAction data-testid="confirm-delete-btn" onClick={() => void handleDelete()}>
              {t('appointment.delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Dialog>
  );
}
