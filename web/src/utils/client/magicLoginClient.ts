import validator from "validator";
import { logEvent } from "@/utils/client/analytics";
import { classifyUserAgent, type UserAgentClass } from "@/utils/client/userAgentClass";

export type MagicLoginResultStatus = "success" | "expired" | "used" | "missing_params";

export const MAGIC_LOGIN_MESSAGES: Record<MagicLoginResultStatus, string> = {
  success: "You're signed in. Redirecting…",
  expired: "This login link has expired.",
  used: "This login link was already used.",
  missing_params: "This login link is missing required information.",
};

export function firstQueryValue(value: string | string[] | undefined): string | undefined {
  if (typeof value === "string") {
    return value;
  }
  if (Array.isArray(value) && typeof value[0] === "string") {
    return value[0];
  }
  return undefined;
}

export function safePrefillEmail(raw: string | undefined): string | undefined {
  if (!raw) {
    return undefined;
  }
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    decoded = raw;
  }
  const email = decoded.trim();
  if (email.length > 254 || !validator.isEmail(email)) {
    return undefined;
  }
  return email;
}

export function loginRecoveryHref(rawEmail: string | undefined): string {
  const email = safePrefillEmail(rawEmail);
  if (!email) {
    return "/login";
  }
  return `/login?email=${encodeURIComponent(email)}`;
}

export function classifyMagicLoginFailure(errorCode?: string, errorMessage?: string): MagicLoginResultStatus {
  if (errorCode === "MISSING_PARAMS") {
    return "missing_params";
  }
  if (errorCode === "EXPIRED") {
    return "expired";
  }
  if (errorCode === "USED") {
    return "used";
  }
  const message = (errorMessage || "").toLowerCase();
  if (message.includes("missing")) {
    return "missing_params";
  }
  if (message.includes("expired")) {
    return "expired";
  }
  return "used";
}

export function logMagicLoginResult(status: MagicLoginResultStatus, userAgent?: string): UserAgentClass {
  const uaClass = classifyUserAgent(userAgent ?? (typeof navigator !== "undefined" ? navigator.userAgent : ""));
  logEvent("magic_login_result", "Auth", status, undefined, {
    status,
    ua_class: uaClass,
  });
  return uaClass;
}
