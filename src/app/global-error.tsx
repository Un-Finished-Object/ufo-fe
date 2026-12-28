"use client";

import { useEffect } from "react";
import ErrorFallbackView from "@/components/common/ErrorFallbackView";
import {
  attemptChunkLoadRecovery,
  canAttemptChunkLoadRecovery,
  isChunkLoadError,
  monitoring,
} from "@/lib/monitoring";
import "./globals.css";

type GlobalErrorProps = {
  error: Error & { digest?: string };
  reset: () => void;
};

export default function GlobalError({ error, reset }: GlobalErrorProps) {
  const chunkError = isChunkLoadError(error);
  const shouldAutoReload = chunkError && canAttemptChunkLoadRecovery();

  useEffect(() => {
    monitoring.init();

    if (chunkError) {
      attemptChunkLoadRecovery("global_error_boundary", error);
      return;
    }

    const context = {
      source: "global_error_boundary",
      digest: error.digest ?? "none",
    };

    monitoring.captureError(error, context, true);
    monitoring.trackEvent("ui_error_boundary", context);
  }, [chunkError, error]);

  return (
    <html lang="ko">
      <body className="antialiased">
        <ErrorFallbackView
          isUpdatingVersion={shouldAutoReload}
          onRetry={reset}
          useHardNavigation
        />
      </body>
    </html>
  );
}
