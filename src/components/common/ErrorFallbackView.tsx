"use client";

import Link from "next/link";
import MobileShell from "@/components/layout/MobileShell";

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

const DEFAULT_TITLE = "일시적인 오류가 발생했어요";
const DEFAULT_DESCRIPTION = "잠시 후 다시 시도하거나 홈 화면으로 이동해 주세요.";
const UPDATING_MESSAGE = "새 버전이 배포되어 화면을 업데이트하고 있어요.";
const DEFAULT_RETRY_LABEL = "다시 시도";
const DEFAULT_HOME_LABEL = "홈으로";

const PRIMARY_ACTION_CLASS =
  "inline-flex min-h-12 w-full cursor-pointer items-center justify-center rounded-xl bg-ufo-brand-soft px-4 py-3 text-center text-sm font-semibold leading-snug text-ufo-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ufo-text";

const SECONDARY_ACTION_CLASS =
  "inline-flex min-h-12 w-full cursor-pointer items-center justify-center rounded-xl border border-ufo-border bg-white px-4 py-3 text-center text-sm font-semibold leading-snug text-ufo-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ufo-text";

export default function ErrorFallbackView({
  title = DEFAULT_TITLE,
  description = DEFAULT_DESCRIPTION,
  isUpdatingVersion = false,
  onRetry,
  retryLabel = DEFAULT_RETRY_LABEL,
  homeLabel = DEFAULT_HOME_LABEL,
  useHardNavigation = false,
}: ErrorFallbackViewProps) {
  const handleHardHomeNavigation = () => {
    window.location.assign("/");
  };

  return (
    <MobileShell dynamicViewport surfaceClassName="flex px-5 py-8">
      <section
        aria-labelledby="error-fallback-title"
        className="flex flex-1 items-center justify-center"
      >
        <div
          role={isUpdatingVersion ? "status" : "alert"}
          aria-live={isUpdatingVersion ? "polite" : undefined}
          className="w-full rounded-[32px] border border-ufo-border bg-white px-6 py-10 text-center"
        >
          {isUpdatingVersion ? (
            <div className="flex flex-col items-center justify-center">
              <span
                className="h-8 w-8 animate-spin rounded-full border-4 border-ufo-border-light border-t-ufo-brand-pale"
                aria-hidden="true"
              />
              <h1
                id="error-fallback-title"
                className="mt-5 text-base font-semibold leading-6 tracking-[-0.02em] text-ufo-text break-keep"
              >
                {UPDATING_MESSAGE}
              </h1>
            </div>
          ) : (
            <>
              <span className="inline-flex rounded-full bg-ufo-brand-pale px-4 py-2 text-sm font-semibold text-ufo-text">
                오류 안내
              </span>

              <h1
                id="error-fallback-title"
                className="mt-6 text-xl font-bold tracking-tight text-ufo-text break-keep"
              >
                {title}
              </h1>

              <p className="mt-3 text-sm leading-6 text-ufo-text-secondary break-keep">
                {description}
              </p>

              <div
                className={
                  onRetry ? "mt-8 grid grid-cols-2 gap-3" : "mt-8 grid grid-cols-1"
                }
              >
                {onRetry ? (
                  <button
                    type="button"
                    onClick={onRetry}
                    className={PRIMARY_ACTION_CLASS}
                  >
                    {retryLabel}
                  </button>
                ) : null}

                {useHardNavigation ? (
                  <button
                    type="button"
                    onClick={handleHardHomeNavigation}
                    className={SECONDARY_ACTION_CLASS}
                  >
                    {homeLabel}
                  </button>
                ) : (
                  <Link href="/" className={SECONDARY_ACTION_CLASS}>
                    {homeLabel}
                  </Link>
                )}
              </div>
            </>
          )}
        </div>
      </section>
    </MobileShell>
  );
}
