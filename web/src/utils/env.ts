export const isDevelopment = () => process.env.NODE_ENV === 'development';
export const isProduction = () => process.env.NODE_ENV === 'production';
export const getEnvName = () => isDevelopment() ? 'dev' : 'prod';

export const PRODUCTION_DEPLOYMENT_ENV = 'production';
export const LOCAL_DEPLOYMENT_ENV = 'local';

/** VERCEL_ENV when set. "local" when VERCEL_ENV is absent. */
export function getDeploymentEnv(): string {
  const raw = process.env.VERCEL_ENV?.trim();
  if (!raw) {
    return LOCAL_DEPLOYMENT_ENV;
  }
  return raw;
}
