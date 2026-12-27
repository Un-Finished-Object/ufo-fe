# 프론트엔드 통합 모니터링 구축 (`@grafana/faro-web-sdk` + `/api/monitoring` 프록시)

## 목표

백엔드 서버 변경 및 CORS 위험(추적 헤더 주입 금지) 없이 `@grafana/faro-web-sdk`와 Next.js 단일 프록시 라우트(`POST /api/monitoring`)만으로 실사용자 모니터링(RUM) 파이프라인을 구축한다. 화면 에러 복구 경계·청크 충돌 자동 복구, Web Vitals 및 유입 컨텍스트, 이미지 로딩 병목, HTTP API·토큰 갱신 이상, STOMP 실시간 채팅 품질의 5대 영역을 PII 유출 없이 통합 계측한다.

## 결정 필요

없음

*(백엔드 완전 비연동·추적 헤더 무주입, `@grafana/faro-web-sdk` + `POST /api/monitoring` 프록시 구조, 운영/개발 환경 분리 및 PII 차단, 5대 수집 영역이 사전 확정되었다.)*

---

## 계약

### 1. 환경변수 및 활성화 모드 계약

| 변수명 | 노출 범위 | 필수 여부 | 기본값 / 예시 | 용도 |
| --- | --- | --- | --- | --- |
| `FARO_COLLECTOR_URL` | 서버 전용 (비공개) | 운영 필수 | 미설정 시 `""` (예: `https://faro-collector-prod-....grafana.net/collect/<key>`) | `/api/monitoring` 서버 라우트가 포워딩할 실제 Grafana Faro / Alloy Collector 엔드포인트. **`NEXT_PUBLIC_` 접두사 사용 절대 금지.** |
| `FARO_API_KEY` | 서버 전용 (비공개) | 선택 | `""` | Collector가 별도 `x-api-key` 헤더를 요구할 때만 서버 프록시가 주입. |
| `NEXT_PUBLIC_MONITORING_MODE` | 클라이언트·서버 | 선택 | 미설정 시 자동 결정 (`"proxy" \| "console" \| "disabled"`) | 모니터링 전송 모드 강제 지정. |
| `NEXT_PUBLIC_APP_ENV` | 클라이언트·서버 | 선택 | `process.env.NODE_ENV` (`"production" \| "staging" \| "development"`) | Faro `app.environment` 식별자. |
| `NEXT_PUBLIC_APP_VERSION` | 클라이언트·서버 | 선택 | `"0.1.0"` | Faro `app.version` 배포 버전/커밋 식별자. |

#### 모드 결정 규칙 (`resolveMonitoringMode()`)

1. `NEXT_PUBLIC_MONITORING_MODE`가 `"proxy" | "console" | "disabled"` 중 하나로 명시된 경우 해당 값을 따른다.
   - 단, `isMockMode()`(`NEXT_PUBLIC_API_MODE === "mock"`)일 때는 실서비스 지표 오염 방지를 위해 `"proxy"`가 지정되어도 강제로 `"console"`로 강등한다.
2. 미설정 시 기본값:
   - `process.env.NODE_ENV === "production"` 이고 `!isMockMode()` 인 경우: `"proxy"`
   - `process.env.NODE_ENV === "development"` (`pnpm dev`, `pnpm dev:mock`, `pnpm dev:local`) 인 경우: `"console"` (브라우저 콘솔 출력만 수행하며 `/api/monitoring` 또는 외부 네트워크 전송을 일절 발생시키지 않음)
   - 그 외(`test` 등) 또는 SSR(`typeof window === "undefined"`): `"disabled"`

---

### 2. 백엔드 완전 비연동 & CORS 안전 보장 계약

1. **`@grafana/faro-web-tracing` 패키지 설치 및 사용 금지**: `package.json`에는 오직 `@grafana/faro-web-sdk`만 설치한다. `window.fetch` / `XMLHttpRequest` 자동 패치를 통한 `traceparent`, `tracestate`, `X-Trace-Id`, `sentry-trace`, `baggage` 헤더 주입을 원천 차단한다.
2. **백엔드 API 및 STOMP 무간섭**:
   - `src/lib/fetch/request.ts`가 호출하는 `/v1/*` 및 외부 업로드 URL(`presignedUrl`) 요청 헤더에는 기존 `Authorization` 외 어떠한 모니터링·추적 헤더도 추가하지 않는다.
   - `src/features/chat/lib/stompClient.ts`의 WebSocket 핸드셰이크 URL, `connectHeaders`, `publish` 프레임 헤더에도 어떠한 추적 헤더도 추가하지 않는다.
3. **동일 출처 단일 전송**: 브라우저의 Faro `FetchTransport`는 오직 `${window.location.origin}/api/monitoring`으로만 `POST` 전송한다.

---

### 3. `POST /api/monitoring` 프록시 게이트웨이 및 `src/proxy.ts` 계약

#### `src/proxy.ts` 간섭 차단 계약

현재 `src/proxy.ts`의 `config.matcher`는 `"/((?!_next/static|_next/image|favicon\\.ico|fonts/|images/|icons/).*)"`로 설정되어 있어 `/api/monitoring` 요청이 미들웨어 함수를 거친다(비보호 경로라 통과는 하나 불필요한 실행 및 향후 보호 경로 변경 시 간섭 위험 존재).

- `src/proxy.ts`의 `config.matcher` 부정형 전방탐색 선두에 `api/monitoring|`을 추가하여 `"/((?!api/monitoring|_next/static|_next/image|favicon\\.ico|fonts/|images/|icons/).*)"`로 수정한다.
- 방어적 이중 가드로 `proxy(request)` 본문 최상단에 `if (pathname === "/api/monitoring") { return NextResponse.next(); }`를 둔다.
- `next.config.ts`의 `rewrites()`는 `/v1/:path*`와 `/oauth2/:path*`만 대상이므로 수정하지 않으며, `/api/monitoring`은 App Router Route Handler(`src/app/api/monitoring/route.ts`)가 직접 처리한다.

#### `src/app/api/monitoring/route.ts` 입출력 계약

- **런타임 설정**: `export const runtime = "nodejs";`, `export const dynamic = "force-dynamic";`
- **허용 메서드**: `POST` 단독 구현 (이외 메서드는 Next.js 기본 `405` 응답)
- **상수**:
  - `MAX_MONITORING_PAYLOAD_BYTES = 128 * 1024` (128KB)
  - `COLLECTOR_UPSTREAM_TIMEOUT_MS = 3_000` (3초)
- **검증 및 응답 상태 코드 순서**:

| 순서 | 검증 항목 | 실패 조건 | 응답 |
| --- | --- | --- | --- |
| 1 | 동일 Origin 검증 | `Sec-Fetch-Site`가 존재하면서 `"same-origin"`·`"none"`이 아니거나, `Origin` 헤더가 없거나 `new URL(origin).host`가 요청 호스트(`x-forwarded-host` → `host` → `request.nextUrl.host`)와 불일치 | `403` (`{ error: "Forbidden origin" }`) |
| 2 | Content-Type 검증 | `content-type` 헤더가 `application/json`(대소문자 무시)으로 시작하지 않음 | `415` (`{ error: "Unsupported Media Type" }`) |
| 3 | Content-Length 1차 상한 | `content-length` 헤더가 숫자로 파싱되며 `> 131072` (128KB) | `413` (`{ error: "Payload Too Large" }`) |
| 4 | Collector 설정 확인 | `process.env.FARO_COLLECTOR_URL?.trim()`이 비어 있음 (로컬·미설정 스테이징 안전 처리) | `204` (본문 없음, 에러 로그 미출력) |
| 5 | Collector URL 유효성 | `FARO_COLLECTOR_URL`이 유효한 `http:`/`https:` URL이 아니거나 경로가 `/api/monitoring` (자기 참조 루프 방지) | `204` (본문 없음) |
| 6 | 본문 크기 및 스키마 검증 | 실제 바이트 길이 `=== 0` 또는 `> 131072` (`413`), UTF-8 JSON 파싱 실패 또는 최상위 값이 Plain Object가 아니거나 허용 키(`meta`, `logs`, `exceptions`, `measurements`, `events`, `traces`) 중 최소 1개도 포함하지 않음 | 크기 초과 `413`, 빈 본문·비정상 JSON `400` (`{ error: "Invalid payload" }`) |
| 7 | Upstream 포워딩 | `AbortController` 3초 타임아웃으로 `FARO_COLLECTOR_URL`에 `POST` 전송. **허용 포워딩 헤더 화이트리스트**: `Content-Type: "application/json"`, `X-Faro-Session-Id`(입력 헤더가 `/^[A-Za-z0-9._-]{1,128}$/` 매칭 시에만 전달), `User-Agent`(존재 시 전달), `X-Api-Key`(`process.env.FARO_API_KEY` 설정 시 주입). **`Cookie`, `Authorization` 헤더 전달 절대 금지.** | Upstream `2xx` → `202` (본문 없음), Upstream `429` → `429` (`Retry-After` 헤더 보존), 타임아웃·네트워크 실패·Upstream `4xx/5xx` → `502` (`{ error: "Collector unavailable" }`, 내부 Collector URL 노출 금지) |

---

### 4. PII(개인정보)·시크릿 정제 계약 (`src/lib/monitoring/sanitize.ts`)

모든 모니터링 전송 데이터(Faro `beforeSend` 훅 및 수동 호출 API)는 아래 정제 함수를 통과해야 한다.

1. **절대 수집 금지 항목**:
   - `Authorization` 헤더, Access Token(JWT 문자열), `refresh_token` 쿠키 값
   - 사용자 이메일(`email`), 닉네임(`nickname`, `senderName`, `replySenderName`), 전화번호, 추천인 코드 입력값
   - 채팅 메시지 본문(`text`), 댓글 본문
   - URL 쿼리스트링(`?code=...`, `?state=...`, `?keyword=...`, S3 Presigned 서명 파라미터 등) 및 해시(`#...`)
   - 난독화된 관리자 라우트 실제 슬러그(`ADMIN_MAIN_PATH`, `ADMIN_CHAT_PATH`, `ADMIN_COMMENT_PATH`)
2. **필수 정제 유틸 시그니처**:
   ```ts
   // 쿼리스트링·해시를 제거하고, /admin/* 하위 경로는 /admin/[section] 형태로 마스킹한 안전한 URL 반환
   export function sanitizeUrlForMonitoring(rawUrl: string | undefined | null): string;

   // Next.js pathname을 카디널리티가 고정된 라우트 패턴으로 정규화
   // 예: "/" -> "/"
   // "/patterns/123" -> "/patterns/[patternId]"
   // "/chats/45" -> "/chats/[chatId]"
   // "/admin/<임의세그먼트>" -> "/admin/[section]"
   // "/admin/<임의세그먼트>/99" -> "/admin/[section]/[chatId]"
   // 기타 동적 숫자/UUID 세그먼트 -> "[id]"
   export function normalizeRoutePattern(pathname: string | undefined | null): string;

   // API 요청 URL에서 쿼리를 제거하고 동적 식별자를 마스킹한 엔드포인트 패턴 반환
   // 예: "/v1/patterns/123/alternatives?page=1" -> "/v1/patterns/[id]/alternatives"
   // 예: "https://s3.../bucket/key?X-Amz-Signature=..." -> "external://s3.../[presigned]"
   export function normalizeApiEndpointPattern(input: RequestInfo | URL): string;

   // 문자열 내 JWT(eyJ...), Bearer 토큰, 이메일 패턴, 쿼리 토큰 파라미터를 "[REDACTED]"로 치환하고 최대 길이(240자)로 절단
   export function sanitizeMonitoringText(text: string | undefined | null, maxLength?: number): string;
   ```
3. **Faro `beforeSend(item: TransportItem)` 최종 게이트**:
   - 전송 대상 URL이 `/api/monitoring` 자체에서 발생한 에러/로그이면 `null`을 반환해 드롭한다(`ignoreUrls: [/\/api\/monitoring/]`와 이중 방어).
   - `item.meta.user` 필드는 항상 `undefined`로 비운다(사용자 ID·이메일·닉네임 미전송).
   - `item.meta.page`가 존재하면 `url`을 `sanitizeUrlForMonitoring(item.meta.page.url)`로 덮어쓴다.
   - `item.meta.view`를 `{ name: getCurrentRoutePattern() }`로 동기화한다.
   - `item.meta.session`의 기존 `id`를 보존한 채 `attributes`에 `getEnvironmentAttributes()`를 병합한다.
   - `item.type === "exception"`인 경우 `payload.value` 및 `stacktrace.frames[].filename`에 `sanitizeMonitoringText` / `sanitizeUrlForMonitoring`을 적용한다.

---

### 5. `@grafana/faro-web-sdk` API 매핑 및 공통 모니터링 인터페이스 (`src/lib/monitoring/`)

#### `@grafana/faro-web-sdk` 공식 패키지 사용 규격

- 패키지 import:
  ```ts
  import {
    ConsoleTransport,
    FetchTransport,
    getWebInstrumentations,
    initializeFaro,
    LogLevel,
    type Faro,
    type TransportItem,
  } from "@grafana/faro-web-sdk";
  ```
- 초기화 옵션:
  - `app`: `{ name: "ufo-fe", version: appVersion, environment: appEnv }`
  - `instrumentations`: `getWebInstrumentations({ captureConsole: false })`
    - `ErrorsInstrumentation`, `WebVitalsInstrumentation`(`lcp`, `inp`, `cls`, `ttfb`, `fcp` 자동 수집), `SessionInstrumentation`, `ViewInstrumentation`이 기본 포함된다.
    - **`captureConsole: false` 필수**: 임의 `console.log`를 통한 PII 유출을 막고, `"console"` 모드에서 `ConsoleTransport` 출력과의 재귀 루프를 방지한다.
  - `transports`:
    - `"proxy"` 모드: `[new FetchTransport({ url: `${window.location.origin}/api/monitoring`, bufferSize: 50, concurrency: 2, defaultRateLimitBackoffMs: 10_000 })]`
    - `"console"` 모드: `[new ConsoleTransport({ level: LogLevel.DEBUG })]` (`url` 옵션 생략, 네트워크 요청 0건)
  - `ignoreUrls`: `[/\/api\/monitoring/]`
  - `beforeSend`: 4절의 PII 정제 및 유입 컨텍스트 주입 함수 연결

#### 공통 타입 및 퍼사드 인터페이스 (`src/lib/monitoring/types.ts` & `src/lib/monitoring/index.ts`)

```ts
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
```

- 모든 `monitoring.*` 메서드는 내부 `try / catch`로 감싸 모니터링 SDK 오류가 애플리케이션 실행을 절대 중단시키지 않도록 보장하며, SSR(`typeof window === "undefined"`) 또는 `"disabled"` 모드에서는 즉시 no-op 반환한다.

---

### 6. 5대 영역 이벤트·메트릭 스키마 계약

| 영역 | 시그널 종류 | 이름 (`event` / `measurement.type`) | `values` (수치) | `attributes` / `context` (`Record<string, string>`) | 발생·제외 조건 |
| --- | --- | --- | --- | --- | --- |
| ① 에러 경계 & 청크 복구 | Exception + Event | `ui_error_boundary` + `faro.api.pushError` | - | `source: "error_boundary" \| "global_error_boundary"`, `digest`, `route_pattern` | `error.tsx`(non-fatal) / `global-error.tsx`(`fatal: true`) 진입 시 (일반 런타임 에러) |
| ① 에러 경계 & 청크 복구 | Event + Exception | `chunk_load_recovery_triggered` / `chunk_load_recovery_aborted` | - | `source: "error_boundary" \| "global_error_boundary" \| "window_error"`, `recovered: "true" \| "false"`, `route_pattern` | 배포 직후 구버전 청크 충돌 감지 시 `sessionStorage` 키 `"ufo:chunk-recovery:v1"` 기준 동일 `pathname` 60초 내 1회만 `window.location.reload()` 수행 |
| ② Web Vitals RUM | Measurement (Faro 내장) | `web-vitals` | `lcp`, `inp`, `cls`, `ttfb`, `fcp` | `beforeSend`를 통해 `meta.session.attributes`에 `in_app_browser`, `os_name`, `network_effective_type`, `viewport_bucket`, `route_pattern` 자동 부착 | `getWebInstrumentations` 내장 `WebVitalsInstrumentation` 수집 |
| ③ 이미지 리소스 | Measurement | `image_resource_anomaly` | `duration_ms`, `transfer_bytes`, `encoded_bytes` | `anomaly_reason: "slow" \| "oversized" \| "slow_and_oversized"`, `delivery_type: "next_image" \| "cdn_direct" \| "same_origin" \| "external"`, `source_host`, `asset_category`, `requested_width`, `size_visibility: "visible" \| "cors_opaque_or_empty"`, `route_pattern` | `duration >= 1000ms` 또는 `bytes >= 512000` (500KB). **라우트당 최대 5건, 세션당 최대 20건 상한** (극단치 `>= 3000ms` 또는 `>= 1MB`는 라우트 상한 우회, 세션 상한 준수) |
| ③ 이미지 리소스 | Measurement | `image_resource_summary` | `total_count`, `slow_count`, `oversized_count`, `max_duration_ms`, `avg_duration_ms`, `max_transfer_bytes` | `delivery_type`, `route_pattern` | 관측된 전체 이미지를 메모리 집계하여 **15초 주기**, **라우트 전환 시**, **`visibilitychange(hidden)` 시** 플러시 |
| ④ HTTP API 이상 | Event + Exception | `api_request_anomaly` | - (`duration_ms`는 문자열 속성 포함) | `kind: "http_5xx" \| "network_error" \| "payload_5xx" \| "invalid_response"`, `method`, `endpoint_pattern`, `status`, `code`, `auth_mode`, `duration_ms` | **`400`, `401`, `403`, `404`, `409`, `422` 및 `AbortError`(`signal.aborted`) 완전 제외.** 실제 `5xx`, 네트워크 단절, `INVALID_RESPONSE`(`502`)만 기록 |
| ④ 인증 수명주기 | Event | `auth_lifecycle_anomaly` | - | `kind: "session_expired_unexpectedly" \| "session_invalidated_after_retry" \| "refresh_transient_backoff"`, `reason`, `status`, `failure_count`, `retry_after_ms`, `reason_detail`, `endpoint_pattern` | **비로그인 게스트의 초기 `bootstrap` `401`(`refreshEligibility === "unknown"`이고 기존 `token === null`)은 정상 게스트 진입이므로 제외.** 활성 세션(`token !== null` 또는 `refreshEligibility === "available"`)이나 `reason === "login"`의 `401/403` 및 모든 `transient-error` 백오프만 기록 |
| ⑤ STOMP 소켓 | Measurement | `stomp_connect` | `connect_duration_ms`, `retry_count` | `connect_kind: "initial" \| "reconnect" \| "token_restart"` | `beforeConnect` → `onConnect` 완료 시 |
| ⑤ STOMP 소켓 | Event | `stomp_disconnected` / `stomp_error_frame` | - | `close_code`, `was_clean`, `had_prior_connection`, `retry_count` / `header_message` | **로그아웃(`deactivateStompClient`) 및 토큰 갱신 재시작(`restartStompClient`)으로 인한 의도적 close는 제외.** 비정상 연결 종료 및 STOMP `ERROR` 프레임만 기록 |
| ⑤ STOMP 채팅 에코 | Measurement / Event | `stomp_message_rtt` (Measurement) / `stomp_message_echo_timeout` · `stomp_message_publish_failed` (Event) | `rtt_ms` (`stomp_message_rtt`) | `delivery: "ws_echo"` / `outcome: "recovered_by_http" \| "marked_failed"`, `timeout_ms: "10000"` | `clientMessageId` 매칭 기준(채팅 `text`·`senderName` 저장 금지) 발송→WebSocket 에코 RTT 및 10초 미확정 타임아웃 결과 기록 |

---

### 7. 에러 복구 폴백 UI 컴포넌트 계약 (`src/components/common/ErrorFallbackView.tsx`)

`designer` 트랙과 `frontend-dev` 트랙이 공유하는 Props 계약이다.

```ts
export type ErrorFallbackViewProps = {
  title?: string;
  description?: string;
  isUpdatingVersion?: boolean;
  onRetry?: () => void;
  retryLabel?: string;
  homeLabel?: string;
  /**
   * global-error.tsx처럼 루트 레이아웃·라우터가 손상된 경계에서는 true로 전달한다.
   * - false (기본값): Next.js <Link href="/"> 렌더링
   * - true: <button type="button" onClick={() => window.location.assign("/")}> 렌더링 (@next/next/no-html-link-for-pages 린트 규칙 준수)
   */
  useHardNavigation?: boolean;
};
```

- **디자인 규격 (`docs/design-system.md` 준수)**:
  - 항상 Light-only로 렌더링하며 `MobileShell`(`dynamicViewport`, `surfaceClassName="flex px-5 py-8"`)을 사용한다.
  - 데스크톱 반응형 분기 없이 `max-w-[430px]` 중앙 정렬 카드(`src/app/not-found.tsx` 및 `src/components/common/StateBlock.tsx`와 동일한 토큰 체계: `border-ufo-border`, `bg-white`, `bg-ufo-brand-pale`, `bg-ufo-brand-soft`, `text-ufo-text`, `text-ufo-text-secondary`)로 구성하고 인라인 hex 색상을 쓰지 않는다.
  - `isUpdatingVersion === true`일 때는 스피너(`border-ufo-border-light border-t-ufo-brand-pale animate-spin`)와 `"새 버전이 배포되어 화면을 업데이트하고 있어요."` 안내 문구를 표시하고 액션 버튼을 숨긴다.
  - `isUpdatingVersion !== true`일 때는 기본 제목 `"일시적인 오류가 발생했어요"`, 기본 설명 `"잠시 후 다시 시도하거나 홈 화면으로 이동해 주세요."`, 그리고 `다시 시도`(`onRetry` 제공 시, `bg-ufo-brand-soft text-ufo-text`) 및 `홈으로`(`border-ufo-border bg-white text-ufo-text`) 액션 버튼을 렌더링한다 (`min-h-12`, `375px`·`390px`·`402px`·`430px` 뷰포트에서 줄바꿈 깨짐 없음).

---

## 트랙

> **실행 순서 원칙**: Track 1이 `package.json` / `pnpm-lock.yaml`에 `@grafana/faro-web-sdk`를 설치하고 코어 모듈을 생성하며, 동일 작업 디렉터리에서 `pnpm install` 및 `next build`(`.next/lock`) 충돌을 방지하고 Track 3이 Track 1·Track 2 산출물을 모두 import하므로 **`Track 1 → Track 2 → Track 3` 순차 실행**한다.
> *(참고: `AGENTS.md` 기본 표 밖의 루트 설정 파일 `package.json`, `pnpm-lock.yaml`, `.env.example` 수정 권한은 Track 1의 `frontend-dev` Allowed Paths에 명시적으로 포함한다. `next.config.ts`는 수정하지 않는다.)*

### Track 1: 모니터링 코어 SDK, `/api/monitoring` 프록시 게이트웨이, 수집 유틸리티 구축

- **역할**: `frontend-dev`
- **병렬 가능 여부**: 불가 (1순위 선행 실행 — 패키지 설치 및 코어 계약 제공)
- **Allowed Paths**:
  - `package.json`, `pnpm-lock.yaml`, `.env.example`
  - `src/proxy.ts`
  - `src/app/api/monitoring/route.ts`
  - `src/lib/monitoring/` (`types.ts`, `sanitize.ts`, `context.ts`, `faroClient.ts`, `chunkRecovery.ts`, `imageResourceObserver.ts`, `stompMetrics.ts`, `index.ts`)
- **구현 단계**:
  1. `pnpm add @grafana/faro-web-sdk`로 패키지를 설치한다 (`@grafana/faro-web-tracing`은 설치하지 않는다).
  2. `.env.example` 하단에 `FARO_COLLECTOR_URL=`, `FARO_API_KEY=`, `NEXT_PUBLIC_MONITORING_MODE=`, `NEXT_PUBLIC_APP_ENV=`, `NEXT_PUBLIC_APP_VERSION=` 항목을 추가한다.
  3. `src/proxy.ts`의 `config.matcher`를 `"/((?!api/monitoring|_next/static|_next/image|favicon\\.ico|fonts/|images/|icons/).*)"`로 업데이트하고, `proxy()` 상단에 `/api/monitoring` 즉시 통과 가드를 추가한다.
  4. `src/app/api/monitoring/route.ts`에 계약 3절의 `POST` 프록시 게이트웨이(동일 Origin 검증, `application/json` 검증, 128KB 바이트 상한, Faro 최상위 키 검증, 허용 헤더 화이트리스트 복사, 3초 타임아웃, `FARO_COLLECTOR_URL` 미설정 시 `204` 반환)를 구현한다.
  5. `src/lib/monitoring/types.ts`와 `src/lib/monitoring/sanitize.ts`(쿼리·해시 제거, `/patterns/[patternId]`, `/chats/[chatId]`, `/admin/[section]` 정규화, JWT/Bearer/이메일 마스킹)를 구현한다.
  6. `src/lib/monitoring/context.ts`에 UA 기반 인앱 브라우저 분류(`KAKAOTALK` → `"kakaotalk"`, `Instagram` → `"instagram"`, `NAVER(` → `"naver"`, `\bLine\/` → `"line"`, `FBAN|FBAV|FB_IAB` → `"facebook"`, `Barcelona` → `"threads"`, `DaumApps` → `"daum"`, 기타 Android `; wv)` 또는 `Safari/` 없는 iOS WebView → `"other_webview"`, 표준 브라우저 → `"none"`), OS 판별(iPadOS 데스크톱 모드 `MacIntel` + `maxTouchPoints > 1` → `"ios"` 포함), `navigator.connection?.effectiveType` 동적 조회, 뷰포트 버킷(`375/390/402/430` 경계), 현재 라우트 패턴 상태 홀더를 구현한다.
  7. `src/lib/monitoring/faroClient.ts`에 싱글턴 `initializeFaro` 초기화(`getWebInstrumentations({ captureConsole: false })`, `"proxy"` 모드의 `FetchTransport` vs `"console"` 모드의 `ConsoleTransport`, `beforeSend` PII 정제·컨텍스트 병합) 및 `monitoring` 퍼사드를 구현한다.
  8. `src/lib/monitoring/chunkRecovery.ts`에 Blink/WebKit/Gecko 청크·동적 import 에러 패턴 판별(`ChunkLoadError`, `Loading chunk ... failed`, `Loading CSS chunk ... failed`, `Failed to fetch dynamically imported module`, `Importing a module script failed`, `error loading dynamically imported module`) 및 `sessionStorage` 키 `"ufo:chunk-recovery:v1"` 1회 제한 리로드 복구 함수를 구현한다 (`sessionStorage` 접근 예외 시 무한 리로드 방지를 위해 자동 리로드를 수행하지 않는다).
  9. `src/lib/monitoring/imageResourceObserver.ts`에 `PerformanceObserver`(`entryType: "resource"`, `buffered: true`) 기반 이미지(`img`, `/_next/image`, `cdn.knit-ufo.co.kr`, 이미지 확장자) 계측기를 구현한다.
     - `/_next/image`는 내부 `url` 파라미터에서 호스트(`source_host`)와 상위 카테고리(`asset_category`)만 추출하고 원본 URL·서명 쿼리는 버린다.
     - `Timing-Allow-Origin` 미설정 외부 CDN에서 `transferSize === 0 && encodedBodySize === 0`일 때 `size_visibility: "cors_opaque_or_empty"`로 표기하되 `entry.duration`으로 슬로우(`>= 1000ms`) 여부를 반드시 판정한다.
     - 중복 방지 Bounded Set(최대 500건), 개별 이상치 상한(라우트당 5건·세션당 20건), 15초 주기 및 라우트 전환·`visibilitychange(hidden)` 시 요약 집계(`image_resource_summary`) 플러시를 구현하고 cleanup 함수를 반환한다.
  10. `src/lib/monitoring/stompMetrics.ts`에 STOMP 연결 타이머, 의도적 비활성화 플래그, `clientMessageId` 전용 Bounded Map(최대 200건, 30초 TTL, 채팅 `text`·`senderName` 미보관) 기반 발송→에코 RTT 및 10초 미확정 타임아웃 계측 헬퍼를 구현하고 `src/lib/monitoring/index.ts`로 배럴 export한다.

---

### Track 2: 에러 복구 경계 공통 폴백 UI 컴포넌트

- **역할**: `designer`
- **병렬 가능 여부**: 불가 (Track 1 완료 후 실행, Track 3 선행)
- **Allowed Paths**:
  - `src/components/common/ErrorFallbackView.tsx`
- **구현 단계**:
  1. `docs/design-system.md`, `src/app/not-found.tsx`, `src/components/common/StateBlock.tsx`, `src/components/layout/MobileShell.tsx`를 참고하여 계약 7절의 `ErrorFallbackViewProps`를 정확히 구현한 `src/components/common/ErrorFallbackView.tsx`(`"use client"`)를 작성한다.
  2. Light-only 테마, `MobileShell`(`dynamicViewport`), `max-w-[430px]` 중앙 정렬, 기존 `ufo-*` 컬러 토큰 및 역할 기반 타이포그래피만 사용한다(새 토큰 추가·인라인 hex·데스크톱 레이아웃 분기 금지).
  3. `isUpdatingVersion` 상태(청크 재배포 자동 새로고침 진행 중)와 일반 에러 복구 상태(`다시 시도` + `홈으로`, `useHardNavigation` 분기 포함)를 모두 지원하고 포커스 링(`focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ufo-text`) 접근성을 갖춘다.

---

### Track 3: 앱 복구 경계(`error.tsx`, `global-error.tsx`) 및 Provider·HTTP·Auth·STOMP 통합 계측 연결

- **역할**: `frontend-dev`
- **병렬 가능 여부**: 불가 (Track 1·Track 2 완료 후 실행)
- **Allowed Paths**:
  - `src/app/error.tsx`, `src/app/global-error.tsx`, `src/app/providers.tsx`
  - `src/components/providers/MonitoringProvider.tsx`
  - `src/lib/fetch/request.ts`, `src/lib/api/ApiError.ts`, `src/lib/auth/refreshAccessToken.ts`, `src/lib/auth/refreshCoordinator.ts`
  - `src/features/chat/lib/stompClient.ts`, `src/features/chat/hooks/useSendChatMessage.ts`, `src/features/chat/lib/chatMessageEvents.ts`
- **구현 단계**:
  1. `src/components/providers/MonitoringProvider.tsx`(`"use client"`)를 생성한다:
     - 마운트 시 `monitoring.init()` 및 `startImageResourceObserver()`를 시작하고 언마운트 시 정리한다.
     - `usePathname()` 변경마다 `monitoring.setRoute(pathname)`을 호출하고, 직전 라우트의 이미지 집계 버퍼를 플러시한다.
     - `window`의 `error` 및 `unhandledrejection` 이벤트에서 비동기 청크 로드 실패(`isChunkLoadError`) 감지 시 `attemptChunkLoadRecovery("window_error")`를 실행한다.
  2. `src/app/providers.tsx`의 `QueryClientProvider` 내부 상단에 `<MonitoringProvider />`를 배치한다.
  3. `src/app/error.tsx`와 `src/app/global-error.tsx`(모두 `"use client"`)를 작성한다:
     - React 19 `react-hooks/set-state-in-effect` 린트 위반이 없도록 `useEffect` 내부 동기 `setState`를 쓰지 않고, 렌더 시점 `const chunkError = isChunkLoadError(error)`로 파생 상태를 계산한다.
     - `useEffect`에서 `chunkError`이면 `attemptChunkLoadRecovery(...)`를 호출하고, 일반 에러이면 `monitoring.captureError(error, { source, digest: error.digest ?? "none" }, isGlobal)` 및 `monitoring.trackEvent("ui_error_boundary", ...)`를 기록한다.
     - `src/app/global-error.tsx`는 `./globals.css`를 import하고 `<html lang="ko"><body className="antialiased"><ErrorFallbackView useHardNavigation ... /></body></html>`을 반환한다.
  4. `src/lib/fetch/request.ts`와 `src/lib/api/ApiError.ts`에 HTTP API 이상 계측을 연결한다:
     - `request.ts`의 실제 `fetch()` 호출부에만 경량 계측 래퍼를 두어(합성 `createRefreshUnavailableResponse()` 제외, 요청 헤더 변조 0건), `AbortError`(`init?.signal?.aborted`)를 제외한 네트워크 예외(`kind: "network_error"`)와 실제 HTTP `500..599` 응답(`kind: "http_5xx"`)을 `monitoring.recordHttpAnomaly`로 기록한다.
     - `request.ts`에서 토큰 재시도 후에도 `401`이 반환되거나 `recently-refreshed` 상태에서 `invalidateAccessTokenSession`이 호출될 때 `monitoring.recordAuthAnomaly({ kind: "session_invalidated_after_retry", ... })`를 기록한다.
     - `ApiError.ts`의 `createInvalidApiResponseError`에서 `kind: "invalid_response"`(`502`)를 기록하고, `throwApiPayloadError`에서 원본 HTTP 상태가 `< 500`이면서 페이로드 에러 코드가 `500..599`로 해석된 경우에만 `kind: "payload_5xx"`를 기록하여 `request.ts`와 중복 보고되지 않게 한다 (`400/401/403/404/409` 비즈니스 에러는 어디에서도 기록하지 않는다).
  5. `src/lib/auth/refreshAccessToken.ts`의 `transient-error` 반환값에 선택적 `reasonDetail`(`"timeout" | "network_error" | "http_error" | "invalid_payload"`)을 추가하고, `src/lib/auth/refreshCoordinator.ts`에서:
     - `result.type === "unauthorized"`일 때 기존 세션이 존재했던 경우(`snapshot.token !== null || snapshot.refreshEligibility === "available"`) 또는 `reason === "login"`인 경우에만 `session_expired_unexpectedly`를 기록한다(게스트 초기 `bootstrap` `401` 제외).
     - `result.type === "transient-error"`로 백오프(`failureCount`, `retryAfterMs`)에 진입할 때 `refresh_transient_backoff`를 기록한다.
  6. `src/features/chat/lib/stompClient.ts`에 STOMP 연결·끊김 계측을 연결한다:
     - `connectHeaders`에 추적 헤더를 절대 추가하지 않는다.
     - `beforeConnect` 시작 시각과 `onConnect` 완료 시각으로 `stomp_connect`(`connect_duration_ms`, `retry_count`, `connect_kind`)를 기록한다.
     - `deactivateStompClient()` 및 `restartStompClient()` 수행 중 발생하는 의도적 종료를 플래그로 구분하여 무시하고, 비의도적 `onWebSocketClose`만 `stomp_disconnected`로 기록하며 `onStompError`는 정제된 헤더 메시지와 함께 `stomp_error_frame`으로 기록한다.
  7. `src/features/chat/hooks/useSendChatMessage.ts` 및 `src/features/chat/lib/chatMessageEvents.ts`에 메시지 RTT·타임아웃 계측을 연결한다:
     - `useSendChatMessage.ts`의 `onSuccess`에서 `clientMessageId` 발송 시각을 등록하고, `onError`에서 `stomp_message_publish_failed`를 기록한다.
     - `chatMessageEvents.ts`의 `applyIncomingChatMessage`에서 수신된 `nextMessage.clientMessageId`가 대기 중이면 `stomp_message_rtt`(`rtt_ms`)를 기록한다.
     - `useSendChatMessage.ts`의 10초 `recoverUnconfirmedMessages`에서 HTTP 히스토리 재조회 후 확정 여부에 따라 `stomp_message_echo_timeout`(`outcome: "recovered_by_http"` vs `"marked_failed"`)을 기록한다. 채팅 본문(`text`)과 닉네임(`senderName`)은 어떤 모니터링 인자에도 전달하지 않는다.

---

## 인수 기준

- [ ] **의존성 및 백엔드 무간섭**: `package.json`에 `@grafana/faro-web-sdk`만 존재하고 `@grafana/faro-web-tracing`은 설치되어 있지 않으며, `/v1/*` HTTP 요청(`src/lib/fetch/request.ts`)과 STOMP 연결(`src/features/chat/lib/stompClient.ts`)에 `traceparent`, `X-Trace-Id`, `sentry-trace`, `baggage` 등 어떠한 추적 헤더도 주입되지 않는다.
- [ ] **프록시 라우트 및 미들웨어 분리**: `src/proxy.ts`의 `matcher`가 `/api/monitoring`을 제외하며, `src/app/api/monitoring/route.ts`가 ① 타 Origin 요청 `403`, ② 비 JSON `Content-Type` `415`, ③ 128KB 초과 페이로드 `413`, ④ 잘못된 JSON 스키마 `400`, ⑤ `FARO_COLLECTOR_URL` 미설정 시 에러 없는 `204`, ⑥ Upstream 포워딩 시 `Cookie`·`Authorization` 제거 및 3초 타임아웃을 모두 충족한다.
- [ ] **환경 분리**: `NODE_ENV !== "production"` 또는 `isMockMode()`(`pnpm dev`, `pnpm dev:mock`, `pnpm dev:local`)에서는 기본 모드가 `"console"`로 동작해 `/api/monitoring` 및 외부 Collector 네트워크 전송이 발생하지 않는다.
- [ ] **PII 및 시크릿 비노출**: 모니터링 페이로드에 Access Token, `refresh_token`, 이메일, 닉네임, 채팅 `text`, URL 쿼리스트링/해시, `/admin/<secret>` 실제 슬러그가 포함되지 않는다.
- [ ] **영역 ① 에러 경계 및 청크 충돌 복구**: `src/app/error.tsx`, `src/app/global-error.tsx`, `src/components/common/ErrorFallbackView.tsx`가 `docs/design-system.md`(Light-only, `MobileShell` `max-w-[430px]`, `ufo-*` 토큰, 인라인 hex 없음)를 준수하며, 청크 로드 에러 발생 시 `sessionStorage` 가드로 무한 리로드 없이 최대 1회 자동 리로드 및 모니터링 기록이 수행된다.
- [ ] **영역 ② Web Vitals & 컨텍스트**: Faro `WebVitalsInstrumentation`이 활성화되어 있고(`captureConsole: false`), 모든 시그널에 `in_app_browser`(`kakaotalk`, `instagram`, `naver`, `line` 등), `os_name`, `network_effective_type`, `viewport_bucket`, 정규화된 `route_pattern`이 태깅된다.
- [ ] **영역 ③ 이미지 리소스 계측**: `PerformanceObserver`(`resource`, `buffered: true`)가 `img`, `/_next/image`, `cdn.knit-ufo.co.kr` 리소스를 감시하며, `transferSize === 0`인 외부 CDN 리소스도 `duration >= 1000ms` 슬로우 판정이 동작하고 개별 상한(라우트당 5건·세션당 20건) 및 15초 주기/라우트 전환 요약 집계가 적용된다.
- [ ] **영역 ④ HTTP & 인증 이상 계측**: `400/401/403/404/409` 비즈니스 응답, `AbortError`, 비로그인 게스트 초기 `bootstrap` `401`은 제외되고, 실제 `5xx`, 네트워크 실패, `INVALID_RESPONSE`(`502`), 활성 세션 강제 만료 및 리프레시 일시 장애 백오프만 중복 없이 계측된다.
- [ ] **영역 ⑤ STOMP 소켓 계측**: 연결 소요 시간(`stomp_connect`), 의도적 종료를 제외한 비정상 끊김(`stomp_disconnected`)·`ERROR` 프레임(`stomp_error_frame`), `clientMessageId` 기준 에코 RTT(`stomp_message_rtt`) 및 10초 미확정 타임아웃(`stomp_message_echo_timeout`)이 채팅 본문 없이 계측된다.
- [ ] **정적 검증 통과**: `bash scripts/verify.sh all`(`pnpm lint` + `pnpm exec tsc --noEmit` + `pnpm build`)이 종료 코드 `0`으로 통과한다.

---

## 검증 명령

### Track 1 (`frontend-dev`)
```bash
pnpm install
bash scripts/verify.sh all
```

### Track 2 (`designer`)
```bash
bash scripts/verify.sh all
```

### Track 3 (`frontend-dev`) 및 최종 `verifier` 검증
```bash
bash scripts/verify.sh all
# 추적 헤더 및 금지 패키지 무주입 정적 확인
! grep -rn "faro-web-tracing\|traceparent\|sentry-trace\|X-Trace-Id" package.json src/
```
