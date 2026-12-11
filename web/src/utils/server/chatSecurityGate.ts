/**
 * Chat security order: JWT auth, then rate limit, then access.
 * No model call and no model output leave the server until all three pass.
 */

export const CHAT_SECURITY_STEPS = ["auth", "rateLimit", "access"] as const;

export type ChatSecurityStep = (typeof CHAT_SECURITY_STEPS)[number];

export function canEmitModelOutput(completed: readonly ChatSecurityStep[]): boolean {
  return CHAT_SECURITY_STEPS.every((step) => completed.includes(step));
}
