import { lazy, Suspense, type ReactNode } from "react";
import { createBrowserRouter, createMemoryRouter } from "react-router";
import { AuthGate } from "./AuthGate";
import { Shell } from "./Shell";
import { LoginPage } from "../features/auth/LoginPage";
import { PlantPage } from "../features/plant/PlantPage";
import { DevicesPage } from "../features/devices/DevicesPage";
import { DevicePage } from "../features/device/DevicePage";
import { AlarmsPage } from "../features/alarms/AlarmsPage";
import { NotFound } from "./NotFound";
import { Skeleton } from "../ui/Panel";

const TrendsPage = lazy(() => import("../features/trends/TrendsPage"));
const EventsPage = lazy(() => import("../features/events/EventsPage"));
const UsersPage = lazy(() => import("../features/users/UsersPage"));
const SettingsPage = lazy(() => import("../features/settings/SettingsPage"));

const later = (el: ReactNode) => (
  <Suspense fallback={<div className="grid gap-4"><Skeleton className="h-12 w-60" /><Skeleton className="h-80" /></div>}>{el}</Suspense>
);

const routes = [
  { path: "/login", element: <LoginPage /> },
  {
    element: (
      <AuthGate>
        <Shell />
      </AuthGate>
    ),
    children: [
      { index: true, element: <PlantPage /> },
      { path: "devices", element: <DevicesPage /> },
      { path: "devices/:id", element: <DevicePage /> },
      { path: "alarms", element: <AlarmsPage /> },
      { path: "trends", element: later(<TrendsPage />) },
      { path: "events", element: later(<EventsPage />) },
      { path: "users", element: later(<UsersPage />) },
      { path: "settings", element: later(<SettingsPage />) },
      { path: "*", element: <NotFound /> },
    ],
  },
];

// the demo build is one file that may run in a sandboxed frame: it routes in memory and leaves the URL alone
export const router = __DEMO__ ? createMemoryRouter(routes, { initialEntries: ["/"] }) : createBrowserRouter(routes);
