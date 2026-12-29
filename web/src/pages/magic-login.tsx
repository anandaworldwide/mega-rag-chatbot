// Magic Login page: confirm button POSTs the token. GET / prefetch must not consume it.
import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/router";
import type { GetServerSideProps } from "next";
import AuthLayout from "@/components/AuthLayout";
import { SiteConfig } from "@/types/siteConfig";
import {
  classifyMagicLoginFailure,
  firstQueryValue,
  loginRecoveryHref,
  logMagicLoginResult,
  MAGIC_LOGIN_MESSAGES,
  safePrefillEmail,
  type MagicLoginResultStatus,
} from "@/utils/client/magicLoginClient";
import { loadSiteConfig } from "@/utils/server/loadSiteConfig";
import { safeInternalPath } from "@/utils/safeInternalPath";

interface MagicLoginPageProps {
  siteConfig: SiteConfig | null;
}

type PageStatus = "loading" | "confirm" | "working" | "success" | MagicLoginResultStatus;

export default function MagicLoginPage({ siteConfig }: MagicLoginPageProps) {
  const router = useRouter();
  const [status, setStatus] = useState<PageStatus>("loading");
  const [message, setMessage] = useState("");
  const loggedResult = useRef(false);

  const token = firstQueryValue(router.query.token);
  const emailParam = firstQueryValue(router.query.email);
  const redirect = firstQueryValue(router.query.redirect);
  const prefillEmail = safePrefillEmail(emailParam);
  const recoveryHref = loginRecoveryHref(emailParam);

  const reportResult = useCallback((result: MagicLoginResultStatus, nextMessage: string) => {
    if (!loggedResult.current) {
      loggedResult.current = true;
      logMagicLoginResult(result);
    }
    setStatus(result);
    setMessage(nextMessage);
  }, []);

  useEffect(() => {
    if (!router.isReady || status !== "loading") {
      return;
    }
    if (!token || !emailParam) {
      reportResult("missing_params", MAGIC_LOGIN_MESSAGES.missing_params);
      return;
    }
    setStatus("confirm");
  }, [router.isReady, token, emailParam, status, reportResult]);

  const handleConfirm = async () => {
    if (status !== "confirm" || !token || !emailParam) {
      return;
    }
    setStatus("working");
    try {
      const decodedEmail = safePrefillEmail(emailParam) ?? emailParam;
      const res = await fetch("/api/auth/magicLogin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ token, email: decodedEmail }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const result = classifyMagicLoginFailure(data?.errorCode, data?.error);
        reportResult(result, MAGIC_LOGIN_MESSAGES[result]);
        return;
      }

      reportResult("success", MAGIC_LOGIN_MESSAGES.success);

      const { initializeTokenManager } = await import("@/utils/client/tokenManager");
      await initializeTokenManager();

      let decoded = typeof redirect === "string" ? redirect : "";
      try {
        decoded = decodeURIComponent(decoded);
      } catch {
        // Keep the query value when it is not encoded.
      }
      try {
        decoded = decodeURIComponent(decoded);
      } catch {
        // A second decode is only for a double-encoded path.
      }
      const target = safeInternalPath(decoded) ?? "/";
      setTimeout(() => router.replace(target), 800);
    } catch {
      reportResult("used", MAGIC_LOGIN_MESSAGES.used);
    }
  };

  const isError = status === "expired" || status === "used" || status === "missing_params";

  return (
    <AuthLayout siteConfig={siteConfig} title="Sign in">
      <div className="p-8">
        <h1 className="mb-3 text-3xl font-bold text-gray-900 lg:text-left">Sign in</h1>

        {status === "loading" ? <p className="text-sm text-gray-700">Loading…</p> : null}

        {status === "confirm" ? (
          <>
            <p className="mb-6 text-gray-700 leading-relaxed lg:text-left">
              Confirm that you want to sign in
              {prefillEmail ? (
                <>
                  {" "}
                  as <strong className="text-gray-900">{prefillEmail}</strong>
                </>
              ) : null}
              . Mail apps can open this page before you do. The link stays valid until you tap the button.
            </p>
            <button
              type="button"
              onClick={handleConfirm}
              className="w-full px-6 py-3 bg-gradient-to-r from-blue-600 to-indigo-600 text-white font-semibold rounded-lg shadow-md hover:shadow-lg hover:from-blue-700 hover:to-indigo-700 transform hover:-translate-y-0.5 transition-all duration-200"
            >
              Sign in
            </button>
          </>
        ) : null}

        {status === "working" ? <p className="text-sm text-gray-700">Signing you in…</p> : null}

        {status === "success" ? (
          <>
            <div className="rounded border border-green-300 bg-green-50 p-3 text-sm mb-3">{message}</div>
            <Link href="/" className="text-blue-600 underline">
              Go to Home
            </Link>
          </>
        ) : null}

        {isError ? (
          <>
            <div className="mb-4 p-3 bg-red-50 border border-red-200 rounded-lg">
              <p className="text-red-600 text-sm">{message}</p>
            </div>
            <Link
              href={recoveryHref}
              className="block w-full px-6 py-3 bg-gradient-to-r from-blue-600 to-indigo-600 text-white font-semibold rounded-lg shadow-md hover:shadow-lg hover:from-blue-700 hover:to-indigo-700 transform hover:-translate-y-0.5 transition-all duration-200 text-center"
            >
              Request a new login link
            </Link>
          </>
        ) : null}
      </div>
    </AuthLayout>
  );
}

export const getServerSideProps: GetServerSideProps = async () => {
  try {
    const siteConfig = await loadSiteConfig();
    if (!siteConfig?.requireLogin) {
      return { notFound: true };
    }
    // Do not return siteConfig here. _app.getInitialProps supplies the
    // wiki-filtered siteConfig. Page props would override that filter.
    return { props: {} };
  } catch (error) {
    console.error("Failed to load site config for magic-login page:", error);
    return { notFound: true };
  }
};
