import { lazy, Suspense, useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { APP_NAVIGATION, Sidebar } from '@/components/layout/Sidebar';
import { FindNextAvailable } from '@/components/dashboard/FindNextAvailable';
import { ChunkErrorBoundary } from '@/components/layout/ChunkErrorBoundary';
import { DashboardHeader } from '@/components/dashboard/DashboardHeader';
import { Patient, Appointment, AppointmentSettings, BlockedSlot } from '@/types/appointment';
import { appointmentsStorage, patientsStorage, settingsStorage } from '@/lib/storage';
import { useI18n } from '@/i18n';
import { useToast } from '@/hooks/use-toast';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Loader2, Menu, Plus } from 'lucide-react';
import { format, isSameDay, isSameMonth, isSameWeek, isValid } from 'date-fns';
import { useDocumentationReminders } from '@/hooks/use-documentation-reminders';
import { appointmentTimes } from '@/lib/documentationReminders';
import BrandLogo from '@/components/brand/BrandLogo';
import brand from '@/config/brand.json';
import type { AppointmentDuration } from '@/lib/appointmentTypes';
import { getAvailableStarts } from '@/lib/appointmentAvailability';
import { useIsMobile } from '@/hooks/use-mobile';
import { useScheduleSync } from '@/hooks/use-schedule-sync';

const loadWeeklyScheduler = () => import('@/components/dashboard/WeeklyScheduler');
const loadMobileAgenda = () => import('@/components/dashboard/MobileAgenda');
const WeeklyScheduler = lazy(() => loadWeeklyScheduler().then((module) => ({ default: module.WeeklyScheduler })));
const MobileAgenda = lazy(() => loadMobileAgenda().then((module) => ({ default: module.MobileAgenda })));
const loadAppointmentDialog = () => import('@/components/appointments/AppointmentDialog');
const PatientList = lazy(() => import('@/components/patients/PatientList').then((module) => ({ default: module.PatientList })));
const MonthlyStatistics = lazy(() => import('@/components/statistics/MonthlyStatistics').then((module) => ({ default: module.MonthlyStatistics })));
const TabbedSettingsPanel = lazy(() => import('@/components/settings/TabbedSettingsPanel').then((module) => ({ default: module.TabbedSettingsPanel })));
const CreatePatientDialog = lazy(() => import('@/components/patients/CreatePatientDialog').then((module) => ({ default: module.CreatePatientDialog })));
const DocumentationSummary = lazy(() => import('@/components/dashboard/DocumentationSummary').then((module) => ({ default: module.DocumentationSummary })));
const DocumentationReviewDialog = lazy(() => import('@/components/dashboard/DocumentationSummary').then((module) => ({ default: module.DocumentationReviewDialog })));

function FeatureLoading() {
  return <div className="flex min-h-32 items-center justify-center" role="status" aria-live="polite"><Loader2 className="h-5 w-5 animate-spin text-primary motion-reduce:animate-none" /></div>;
}

const rangesOverlap = (
  startA: number,
  endA: number,
  startB: number,
  endB: number
) => startA < endB && startB < endA;

const Index = () => {
  const { t, initialSettings } = useI18n();
  const { toast } = useToast();
  const isMobile = useIsMobile();
  const [activeTab, setActiveTab] = useState('dashboard');
  const [brandSettings, setBrandSettings] = useState<Pick<AppointmentSettings, 'practiceName' | 'logoDataUrl' | 'appointmentTypes'>>(initialSettings ?? {});
  const brandName = brandSettings.practiceName?.trim() || t('sidebar.appName');
  const [mobileNavigationOpen, setMobileNavigationOpen] = useState(false);
  const [appointmentDialogOpen, setAppointmentDialogOpen] = useState(false);
  const [appointmentDialogMounted, setAppointmentDialogMounted] = useState(false);
  // A new lazy component per attempt: React.lazy remembers a rejected import and would never retry it.
  const [dialogLoader, setDialogLoader] = useState(() => ({ attempt: 0, Component: lazy(loadAppointmentDialog) }));
  const AppointmentDialog = dialogLoader.Component;
  const appointmentDialogOpenRef = useRef(false);
  appointmentDialogOpenRef.current = appointmentDialogOpen;
  const dialogLoadFailedRef = useRef(false);
  const [findAvailableOpen, setFindAvailableOpen] = useState(false);
  const [findSession, setFindSession] = useState(0);
  const findTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [patientDialogOpen, setPatientDialogOpen] = useState(false);
  const [selectedDate, setSelectedDate] = useState<Date>();
  const [selectedDuration, setSelectedDuration] = useState<AppointmentDuration>();
  const [followUp, setFollowUp] = useState<{ source: Appointment; name: string; notBefore: number }>();
  const appointmentInitialValues = useMemo(() => selectedDuration
    ? { duration: `${selectedDuration}` as const, ...(followUp && { patientId: followUp.source.patientId, type: 'follow-up' }) }
    : undefined, [selectedDuration, followUp]);
  const [refreshTrigger, setRefreshTrigger] = useState(0);
  const [patientRefreshTrigger, setPatientRefreshTrigger] = useState(0);
  const [blockedSlots, setBlockedSlots] = useState<BlockedSlot[]>(initialSettings?.blockedSlots ?? []);
  const [selectedAppointment, setSelectedAppointment] = useState<Appointment | null>(null);
  const [selectedPatient, setSelectedPatient] = useState<Patient | null>(null);
  const [savingAppointment, setSavingAppointment] = useState(false);
  const appointmentSaveInFlightRef = useRef(false);
  const [sidebarAppointments, setSidebarAppointments] = useState<Appointment[]>([]);
  const [documentationReviewDay, setDocumentationReviewDay] = useState<string | null>(null);
  const [dismissedDocumentation, setDismissedDocumentation] = useState<Set<string>>(() => new Set());
  const [patientSummary, setPatientSummary] = useState({ total: 0, newThisMonth: 0 });
  const [patientStatsError, setPatientStatsError] = useState(false);
  const [overviewLoading, setOverviewLoading] = useState(true);
  const overviewLoaded = useRef(false);
  const [overviewError, setOverviewError] = useState(false);
  const [today, setToday] = useState(() => new Date());
  const appointmentVersion = useRef(0);
  const [remoteRefresh, setRemoteRefresh] = useState(0);
  useScheduleSync({
    enabled: activeTab === 'dashboard' || appointmentDialogOpen || findAvailableOpen,
    onAppointments: (records) => {
      appointmentVersion.current++;
      setSidebarAppointments(records);
      if (findAvailableOpen) setRemoteRefresh((n) => n + 1);
    },
    onSettings: (settings) => {
      setBrandSettings(settings);
      setBlockedSlots(settings.blockedSlots ?? []);
      if (findAvailableOpen) setRemoteRefresh((n) => n + 1);
    },
    onError: () => toast({ title: t('dashboard.syncFailed'), variant: 'destructive' }),
  });

  const handleDialogLoadFailure = useCallback(() => {
    // Background loading stays quiet and stops; only a failure the user is waiting on is reported.
    dialogLoadFailedRef.current = true;
    setDialogLoader((current) => ({ attempt: current.attempt + 1, Component: lazy(loadAppointmentDialog) }));
    setAppointmentDialogMounted(false);
    if (!appointmentDialogOpenRef.current) return;
    setAppointmentDialogOpen(false);
    setFollowUp(undefined);
    setSelectedAppointment(null);
    setSelectedDate(undefined);
    setSelectedDuration(undefined);
    toast({ title: t('common.error'), description: t('appointment.loadFailed'), variant: 'destructive' });
  }, [t, toast]);

  const handleCreateAppointment = (date?: Date) => {
    if (date && date.getTime() < Date.now()) {
      toast({ title: t('appointment.pastStart'), variant: 'destructive' });
      return;
    }
    setSelectedAppointment(null);
    setSelectedDuration(undefined);
    setSelectedDate(date);
    setAppointmentDialogOpen(true);
  };

  const handleFindAppointment = (date: Date, duration: AppointmentDuration) => {
    setFindAvailableOpen(false);
    setSelectedAppointment(null);
    setSelectedDate(date);
    setSelectedDuration(duration);
    setAppointmentDialogOpen(true);
  };

  const handleOpenFinder = (trigger: HTMLButtonElement) => {
    setFollowUp(undefined);
    findTriggerRef.current = trigger;
    setFindSession((session) => session + 1);
    setFindAvailableOpen(true);
  };

  const handleAppointmentClick = (appointment: Appointment) => {
    setSelectedAppointment(appointment);
    setSelectedDate(undefined);
    setAppointmentDialogOpen(true);
  };

  const handleBlockSlot = async (start: Date, end: Date) => {
    const settings = await settingsStorage.get();
    const blockedSlots = settings.blockedSlots ?? [];
    const alreadyBlocked = blockedSlots.some((slot) =>
      new Date(slot.startTime).getTime() === start.getTime() && new Date(slot.endTime).getTime() === end.getTime()
    );
    if (alreadyBlocked) return;
    const nextBlockedSlots = [
        ...blockedSlots,
        { id: `blocked-${Date.now()}`, startTime: start.toISOString(), endTime: end.toISOString() },
    ];
    await settingsStorage.update({ blockedSlots: nextBlockedSlots });
    setBlockedSlots(nextBlockedSlots);
    toast({ title: t('appointment.blockedTitle'), description: t('appointment.blockedDescription') });
  };

  const handleUnblockSlot = async (slot: BlockedSlot) => {
    const settings = await settingsStorage.get();
    const nextBlockedSlots = (settings.blockedSlots ?? []).filter((candidate) => candidate.id !== slot.id);
    await settingsStorage.update({ blockedSlots: nextBlockedSlots });
    setBlockedSlots(nextBlockedSlots);
    toast({ title: t('appointment.unblockedTitle'), description: t('appointment.unblockedDescription') });
  };
  
  const handlePatientClick = (patient: Patient) => {
    setSelectedPatient(patient);
    setPatientDialogOpen(true);
  };

  const handleCreatePatient = () => {
    setSelectedPatient(null);
    setPatientDialogOpen(true);
  };

  const handleRefresh = useCallback(() => {
    setRefreshTrigger(prev => prev + 1);
  }, []);

  const documentation = useDocumentationReminders(sidebarAppointments, handleRefresh);
  const todayDocumentation = documentation.todaySummary;
  const selectedDocumentationSummary = documentationReviewDay === documentation.today
    ? todayDocumentation
    : documentation.summaries.find((summary) => summary.day === documentationReviewDay);

  const handleDocumentationNotesSave = async (notes: { id: string; notes: string }[]) => {
    try {
      // The JSON store writes whole files; avoid parallel read-modify-write updates.
      for (const note of notes) {
        const updated = await appointmentsStorage.update(note.id, { notes: note.notes });
        setSidebarAppointments((current) => current.map((record) => record.id === updated.id ? updated : record));
      }
    } finally {
      handleRefresh();
    }
  };

  const handleDocumentationAcknowledgement = async (appointments: Appointment[]) => {
    const documentationReviewedAt = new Date().toISOString();
    try {
      // The JSON store writes whole files; avoid parallel read-modify-write updates.
      for (const appointment of appointments) {
        const updated = await appointmentsStorage.update(appointment.id, { documentationReviewedAt });
        setSidebarAppointments((current) => current.map((record) => record.id === updated.id ? updated : record));
      }
    } finally {
      handleRefresh();
    }
  };

  const selectedNeedsReminderReview = selectedAppointment &&
    !sidebarAppointments.find((appointment) => appointment.id === selectedAppointment.id)?.documentationReviewedAt &&
    (documentation.previousIds.has(selectedAppointment.id) ||
     todayDocumentation?.pending.some((appointment) => appointment.id === selectedAppointment.id));
  const selectedNeedsReview = selectedNeedsReminderReview ||
    (selectedAppointment && documentation.latestEnded?.id === selectedAppointment.id);

  useEffect(() => {
    document.title = brandName === brand.name ? brand.name : `${brandName} | ${brand.name}`;
    return () => { document.title = brand.name; };
  }, [brandName]);

  useEffect(() => {
    const timer = setInterval(() => setToday(new Date()), 60_000);
    return () => clearInterval(timer);
  }, []);

  // The booking dialog is not needed for the first calendar paint. Its code is requested once the calendar
  // code and the overview data have arrived and the browser is idle, or immediately when it is opened.
  useEffect(() => {
    if (appointmentDialogMounted) return;
    if (appointmentDialogOpen) {
      setAppointmentDialogMounted(true);
      return;
    }
    if (overviewLoading || dialogLoadFailedRef.current) return;
    let active = true;
    let idle: number | undefined;
    const mount = () => setAppointmentDialogMounted(true);
    void (isMobile ? loadMobileAgenda() : loadWeeklyScheduler()).catch(() => undefined).then(() => {
      if (!active) return;
      idle = window.requestIdleCallback ? window.requestIdleCallback(mount, { timeout: 2000 }) : window.setTimeout(mount, 200);
    });
    return () => {
      active = false;
      if (idle !== undefined) (window.cancelIdleCallback ?? window.clearTimeout)(idle);
    };
  }, [appointmentDialogMounted, appointmentDialogOpen, overviewLoading, isMobile]);


  useEffect(() => {
    let isMounted = true;

    const loadSidebarStats = async () => {
      const started = appointmentVersion.current;
      if (!overviewLoaded.current) setOverviewLoading(true);
      setOverviewError(false);
      setPatientStatsError(false);
      try {
        const [patients, appointments] = await Promise.all([
          patientsStorage.getSummary().catch(() => {
            if (isMounted) setPatientStatsError(true);
            return null;
          }),
          appointmentsStorage.getAll(),
        ]);

        if (isMounted) {
          overviewLoaded.current = true;
          if (started === appointmentVersion.current) setSidebarAppointments(appointments);
          if (patients) setPatientSummary(patients);
        }
      } catch (error) {
        if (isMounted) {
          setOverviewError(true);
        }
      } finally {
        if (isMounted) setOverviewLoading(false);
      }
    };

    loadSidebarStats();

    return () => {
      isMounted = false;
    };
  }, [refreshTrigger, patientRefreshTrigger]);

  const sidebarStatItems = useMemo(
    () => [
      { label: t('sidebar.today'), value: sidebarAppointments.filter((appointment) => isValid(new Date(appointment.startTime)) && isSameDay(new Date(appointment.startTime), today)).length },
      { label: t('sidebar.thisWeek'), value: sidebarAppointments.filter((appointment) => isSameWeek(new Date(appointment.startTime), today, { weekStartsOn: 1 })).length },
      { label: t('sidebar.thisMonth'), value: sidebarAppointments.filter((appointment) => isSameMonth(new Date(appointment.startTime), today)).length },
      { label: t('sidebar.allTime'), value: sidebarAppointments.length },
    ],
    [sidebarAppointments, today, t]
  );

  const patientStatItems = [
    { label: t('sidebar.totalPatients'), value: patientSummary.total },
    { label: t('sidebar.newPatientsMonth'), value: patientSummary.newThisMonth },
  ];

  const activeTabTitle = {
    dashboard: t('sidebar.dashboard'),
    patients: t('sidebar.patients'),
    statistics: t('sidebar.statistics'),
    settings: t('sidebar.settings'),
  }[activeTab] ?? t('sidebar.dashboard');

  const handleTabChange = (tab: string) => {
    setActiveTab(tab);
    setMobileNavigationOpen(false);
  };

  // Save new or updated appointment to appointmentsStorage
  const handleSaveAppointment = async (data: any) => {
    if (appointmentSaveInFlightRef.current) {
      return;
    }

    appointmentSaveInFlightRef.current = true;
    setSavingAppointment(true);

    try {
      const [patientsArr, existingAppointments] = await Promise.all([
        patientsStorage.getAll(),
        appointmentsStorage.getAll(),
      ]);
      const patientObj = patientsArr.find((p: any) => {
        const id = p.id ?? p._id ?? p.patientId ?? String(p.email ?? p.name ?? '');
        return id === data.patientId;
      });
      let patientName: string | undefined = data.patientName;
      if (patientObj) {
        const fullName = `${patientObj.firstName ?? ''} ${patientObj.lastName ?? ''}`.trim();
        const legacyName = 'name' in patientObj && typeof patientObj.name === 'string' ? patientObj.name : undefined;
        patientName = (legacyName ?? fullName) || patientObj.email;
      }

      const originalTimes = selectedAppointment ? appointmentTimes(selectedAppointment) : null;
      const unchangedSchedule = originalTimes &&
        format(new Date(originalTimes.start), "yyyy-MM-dd'T'HH:mm") === data.start &&
        format(new Date(originalTimes.end), "yyyy-MM-dd'T'HH:mm") === data.end &&
        Number(data.duration) === selectedAppointment.duration;
      // Preserve exact persisted timestamps when only editing documentation/status.
      const startISO = new Date(unchangedSchedule ? originalTimes.start : data.start).toISOString();
      const endISO = new Date(unchangedSchedule ? originalTimes.end : data.end).toISOString();
      const startMs = new Date(startISO).getTime();
      const endMs = new Date(endISO).getTime();
      const durationMs = new Date(endISO).getTime() - new Date(startISO).getTime();
      const durationMinutes = Math.round(durationMs / (1000 * 60));
      const validDuration = durationMinutes as 30 | 45 | 60 | 90 | 120;

      const conflictingAppointment = !unchangedSchedule && existingAppointments.find((appointment: any) => {
        if (appointment.id === selectedAppointment?.id || appointment.status === 'cancelled') {
          return false;
        }

        const appointmentStart = new Date(appointment.startTime ?? appointment.start).getTime();
        const appointmentEnd = new Date(appointment.endTime ?? appointment.end).getTime();

        if (!Number.isFinite(appointmentStart) || !Number.isFinite(appointmentEnd)) {
          return false;
        }

        return rangesOverlap(startMs, endMs, appointmentStart, appointmentEnd);
      });

      if (conflictingAppointment) {
        const conflictError = new Error('This time range overlaps an existing appointment.');
        conflictError.name = 'SlotConflictError';
        toast({
          title: t('common.error'),
          description: conflictError.message,
          variant: 'destructive',
        });
        throw conflictError;
      }

      if (!unchangedSchedule) {
        const settings = await settingsStorage.get(true);
        const start = new Date(startMs);
        const available = getAvailableStarts(start, durationMinutes, settings, existingAppointments, selectedAppointment?.id, Date.now())
          .some((candidate) => candidate.getTime() === startMs);
        if (!available) {
          const error = new Error(t('appointment.unavailableStart'));
          error.name = 'SlotConflictError';
          throw error;
        }
      }

      if (selectedAppointment && selectedAppointment.id) {
        // update
        const updatedAppt = {
          id: selectedAppointment.id,
          title: data.title,
          patientId: data.patientId,
          patientName: patientName,
          type: data.type || 'consultation',
          startTime: unchangedSchedule ? selectedAppointment.startTime ?? startISO : startISO,
          endTime: unchangedSchedule ? selectedAppointment.endTime ?? endISO : endISO,
          duration: unchangedSchedule ? selectedAppointment.duration : validDuration,
          notes: data.notes,
          status: data.status || selectedAppointment.status || 'scheduled',
          createdAt: selectedAppointment.createdAt || new Date().toISOString()
        };
        const saved = await appointmentsStorage.update(selectedAppointment.id, updatedAppt);
        setSelectedAppointment(null);
        setAppointmentDialogOpen(false);
        handleRefresh();
        return saved;
      } else {
        // create
        const id = Date.now().toString();
        const newAppt = {
          id,
          title: data.title,
          patientId: data.patientId,
          patientName: patientName,
          type: data.type || 'procedure',
          startTime: startISO,
          endTime: endISO,
          duration: validDuration,
          notes: data.notes,
          status: 'scheduled' as const,
          createdAt: new Date().toISOString()
        };
        await appointmentsStorage.add(newAppt);
        setAppointmentDialogOpen(false);
      }

      handleRefresh();
    } catch (e) {
      if (e instanceof Error && 'status' in e && e.status === 409) {
        handleRefresh();
        const conflict = new Error(t('appointment.unavailableStart'));
        conflict.name = 'SlotConflictError';
        throw conflict;
      }
      if (e instanceof Error && e.name === 'SlotConflictError') {
        handleRefresh();
        throw e;
      }
      toast({
        title: t('common.error'),
        description: e instanceof Error ? e.message : 'Failed to save appointment',
        variant: 'destructive',
      });
      throw e;
    } finally {
      appointmentSaveInFlightRef.current = false;
      setSavingAppointment(false);
    }
  };

  const handleDeleteAppointment = async () => {
    if (!selectedAppointment?.id) {
      return;
    }

    try {
      await appointmentsStorage.delete(selectedAppointment.id);
      setSelectedAppointment(null);
      setSelectedDate(undefined);
      setAppointmentDialogOpen(false);
      handleRefresh();
      toast({
        title: 'Appointment deleted',
      });
    } catch (e) {
      console.error('Failed to delete appointment', e);
      toast({
        title: t('common.error'),
        description: e instanceof Error ? e.message : 'Failed to delete appointment',
        variant: 'destructive',
      });
    }
  };

  const renderNavigationTabs = () => (
    <TabsList aria-label={t('sidebar.menu')} className="hidden h-8 justify-start gap-0.5 rounded-lg border border-primary/20 bg-primary/5 p-0.5 text-heading shadow-sm md:inline-flex">
      {APP_NAVIGATION.map((item) => {
        const Icon = item.icon;
        return (
          <TabsTrigger
            key={item.id}
            value={item.id}
            data-testid={item.testId}
            className="h-full gap-1.5 rounded-md px-2.5 py-0 text-xs data-[state=inactive]:hover:bg-primary/10 data-[state=active]:bg-primary data-[state=active]:text-primary-foreground md:data-[state=active]:text-primary-foreground"
          >
            <Icon className="h-3.5 w-3.5" aria-hidden="true" />
            {t(item.nameKey)}
          </TabsTrigger>
        );
      })}
    </TabsList>
  );

  const renderContent = () => {
    switch (activeTab) {
      case 'dashboard':
        return (
          <>
            {isMobile ? <Suspense fallback={<FeatureLoading />}>
              <MobileAgenda
                onCreateAppointment={handleCreateAppointment}
                onFindAvailable={handleOpenFinder}
                onAppointmentClick={handleAppointmentClick}
                refreshTrigger={refreshTrigger}
                blockedSlots={blockedSlots}
                onUnblockSlot={handleUnblockSlot}
                documentationReminderIds={documentation.previousIds}
              />
            </Suspense> : (
                <Suspense fallback={<FeatureLoading />}>
                  <WeeklyScheduler
                    onCreateAppointment={handleCreateAppointment}
                    onAppointmentClick={handleAppointmentClick}
                    refreshTrigger={refreshTrigger}
                    blockedSlots={blockedSlots}
                    onUnblockSlot={handleUnblockSlot}
                    documentationReminderIds={documentation.previousIds}
                    onAppointmentsChanged={handleRefresh}
                  />
                </Suspense>
            )}
          </>
        );
      case 'patients':
        return (
          <Suspense fallback={<FeatureLoading />}>
            <PatientList
              onPatientClick={handlePatientClick}
              onCreatePatient={handleCreatePatient}
              onPatientDeleted={handleRefresh}
              refreshTrigger={refreshTrigger}
            />
          </Suspense>
        );
      case 'statistics':
        return (
          <Suspense fallback={<FeatureLoading />}>
            <MonthlyStatistics refreshTrigger={refreshTrigger} />
          </Suspense>
        );
      case 'settings':
        return (
          <Suspense fallback={<FeatureLoading />}>
            <TabbedSettingsPanel onSettingsSaved={(settings) => {
              setBrandSettings(settings);
              handleRefresh();
            }} onPatientsMerged={() => setRefreshTrigger((value) => value + 1)} />
          </Suspense>
        );
      default:
        return <div>{t('notFound.message')}</div>;
    }
  };

  return (
    <div className="min-h-screen bg-background flex">
      <Sidebar
        activeTab={activeTab}
        onTabChange={handleTabChange}
        stats={sidebarStatItems}
        afterToday={!isMobile && !overviewError && todayDocumentation && todayDocumentation.withoutNotes > 0 && (
          <Suspense fallback={null}>
            <DocumentationSummary
              summary={todayDocumentation}
              dismissed={dismissedDocumentation}
              onDismiss={(key) => setDismissedDocumentation((current) => new Set(current).add(key))}
              onReview={setDocumentationReviewDay}
            />
          </Suspense>
        )}
        patientStats={patientStatItems}
        patientStatsError={patientStatsError || overviewError}
        brandName={brandName}
        logoDataUrl={brandSettings.logoDataUrl}
        settings={brandSettings}
        overviewLoading={overviewLoading}
        overviewError={overviewError}
        onOverviewRetry={handleRefresh}
        showNavigation={false}
        className="hidden md:flex"
      />
      <Sheet open={mobileNavigationOpen} onOpenChange={setMobileNavigationOpen}>
        <SheetContent side="left" className="w-[18rem] p-0 sm:max-w-none">
          <SheetHeader className="sr-only">
            <SheetTitle>{t('sidebar.menu')}</SheetTitle>
          </SheetHeader>
          <Sidebar activeTab={activeTab} onTabChange={handleTabChange} stats={sidebarStatItems} patientStats={patientStatItems} patientStatsError={patientStatsError || overviewError} overviewLoading={overviewLoading} overviewError={overviewError} brandName={brandName} logoDataUrl={brandSettings.logoDataUrl} settings={brandSettings} className="h-full w-full border-r-0" />
        </SheetContent>
      </Sheet>
      <main className="flex-1 min-w-0 bg-gradient-to-b from-muted/25 via-background to-background p-4 sm:p-6 md:bg-none md:bg-workspace md:px-3 md:py-4">
        <header className="mb-5 flex items-center justify-between md:hidden">
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label="Open navigation"
            onClick={() => setMobileNavigationOpen(true)}
            className="h-10 w-10 rounded-xl bg-background/80 shadow-sm"
          >
            <Menu className="h-5 w-5" />
          </Button>
          <div className="flex min-w-0 flex-col items-center gap-1">
            <BrandLogo variant="horizontal" size={24} wordmarkClassName="text-base" />
            <h1 className="text-xs font-medium text-muted-foreground">{activeTabTitle}</h1>
          </div>
          <Button
            type="button"
            size="icon"
            aria-label={t('dashboard.newAppointment')}
            onClick={() => handleCreateAppointment()}
            className="h-10 w-10 rounded-xl shadow-sm"
          >
            <Plus className="h-5 w-5" />
          </Button>
        </header>
        <Tabs value={activeTab} onValueChange={handleTabChange} className="w-full"
          data-testid={!isMobile && activeTab === 'dashboard' ? 'scheduler-grid' : undefined}>
          {!isMobile && (
            <DashboardHeader brandName={brandName} logoDataUrl={brandSettings.logoDataUrl}
              navigation={renderNavigationTabs()} onCreateAppointment={handleCreateAppointment}
              onFindAvailable={handleOpenFinder} />
          )}
          <TabsContent value={activeTab} className="mt-0 md:mt-3">{renderContent()}</TabsContent>
        </Tabs>
      </main>
      
      {selectedDocumentationSummary && (
        <Suspense fallback={null}>
          <DocumentationReviewDialog key={selectedDocumentationSummary.day}
            summary={selectedDocumentationSummary}
            onClose={() => setDocumentationReviewDay(null)}
            onSaveNotes={handleDocumentationNotesSave}
            onAcknowledge={handleDocumentationAcknowledgement}
          />
        </Suspense>
      )}
      <FindNextAvailable
        key={findSession}
        open={findAvailableOpen}
        followUp={followUp}
        refreshTrigger={refreshTrigger + remoteRefresh}
        onOpenChange={(open) => {
          setFindAvailableOpen(open);
          if (!open && followUp) {
            handleAppointmentClick(followUp.source);
            setFollowUp(undefined);
          }
        }}
        onSelect={handleFindAppointment}
        triggerRef={findTriggerRef}
      />
      {(appointmentDialogMounted || appointmentDialogOpen) && <ChunkErrorBoundary key={dialogLoader.attempt} onError={handleDialogLoadFailure}><Suspense fallback={null}><AppointmentDialog
        open={appointmentDialogOpen}
        onOpenChange={(open) => {
          setAppointmentDialogOpen(open);
          if (!open) {
            setFollowUp(undefined);
            setSelectedAppointment(null);
            setSelectedDate(undefined);
            setSelectedDuration(undefined);
          }
        }}
        selectedDate={selectedDate}
        notBefore={followUp?.notBefore}
        initialValues={appointmentInitialValues}
        appointment={selectedAppointment}
        onScheduleNext={selectedAppointment ? async (name, changes) => {
          const source = changes ? await handleSaveAppointment(changes) : selectedAppointment;
          if (!source) return;
          const notBefore = appointmentTimes(source).end;
          if (!Number.isFinite(notBefore) || !source.patientId) {
            toast({ title: t('appointment.loadFailed'), variant: 'destructive' });
            return;
          }
          setFollowUp({ source, name, notBefore });
          setAppointmentDialogOpen(false);
          setSelectedAppointment(null);
          setSelectedDate(undefined);
          setSelectedDuration(undefined);
          findTriggerRef.current = null;
          setFindSession((session) => session + 1);
          setFindAvailableOpen(true);
        } : undefined}
        onSubmit={async (data) => { await handleSaveAppointment(data); }}
        onPatientCreated={() => setPatientRefreshTrigger((value) => value + 1)}
        onDelete={handleDeleteAppointment}
        onReviewDocumentation={selectedNeedsReview && selectedAppointment ? async () => {
          await handleDocumentationAcknowledgement([selectedAppointment]);
        } : undefined}
        onBlockSlot={followUp ? undefined : handleBlockSlot}
        refreshTrigger={refreshTrigger}
        saving={savingAppointment}
      /></Suspense></ChunkErrorBoundary>}
      
      {patientDialogOpen && (
        <Suspense fallback={null}>
          <CreatePatientDialog
            open
            onOpenChange={(open) => {
              setPatientDialogOpen(open);
              if (!open) setSelectedPatient(null);
            }}
            patient={selectedPatient}
            onPatientCreated={handleRefresh}
            onPatientUpdated={handleRefresh}
            onPatientDeleted={handleRefresh}
          />
        </Suspense>
      )}
    </div>
  );
};

export default Index;
