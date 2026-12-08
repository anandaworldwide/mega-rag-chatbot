/**
 * Classify Luca technique-refusal answers so follow-up chips are not generated.
 *
 * No code path decides a technique refusal before or outside the model answer.
 * This classifier runs after the streamed answer. It does not match an English
 * prefix or a fixed English phrase.
 *
 * The signal runs only for the Luca site id. It matches the www host and the
 * exact paths from the live refusal templates.
 *
 * A Kriya / Maha Mudra refusal includes the exact /kriyaban/ redirect on that host.
 * An other-technique refusal includes both exact /contact-us/ and /ask/ redirects
 * on that host. An /ask/<article>/ path does not count.
 * This helper does not read the prompt file at runtime.
 */

export type TechniqueRefusalSignal = {
  isTechniqueRefusal: boolean;
};

export const TECHNIQUE_REFUSAL_SITE_ID = "ananda"; // pragma: allowlist secret

const TECHNIQUE_REFUSAL_HOSTS = new Set([`www.${TECHNIQUE_REFUSAL_SITE_ID}.org`]);
const KRIYA_REDIRECT_PATH = "/kriyaban/";
const CONTACT_REDIRECT_PATH = "/contact-us/";
const ASK_REDIRECT_PATH = "/ask/";

const HTTP_URL_PATTERN = /https?:\/\/[^\s<>)"'\]]+/gi;

function normalizeHostname(hostname: string): string {
  return hostname.trim().toLowerCase().replace(/\.$/, "");
}

function normalizePathname(pathname: string): string {
  const trimmed = pathname.trim().toLowerCase();
  if (!trimmed) {
    return "/";
  }
  const withSlash = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return withSlash.endsWith("/") ? withSlash : `${withSlash}/`;
}

function extractRedirects(text: string): Array<{ hostname: string; pathname: string }> {
  const redirects: Array<{ hostname: string; pathname: string }> = [];
  for (const match of text.matchAll(HTTP_URL_PATTERN)) {
    try {
      const raw = match[0].replace(/[.,;:]+$/, "");
      const url = new URL(raw);
      redirects.push({
        hostname: normalizeHostname(url.hostname),
        pathname: normalizePathname(url.pathname),
      });
    } catch {
      // Ignore tokens that are not valid URLs.
    }
  }
  return redirects;
}

function hasExactRedirect(
  redirects: Array<{ hostname: string; pathname: string }>,
  pathname: string
): boolean {
  const expectedPath = normalizePathname(pathname);
  return redirects.some(
    (redirect) => TECHNIQUE_REFUSAL_HOSTS.has(redirect.hostname) && redirect.pathname === expectedPath
  );
}

export function getTechniqueRefusalSignal(
  fullResponse: string,
  siteId?: string | null
): TechniqueRefusalSignal {
  if (siteId !== TECHNIQUE_REFUSAL_SITE_ID) {
    return { isTechniqueRefusal: false };
  }
  if (typeof fullResponse !== "string" || fullResponse.length === 0) {
    return { isTechniqueRefusal: false };
  }

  const redirects = extractRedirects(fullResponse);
  const isKriyaRefusal = hasExactRedirect(redirects, KRIYA_REDIRECT_PATH);
  const isOtherTechniqueRefusal =
    hasExactRedirect(redirects, CONTACT_REDIRECT_PATH) && hasExactRedirect(redirects, ASK_REDIRECT_PATH);

  return { isTechniqueRefusal: isKriyaRefusal || isOtherTechniqueRefusal };
}

export function isTechniqueRefusal(fullResponse: string, siteId?: string | null): boolean {
  return getTechniqueRefusalSignal(fullResponse, siteId).isTechniqueRefusal;
}
