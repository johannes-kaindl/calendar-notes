// vendored from obsidian-kit@0.145.0, src/apps/calendar-notes/core/dav/transport.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { utf8ToBase64 } from "../../../../code-kit/data-url";
import type { Transport } from "./types";

export function withBasicAuth(t: Transport, user: string, pass: string): Transport {
  const auth = `Basic ${utf8ToBase64(`${user}:${pass}`)}`;
  return (req) => t({ ...req, headers: { ...(req.headers ?? {}), Authorization: auth } });
}

export function headerValue(headers: Record<string, string>, name: string): string | undefined {
  const want = name.toLowerCase();
  for (const k of Object.keys(headers)) if (k.toLowerCase() === want) return headers[k];
  return undefined;
}
