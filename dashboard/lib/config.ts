// Dashboard configuration from the environment. Read on the server only; nothing here reaches browsers.
export interface DashboardConfig {
  /** Base URL of the OfflineSync server, e.g. http://offlinesync:8000 (the admin API is at /admin/v1). */
  serverUrl: string;
  adminToken: string;
  sessionSecret: string;
  password?: string;
  passwordSha256?: string;
  secureCookies: boolean;
}

export class ConfigError extends Error {}

export function loadConfig(env: Record<string, string | undefined> = process.env): DashboardConfig {
  const serverUrl = (env['OFFLINESYNC_SERVER_URL'] ?? '').replace(/\/+$/, '').replace(/\/sync$/, '');
  const adminToken = env['OFFLINESYNC_ADMIN_TOKEN'] ?? '';
  const sessionSecret = env['DASHBOARD_SESSION_SECRET'] ?? '';
  const password = env['DASHBOARD_PASSWORD'];
  const passwordSha256 = env['DASHBOARD_PASSWORD_SHA256'];
  const problems: string[] = [];
  if (!/^https?:\/\//.test(serverUrl))
    problems.push('OFFLINESYNC_SERVER_URL must be the server’s http(s) URL');
  if (!adminToken) problems.push('OFFLINESYNC_ADMIN_TOKEN is not set');
  if (sessionSecret.length < 32) problems.push('DASHBOARD_SESSION_SECRET must be at least 32 characters');
  if (!password && !passwordSha256) problems.push('set DASHBOARD_PASSWORD_SHA256 (or DASHBOARD_PASSWORD)');
  if (password !== undefined && password.length < 12)
    problems.push('DASHBOARD_PASSWORD must be at least 12 characters');
  if (passwordSha256 !== undefined && !/^[0-9a-fA-F]{64}$/.test(passwordSha256))
    problems.push('DASHBOARD_PASSWORD_SHA256 must be 64 hex characters');
  if (problems.length) throw new ConfigError(`Dashboard is not configured: ${problems.join('; ')}`);
  return {
    serverUrl,
    adminToken,
    sessionSecret,
    ...(password !== undefined ? { password } : {}),
    ...(passwordSha256 !== undefined ? { passwordSha256 } : {}),
    secureCookies: env['NODE_ENV'] === 'production' && env['DASHBOARD_INSECURE_COOKIES'] !== '1',
  };
}
