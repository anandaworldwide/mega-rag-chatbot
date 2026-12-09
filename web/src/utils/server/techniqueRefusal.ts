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

export const TECHNIQUE_REFUSAL_SITE_ID = "ananda"; // pragma: allowlist secret
export const TECHNIQUE_REFUSAL_MARKER = "[[TECHNIQUE_REFUSAL]]";

const MARKER_BODY = "TECHNIQUE_REFUSAL";
const BARE_MARKER = `[[${MARKER_BODY}]]`;
const BOLD_MARKER = `**${BARE_MARKER}**`;
const TICK_MARKER = `\`${BARE_MARKER}\``;
const MARKER_FORMS = [BARE_MARKER, BOLD_MARKER, TICK_MARKER];
const PREFIX_CANDIDATES = MARKER_FORMS.flatMap((form) => [form, `\n${form}`]);
const MAX_PREFIX_HOLD = Math.max(...PREFIX_CANDIDATES.map((form) => form.length));

const MARKER_TOKEN_PATTERN = /(?:\*\*)?`?\[\[TECHNIQUE_REFUSAL\]\]`?(?:\*\*)?/gi;

function isTechniqueRefusalSite(siteId?: string | null): boolean {
  return siteId === TECHNIQUE_REFUSAL_SITE_ID;
}

function containsMarker(text: string): boolean {
  MARKER_TOKEN_PATTERN.lastIndex = 0;
  return MARKER_TOKEN_PATTERN.test(text);
}

function markerParts(text: string): string[] {
  MARKER_TOKEN_PATTERN.lastIndex = 0;
  const parts: string[] = [];
  let lastIndex = 0;
  for (const match of text.matchAll(MARKER_TOKEN_PATTERN)) {
    const index = match.index ?? 0;
    parts.push(text.slice(lastIndex, index));
    lastIndex = index + match[0].length;
  }
  parts.push(text.slice(lastIndex));
  return parts;
}

function isMarkerPrefix(suffix: string): boolean {
  if (!suffix) {
    return false;
  }
  const lower = suffix.toLowerCase();
  return PREFIX_CANDIDATES.some((form) => form.toLowerCase().startsWith(lower) && suffix.length <= form.length);
}

function longestMarkerPrefixHold(buffer: string): { emit: string; hold: string } {
  const max = Math.min(buffer.length, MAX_PREFIX_HOLD);
  for (let length = max; length > 0; length -= 1) {
    const suffix = buffer.slice(-length);
    if (isMarkerPrefix(suffix)) {
      return { emit: buffer.slice(0, -length), hold: suffix };
    }
  }
  return { emit: buffer, hold: "" };
}

function stripMarkerText(text: string): { visible: string; found: boolean } {
  if (typeof text !== "string" || text.length === 0 || !containsMarker(text)) {
    return { visible: text, found: false };
  }

  const parts = markerParts(text);
  const trailing = parts[parts.length - 1] ?? "";
  const endedWithMarker = trailing.trim() === "";

  let visible = parts[0] ?? "";
  for (let index = 1; index < parts.length; index += 1) {
    const right = parts[index] ?? "";
    const rightCore = right.replace(/^\s+/u, "");
    if (!rightCore) {
      visible = visible.replace(/\s+$/u, "");
      continue;
    }
    const leftWs = visible.match(/\s+$/u)?.[0] ?? "";
    const rightWs = right.match(/^\s+/u)?.[0] ?? "";
    const leftCore = visible.slice(0, visible.length - leftWs.length);
    const separator = leftWs.includes("\n") || rightWs.includes("\n") ? "\n" : " ";
    visible = `${leftCore}${separator}${rightCore}`;
  }

  if (endedWithMarker) {
    visible = visible.replace(/\s+$/u, "");
  }
  return { visible, found: true };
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
    if (containsMarker(this.held)) {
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
