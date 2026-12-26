/**
 * Pure model-id checks.
 * Keep this file free of LangChain and other Node-only imports.
 */

export function isAnthropicModel(model: string): boolean {
  return model.toLowerCase().startsWith("claude");
}

export function isGrokModel(model: string): boolean {
  return model.toLowerCase().startsWith("grok");
}
