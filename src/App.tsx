import { ErrorBoundary } from "./components/common/ErrorBoundary";
import { DashboardView } from "./components/dashboard/DashboardView";
import { TopNav } from "./components/layout/TopNav";
import { SettingsView } from "./components/settings/SettingsView";
import { WorkspaceView } from "./components/workspace/WorkspaceView";
import { AppProvider } from "./state/AppContext";
import { type AppServices, useApp } from "./state/appServices";

function AppShell() {
  const { view } = useApp();

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <TopNav />
      {view === "dashboard" && <DashboardView />}
      {view === "workspace" && <WorkspaceView />}
      {view === "settings" && <SettingsView />}
    </div>
  );
}

interface AppProps {
  services?: AppServices;
}

export function App({ services }: AppProps) {
  return (
    <ErrorBoundary>
      <AppProvider services={services}>
        <AppShell />
      </AppProvider>
    </ErrorBoundary>
  );
}
