export const isDevelopment = () => process.env.NODE_ENV === "development";
export const isProduction = () => process.env.NODE_ENV === "production";
export const getEnvName = () => (isDevelopment() ? "dev" : "prod");

/** Value of VERCEL_ENV on Vercel production deploys. */
export const PRODUCTION_DEPLOYMENT_ENV = "production";

/** Fallback when VERCEL_ENV is absent. Local runs never count as production. */
export const LOCAL_DEPLOYMENT_ENV = "local";

/**
 * Deploy environment for model performance records.
 * Uses VERCEL_ENV when set (production, preview, or development).
 * Uses "local" when VERCEL_ENV is missing so a local run is never production.
 */
export function getDeploymentEnv(): string {
  const raw = process.env.VERCEL_ENV?.trim();
  if (!raw) {
    return LOCAL_DEPLOYMENT_ENV;
  }
  return raw;
}
