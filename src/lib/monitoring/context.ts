import { isMockMode } from "@/mocks/config";
import { normalizeRoutePattern } from "./sanitize";
import type {
  ClientEnvironmentAttributes,
  InAppBrowserType,
  MonitoringMode,
  NetworkEffectiveType,
  OsName,
  ViewportBucket,
} from "./types";

type NetworkInformationLike = {
  effectiveType?: string;
};

type NavigatorWithConnection = Navigator & {
  connection?: NetworkInformationLike;
};

const VALID_NETWORK_TYPES = new Set<NetworkEffectiveType>([
  "slow-2g",
  "2g",
  "3g",
  "4g",
]);

let currentRoutePattern: string | null = null;

function isMockModeSafe(): boolean {
  try {
    return isMockMode();
  } catch {
    return process.env.NEXT_PUBLIC_API_MODE === "mock";
  }
}

export function getMonitoringAppEnv(): string {
  const explicit = process.env.NEXT_PUBLIC_APP_ENV?.trim();
  if (explicit) {
    return explicit;
  }
  return process.env.NODE_ENV || "development";
}

export function getMonitoringAppVersion(): string {
  return process.env.NEXT_PUBLIC_APP_VERSION?.trim() || "0.1.0";
}

export function resolveMonitoringMode(): MonitoringMode {
  if (typeof window === "undefined") {
    return "disabled";
  }

  const mockMode = isMockModeSafe();
  const explicit = process.env.NEXT_PUBLIC_MONITORING_MODE?.trim();

  if (explicit === "proxy" || explicit === "console" || explicit === "disabled") {
    if (explicit === "proxy" && mockMode) {
      return "console";
    }
    return explicit;
  }

  if (process.env.NODE_ENV === "production" && !mockMode) {
    return "proxy";
  }

  if (process.env.NODE_ENV === "development") {
    return "console";
  }

  return "disabled";
}

export function classifyInAppBrowser(userAgent?: string): InAppBrowserType {
  const ua =
    userAgent ?? (typeof navigator !== "undefined" ? navigator.userAgent : "");
  if (!ua) {
    return "none";
  }

  if (/KAKAOTALK/i.test(ua)) {
    return "kakaotalk";
  }
  if (/Instagram/i.test(ua)) {
    return "instagram";
  }
  if (/NAVER\(/i.test(ua)) {
    return "naver";
  }
  if (/\bLine\//i.test(ua)) {
    return "line";
  }
  if (/FBAN|FBAV|FB_IAB/i.test(ua)) {
    return "facebook";
  }
  if (/Barcelona/i.test(ua)) {
    return "threads";
  }
  if (/DaumApps/i.test(ua)) {
    return "daum";
  }

  const isAndroidWebView = /Android/i.test(ua) && /;\s*wv\)/i.test(ua);
  const isIosDevice = /iPhone|iPad|iPod/i.test(ua);
  const isIosWebView = isIosDevice && !/Safari\//i.test(ua);

  if (isAndroidWebView || isIosWebView) {
    return "other_webview";
  }

  return "none";
}

export function detectOsName(userAgent?: string): OsName {
  const usingGlobalNavigator =
    userAgent === undefined && typeof navigator !== "undefined";
  const ua =
    userAgent ?? (typeof navigator !== "undefined" ? navigator.userAgent : "");

  if (
    usingGlobalNavigator &&
    navigator.platform === "MacIntel" &&
    navigator.maxTouchPoints > 1
  ) {
    return "ios";
  }

  if (!ua) {
    return "unknown";
  }

  if (/iPhone|iPad|iPod/i.test(ua)) {
    return "ios";
  }
  if (/Android/i.test(ua)) {
    return "android";
  }
  if (/Macintosh|Mac OS X/i.test(ua)) {
    return "macos";
  }
  if (/Windows/i.test(ua)) {
    return "windows";
  }
  if (/Linux/i.test(ua)) {
    return "linux";
  }

  return "unknown";
}

export function getNetworkEffectiveType(): NetworkEffectiveType {
  if (typeof navigator === "undefined") {
    return "unknown";
  }

  const connection = (navigator as NavigatorWithConnection).connection;
  const effectiveType = connection?.effectiveType;
  if (
    effectiveType &&
    VALID_NETWORK_TYPES.has(effectiveType as NetworkEffectiveType)
  ) {
    return effectiveType as NetworkEffectiveType;
  }

  return "unknown";
}

export function getViewportBucket(width?: number): ViewportBucket {
  const resolvedWidth =
    width ?? (typeof window !== "undefined" ? window.innerWidth : 390);

  if (resolvedWidth < 375) {
    return "<375";
  }
  if (resolvedWidth <= 389) {
    return "375-389";
  }
  if (resolvedWidth <= 401) {
    return "390-401";
  }
  if (resolvedWidth <= 430) {
    return "402-430";
  }
  return ">430";
}

export function setCurrentRoutePattern(pathname: string): string {
  currentRoutePattern = normalizeRoutePattern(pathname);
  return currentRoutePattern;
}

export function getCurrentRoutePattern(): string {
  if (currentRoutePattern) {
    return currentRoutePattern;
  }

  if (typeof window !== "undefined") {
    return normalizeRoutePattern(window.location.pathname);
  }

  return "/";
}

export function getEnvironmentAttributes(): ClientEnvironmentAttributes {
  return {
    in_app_browser: classifyInAppBrowser(),
    os_name: detectOsName(),
    network_effective_type: getNetworkEffectiveType(),
    viewport_bucket: getViewportBucket(),
    route_pattern: getCurrentRoutePattern(),
    app_env: getMonitoringAppEnv(),
    app_version: getMonitoringAppVersion(),
  };
}
