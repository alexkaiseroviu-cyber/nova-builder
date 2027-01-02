import { ErrorBoundary } from "./components/common/ErrorBoundary";
import { DashboardView } from "./components/dashboard/DashboardView";
import { PluginsView } from "./components/plugins/PluginsView";
import { TopNav } from "./components/layout/TopNav";
import { SettingsView } from "./components/settings/SettingsView";
import { WorkspaceView } from "./components/workspace/WorkspaceView";
import { OmniemuView } from "./components/omniemu/OmniemuView";
import { AppProvider } from "./state/AppContext";
import { type AppServices, useApp } from "./state/appServices";

function AppShell() {
  const { view } = useApp();

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>
      <TopNav />
      <div id="main-content" tabIndex={-1} className="outline-none">
        {view === "dashboard" && <DashboardView />}
        {view === "workspace" && <WorkspaceView />}
        {view === "settings" && <SettingsView />}
        {view === "plugins" && <PluginsView />}
        {view === "omniemu" && <OmniemuView />}
      </div>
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
