// vendored from obsidian-kit@0.178.0, src/apps/calendar-notes/core/dav/types.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { redactUrlCredentials } from "../../../../code-kit/redact";
import type { CoreErrorArg, CoreErrorCode } from "../errors";
export interface DavRequest { method: string; url: string; headers?: Record<string, string>; body?: string }
export interface DavResponse { status: number; headers: Record<string, string>; text: string }
export type Transport = (req: DavRequest) => Promise<DavResponse>;

export interface DavCollection {
  href: string;               // absolut
  kind: "calendar" | "addressbook";
  displayName: string;
  ctag?: string;
  syncToken?: string;
  components?: string[];      // Kalender: VEVENT/VTODO/…
  readOnly: boolean;
  color?: string;
}
export interface DavObjectRef { href: string; etag: string }
export interface DavObject extends DavObjectRef { data: string }

export class DavError extends Error {
  /** `code`/`args`: derselbe Vertrag wie `CoreError` (`../errors`), nur fuer die Faelle, die ein Nutzer liest. */
  constructor(public readonly status: number, message: string, public readonly url: string, public readonly code?: CoreErrorCode, args?: readonly CoreErrorArg[]) {
    // Die Adresse kann Benutzer und Passwort tragen; Meldung und Textwerte landen in Hinweisen und Protokollen.
    super(redactUrlCredentials(message, { mode: "strip" }));
    this.name = "DavError";
    if (args) this.args = args.map((arg) => (typeof arg === "string" ? redactUrlCredentials(arg, { mode: "strip" }) : arg));
  }
  readonly args?: readonly CoreErrorArg[];
}
