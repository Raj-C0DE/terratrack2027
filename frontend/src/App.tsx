import { useCallback, useEffect, useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { logout, token } from "./api";
import { Layout } from "./components/Layout";
import { ToastContainer } from "./components/ui/Toast";
import { AnalyticsPage } from "./pages/AnalyticsPage";
import { DevicesPage } from "./pages/DevicesPage";
import { LiveEventsPage } from "./pages/LiveEventsPage";
import { LoginPage } from "./pages/LoginPage";
import { MapPage } from "./pages/MapPage";
import { OverviewPage } from "./pages/OverviewPage";
import { ReportsPage } from "./pages/ReportsPage";
import { SettingsPage } from "./pages/SettingsPage";
import { RealtimeProvider, useRealtime } from "./realtime/RealtimeProvider";
import { ThemeProvider } from "./theme/ThemeProvider";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

function DashboardRoutes({ onLogout }: { onLogout: () => void }) {
  const { activePage } = useRealtime();

  let content: JSX.Element;
  switch (activePage) {
    case "overview":
      content = <OverviewPage />;
      break;
    case "live":
      content = <LiveEventsPage />;
      break;
    case "map":
      content = <MapPage />;
      break;
    case "analytics":
      content = <AnalyticsPage />;
      break;
    case "devices":
      content = <DevicesPage />;
      break;
    case "reports":
      content = <ReportsPage />;
      break;
    case "settings":
      content = <SettingsPage />;
      break;
    default:
      content = <OverviewPage />;
  }

  return (
    <>
      <Layout onLogout={onLogout}>{content}</Layout>
      <ToastContainer />
    </>
  );
}

export default function App() {
  const [signedIn, setSignedIn] = useState<boolean>(() => Boolean(token()));

  const handleSignOut = useCallback(() => {
    logout();
    queryClient.clear();
    setSignedIn(false);
    if (typeof BroadcastChannel !== "undefined") {
      try {
        const bc = new BroadcastChannel("terratrack-ui");
        bc.postMessage({ type: "logout" });
        bc.close();
      } catch {
        // Ignore BroadcastChannel errors
      }
    }
  }, []);

  useEffect(() => {
    const handler = () => {
      queryClient.clear();
      setSignedIn(false);
    };
    window.addEventListener("terratrack-logout", handler);
    return () => window.removeEventListener("terratrack-logout", handler);
  }, []);

  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <RealtimeProvider signedIn={signedIn} onSignedOut={handleSignOut}>
          {signedIn ? (
            <DashboardRoutes onLogout={handleSignOut} />
          ) : (
            <LoginPage onLogin={() => setSignedIn(true)} />
          )}
        </RealtimeProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
}
