import type { Faro } from "@grafana/faro-web-sdk";

export type MonitoringMode = "proxy" | "console" | "disabled";

export type InAppBrowserType =
  | "kakaotalk"
  | "instagram"
  | "naver"
  | "line"
  | "facebook"
  | "threads"
  | "daum"
  | "other_webview"
  | "none";

export type OsName = "ios" | "android" | "macos" | "windows" | "linux" | "unknown";

export type NetworkEffectiveType = "slow-2g" | "2g" | "3g" | "4g" | "unknown";

export type ViewportBucket = "<375" | "375-389" | "390-401" | "402-430" | ">430";

export type ClientEnvironmentAttributes = {
  in_app_browser: InAppBrowserType;
  os_name: OsName;
  network_effective_type: NetworkEffectiveType;
  viewport_bucket: ViewportBucket;
  route_pattern: string;
  app_env: string;
  app_version: string;
};

export type HttpAnomalyEvent =
  | {
      kind: "http_5xx";
      method: string;
      endpointPattern: string;
      status: number;
      authMode: "public" | "optional" | "required";
      durationMs: number;
    }
  | {
      kind: "network_error";
      method: string;
      endpointPattern: string;
      authMode: "public" | "optional" | "required";
      durationMs: number;
      error: unknown;
    }
  | {
      kind: "payload_5xx";
      status: number;
      code: string;
      message: string;
    }
  | {
      kind: "invalid_response";
      status: 502;
      code: "INVALID_RESPONSE";
      message: string;
    };

export type AuthLifecycleAnomalyEvent =
  | {
      kind: "session_expired_unexpectedly";
      reason: string;
      status: 401 | 403;
    }
  | {
      kind: "session_invalidated_after_retry";
      trigger: "retry_401" | "recently_refreshed_401";
      endpointPattern: string;
    }
  | {
      kind: "refresh_transient_backoff";
      reason: string;
      failureCount: number;
      retryAfterMs: number;
      status?: number;
      reasonDetail?: "timeout" | "network_error" | "http_error" | "invalid_payload";
    };

export type ChunkRecoverySource =
  | "error_boundary"
  | "global_error_boundary"
  | "window_error";

export type StompConnectKind = "initial" | "reconnect" | "token_restart";

export interface MonitoringFacade {
  init(): Faro | null;
  setRoute(pathname: string): void;
  captureError(error: unknown, context?: Record<string, string>, fatal?: boolean): void;
  trackEvent(name: string, attributes?: Record<string, string>): void;
  recordMeasurement(
    type: string,
    values: Record<string, number>,
    context?: Record<string, string>,
  ): void;
  recordHttpAnomaly(event: HttpAnomalyEvent): void;
  recordAuthAnomaly(event: AuthLifecycleAnomalyEvent): void;
}
