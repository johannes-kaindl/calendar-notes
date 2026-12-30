// vendored from obsidian-kit@0.173.0, src/apps/calendar-notes/core/mirror/body.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import type { ContactData } from "../ical";
import type { EventData, Attendee } from "../ical";
import { formatAddress } from "../ical";
import { serverZoneBlock } from "../../../../kit/server-zone";
import { splitZone, upsertZone, type ZoneMarkers, type ZoneSplit, type ZoneUpsert } from "../../../../code-kit/marker-zone";

export const BLOCK_BEGIN = "%% dav:begin %%";
export const BLOCK_END = "%% dav:end %%";
export const MARKERS: ZoneMarkers = { begin: BLOCK_BEGIN, end: BLOCK_END };

/** Die Zone der Notiz ist beschaedigt (BEGIN ohne END, oder ein BEGIN vor der eigentlichen Zone): der Sync schreibt diese Notiz nicht,
 *  weil jede Reparatur raet und Nutzertext ueberschreiben koennte. `message` nennt, was zu tun ist. */
export class BrokenZoneError extends Error {
  constructor(readonly reason: Extract<ZoneUpsert, { ok: false }>["reason"]) {
    super(reason === "begin-without-end"
      ? `${BLOCK_BEGIN} ohne ${BLOCK_END} in der Notiz — nichts geschrieben; ${BLOCK_END} unter den Block setzen oder ${BLOCK_BEGIN} entfernen`
      : reason === "second-zone"
        ? `ein zweiter ${BLOCK_BEGIN}-Block hinter der Zone in der Notiz — nichts geschrieben; den zitierten Block entfernen`
        : `ein zweites ${BLOCK_BEGIN} vor der Zone in der Notiz — nichts geschrieben; das zitierte ${BLOCK_BEGIN} entfernen`);
    this.name = "BrokenZoneError";
  }
}

function zoneOf(body: string): Extract<ZoneSplit, { kind: "none" | "zone" }> {
  const z = splitZone(body, MARKERS);
  if (z.kind === "broken") throw new BrokenZoneError(z.reason);
  if (z.kind === "zone" && z.nestedBegins > 0) throw new BrokenZoneError("nested-begin");
  return z;
}

export function splitBody(body: string): { before: string; block: string | null; after: string } {
  const z = zoneOf(body);
  return z.kind === "none" ? { before: z.before, block: null, after: "" } : { before: z.before, block: z.block, after: z.after };
}

/** Der Text des Nutzers ausserhalb der Zone. Bei beschaedigter Zone der ganze Text: nichts davon gilt als „Zone“, und ein leerer
 *  Rueckgabewert wuerde `planRemoval` in den Papierkorb legen lassen. */
export function userContent(body: string): string {
  try {
    const { before, after } = splitBody(body);
    return `${before}${after}`.trim();
  } catch (e) {
    if (e instanceof BrokenZoneError) return body.trim();
    throw e;
  }
}

/** Setzt, ersetzt oder (mit leerem `block`) entfernt die Zone ueber den Kit-Weg `upsertZone`: ausserhalb bleibt der Text Byte fuer Byte.
 *  Was in der Zone steht, kommt vom Server: Es bleibt Text, und nichts darin laedt von selbst (`serverZoneBlock`). Beides steht nur hier: Felder, Pruefsumme und Rohtext tragen den
 *  Serverwert, und kein Rueckweg liest die Zone.
 *  Wirft `BrokenZoneError`, wenn die Zone der Notiz beschaedigt ist oder ein zweiter Block dahinter steht (nur im Modus `block`). */
export function mergeBody(existing: string, block: string, mode: "block" | "none"): string {
  if (mode === "none") return existing;
  const result = upsertZone(existing, MARKERS, block === "" ? null : serverZoneBlock(block, MARKERS));
  if (!result.ok) throw new BrokenZoneError(result.reason);
  return result.body;
}

function att(a: Attendee): string {
  const who = a.name ? `${a.name} <${a.email}>` : a.email;
  return a.partstat ? `${who} · ${a.partstat}` : who;
}

export function renderEventBlock(e: EventData): string {
  const lines: string[] = [];
  if (e.description) lines.push(e.description.trim());
  if (e.attendees.length) { lines.push("", "**Teilnehmer:innen:**", ...e.attendees.map((a) => `- ${att(a)}`)); }
  if (e.organizer) lines.push("", `**Organisator:in:** ${att({ ...e.organizer })}`);
  if (e.url) lines.push("", `**Link:** ${e.url}`);
  return lines.join("\n").replace(/^\n+/, "").trim();
}

export function renderContactBlock(c: ContactData): string {
  const lines: string[] = [];
  if (c.note) lines.push(`**Notiz:** ${c.note}`);
  const typed = (icon: string, xs: { value: string; types: string[]; pref: boolean }[]) =>
    xs.map((x) => `- ${icon} ${x.types.length ? x.types.join("/") : "—"}${x.pref ? " ★" : ""}: ${x.value}`);
  const channels = [...typed("📧", c.emails), ...typed("📞", c.tels), ...typed("🔗", c.urls)];
  if (channels.length) lines.push(...(lines.length ? [""] : []), ...channels);
  const adrs = c.adrs.map((a) => `- 📍 ${a.types.length ? a.types.join("/") : "—"}: ${formatAddress(a)}`);
  if (adrs.length) lines.push(...(lines.length ? [""] : []), ...adrs);
  if (c.photo && (c.photo.data || c.photo.uri)) lines.push(...(lines.length ? [""] : []), "📷 Foto vorhanden (auf dem Server)");
  return lines.join("\n").trim();
}
