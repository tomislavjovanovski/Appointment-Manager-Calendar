import { Calendar, CalendarDays, CalendarRange, BarChart3, Menu, PanelLeftClose, Plus } from 'lucide-react';
import BrandLogo from '@/components/brand/BrandLogo';

export function WorkspaceLoading({ label }: Readonly<{ label: string }>) {
  return (
    <div role="status" aria-busy="true" className="flex min-h-screen bg-background" data-testid="workspace-loading">
      <span className="sr-only">{label}</span>
      <aside aria-hidden="true" className="hidden w-[80px] shrink-0 border-r border-border/60 bg-background md:block">
        <div className="flex h-[56px] items-center justify-center border-b border-border/60">
          <PanelLeftClose className="h-4 w-4 text-muted-foreground" />
        </div>
        <div className="space-y-3 px-2 py-3">
          {[Calendar, CalendarRange, CalendarDays, BarChart3].map((Icon, index) => (
            <div key={index} className="flex h-[88px] flex-col items-center justify-center gap-2 rounded-lg border border-primary/10 bg-primary/5">
              <Icon className="h-3.5 w-3.5 text-primary/80" />
              <div className="h-2 w-8 rounded bg-muted" />
              <div className="h-4 w-5 rounded bg-muted" />
            </div>
          ))}
        </div>
      </aside>
      <main className="min-w-0 flex-1 p-4 sm:p-6 md:bg-workspace md:px-3 md:py-4">
        <div aria-hidden="true" className="mb-5 flex items-center justify-between md:hidden">
          <div className="rounded-xl border p-3"><Menu className="h-4 w-4" /></div>
          <BrandLogo variant="horizontal" size={24} wordmarkClassName="text-base" />
          <div className="rounded-xl bg-primary p-3 text-primary-foreground"><Plus className="h-4 w-4" /></div>
        </div>
        <div aria-hidden="true" className="mb-3 hidden min-h-8 flex-wrap items-center justify-between gap-2 md:flex">
          <BrandLogo variant="horizontal" size={28} />
          <div className="ml-auto flex flex-wrap justify-end gap-1.5">
            <div className="h-9 w-72 rounded-lg border bg-muted/40" />
            <div className="h-8 w-32 rounded-lg border bg-muted/40" />
            <div className="h-8 w-32 rounded-lg bg-primary/20" />
          </div>
        </div>
        <div aria-hidden="true" className="h-96 animate-pulse rounded-xl border border-border/60 bg-muted/30 motion-reduce:animate-none" />
      </main>
    </div>
  );
}
