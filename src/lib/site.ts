export const PUBLIC_SITE_ORIGIN = "https://businessview.info";

export const PROFILE_HOST = "account.businessview.info";

export function isSiteHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  const siteHost = new URL(PUBLIC_SITE_ORIGIN).hostname;
  return normalized === siteHost || normalized.endsWith(`.${siteHost}`);
}
