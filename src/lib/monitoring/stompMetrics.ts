import { monitoring } from "./faroClient";
import { sanitizeMonitoringText } from "./sanitize";
import type { StompConnectKind } from "./types";

const MAX_PENDING_MESSAGES = 200;
const PENDING_MESSAGE_TTL_MS = 30_000;
const DEFAULT_ECHO_TIMEOUT_MS = 10_000;

type ConnectTimerState = {
  startedAt: number;
  kind: StompConnectKind;
  retryCount: number;
};

const pendingMessageTimestamps = new Map<string, number>();

let connectTimer: ConnectTimerState | null = null;
let intentionalClose = false;

function nowMs(): number {
  if (typeof performance !== "undefined" && typeof performance.now === "function") {
    return performance.now();
  }
  return Date.now();
}

function pruneExpiredPendingMessages(currentTime: number): void {
  for (const [id, sentAt] of pendingMessageTimestamps.entries()) {
    if (currentTime - sentAt > PENDING_MESSAGE_TTL_MS) {
      pendingMessageTimestamps.delete(id);
    } else {
      break;
    }
  }
}

export function markStompConnectStart(
  kind: StompConnectKind,
  retryCount: number = 0,
): void {
  connectTimer = {
    startedAt: nowMs(),
    kind,
    retryCount: Math.max(0, Math.round(retryCount)),
  };
}

export function markStompConnectSuccess(): void {
  if (!connectTimer) {
    return;
  }

  const { startedAt, kind, retryCount } = connectTimer;
  connectTimer = null;

  const connectDurationMs = Math.max(0, Math.round(nowMs() - startedAt));
  monitoring.recordMeasurement(
    "stomp_connect",
    {
      connect_duration_ms: connectDurationMs,
      retry_count: retryCount,
    },
    {
      connect_kind: kind,
    },
  );
}

export function setStompIntentionalClose(intentional: boolean): void {
  intentionalClose = intentional;
}

export function isStompIntentionalClose(): boolean {
  return intentionalClose;
}

export function consumeStompIntentionalClose(): boolean {
  const wasIntentional = intentionalClose;
  intentionalClose = false;
  return wasIntentional;
}

export function recordStompDisconnected(params: {
  closeCode: number;
  wasClean: boolean;
  hadPriorConnection: boolean;
  retryCount: number;
}): void {
  if (consumeStompIntentionalClose()) {
    connectTimer = null;
    return;
  }

  connectTimer = null;
  monitoring.trackEvent("stomp_disconnected", {
    close_code: String(params.closeCode),
    was_clean: String(params.wasClean),
    had_prior_connection: String(params.hadPriorConnection),
    retry_count: String(Math.max(0, Math.round(params.retryCount))),
  });
}

export function recordStompErrorFrame(headerMessage: string | undefined): void {
  monitoring.trackEvent("stomp_error_frame", {
    header_message: sanitizeMonitoringText(headerMessage ?? "unknown", 160),
  });
}

export function trackStompMessageSent(clientMessageId: string): void {
  if (!clientMessageId) {
    return;
  }

  const currentTime = nowMs();
  pruneExpiredPendingMessages(currentTime);

  if (pendingMessageTimestamps.has(clientMessageId)) {
    pendingMessageTimestamps.delete(clientMessageId);
  }

  if (pendingMessageTimestamps.size >= MAX_PENDING_MESSAGES) {
    const oldestKey = pendingMessageTimestamps.keys().next().value;
    if (oldestKey !== undefined) {
      pendingMessageTimestamps.delete(oldestKey);
    }
  }

  pendingMessageTimestamps.set(clientMessageId, currentTime);
}

export function recordStompMessageEcho(clientMessageId: string): void {
  if (!clientMessageId) {
    return;
  }

  const currentTime = nowMs();
  const sentAt = pendingMessageTimestamps.get(clientMessageId);
  if (sentAt === undefined) {
    return;
  }

  pendingMessageTimestamps.delete(clientMessageId);

  const rttMs = currentTime - sentAt;
  if (rttMs < 0 || rttMs > PENDING_MESSAGE_TTL_MS) {
    return;
  }

  monitoring.recordMeasurement(
    "stomp_message_rtt",
    { rtt_ms: Math.round(rttMs) },
    { delivery: "ws_echo" },
  );
}

export function recordStompMessageEchoTimeout(
  clientMessageId: string,
  outcome: "recovered_by_http" | "marked_failed",
  timeoutMs: number = DEFAULT_ECHO_TIMEOUT_MS,
): void {
  if (clientMessageId) {
    pendingMessageTimestamps.delete(clientMessageId);
  }

  monitoring.trackEvent("stomp_message_echo_timeout", {
    outcome,
    timeout_ms: String(Math.round(timeoutMs)),
  });
}

export function recordStompMessagePublishFailed(reason?: string): void {
  const attributes: Record<string, string> = {};
  if (reason) {
    attributes.reason = sanitizeMonitoringText(reason, 120);
  }
  monitoring.trackEvent("stomp_message_publish_failed", attributes);
}

export function resetStompMetrics(): void {
  pendingMessageTimestamps.clear();
  connectTimer = null;
  intentionalClose = false;
}
