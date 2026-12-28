const REDACTED = "[REDACTED]";
const DEFAULT_MAX_TEXT_LENGTH = 240;

const NUMERIC_SEGMENT_PATTERN = /^\d+$/;
const UUID_SEGMENT_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX_TOKEN_SEGMENT_PATTERN = /^[0-9a-f]{16,}$/i;

const JWT_PATTERN =
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]*)?/g;
const BEARER_PATTERN = /\b(Bearer)\s+[A-Za-z0-9._~+/=-]+/gi;
const EMAIL_PATTERN = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const SENSITIVE_QUERY_PARAM_PATTERN =
  /\b(token|access_token|refresh_token|id_token|code|state|keyword|email|phone|signature|x-amz-signature|x-amz-credential|x-amz-security-token|policy|key-pair-id)=([^&\s#"']+)/gi;

const INLINE_ABSOLUTE_URL_PATTERN = /https?:\/\/[^\s"'<>)]+/gi;
const INLINE_ADMIN_PATH_PATTERN =
  /(^|[\s"'(\[])(\/admin\/[^\s"'<>)]*)/g;
const INLINE_RELATIVE_URL_WITH_QUERY_PATTERN =
  /(^|[\s"'(\[])(\/[A-Za-z0-9._~:/@!$&'*+,;=%-]*[?#][^\s"'<>)]*)/g;
const TRAILING_SENTENCE_PUNCTUATION_PATTERN = /[.,;:!?]+$/;

const PRESIGNED_PARAM_PATTERN =
  /^(?:x-amz-|signature$|policy$|expires$|googleaccessid$|key-pair-id$|token$)/i;

function safeDecodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function isDynamicIdSegment(segment: string): boolean {
  const decoded = safeDecodeSegment(segment);
  return (
    NUMERIC_SEGMENT_PATTERN.test(decoded) ||
    UUID_SEGMENT_PATTERN.test(decoded) ||
    HEX_TOKEN_SEGMENT_PATTERN.test(decoded)
  );
}

function stripQueryAndHash(raw: string): string {
  const queryIndex = raw.indexOf("?");
  const hashIndex = raw.indexOf("#");
  let endIndex = raw.length;

  if (queryIndex !== -1 && queryIndex < endIndex) {
    endIndex = queryIndex;
  }
  if (hashIndex !== -1 && hashIndex < endIndex) {
    endIndex = hashIndex;
  }

  return raw.slice(0, endIndex);
}

function maskAdminPathname(pathname: string): string {
  const segments = pathname.split("/").filter(Boolean);
  if (segments.length === 0) {
    return "/";
  }

  if (segments[0] !== "admin") {
    return pathname.startsWith("/") ? pathname : `/${pathname}`;
  }

  if (segments.length === 1) {
    return "/admin";
  }

  const masked: string[] = ["admin", "[section]"];
  for (let i = 2; i < segments.length; i += 1) {
    const segment = segments[i];
    if (
      segment === "[section]" ||
      segment === "[chatId]" ||
      segment === "[id]"
    ) {
      masked.push(segment);
    } else if (i === 2 && isDynamicIdSegment(segment)) {
      masked.push("[chatId]");
    } else if (isDynamicIdSegment(segment)) {
      masked.push("[id]");
    } else {
      masked.push("[section]");
    }
  }

  return `/${masked.join("/")}`;
}

export function normalizeRoutePattern(pathname: string | undefined | null): string {
  if (!pathname) {
    return "/";
  }

  let cleanPath = stripQueryAndHash(pathname.trim());
  if (!cleanPath) {
    return "/";
  }

  if (/^https?:\/\//i.test(cleanPath)) {
    try {
      cleanPath = new URL(cleanPath).pathname;
    } catch {
      return "/";
    }
  }

  const segments = cleanPath.split("/").filter(Boolean);
  if (segments.length === 0) {
    return "/";
  }

  if (segments[0] === "admin") {
    return maskAdminPathname(`/${segments.join("/")}`);
  }

  const normalized = segments.map((segment, index) => {
    const prev = segments[index - 1];

    if (prev === "patterns" && isDynamicIdSegment(segment)) {
      return "[patternId]";
    }

    if (prev === "chats" && isDynamicIdSegment(segment)) {
      return "[chatId]";
    }

    if (isDynamicIdSegment(segment)) {
      return "[id]";
    }

    return segment;
  });

  return `/${normalized.join("/")}`;
}

export function sanitizeUrlForMonitoring(rawUrl: string | undefined | null): string {
  if (!rawUrl) {
    return "";
  }

  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return "";
  }

  if (/^external:\/\//i.test(trimmed)) {
    return normalizeApiEndpointPattern(trimmed);
  }

  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      const maskedPath = maskAdminPathname(parsed.pathname);
      return `${parsed.origin}${maskedPath}`;
    } catch {
      return stripQueryAndHash(trimmed);
    }
  }

  const withoutQueryHash = stripQueryAndHash(trimmed);
  if (withoutQueryHash.startsWith("/")) {
    return maskAdminPathname(withoutQueryHash);
  }

  return withoutQueryHash;
}

function hasPresignedParams(searchParams: URLSearchParams): boolean {
  for (const key of searchParams.keys()) {
    if (PRESIGNED_PARAM_PATTERN.test(key)) {
      return true;
    }
  }
  return false;
}

function normalizeGenericPathSegments(pathname: string): string {
  const segments = pathname.split("/").filter(Boolean);
  if (segments.length === 0) {
    return "/";
  }

  if (segments[0] === "admin") {
    return maskAdminPathname(`/${segments.join("/")}`);
  }

  const normalized = segments.map((segment) =>
    isDynamicIdSegment(segment) ? "[id]" : segment,
  );
  return `/${normalized.join("/")}`;
}

function extractRequestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") {
    return input;
  }
  if (input instanceof URL) {
    return input.toString();
  }
  return input.url;
}

export function normalizeApiEndpointPattern(input: RequestInfo | URL): string {
  const rawUrl = extractRequestUrl(input).trim();
  if (!rawUrl) {
    return "";
  }

  if (/^external:\/\//i.test(rawUrl)) {
    const withoutQueryHash = stripQueryAndHash(rawUrl);
    const queryIndex = rawUrl.indexOf("?");
    const hashIndex = rawUrl.indexOf("#");
    const rawQuery =
      queryIndex !== -1
        ? rawUrl.slice(
            queryIndex + 1,
            hashIndex !== -1 && hashIndex > queryIndex ? hashIndex : undefined,
          )
        : "";
    const body = withoutQueryHash.slice("external://".length);
    const slashIndex = body.indexOf("/");

    if (slashIndex === -1) {
      return `external://${body}`;
    }

    const host = body.slice(0, slashIndex);
    const path = body.slice(slashIndex);

    if (rawQuery && hasPresignedParams(new URLSearchParams(rawQuery))) {
      return `external://${host}/[presigned]`;
    }

    if (path === "/[presigned]") {
      return `external://${host}/[presigned]`;
    }

    return `external://${host}${normalizeGenericPathSegments(path)}`;
  }

  if (/^https?:\/\//i.test(rawUrl)) {
    try {
      const parsed = new URL(rawUrl);
      const currentOrigin =
        typeof window !== "undefined" ? window.location.origin : "";

      if (currentOrigin && parsed.origin === currentOrigin) {
        return normalizeGenericPathSegments(parsed.pathname);
      }

      if (hasPresignedParams(parsed.searchParams)) {
        return `external://${parsed.host}/[presigned]`;
      }

      return `external://${parsed.host}${normalizeGenericPathSegments(parsed.pathname)}`;
    } catch {
      return normalizeGenericPathSegments(stripQueryAndHash(rawUrl));
    }
  }

  return normalizeGenericPathSegments(stripQueryAndHash(rawUrl));
}

function sanitizeInlineUrlToken(
  token: string,
  sanitizer: (url: string) => string,
): string {
  const trailingParts: string[] = [];
  let core = token;

  while (core.length > 0) {
    const punctMatch = core.match(TRAILING_SENTENCE_PUNCTUATION_PATTERN);
    if (punctMatch) {
      trailingParts.unshift(punctMatch[0]);
      core = core.slice(0, -punctMatch[0].length);
      continue;
    }

    if (core.endsWith("]")) {
      const openCount = (core.match(/\[/g) ?? []).length;
      const closeCount = (core.match(/\]/g) ?? []).length;
      if (closeCount > openCount) {
        trailingParts.unshift("]");
        core = core.slice(0, -1);
        continue;
      }
    }

    break;
  }

  if (!core) {
    return token;
  }
  return `${sanitizer(core)}${trailingParts.join("")}`;
}

export function sanitizeMonitoringText(
  text: string | undefined | null,
  maxLength: number = DEFAULT_MAX_TEXT_LENGTH,
): string {
  if (!text) {
    return "";
  }

  const sanitized = text
    .replace(INLINE_ABSOLUTE_URL_PATTERN, (match) =>
      sanitizeInlineUrlToken(match, sanitizeUrlForMonitoring),
    )
    .replace(
      INLINE_ADMIN_PATH_PATTERN,
      (_match, prefix: string, path: string) =>
        `${prefix}${sanitizeInlineUrlToken(path, sanitizeUrlForMonitoring)}`,
    )
    .replace(
      INLINE_RELATIVE_URL_WITH_QUERY_PATTERN,
      (_match, prefix: string, path: string) =>
        `${prefix}${sanitizeInlineUrlToken(path, sanitizeUrlForMonitoring)}`,
    )
    .replace(JWT_PATTERN, REDACTED)
    .replace(BEARER_PATTERN, `$1 ${REDACTED}`)
    .replace(EMAIL_PATTERN, REDACTED)
    .replace(SENSITIVE_QUERY_PARAM_PATTERN, `$1=${REDACTED}`);

  if (maxLength > 0 && sanitized.length > maxLength) {
    return sanitized.slice(0, maxLength);
  }

  return sanitized;
}
