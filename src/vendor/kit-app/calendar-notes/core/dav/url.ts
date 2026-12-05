// vendored from obsidian-kit@0.127.1, src/apps/calendar-notes/core/dav/url.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
export function resolveHref(base: string, href: string): string {
  return new URL(href, base).toString();
}
export function ensureTrailingSlash(u: string): string {
  return u.endsWith("/") ? u : `${u}/`;
}
export function hrefPath(absUrl: string): string {
  return new URL(absUrl).pathname;
}
