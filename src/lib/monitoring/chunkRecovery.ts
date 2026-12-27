import { getCurrentRoutePattern } from "./context";
import { monitoring } from "./faroClient";
import type { ChunkRecoverySource } from "./types";

export const CHUNK_RECOVERY_STORAGE_KEY = "ufo:chunk-recovery:v1";
const CHUNK_RECOVERY_WINDOW_MS = 60_000;

const CHUNK_LOAD_ERROR_PATTERNS = [
  /loading chunk [\w-]+ failed/i,
  /loading css chunk [\w-]+ failed/i,
  /failed to fetch dynamically imported module/i,
  /importing a module script failed/i,
  /error loading dynamically imported module/i,
];

type ChunkRecoveryRecord = {
  pathname: string;
  timestamp: number;
};

function extractErrorDetails(error: unknown): { name: string; message: string } {
  if (error instanceof Error) {
    return {
      name: error.name || "",
      message: error.message || "",
    };
  }

  if (typeof error === "string") {
    return { name: "", message: error };
  }

  if (typeof error === "object" && error !== null) {
    const candidate = error as { name?: unknown; message?: unknown };
    return {
      name: typeof candidate.name === "string" ? candidate.name : "",
      message: typeof candidate.message === "string" ? candidate.message : "",
    };
  }

  return { name: "", message: "" };
}

export function isChunkLoadError(error: unknown): boolean {
  const { name, message } = extractErrorDetails(error);

  if (name === "ChunkLoadError") {
    return true;
  }

  if (!message) {
    return false;
  }

  return CHUNK_LOAD_ERROR_PATTERNS.some((pattern) => pattern.test(message));
}

function readRecoveryRecord(): { ok: true; record: ChunkRecoveryRecord | null } | { ok: false } {
  try {
    const raw = window.sessionStorage.getItem(CHUNK_RECOVERY_STORAGE_KEY);
    if (!raw) {
      return { ok: true, record: null };
    }

    const parsed = JSON.parse(raw) as Partial<ChunkRecoveryRecord>;
    if (
      typeof parsed.pathname === "string" &&
      typeof parsed.timestamp === "number" &&
      Number.isFinite(parsed.timestamp)
    ) {
      return {
        ok: true,
        record: {
          pathname: parsed.pathname,
          timestamp: parsed.timestamp,
        },
      };
    }

    return { ok: true, record: null };
  } catch {
    return { ok: false };
  }
}

function writeRecoveryRecord(record: ChunkRecoveryRecord): boolean {
  try {
    window.sessionStorage.setItem(
      CHUNK_RECOVERY_STORAGE_KEY,
      JSON.stringify(record),
    );
    return true;
  } catch {
    return false;
  }
}

export function canAttemptChunkLoadRecovery(): boolean {
  if (typeof window === "undefined") {
    return false;
  }

  const existing = readRecoveryRecord();
  if (!existing.ok) {
    return false;
  }

  if (
    existing.record &&
    existing.record.pathname === window.location.pathname &&
    Date.now() - existing.record.timestamp < CHUNK_RECOVERY_WINDOW_MS
  ) {
    return false;
  }

  return true;
}

function recordChunkRecoveryAbort(
  source: ChunkRecoverySource,
  routePattern: string,
  error: unknown,
): void {
  monitoring.trackEvent("chunk_load_recovery_aborted", {
    source,
    recovered: "false",
    route_pattern: routePattern,
  });

  if (error !== undefined) {
    monitoring.captureError(
      error,
      {
        source,
        recovered: "false",
        kind: "chunk_load_error",
      },
      source === "global_error_boundary",
    );
  }
}

export function attemptChunkLoadRecovery(
  source: ChunkRecoverySource,
  error?: unknown,
): boolean {
  if (typeof window === "undefined") {
    return false;
  }

  const routePattern = getCurrentRoutePattern();
  const currentPathname = window.location.pathname;
  const now = Date.now();

  const existing = readRecoveryRecord();
  if (!existing.ok) {
    recordChunkRecoveryAbort(source, routePattern, error);
    return false;
  }

  if (
    existing.record &&
    existing.record.pathname === currentPathname &&
    now - existing.record.timestamp < CHUNK_RECOVERY_WINDOW_MS
  ) {
    recordChunkRecoveryAbort(source, routePattern, error);
    return false;
  }

  const saved = writeRecoveryRecord({
    pathname: currentPathname,
    timestamp: now,
  });

  if (!saved) {
    recordChunkRecoveryAbort(source, routePattern, error);
    return false;
  }

  monitoring.trackEvent("chunk_load_recovery_triggered", {
    source,
    recovered: "true",
    route_pattern: routePattern,
  });

  if (error !== undefined) {
    monitoring.captureError(
      error,
      {
        source,
        recovered: "true",
        kind: "chunk_load_error",
      },
      source === "global_error_boundary",
    );
  }

  try {
    window.location.reload();
  } catch {
    return false;
  }

  return true;
}
