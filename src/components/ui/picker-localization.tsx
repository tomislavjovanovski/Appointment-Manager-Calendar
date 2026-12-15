import type { ReactNode } from 'react';
import { LocalizationProvider } from '@mui/x-date-pickers/LocalizationProvider';
import { AdapterDateFns } from '@mui/x-date-pickers/AdapterDateFnsV3';
import { useI18n } from '@/i18n';

/** Localizes the date pickers it wraps. Kept beside the pickers so their adapter stays out of the startup bundle. */
export function PickerLocalization({ children }: Readonly<{ children: ReactNode }>) {
  const { dateFnsLocale } = useI18n();
  return (
    <LocalizationProvider dateAdapter={AdapterDateFns} adapterLocale={dateFnsLocale}>
      {children}
    </LocalizationProvider>
  );
}
