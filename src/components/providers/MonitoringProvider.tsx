"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import {
  attemptChunkLoadRecovery,
  flushImageResourceSummary,
  isChunkLoadError,
  monitoring,
  startImageResourceObserver,
} from "@/lib/monitoring";

export default function MonitoringProvider() {
  const pathname = usePathname();
  const previousPathnameRef = useRef<string | null>(null);

  useEffect(() => {
    monitoring.init();
    const stopImageObserver = startImageResourceObserver();

    const handleWindowError = (event: ErrorEvent) => {
      const candidate = event.error ?? event.message;
      if (isChunkLoadError(candidate)) {
        attemptChunkLoadRecovery("window_error", candidate);
      }
    };

    const handleUnhandledRejection = (event: PromiseRejectionEvent) => {
      const candidate = event.reason;
      if (isChunkLoadError(candidate)) {
        attemptChunkLoadRecovery("window_error", candidate);
      }
    };

    window.addEventListener("error", handleWindowError);
    window.addEventListener("unhandledrejection", handleUnhandledRejection);

    return () => {
      window.removeEventListener("error", handleWindowError);
      window.removeEventListener("unhandledrejection", handleUnhandledRejection);
      stopImageObserver();
    };
  }, []);

  useEffect(() => {
    if (!pathname) {
      return;
    }

    if (previousPathnameRef.current !== null && previousPathnameRef.current !== pathname) {
      flushImageResourceSummary({ routeChanged: true });
    }

    previousPathnameRef.current = pathname;
    monitoring.setRoute(pathname);
  }, [pathname]);

  return null;
}
