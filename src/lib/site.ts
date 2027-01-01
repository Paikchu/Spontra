export const PUBLIC_SITE_ORIGIN = "https://businessview.info";

export const PROFILE_HOST = "account.businessview.info";

const PUBLIC_SITE_HOST = new URL(PUBLIC_SITE_ORIGIN).hostname;

export function isSiteHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  return normalized === PUBLIC_SITE_HOST || normalized.endsWith(`.${PUBLIC_SITE_HOST}`);
}
