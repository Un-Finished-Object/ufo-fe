import { getCurrentRoutePattern } from "./context";
import { monitoring } from "./faroClient";

type ImageDeliveryType = "next_image" | "cdn_direct" | "same_origin" | "external";
type AnomalyReason = "slow" | "oversized" | "slow_and_oversized";
type SizeVisibility = "visible" | "cors_opaque_or_empty";

type ImageSummaryBucket = {
  deliveryType: ImageDeliveryType;
  routePattern: string;
  totalCount: number;
  slowCount: number;
  oversizedCount: number;
  totalDurationMs: number;
  maxDurationMs: number;
  maxTransferBytes: number;
};

type ParsedImageMeta = {
  deliveryType: ImageDeliveryType;
  sourceHost: string;
  assetCategory: string;
  requestedWidth: string;
};

const SLOW_DURATION_MS = 1_000;
const OVERSIZED_BYTES = 512_000;
const EXTREME_SLOW_DURATION_MS = 3_000;
const EXTREME_OVERSIZED_BYTES = 1_048_576;

const MAX_ANOMALIES_PER_ROUTE = 5;
const MAX_ANOMALIES_PER_SESSION = 20;
const MAX_SEEN_ENTRIES = 500;
const SUMMARY_FLUSH_INTERVAL_MS = 15_000;

const CDN_HOST = "cdn.knit-ufo.co.kr";
const IMAGE_EXTENSION_PATTERN = /\.(?:png|jpe?g|webp|avif|gif|svg|ico)$/i;
const DYNAMIC_CATEGORY_PATTERN = /^(?:\d+|[0-9a-f]{8}-[0-9a-f-]{27}|[0-9a-f]{16,})$/i;

const seenEntries = new Set<string>();
const summaryBuckets = new Map<string, ImageSummaryBucket>();

let routeAnomalyCount = 0;
let sessionAnomalyCount = 0;
let activeCleanup: (() => void) | null = null;

function rememberSeenEntry(entryKey: string): boolean {
  if (seenEntries.has(entryKey)) {
    return false;
  }

  if (seenEntries.size >= MAX_SEEN_ENTRIES) {
    const oldestKey = seenEntries.values().next().value;
    if (oldestKey !== undefined) {
      seenEntries.delete(oldestKey);
    }
  }

  seenEntries.add(entryKey);
  return true;
}

function extractAssetCategory(pathname: string): string {
  const firstSegment = pathname.split("/").filter(Boolean)[0];
  if (!firstSegment) {
    return "root";
  }
  if (firstSegment === "admin") {
    return "admin";
  }
  if (DYNAMIC_CATEGORY_PATTERN.test(firstSegment)) {
    return "asset";
  }
  return firstSegment.slice(0, 48);
}

function safeParseUrl(rawUrl: string): URL | null {
  try {
    return new URL(rawUrl, window.location.origin);
  } catch {
    return null;
  }
}

function isImageResourceEntry(
  entry: PerformanceResourceTiming,
  parsedUrl: URL | null,
): boolean {
  if (entry.initiatorType === "img") {
    return true;
  }

  if (!parsedUrl) {
    return false;
  }

  if (parsedUrl.pathname === "/_next/image" || parsedUrl.pathname.startsWith("/_next/image/")) {
    return true;
  }

  const host = parsedUrl.hostname.toLowerCase();
  if (host === CDN_HOST || host.endsWith(".knit-ufo.co.kr")) {
    return true;
  }

  return IMAGE_EXTENSION_PATTERN.test(parsedUrl.pathname);
}

function parseImageMeta(parsedUrl: URL): ParsedImageMeta {
  const isNextImage =
    parsedUrl.pathname === "/_next/image" ||
    parsedUrl.pathname.startsWith("/_next/image/");

  if (isNextImage) {
    const requestedWidth = parsedUrl.searchParams.get("w")?.trim() || "unknown";
    const innerUrlRaw = parsedUrl.searchParams.get("url");

    if (innerUrlRaw) {
      const innerUrl = safeParseUrl(innerUrlRaw);
      if (innerUrl) {
        return {
          deliveryType: "next_image",
          sourceHost: innerUrl.host.toLowerCase(),
          assetCategory: extractAssetCategory(innerUrl.pathname),
          requestedWidth: /^\d+$/.test(requestedWidth) ? requestedWidth : "unknown",
        };
      }
    }

    return {
      deliveryType: "next_image",
      sourceHost: parsedUrl.host.toLowerCase(),
      assetCategory: "next_image",
      requestedWidth: /^\d+$/.test(requestedWidth) ? requestedWidth : "unknown",
    };
  }

  const host = parsedUrl.hostname.toLowerCase();
  let deliveryType: ImageDeliveryType = "external";
  if (host === CDN_HOST || host.endsWith(".knit-ufo.co.kr")) {
    deliveryType = "cdn_direct";
  } else if (parsedUrl.origin === window.location.origin) {
    deliveryType = "same_origin";
  }

  return {
    deliveryType,
    sourceHost: parsedUrl.host.toLowerCase(),
    assetCategory: extractAssetCategory(parsedUrl.pathname),
    requestedWidth: "direct",
  };
}

function recordSummary(
  deliveryType: ImageDeliveryType,
  routePattern: string,
  durationMs: number,
  transferBytes: number,
  isSlow: boolean,
  isOversized: boolean,
): void {
  const key = `${deliveryType}|${routePattern}`;
  const existing = summaryBuckets.get(key);

  if (existing) {
    existing.totalCount += 1;
    if (isSlow) {
      existing.slowCount += 1;
    }
    if (isOversized) {
      existing.oversizedCount += 1;
    }
    existing.totalDurationMs += durationMs;
    if (durationMs > existing.maxDurationMs) {
      existing.maxDurationMs = durationMs;
    }
    if (transferBytes > existing.maxTransferBytes) {
      existing.maxTransferBytes = transferBytes;
    }
    return;
  }

  summaryBuckets.set(key, {
    deliveryType,
    routePattern,
    totalCount: 1,
    slowCount: isSlow ? 1 : 0,
    oversizedCount: isOversized ? 1 : 0,
    totalDurationMs: durationMs,
    maxDurationMs: durationMs,
    maxTransferBytes: transferBytes,
  });
}

function handleResourceEntry(entry: PerformanceResourceTiming): void {
  const parsedUrl = safeParseUrl(entry.name);
  if (!isImageResourceEntry(entry, parsedUrl) || !parsedUrl) {
    return;
  }

  const entryKey = `${entry.name}|${Math.round(entry.startTime)}|${Math.round(entry.responseEnd)}`;
  if (!rememberSeenEntry(entryKey)) {
    return;
  }

  const meta = parseImageMeta(parsedUrl);
  const routePattern = getCurrentRoutePattern();
  const durationMs = Math.max(0, Math.round(entry.duration));
  const transferBytes = Math.max(0, Math.round(entry.transferSize || 0));
  const encodedBytes = Math.max(0, Math.round(entry.encodedBodySize || 0));
  const measuredBytes = transferBytes > 0 ? transferBytes : encodedBytes;

  const sizeVisibility: SizeVisibility =
    transferBytes === 0 && encodedBytes === 0
      ? "cors_opaque_or_empty"
      : "visible";

  const isSlow = durationMs >= SLOW_DURATION_MS;
  const isOversized = measuredBytes >= OVERSIZED_BYTES;

  recordSummary(
    meta.deliveryType,
    routePattern,
    durationMs,
    measuredBytes,
    isSlow,
    isOversized,
  );

  if (!isSlow && !isOversized) {
    return;
  }

  if (sessionAnomalyCount >= MAX_ANOMALIES_PER_SESSION) {
    return;
  }

  const isExtreme =
    durationMs >= EXTREME_SLOW_DURATION_MS ||
    measuredBytes >= EXTREME_OVERSIZED_BYTES;

  if (!isExtreme && routeAnomalyCount >= MAX_ANOMALIES_PER_ROUTE) {
    return;
  }

  const anomalyReason: AnomalyReason =
    isSlow && isOversized
      ? "slow_and_oversized"
      : isSlow
        ? "slow"
        : "oversized";

  sessionAnomalyCount += 1;
  routeAnomalyCount += 1;

  monitoring.recordMeasurement(
    "image_resource_anomaly",
    {
      duration_ms: durationMs,
      transfer_bytes: transferBytes,
      encoded_bytes: encodedBytes,
    },
    {
      anomaly_reason: anomalyReason,
      delivery_type: meta.deliveryType,
      source_host: meta.sourceHost,
      asset_category: meta.assetCategory,
      requested_width: meta.requestedWidth,
      size_visibility: sizeVisibility,
      route_pattern: routePattern,
    },
  );
}

export function flushImageResourceSummary(options?: { routeChanged?: boolean }): void {
  try {
    if (summaryBuckets.size > 0) {
      const bucketsToFlush = Array.from(summaryBuckets.values());
      summaryBuckets.clear();

      for (const bucket of bucketsToFlush) {
        const avgDurationMs =
          bucket.totalCount > 0
            ? Math.round(bucket.totalDurationMs / bucket.totalCount)
            : 0;

        monitoring.recordMeasurement(
          "image_resource_summary",
          {
            total_count: bucket.totalCount,
            slow_count: bucket.slowCount,
            oversized_count: bucket.oversizedCount,
            max_duration_ms: bucket.maxDurationMs,
            avg_duration_ms: avgDurationMs,
            max_transfer_bytes: bucket.maxTransferBytes,
          },
          {
            delivery_type: bucket.deliveryType,
            route_pattern: bucket.routePattern,
          },
        );
      }
    }

    if (options?.routeChanged) {
      routeAnomalyCount = 0;
    }
  } catch {
    // Monitoring errors must never disrupt the app.
  }
}

export function startImageResourceObserver(): () => void {
  if (typeof window === "undefined" || typeof PerformanceObserver === "undefined") {
    return () => {};
  }

  if (activeCleanup) {
    return activeCleanup;
  }

  let observer: PerformanceObserver | null = null;
  try {
    observer = new PerformanceObserver((list) => {
      try {
        for (const entry of list.getEntries()) {
          if (entry.entryType === "resource") {
            handleResourceEntry(entry as PerformanceResourceTiming);
          }
        }
      } catch {
        // Ignore individual entry processing errors.
      }
    });

    try {
      observer.observe({ type: "resource", buffered: true });
    } catch {
      observer.observe({ entryTypes: ["resource"] });
    }
  } catch {
    observer = null;
  }

  const intervalId = window.setInterval(() => {
    flushImageResourceSummary();
  }, SUMMARY_FLUSH_INTERVAL_MS);

  const handleVisibilityChange = () => {
    if (document.visibilityState === "hidden") {
      flushImageResourceSummary();
    }
  };

  document.addEventListener("visibilitychange", handleVisibilityChange);

  const cleanup = () => {
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    window.clearInterval(intervalId);
    document.removeEventListener("visibilitychange", handleVisibilityChange);
    flushImageResourceSummary();
    if (activeCleanup === cleanup) {
      activeCleanup = null;
    }
  };

  activeCleanup = cleanup;
  return cleanup;
}
