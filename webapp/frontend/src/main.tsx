import "./styles.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MotionConfig } from "motion/react";
import { Tooltip } from "radix-ui";
import { RouterProvider } from "react-router";
import { router } from "./app/router";
import { usePrefs } from "./lib/theme";
import { registerServiceWorker } from "./lib/pwa";

const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 15_000, retry: 1, refetchOnWindowFocus: false } },
});

function Root() {
  const motion = usePrefs((s) => s.motion);
  return (
    <MotionConfig reducedMotion={motion === "reduced" ? "always" : motion === "full" ? "never" : "user"}>
      <QueryClientProvider client={queryClient}>
        <Tooltip.Provider delayDuration={250}>
          <RouterProvider router={router} />
        </Tooltip.Provider>
      </QueryClientProvider>
    </MotionConfig>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);

registerServiceWorker();
