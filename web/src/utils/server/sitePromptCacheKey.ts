/**
 * Stable xAI prompt-cache key per site. Conversation id is not used:
 * a per-site key keeps the shared prefix cacheable across threads.
 */
export function resolveSitePromptCacheKey(siteId?: string | null): string {
  const trimmed = siteId?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : "unknown";
}
