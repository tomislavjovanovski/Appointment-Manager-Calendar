import { addDays } from 'date-fns';
import { Plus } from 'lucide-react';
import BrandLogo from '@/components/brand/BrandLogo';
import { SidebarToggle } from '@/components/layout/Sidebar';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/auth/AuthProvider';
import brand from '@/config/brand.json';
import { useI18n } from '@/i18n';
import { getDayHours, parseTimeMinutes } from '@/lib/appointmentAvailability';
import { settingsStorage } from '@/lib/storage';
import { FindNextAvailableButton } from './FindNextAvailable';

export function DashboardHeader({ brandName, logoDataUrl, navigation, onCreateAppointment, onFindAvailable }: Readonly<{
  brandName?: string;
  logoDataUrl?: string;
  navigation: React.ReactNode;
  onCreateAppointment: (date: Date) => void;
  onFindAvailable: (trigger: HTMLButtonElement) => void;
}>) {
  const { t, initialSettings } = useI18n();
  const { user } = useAuth();
  const settings = settingsStorage.getCached() ?? initialSettings;
  const workingDays = settings?.workingDays.length ? settings.workingDays : [1, 2, 3, 4, 5];
  const ranges = settings ? workingDays.map((day) => {
    const hours = getDayHours(settings, day);
    return { start: parseTimeMinutes(hours.startTime), end: parseTimeMinutes(hours.endTime) };
  }).filter((range) => Number.isFinite(range.start) && Number.isFinite(range.end)) : [];
  const start = ranges.length ? Math.min(...ranges.map((range) => range.start)) : 9 * 60;
  const end = ranges.length ? Math.max(...ranges.map((range) => range.end)) : 17 * 60;
  const timeLabel = (minutes: number) =>
    `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

  const createAppointment = () => {
    const today = new Date();
    const cachedDays = settingsStorage.getCached()?.workingDays;
    const days = cachedDays?.length ? cachedDays : workingDays;
    const date = Array.from({ length: 7 }, (_, offset) => addDays(today, offset))
      .find((candidate) => days.includes(candidate.getDay())) ?? today;
    onCreateAppointment(new Date(Math.ceil(date.getTime() / 900_000) * 900_000));
  };

  return (
    <div className="flex flex-wrap items-center justify-between gap-2" data-testid="dashboard-header">
      <div className="space-y-0.5">
        <div className="flex min-w-0 items-center gap-2">
          {user?.preferences?.desktopSidebarCollapsed === true && <SidebarToggle collapsed className="w-8 shrink-0 px-0" />}
          {logoDataUrl ? <img src={logoDataUrl} alt="" className="h-8 w-8 rounded-lg object-contain" /> : <BrandLogo variant="icon" size={28} />}
          <h2 className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-xl font-semibold tracking-tight text-foreground"
            title={t('dashboard.workingHours', { start: timeLabel(start), end: timeLabel(end) })}>
            {brandName?.trim() && brandName.trim() !== brand.name && (
              <>
                <span>{brandName.trim()}</span>
                <span aria-hidden="true" className="font-normal text-muted-foreground">|</span>
              </>
            )}
            <span lang="mk" className="whitespace-nowrap" aria-label={brand.name}>
              <span className="text-blue-600 dark:text-blue-400">{brand.name.slice(0, 4)}</span><span className="text-blue-950 dark:text-blue-100">{brand.name.slice(4)}</span>
            </span>
          </h2>
        </div>
      </div>
      <div className="ml-auto flex flex-wrap items-center justify-end gap-1.5 sm:pt-0.5">
        {navigation}
        <FindNextAvailableButton onClick={onFindAvailable} />
        <Button data-testid="new-appointment-btn" onClick={createAppointment}
          className="h-8 rounded-lg px-3 text-xs shadow-sm transition-colors duration-150">
          <Plus className="mr-1.5 h-3.5 w-3.5" />
          {t('dashboard.newAppointment')}
        </Button>
      </div>
    </div>
  );
}
