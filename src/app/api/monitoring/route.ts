import { type NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_MONITORING_PAYLOAD_BYTES = 128 * 1024;
const COLLECTOR_UPSTREAM_TIMEOUT_MS = 3_000;
const MONITORING_PATH = "/api/monitoring";
const FARO_SESSION_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;
const ALLOWED_FARO_TOP_LEVEL_KEYS = [
  "meta",
  "logs",
  "exceptions",
  "measurements",
  "events",
  "traces",
] as const;

function getExpectedHost(request: NextRequest): string {
  const forwardedHost = request.headers.get("x-forwarded-host");
  if (forwardedHost) {
    const primaryHost = forwardedHost.split(",")[0]?.trim();
    if (primaryHost) {
      return primaryHost.toLowerCase();
    }
  }

  const hostHeader = request.headers.get("host")?.trim();
  if (hostHeader) {
    return hostHeader.toLowerCase();
  }

  return request.nextUrl.host.toLowerCase();
}

function isSameOriginRequest(request: NextRequest): boolean {
  const secFetchSite = request.headers.get("sec-fetch-site")?.trim().toLowerCase();
  if (secFetchSite && secFetchSite !== "same-origin" && secFetchSite !== "none") {
    return false;
  }

  const origin = request.headers.get("origin")?.trim();
  if (!origin) {
    return false;
  }

  try {
    const originHost = new URL(origin).host.toLowerCase();
    return originHost === getExpectedHost(request);
  } catch {
    return false;
  }
}

function isJsonContentType(request: NextRequest): boolean {
  const contentType = request.headers.get("content-type")?.trim().toLowerCase();
  return Boolean(contentType && contentType.startsWith("application/json"));
}

function parseCollectorUrl(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }

    const normalizedPath = parsed.pathname.replace(/\/+$/, "");
    if (normalizedPath === MONITORING_PATH) {
      return null;
    }

    return parsed;
  } catch {
    return null;
  }
}

type BodyReadResult =
  | { ok: true; bytes: Uint8Array }
  | { ok: false; reason: "too_large" | "empty" };

async function readBoundedBody(request: NextRequest): Promise<BodyReadResult> {
  if (!request.body) {
    const buffer = await request.arrayBuffer();
    if (buffer.byteLength === 0) {
      return { ok: false, reason: "empty" };
    }
    if (buffer.byteLength > MAX_MONITORING_PAYLOAD_BYTES) {
      return { ok: false, reason: "too_large" };
    }
    return { ok: true, bytes: new Uint8Array(buffer) };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (!value || value.byteLength === 0) {
        continue;
      }

      totalBytes += value.byteLength;
      if (totalBytes > MAX_MONITORING_PAYLOAD_BYTES) {
        await reader.cancel().catch(() => {});
        return { ok: false, reason: "too_large" };
      }

      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  if (totalBytes === 0) {
    return { ok: false, reason: "empty" };
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return { ok: true, bytes: merged };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }

  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isValidFaroPayload(bytes: Uint8Array): boolean {
  let decoded: string;
  try {
    decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return false;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(decoded);
  } catch {
    return false;
  }

  if (!isPlainObject(parsed)) {
    return false;
  }

  return ALLOWED_FARO_TOP_LEVEL_KEYS.some((key) =>
    Object.prototype.hasOwnProperty.call(parsed, key),
  );
}

function buildUpstreamHeaders(request: NextRequest): Headers {
  const headers = new Headers();
  headers.set("Content-Type", "application/json");

  const sessionId = request.headers.get("x-faro-session-id")?.trim();
  if (sessionId && FARO_SESSION_ID_PATTERN.test(sessionId)) {
    headers.set("X-Faro-Session-Id", sessionId);
  }

  const userAgent = request.headers.get("user-agent")?.trim();
  if (userAgent) {
    headers.set("User-Agent", userAgent);
  }

  const apiKey = process.env.FARO_API_KEY?.trim();
  if (apiKey) {
    headers.set("X-Api-Key", apiKey);
  }

  return headers;
}

export async function POST(request: NextRequest) {
  // 1. 동일 Origin 검증
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: "Forbidden origin" }, { status: 403 });
  }

  // 2. Content-Type 검증
  if (!isJsonContentType(request)) {
    return NextResponse.json(
      { error: "Unsupported Media Type" },
      { status: 415 },
    );
  }

  // 3. Content-Length 1차 상한 검증
  const contentLengthHeader = request.headers.get("content-length")?.trim();
  if (contentLengthHeader) {
    const declaredLength = Number(contentLengthHeader);
    if (Number.isFinite(declaredLength) && declaredLength > MAX_MONITORING_PAYLOAD_BYTES) {
      return NextResponse.json({ error: "Payload Too Large" }, { status: 413 });
    }
  }

  // 4. Collector 설정 확인
  const rawCollectorUrl = process.env.FARO_COLLECTOR_URL?.trim() ?? "";
  if (!rawCollectorUrl) {
    return new NextResponse(null, { status: 204 });
  }

  // 5. Collector URL 유효성 및 자기 참조 루프 방지
  const collectorUrl = parseCollectorUrl(rawCollectorUrl);
  if (!collectorUrl) {
    return new NextResponse(null, { status: 204 });
  }

  // 6. 본문 바이트 크기 및 JSON 스키마 검증
  const bodyResult = await readBoundedBody(request);
  if (!bodyResult.ok) {
    if (bodyResult.reason === "too_large") {
      return NextResponse.json({ error: "Payload Too Large" }, { status: 413 });
    }
    return NextResponse.json({ error: "Invalid payload" }, { status: 400 });
  }

  if (!isValidFaroPayload(bodyResult.bytes)) {
    return NextResponse.json({ error: "Invalid payload" }, { status: 400 });
  }

  // 7. Upstream 포워딩 (화이트리스트 헤더 + 3초 타임아웃)
  const abortController = new AbortController();
  const timeoutId = setTimeout(() => {
    abortController.abort();
  }, COLLECTOR_UPSTREAM_TIMEOUT_MS);

  try {
    const bodyBuffer = new Uint8Array(bodyResult.bytes);
    const upstreamResponse = await fetch(collectorUrl.toString(), {
      method: "POST",
      headers: buildUpstreamHeaders(request),
      body: bodyBuffer,
      signal: abortController.signal,
      cache: "no-store",
    });

    if (upstreamResponse.ok) {
      return new NextResponse(null, { status: 202 });
    }

    if (upstreamResponse.status === 429) {
      const responseHeaders = new Headers();
      const retryAfter = upstreamResponse.headers.get("retry-after");
      if (retryAfter) {
        responseHeaders.set("Retry-After", retryAfter);
      }
      return new NextResponse(null, { status: 429, headers: responseHeaders });
    }

    return NextResponse.json(
      { error: "Collector unavailable" },
      { status: 502 },
    );
  } catch {
    return NextResponse.json(
      { error: "Collector unavailable" },
      { status: 502 },
    );
  } finally {
    clearTimeout(timeoutId);
  }
}
