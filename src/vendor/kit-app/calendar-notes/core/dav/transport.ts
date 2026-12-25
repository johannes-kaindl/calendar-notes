// vendored from obsidian-kit@0.169.0, src/apps/calendar-notes/core/dav/transport.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
export function headerValue(headers: Record<string, string>, name: string): string | undefined {
  const want = name.toLowerCase();
  for (const k of Object.keys(headers)) if (k.toLowerCase() === want) return headers[k];
  return undefined;
}
