import { lazy, Suspense, useEffect } from "react";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { BrowserRouter, Routes, Route, useLocation } from "react-router-dom";
import { I18nProvider, useI18n } from "@/i18n";
import { AuthProvider, useAuth } from "@/auth/AuthProvider";
import { WorkspaceLoading } from "@/components/layout/WorkspaceLoading";
import { translate } from "@/i18n/dictionary";
import { readRememberedLocale } from "@/i18n/storedLocale";
import { isMobileViewport } from "@/hooks/use-mobile";
import Login from "./pages/Login";
import PublicInfoPage from "./pages/PublicInfoPage";

const loadIndex = () => import("./pages/Index");
const Index = lazy(loadIndex);
const NotFound = lazy(() => import("./pages/NotFound"));

// The dashboard and its calendar are certain to be needed once a session exists, so their code is requested
// together, without waiting for the settings response and the dashboard's first render.
const loadDashboardCode = () => {
  void loadIndex().catch(() => undefined);
  void (isMobileViewport()
    ? import("@/components/dashboard/MobileAgenda")
    : import("@/components/dashboard/WeeklyScheduler")).catch(() => undefined);
};

function RouteLoading() {
  const { t } = useI18n();
  return <WorkspaceLoading label={t('settings.startupLoading')} />;
}

function AppRoutes() {
  return (
    <TooltipProvider>
      <Toaster />
      <Suspense fallback={<RouteLoading />}>
        <Routes>
          <Route path="/" element={<Index />} />
          <Route path="/about" element={<PublicInfoPage />} />
          <Route path="/faq" element={<PublicInfoPage />} />
          <Route path="/privacy" element={<PublicInfoPage />} />
          <Route path="/terms" element={<PublicInfoPage />} />
          <Route path="/contact" element={<PublicInfoPage />} />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </Suspense>
    </TooltipProvider>
  );
}

// Settings (and therefore I18nProvider) require a session, so authentication is resolved first.
function AuthGate() {
  const { status } = useAuth();
  const location = useLocation();
  const publicInfoPath = ['/about', '/faq', '/privacy', '/terms', '/contact'].includes(location.pathname.replace(/\/$/, ''));
  const dashboardPath = location.pathname === '/';

  useEffect(() => {
    if (status === "authenticated" && dashboardPath) loadDashboardCode();
  }, [status, dashboardPath]);

  if (status === "authenticated") {
    return (
      <I18nProvider>
        <AppRoutes />
      </I18nProvider>
    );
  }

  if (status === "loading" && !publicInfoPath) {
    const locale = readRememberedLocale();
    return <WorkspaceLoading label={translate(locale, 'auth.checkingSession')} />;
  }

  return publicInfoPath ? <PublicInfoPage /> : <Login />;
}

const App = () => (
  <AuthProvider>
    <BrowserRouter basename={import.meta.env.BASE_URL}>
      <AuthGate />
    </BrowserRouter>
  </AuthProvider>
);

export default App;
