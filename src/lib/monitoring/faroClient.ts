import {
  ConsoleTransport,
  FetchTransport,
  getWebInstrumentations,
  initializeFaro,
  LogLevel,
  TransportItemType,
  type EventEvent,
  type ExceptionEvent,
  type Faro,
  type LogEvent,
  type MeasurementEvent,
  type TransportItem,
} from "@grafana/faro-web-sdk";
import {
  getCurrentRoutePattern,
  getEnvironmentAttributes,
  getMonitoringAppEnv,
  getMonitoringAppVersion,
  resolveMonitoringMode,
  setCurrentRoutePattern,
} from "./context";
import {
  normalizeApiEndpointPattern,
  sanitizeMonitoringText,
  sanitizeUrlForMonitoring,
} from "./sanitize";
import type {
  AuthLifecycleAnomalyEvent,
  HttpAnomalyEvent,
  MonitoringFacade,
} from "./types";

const MONITORING_ENDPOINT_PATTERN = /\/api\/monitoring(?:[/?#]|$)/;
const URL_ATTRIBUTE_KEYS = new Set([
  "url",
  "fromurl",
  "tourl",
  "blockeduri",
  "documenturi",
  "sourcefile",
  "referrer",
  "referer",
  "href",
  "targeturl",
  "originurl",
  "requesturl",
  "responseurl",
  "endpoint",
]);

let faroInstance: Faro | null = null;
let initialized = false;

function sanitizeAttributeValue(
  key: string,
  value: string,
  eventName?: string,
): string {
  if (eventName === "faro.performance.resource" && key === "name") {
    return normalizeApiEndpointPattern(value);
  }

  if (eventName === "faro.performance.navigation" && key === "name") {
    return sanitizeUrlForMonitoring(value);
  }

  if (key === "endpoint_pattern") {
    return normalizeApiEndpointPattern(value);
  }

  if (URL_ATTRIBUTE_KEYS.has(key.toLowerCase())) {
    return sanitizeUrlForMonitoring(value);
  }

  if (/^external:\/\//i.test(value)) {
    return normalizeApiEndpointPattern(value);
  }

  if (/^https?:\/\//i.test(value) || value.startsWith("/")) {
    return sanitizeUrlForMonitoring(value);
  }

  return sanitizeMonitoringText(value);
}

function sanitizeStringRecord(
  record: Record<string, string> | undefined,
  eventName?: string,
): Record<string, string> | undefined {
  if (!record) {
    return undefined;
  }

  const sanitized: Record<string, string> = {};
  for (const [key, value] of Object.entries(record)) {
    sanitized[key] = sanitizeAttributeValue(key, String(value), eventName);
  }
  return sanitized;
}

function isMonitoringEndpointValue(value: string | undefined): boolean {
  return Boolean(value && MONITORING_ENDPOINT_PATTERN.test(value));
}

function isMonitoringEndpointItem(item: TransportItem): boolean {
  if (isMonitoringEndpointValue(item.meta.page?.url)) {
    return true;
  }

  if (item.type === TransportItemType.EXCEPTION) {
    const payload = item.payload as ExceptionEvent;
    if (isMonitoringEndpointValue(payload.value)) {
      return true;
    }
    const frames = payload.stacktrace?.frames;
    if (frames?.some((frame) => isMonitoringEndpointValue(frame.filename))) {
      return true;
    }
  }

  if (item.type === TransportItemType.LOG) {
    const payload = item.payload as LogEvent;
    if (
      isMonitoringEndpointValue(payload.message) ||
      isMonitoringEndpointValue(payload.context?.url) ||
      isMonitoringEndpointValue(payload.context?.endpoint) ||
      isMonitoringEndpointValue(payload.context?.endpoint_pattern) ||
      isMonitoringEndpointValue(payload.context?.name)
    ) {
      return true;
    }
  }

  if (item.type === TransportItemType.EVENT) {
    const payload = item.payload as EventEvent;
    const attrs = payload.attributes;
    if (
      isMonitoringEndpointValue(attrs?.url) ||
      isMonitoringEndpointValue(attrs?.endpoint_pattern) ||
      isMonitoringEndpointValue(attrs?.name) ||
      isMonitoringEndpointValue(attrs?.fromUrl) ||
      isMonitoringEndpointValue(attrs?.toUrl) ||
      isMonitoringEndpointValue(attrs?.blockedURI) ||
      isMonitoringEndpointValue(attrs?.documentURI) ||
      isMonitoringEndpointValue(attrs?.sourceFile) ||
      isMonitoringEndpointValue(attrs?.referrer)
    ) {
      return true;
    }
  }

  if (item.type === TransportItemType.MEASUREMENT) {
    const payload = item.payload as MeasurementEvent;
    if (
      isMonitoringEndpointValue(payload.context?.url) ||
      isMonitoringEndpointValue(payload.context?.endpoint_pattern) ||
      isMonitoringEndpointValue(payload.context?.name)
    ) {
      return true;
    }
  }

  return false;
}

function beforeSend(item: TransportItem): TransportItem | null {
  try {
    if (isMonitoringEndpointItem(item)) {
      return null;
    }

    const envAttributes = getEnvironmentAttributes();
    const existingMeta = item.meta;

    const sanitizedMeta = {
      ...existingMeta,
      user: undefined,
      page: existingMeta.page
        ? {
            ...existingMeta.page,
            url: sanitizeUrlForMonitoring(existingMeta.page.url),
            attributes: sanitizeStringRecord(existingMeta.page.attributes),
          }
        : undefined,
      view: { name: getCurrentRoutePattern() },
      session: {
        ...existingMeta.session,
        attributes: {
          ...existingMeta.session?.attributes,
          ...envAttributes,
        },
      },
    };

    if (item.type === TransportItemType.EXCEPTION) {
      const payload = item.payload as ExceptionEvent;
      const sanitizedFrames = payload.stacktrace?.frames.map((frame) => ({
        ...frame,
        filename: sanitizeUrlForMonitoring(frame.filename),
      }));

      return {
        ...item,
        meta: sanitizedMeta,
        payload: {
          ...payload,
          value: sanitizeMonitoringText(payload.value),
          context: sanitizeStringRecord(payload.context),
          stacktrace: sanitizedFrames ? { frames: sanitizedFrames } : undefined,
        },
      };
    }

    if (item.type === TransportItemType.LOG) {
      const payload = item.payload as LogEvent;
      return {
        ...item,
        meta: sanitizedMeta,
        payload: {
          ...payload,
          message: sanitizeMonitoringText(payload.message),
          context: sanitizeStringRecord(payload.context),
        },
      };
    }

    if (item.type === TransportItemType.EVENT) {
      const payload = item.payload as EventEvent;
      return {
        ...item,
        meta: sanitizedMeta,
        payload: {
          ...payload,
          attributes: sanitizeStringRecord(payload.attributes, payload.name),
        },
      };
    }

    if (item.type === TransportItemType.MEASUREMENT) {
      const payload = item.payload as MeasurementEvent;
      return {
        ...item,
        meta: sanitizedMeta,
        payload: {
          ...payload,
          context: sanitizeStringRecord(payload.context),
        },
      };
    }

    return {
      ...item,
      meta: sanitizedMeta,
    };
  } catch {
    return null;
  }
}

function toNormalizedError(error: unknown): Error {
  if (error instanceof Error) {
    const sanitizedError = new Error(sanitizeMonitoringText(error.message));
    sanitizedError.name = sanitizeMonitoringText(error.name || "Error", 64);
    if (error.stack) {
      sanitizedError.stack = error.stack;
    }
    return sanitizedError;
  }

  if (typeof error === "string") {
    return new Error(sanitizeMonitoringText(error));
  }

  return new Error(sanitizeMonitoringText(String(error ?? "Unknown error")));
}

function getActiveFaro(): Faro | null {
  if (typeof window === "undefined") {
    return null;
  }
  if (resolveMonitoringMode() === "disabled") {
    return null;
  }
  return faroInstance;
}

function init(): Faro | null {
  try {
    if (typeof window === "undefined") {
      return null;
    }

    const mode = resolveMonitoringMode();
    if (mode === "disabled") {
      return null;
    }

    if (initialized) {
      return faroInstance;
    }

    const transports =
      mode === "proxy"
        ? [
            new FetchTransport({
              url: `${window.location.origin}/api/monitoring`,
              bufferSize: 50,
              concurrency: 2,
              defaultRateLimitBackoffMs: 10_000,
            }),
          ]
        : [
            new ConsoleTransport({
              level: LogLevel.DEBUG,
            }),
          ];

    faroInstance = initializeFaro({
      app: {
        name: "ufo-fe",
        version: getMonitoringAppVersion(),
        environment: getMonitoringAppEnv(),
      },
      instrumentations: getWebInstrumentations({ captureConsole: false }),
      transports,
      ignoreUrls: [/\/api\/monitoring/],
      beforeSend,
    });
    initialized = true;

    faroInstance.api.setView({ name: getCurrentRoutePattern() });
    return faroInstance;
  } catch {
    return null;
  }
}

function setRoute(pathname: string): void {
  try {
    const pattern = setCurrentRoutePattern(pathname);
    const faro = getActiveFaro();
    if (!faro) {
      return;
    }
    faro.api.setView({ name: pattern });
  } catch {
    // Monitoring errors must never disrupt the app.
  }
}

function captureError(
  error: unknown,
  context?: Record<string, string>,
  fatal?: boolean,
): void {
  try {
    const faro = getActiveFaro();
    if (!faro) {
      return;
    }

    const sanitizedContext: Record<string, string> = {
      ...sanitizeStringRecord(context),
      route_pattern: getCurrentRoutePattern(),
    };

    faro.api.pushError(toNormalizedError(error), {
      context: sanitizedContext,
      fatal: Boolean(fatal),
    });
  } catch {
    // Monitoring errors must never disrupt the app.
  }
}

function trackEvent(name: string, attributes?: Record<string, string>): void {
  try {
    const faro = getActiveFaro();
    if (!faro) {
      return;
    }

    const sanitizedAttributes: Record<string, string> = {
      ...sanitizeStringRecord(attributes),
      route_pattern: attributes?.route_pattern
        ? sanitizeMonitoringText(attributes.route_pattern)
        : getCurrentRoutePattern(),
    };

    faro.api.pushEvent(sanitizeMonitoringText(name, 80), sanitizedAttributes);
  } catch {
    // Monitoring errors must never disrupt the app.
  }
}

function recordMeasurement(
  type: string,
  values: Record<string, number>,
  context?: Record<string, string>,
): void {
  try {
    const faro = getActiveFaro();
    if (!faro) {
      return;
    }

    const sanitizedValues: Record<string, number> = {};
    for (const [key, value] of Object.entries(values)) {
      if (Number.isFinite(value)) {
        sanitizedValues[key] = value;
      }
    }

    if (Object.keys(sanitizedValues).length === 0) {
      return;
    }

    const sanitizedContext: Record<string, string> = {
      ...sanitizeStringRecord(context),
      route_pattern: context?.route_pattern
        ? sanitizeMonitoringText(context.route_pattern)
        : getCurrentRoutePattern(),
    };

    faro.api.pushMeasurement(
      {
        type: sanitizeMonitoringText(type, 80),
        values: sanitizedValues,
      },
      { context: sanitizedContext },
    );
  } catch {
    // Monitoring errors must never disrupt the app.
  }
}

function recordHttpAnomaly(event: HttpAnomalyEvent): void {
  try {
    const faro = getActiveFaro();
    if (!faro) {
      return;
    }

    if (event.kind === "http_5xx") {
      if (event.status < 500 || event.status > 599) {
        return;
      }

      const endpointPattern = normalizeApiEndpointPattern(event.endpointPattern);
      const attributes: Record<string, string> = {
        kind: event.kind,
        method: event.method.toUpperCase(),
        endpoint_pattern: endpointPattern,
        status: String(event.status),
        code: "HTTP_5XX",
        auth_mode: event.authMode,
        duration_ms: String(Math.round(event.durationMs)),
      };

      trackEvent("api_request_anomaly", attributes);
      captureError(
        new Error(`HTTP ${event.status} ${event.method.toUpperCase()} ${endpointPattern}`),
        attributes,
      );
      return;
    }

    if (event.kind === "network_error") {
      const endpointPattern = normalizeApiEndpointPattern(event.endpointPattern);
      const attributes: Record<string, string> = {
        kind: event.kind,
        method: event.method.toUpperCase(),
        endpoint_pattern: endpointPattern,
        status: "0",
        code: "NETWORK_ERROR",
        auth_mode: event.authMode,
        duration_ms: String(Math.round(event.durationMs)),
      };

      trackEvent("api_request_anomaly", attributes);
      captureError(event.error, attributes);
      return;
    }

    if (event.kind === "payload_5xx") {
      if (event.status < 500 || event.status > 599) {
        return;
      }

      const attributes: Record<string, string> = {
        kind: event.kind,
        method: "UNKNOWN",
        endpoint_pattern: "unknown",
        status: String(event.status),
        code: sanitizeMonitoringText(event.code, 64),
        auth_mode: "unknown",
        duration_ms: "0",
      };

      trackEvent("api_request_anomaly", attributes);
      captureError(new Error(sanitizeMonitoringText(event.message)), attributes);
      return;
    }

    if (event.kind === "invalid_response") {
      const attributes: Record<string, string> = {
        kind: event.kind,
        method: "UNKNOWN",
        endpoint_pattern: "unknown",
        status: String(event.status),
        code: event.code,
        auth_mode: "unknown",
        duration_ms: "0",
      };

      trackEvent("api_request_anomaly", attributes);
      captureError(new Error(sanitizeMonitoringText(event.message)), attributes);
    }
  } catch {
    // Monitoring errors must never disrupt the app.
  }
}

function recordAuthAnomaly(event: AuthLifecycleAnomalyEvent): void {
  try {
    const faro = getActiveFaro();
    if (!faro) {
      return;
    }

    if (event.kind === "session_expired_unexpectedly") {
      trackEvent("auth_lifecycle_anomaly", {
        kind: event.kind,
        reason: sanitizeMonitoringText(event.reason, 64),
        status: String(event.status),
      });
      return;
    }

    if (event.kind === "session_invalidated_after_retry") {
      trackEvent("auth_lifecycle_anomaly", {
        kind: event.kind,
        reason: event.trigger,
        endpoint_pattern: normalizeApiEndpointPattern(event.endpointPattern),
      });
      return;
    }

    const attributes: Record<string, string> = {
      kind: event.kind,
      reason: sanitizeMonitoringText(event.reason, 64),
      failure_count: String(event.failureCount),
      retry_after_ms: String(Math.round(event.retryAfterMs)),
    };

    if (typeof event.status === "number") {
      attributes.status = String(event.status);
    }

    if (event.reasonDetail) {
      attributes.reason_detail = event.reasonDetail;
    }

    trackEvent("auth_lifecycle_anomaly", attributes);
  } catch {
    // Monitoring errors must never disrupt the app.
  }
}

export const monitoring: MonitoringFacade = {
  init,
  setRoute,
  captureError,
  trackEvent,
  recordMeasurement,
  recordHttpAnomaly,
  recordAuthAnomaly,
};
