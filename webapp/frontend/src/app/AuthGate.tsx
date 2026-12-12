import { useEffect, type ReactNode } from "react";
import { Navigate, useLocation } from "react-router";
import { get } from "../lib/api";
import { startLive, stopLive } from "../lib/live";
import { useStore } from "../lib/store";
import type { ServerInfo, User } from "../lib/types";
import { Brand } from "./Brand";

export function AuthGate({ children }: { children: ReactNode }) {
  const me = useStore((s) => s.me);
  const authChecked = useStore((s) => s.authChecked);
  const loc = useLocation();

  useEffect(() => {
    if (authChecked) return;
    get<{ user: User; server: ServerInfo }>("/api/me")
      .then((r) => useStore.getState().setAuth(r.user, r.server))
      .catch(() => useStore.getState().setAuth(null));
  }, [authChecked]);

  useEffect(() => {
    if (me) startLive();
    else if (authChecked) stopLive();
  }, [me, authChecked]);

  if (!authChecked) {
    return (
      <div className="grid min-h-dvh place-items-center">
        <div className="animate-pulse opacity-70">
          <Brand size={44} />
        </div>
      </div>
    );
  }
  if (!me) {
    const next = loc.pathname + loc.search;
    return <Navigate to={next && next !== "/" ? `/login?next=${encodeURIComponent(next)}` : "/login"} replace />;
  }
  return <>{children}</>;
}
