"use client";

import { useEffect } from "react";
import ErrorFallbackView from "@/components/common/ErrorFallbackView";
import {
  attemptChunkLoadRecovery,
  canAttemptChunkLoadRecovery,
  isChunkLoadError,
  monitoring,
} from "@/lib/monitoring";

type ErrorPageProps = {
  error: Error & { digest?: string };
  reset: () => void;
};

export default function ErrorPage({ error, reset }: ErrorPageProps) {
  const chunkError = isChunkLoadError(error);
  const shouldAutoReload = chunkError && canAttemptChunkLoadRecovery();

  useEffect(() => {
    if (chunkError) {
      attemptChunkLoadRecovery("error_boundary", error);
      return;
    }

    const context = {
      source: "error_boundary",
      digest: error.digest ?? "none",
    };

    monitoring.captureError(error, context, false);
    monitoring.trackEvent("ui_error_boundary", context);
  }, [chunkError, error]);

  return (
    <ErrorFallbackView
      isUpdatingVersion={shouldAutoReload}
      onRetry={reset}
    />
  );
}
