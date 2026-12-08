/**
 * Classify Luca technique-refusal answers so follow-up chips are not generated.
 *
 * The classifier uses ministry redirect URL paths. It does not match an English
 * prefix or a fixed English phrase. Those checks fail in other languages, after
 * a greeting, and when punctuation changes.
 *
 * A Kriya / Maha Mudra refusal includes the /kriyaban/ redirect.
 * An other-technique refusal includes both /contact-us/ and /ask/.
 * This helper does not read the prompt file at runtime.
 */

export type TechniqueRefusalSignal = {
  isTechniqueRefusal: boolean;
};

const KRIYA_REDIRECT_PATH = "/kriyaban/";
const CONTACT_REDIRECT_PATH = "/contact-us/";
const ASK_REDIRECT_PATH = "/ask/";

const HTTP_URL_PATTERN = /https?:\/\/[^\s<>)"'\]]+/gi;

function normalizePathname(pathname: string): string {
  const trimmed = pathname.trim().toLowerCase();
  if (trimmed.endsWith("/")) {
    return trimmed;
  }
  return `${trimmed}/`;
}

function extractUrlPathnames(text: string): string[] {
  const pathnames: string[] = [];
  for (const match of text.matchAll(HTTP_URL_PATTERN)) {
    try {
      const raw = match[0].replace(/[.,;:]+$/, "");
      const url = new URL(raw);
      pathnames.push(normalizePathname(url.pathname));
    } catch {
      // Ignore tokens that are not valid URLs.
    }
  }
  return pathnames;
}

function hasPath(pathnames: string[], expected: string): boolean {
  const expectedPath = normalizePathname(expected);
  return pathnames.some((pathname) => pathname === expectedPath || pathname.startsWith(expectedPath));
}

export function getTechniqueRefusalSignal(fullResponse: string): TechniqueRefusalSignal {
  if (typeof fullResponse !== "string" || fullResponse.length === 0) {
    return { isTechniqueRefusal: false };
  }

  const pathnames = extractUrlPathnames(fullResponse);
  const isKriyaRefusal = hasPath(pathnames, KRIYA_REDIRECT_PATH);
  const isOtherTechniqueRefusal =
    hasPath(pathnames, CONTACT_REDIRECT_PATH) && hasPath(pathnames, ASK_REDIRECT_PATH);

  return { isTechniqueRefusal: isKriyaRefusal || isOtherTechniqueRefusal };
}

export function isTechniqueRefusal(fullResponse: string): boolean {
  return getTechniqueRefusalSignal(fullResponse).isTechniqueRefusal;
}
