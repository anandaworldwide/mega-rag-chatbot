/**
 * Classify Luca technique-refusal answers so follow-up chips are not generated.
 *
 * No code path decides a technique refusal before or outside the model answer.
 * The Luca site prompt tells the model to end a refusal with a fixed marker.
 * This helper detects that marker. It does not match an English prefix, a
 * fixed English phrase, a host, or a URL path.
 *
 * The signal runs only for the Luca site id. Other sites do not use the marker
 * as a refusal signal, and this helper does not strip it on those sites.
 *
 * Stream chunks can split the marker. TechniqueRefusalStreamFilter holds back
 * only a short tail that can still be a marker prefix, then flushes that tail
 * when it is not the marker.
 */

export type TechniqueRefusalSignal = {
  isTechniqueRefusal: boolean;
};

export const TECHNIQUE_REFUSAL_SITE_ID = "ananda"; // pragma: allowlist secret
export const TECHNIQUE_REFUSAL_MARKER = "[[TECHNIQUE_REFUSAL]]";

const MARKER_WITH_LEADING_NEWLINE = `\n${TECHNIQUE_REFUSAL_MARKER}`;
const MAX_PREFIX_HOLD = MARKER_WITH_LEADING_NEWLINE.length;
const MARKER_PATTERN = /\s*\[\[TECHNIQUE_REFUSAL\]\]\s*/g;

function isTechniqueRefusalSite(siteId?: string | null): boolean {
  return siteId === TECHNIQUE_REFUSAL_SITE_ID;
}

function stripMarkerText(text: string): { visible: string; found: boolean } {
  if (typeof text !== "string" || !text.includes(TECHNIQUE_REFUSAL_MARKER)) {
    return { visible: text, found: false };
  }
  return { visible: text.replace(MARKER_PATTERN, ""), found: true };
}

function longestMarkerPrefixHold(buffer: string): { emit: string; hold: string } {
  const max = Math.min(buffer.length, MAX_PREFIX_HOLD);
  for (let length = max; length > 0; length -= 1) {
    const suffix = buffer.slice(-length);
    if (MARKER_WITH_LEADING_NEWLINE.startsWith(suffix) || TECHNIQUE_REFUSAL_MARKER.startsWith(suffix)) {
      return { emit: buffer.slice(0, -length), hold: suffix };
    }
  }
  return { emit: buffer, hold: "" };
}

export function stripTechniqueRefusalMarker(
  text: string,
  siteId?: string | null
): { visible: string; found: boolean } {
  if (!isTechniqueRefusalSite(siteId)) {
    return { visible: text, found: false };
  }
  return stripMarkerText(text);
}

export function getTechniqueRefusalSignal(
  fullResponse: string,
  siteId?: string | null
): TechniqueRefusalSignal {
  if (!isTechniqueRefusalSite(siteId)) {
    return { isTechniqueRefusal: false };
  }
  if (typeof fullResponse !== "string" || fullResponse.length === 0) {
    return { isTechniqueRefusal: false };
  }
  return { isTechniqueRefusal: fullResponse.includes(TECHNIQUE_REFUSAL_MARKER) };
}

export function isTechniqueRefusal(fullResponse: string, siteId?: string | null): boolean {
  return getTechniqueRefusalSignal(fullResponse, siteId).isTechniqueRefusal;
}

export class TechniqueRefusalStreamFilter {
  private held = "";
  private detected = false;
  private readonly enabled: boolean;

  constructor(siteId?: string | null) {
    this.enabled = isTechniqueRefusalSite(siteId);
  }

  reset(): void {
    this.held = "";
    this.detected = false;
  }

  isTechniqueRefusal(): boolean {
    return this.detected;
  }

  push(chunk: string): string {
    if (!this.enabled) {
      return chunk;
    }
    if (!chunk) {
      return "";
    }
    this.held += chunk;
    return this.flushReady();
  }

  finish(): string {
    if (!this.enabled) {
      const leftover = this.held;
      this.held = "";
      return leftover;
    }
    const leftover = this.held;
    this.held = "";
    return this.stripAndDetect(leftover);
  }

  consumeComplete(text: string): string {
    this.held = "";
    if (!this.enabled) {
      return text;
    }
    return this.stripAndDetect(text);
  }

  private flushReady(): string {
    if (this.held.includes(TECHNIQUE_REFUSAL_MARKER)) {
      this.held = this.stripAndDetect(this.held);
    }
    const { emit, hold } = longestMarkerPrefixHold(this.held);
    this.held = hold;
    return emit;
  }

  private stripAndDetect(text: string): string {
    const { visible, found } = stripMarkerText(text);
    if (found) {
      this.detected = true;
    }
    return visible;
  }
}
