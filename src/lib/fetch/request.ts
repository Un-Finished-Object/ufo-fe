import {
  getAccessTokenSnapshot,
  invalidateAccessTokenSession,
  type AccessTokenSnapshot,
} from "@/lib/auth/accessToken";
import { ensureFreshAccessToken } from "@/lib/auth/refreshCoordinator";
import { monitoring } from "@/lib/monitoring";

export type ApiFetchParams = {
  input: RequestInfo | URL;
  init?: RequestInit;
};

export type FetchAuthMode = "public" | "optional" | "required";

function buildRequestInit(
  init: RequestInit | undefined,
  accessToken: string | null,
  defaultCredentials: RequestCredentials,
) {
  const headers = new Headers(init?.headers);

  headers.delete("Authorization");

  if (accessToken) {
    headers.set("Authorization", `Bearer ${accessToken}`);
  }

  return {
    ...init,
    headers,
    credentials: init?.credentials ?? defaultCredentials,
  } satisfies RequestInit;
}

function createUnauthorizedResponse() {
  return new Response(null, { status: 401 });
}

function createRefreshUnavailableResponse() {
  return new Response(null, {
    status: 503,
    statusText: "Authentication refresh unavailable",
  });
}

function canUseAccessToken(snapshot: AccessTokenSnapshot) {
  return snapshot.token !== null;
}

function nowMs(): number {
  if (typeof performance !== "undefined" && typeof performance.now === "function") {
    return performance.now();
  }
  return Date.now();
}

function getRequestMethod(input: RequestInfo | URL, init?: RequestInit): string {
  if (init?.method) {
    return init.method.toUpperCase();
  }
  if (typeof Request !== "undefined" && input instanceof Request && input.method) {
    return input.method.toUpperCase();
  }
  return "GET";
}

function getEndpointUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") {
    return input;
  }
  if (input instanceof URL) {
    return input.toString();
  }
  return input.url;
}

function isAbortError(error: unknown, signal?: AbortSignal | null): boolean {
  if (signal?.aborted) {
    return true;
  }
  return error instanceof Error && error.name === "AbortError";
}

async function monitoredFetch(
  input: RequestInfo | URL,
  requestInit: RequestInit,
  authMode: FetchAuthMode,
): Promise<Response> {
  const startedAt = nowMs();
  const method = getRequestMethod(input, requestInit);

  try {
    const response = await fetch(input, requestInit);

    if (response.status >= 500 && response.status <= 599) {
      monitoring.recordHttpAnomaly({
        kind: "http_5xx",
        method,
        endpointPattern: getEndpointUrl(input),
        status: response.status,
        authMode,
        durationMs: Math.max(0, Math.round(nowMs() - startedAt)),
      });
    }

    return response;
  } catch (error) {
    if (!isAbortError(error, requestInit.signal)) {
      monitoring.recordHttpAnomaly({
        kind: "network_error",
        method,
        endpointPattern: getEndpointUrl(input),
        authMode,
        durationMs: Math.max(0, Math.round(nowMs() - startedAt)),
        error,
      });
    }

    throw error;
  }
}

async function retryWithCurrentAccessToken({
  input,
  init,
  authMode,
}: ApiFetchParams & { authMode: FetchAuthMode }) {
  init?.signal?.throwIfAborted();
  const retrySnapshot = getAccessTokenSnapshot();

  if (!canUseAccessToken(retrySnapshot)) {
    return null;
  }

  const response = await monitoredFetch(
    input,
    buildRequestInit(init, retrySnapshot.token, "include"),
    authMode,
  );

  if (response.status === 401) {
    const invalidated = invalidateAccessTokenSession({
      expectedGeneration: retrySnapshot.sessionGeneration,
      expectedRevision: retrySnapshot.revision,
    });

    if (invalidated) {
      monitoring.recordAuthAnomaly({
        kind: "session_invalidated_after_retry",
        trigger: "retry_401",
        endpointPattern: getEndpointUrl(input),
      });
    }
  }

  return response;
}

export async function request({
  input,
  init,
  authMode,
}: ApiFetchParams & { authMode: FetchAuthMode }) {
  if (authMode === "public") {
    return monitoredFetch(input, buildRequestInit(init, null, "omit"), authMode);
  }

  let requestSnapshot = getAccessTokenSnapshot();

  if (requestSnapshot.sessionPhase === "logging-out") {
    return createRefreshUnavailableResponse();
  }

  if (authMode === "required" && !canUseAccessToken(requestSnapshot)) {
    const refreshResult = await ensureFreshAccessToken({ reason: "bootstrap" });

    if (refreshResult.type === "transient-error") {
      return createRefreshUnavailableResponse();
    }

    if (refreshResult.type !== "refreshed" && refreshResult.type !== "fresh") {
      return createUnauthorizedResponse();
    }

    init?.signal?.throwIfAborted();
    requestSnapshot = getAccessTokenSnapshot();

    if (!canUseAccessToken(requestSnapshot)) {
      return createUnauthorizedResponse();
    }
  }

  const firstResponse = await monitoredFetch(
    input,
    buildRequestInit(init, requestSnapshot.token, "include"),
    authMode,
  );
  const canRefreshAfterUnauthorized =
    firstResponse.status === 401 &&
    (authMode === "required" || requestSnapshot.token !== null);

  if (!canRefreshAfterUnauthorized) {
    return firstResponse;
  }

  const currentSnapshot = getAccessTokenSnapshot();

  if (currentSnapshot.sessionPhase === "logging-out") {
    return firstResponse;
  }

  if (
    currentSnapshot.sessionGeneration !== requestSnapshot.sessionGeneration
  ) {
    return firstResponse;
  }

  if (
    currentSnapshot.token &&
    currentSnapshot.revision !== requestSnapshot.revision
  ) {
    return (await retryWithCurrentAccessToken({ input, init, authMode })) ?? firstResponse;
  }

  const refreshResult = await ensureFreshAccessToken({ reason: "unauthorized" });

  if (refreshResult.type === "recently-refreshed") {
    const invalidated = invalidateAccessTokenSession({
      expectedGeneration: currentSnapshot.sessionGeneration,
      expectedRevision: currentSnapshot.revision,
    });

    if (invalidated) {
      monitoring.recordAuthAnomaly({
        kind: "session_invalidated_after_retry",
        trigger: "recently_refreshed_401",
        endpointPattern: getEndpointUrl(input),
      });
    }

    return firstResponse;
  }

  if (refreshResult.type === "transient-error") {
    return authMode === "required"
      ? createRefreshUnavailableResponse()
      : firstResponse;
  }

  if (refreshResult.type !== "refreshed" && refreshResult.type !== "fresh") {
    return firstResponse;
  }

  return (await retryWithCurrentAccessToken({ input, init, authMode })) ?? firstResponse;
}
