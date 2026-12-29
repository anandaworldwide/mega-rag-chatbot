export type UserAgentClass = "ios_inapp" | "ios_safari" | "android" | "desktop" | "other";

const IOS_DEVICE = /iPad|iPhone|iPod/;
const IOS_INAPP_MARKERS =
  /FBAN|FBAV|FBIOS|Instagram|Line\/|Twitter|LinkedInApp|MicroMessenger|Snapchat|GSA\/|DuckDuckGo|EdgiOS|CriOS|FxiOS|YaBrowser|OPT\/|OPiOS/;

/**
 * Coarse browser class for analytics. iOS Mail in-app WKWebView typically
 * omits Version/ and Safari/. SFSafariViewController matches Safari and
 * classifies as ios_safari.
 */
export function classifyUserAgent(userAgent: string | undefined | null): UserAgentClass {
  const ua = userAgent || "";
  const lower = ua.toLowerCase();
  const isIos = IOS_DEVICE.test(ua) || (lower.includes("macintosh") && lower.includes("mobile"));

  if (isIos) {
    const isSafari = /Version\/[\d.]+/.test(ua) && /Safari\//.test(ua) && !IOS_INAPP_MARKERS.test(ua);
    return isSafari ? "ios_safari" : "ios_inapp";
  }

  if (lower.includes("android")) {
    return "android";
  }

  if (/windows|macintosh|linux|x11|cros/.test(lower)) {
    return "desktop";
  }

  return "other";
}
