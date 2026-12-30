// vendored from obsidian-kit@0.173.0, src/apps/calendar-notes/core/sync/missing.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Was ein Server in seiner Liste nicht nennt, ist nicht deshalb gelöscht: eine leere oder abgeschnittene Antwort (507) und ein Eintrag mit 403 oder 503 sehen genauso aus. Bis Kit 0.168 kamen die Notizen
// dazu in den Papierkorb. Weg ist nur, was der Server auf Nachfrage für genau diesen Eintrag mit 404 oder 410 beantwortet.
import { bytesDamaged, restoreBytes } from "../../../../kit/vcard-raw-shape";
import { getObject } from "../dav/client";
import { addressbookMultigetBody, calendarMultigetBody } from "../dav/requests";
import { fetchWanted, GIVE_UP_AFTER, multiget, type ServerDelta, type SyncDelta, type SyncSnapshot } from "../dav/sync";
import { DavError, type DavCollection, type Transport } from "../dav/types";
import { hrefPath, resolveHref } from "../dav/url";
import { decodePercent } from "../../../../kit/link-target";
import { isUnansweredStatus } from "../../../../kit/unanswered-status";
import { parseMultistatus, textOf } from "../dav/xml";
import type { CollectionState } from "../state/collection-state";

const isGone = (status: number | undefined): boolean => status === 404 || status === 410;

/** Der etag eines Eintrags, den es gibt, oder „weg“. Kein Wert: ungeklärt. */
type Answer = { etag: string } | "gone";

/** Fragt ein Paket nach den etags, ohne die Daten zu holen. Wer keine klare Antwort bekommt, fehlt in der Karte; `undefined`: keine Verbindung. */
async function askBatch(t: Transport, col: DavCollection, hrefs: readonly string[]): Promise<Map<string, Answer> | undefined> {
  const paths = hrefs.map((h) => hrefPath(h));
  const body = col.kind === "calendar" ? calendarMultigetBody(paths, true) : addressbookMultigetBody(paths, true);
  const res = await t({ method: "REPORT", url: col.href, headers: { Depth: "0", "Content-Type": "application/xml; charset=utf-8" }, body }).catch(() => undefined);
  if (res === undefined || isUnansweredStatus(res.status)) return undefined;
  const out = new Map<string, Answer>();
  if (res.status !== 207) return out;
  try {
    for (const r of parseMultistatus(res.text, `REPORT multiget ${col.href}`).responses) {
      const etag = textOf(r.props["getetag"]);
      const key = decodePercent(hrefPath(resolveHref(col.href, r.href)));
      if (isGone(r.status)) out.set(key, "gone");
      else if (etag) out.set(key, { etag });
    }
  } catch { /* keine lesbare Antwort: niemand hat eine klare */ }
  return out;
}

/** Fragt den Server nach Einträgen, gebündelt in Paketen. Manche Server lassen im Paket weg, was es nicht gibt; danach wird einzeln gefragt, höchstens so oft, wie ein Paket groß ist. */
async function ask(t: Transport, col: DavCollection, hrefs: readonly string[], size: number): Promise<Map<string, Answer>> {
  const out = new Map<string, Answer>();
  let singles = size;
  for (let i = 0; i < hrefs.length; i += size) {
    const batch = hrefs.slice(i, i + size);
    const said = await askBatch(t, col, batch);
    if (said === undefined) return out;
    for (const href of batch) {
      const answer = said.get(decodePercent(hrefPath(href)));
      if (answer !== undefined) out.set(href, answer);
      else if (singles-- > 0) {
        try {
          out.set(href, { etag: (await getObject(t, href)).etag });
        } catch (e) {
          if (!(e instanceof DavError) || isUnansweredStatus(e.status)) return out;
          if (isGone(e.status)) out.set(href, "gone");
        }
      }
    }
  }
  return out;
}

export interface Settled {
  delta: SyncDelta;
  /** Vom Server mit 404 oder 410 beantwortet. */
  gone: string[];
  /** Die Pfade der Einträge, die bleiben, wie sie sind. */
  stay: string[];
  /** So viele Einträge sind ungeklärt: jede andere Antwort, keine Antwort, keine Verbindung. */
  open: number;
  /** Die Liste war nicht vollständig: der Stand der Sammlung (ctag) darf nicht vorrücken, sonst hieße es beim nächsten Lauf „unverändert“ und niemand fragte je wieder. */
  hold: boolean;
}

/** Klärt, was die Liste eines Laufs nicht nennt (`missing`), bevor daraus Löschungen werden. `belongs`: ob der Eintrag in der Liste stehen müsste, nach dem gespeicherten Stand oder nach neuen Daten.
 *  Ein solcher Eintrag, der noch da oder ungeklärt ist, zählt nicht als gelöscht und behält im Schnappschuss seinen alten etag, damit der nächste Lauf wieder nach ihm fragt; hat er sich geändert, kommt er wie jede
 *  Änderung herein. Gehören die neuen Daten nicht mehr in die Liste (Termin aus dem Zeitraum hinaus verlegt), war sie vollständig; ohne etag im Schnappschuss wird er wieder geholt, sobald sie ihn nennt.
 *  Was die Liste nur in anderer Schreibweise nennt, bleibt im Delta, wie es dort steht. Blieb ein neuer Eintrag ohne Daten, oder ist die Liste nachweislich unvollständig (abgeschnitten, oder ein ungenannter Eintrag
 *  lebt), kann das Gelöschte umgezogen sein: dann wartet die Löschung, bei einer unvollständigen Liste höchstens `GIVE_UP_AFTER` Läufe. */
export async function settleMissing(t: Transport, col: DavCollection, delta: ServerDelta, before: SyncSnapshot, missing: readonly string[], belongs: (hp: string, data?: string) => boolean, batchSize = 50): Promise<Settled> {
  const prev = before.etags;
  const listed = new Set(Object.keys(delta.snapshot.etags).map(decodePercent));
  const asked = missing.filter((h) => !listed.has(decodePercent(hrefPath(h))));
  const said = await ask(t, col, asked, batchSize);
  const partial = delta.cut || asked.some((h) => typeof said.get(h) === "object" && belongs(hrefPath(h))) ? (before.partial ?? 0) + 1 : 0;
  const waits = delta.undeliveredNew || (partial > 0 && partial < GIVE_UP_AFTER);
  const stay = asked.filter((h) => (said.get(h) !== "gone" || waits) && belongs(hrefPath(h)));
  const news = stay.filter((h) => {
    const a = said.get(h);
    return typeof a === "object" && a.etag !== prev[hrefPath(h)];
  });
  // Scheitert das Holen, bleibt es beim alten Stand, und der nächste Lauf fragt wieder.
  const { changed } = await fetchWanted(t, col, new Map(news.map((h) => { const a = said.get(h); return [hrefPath(h), { path: hrefPath(h), etag: typeof a === "object" ? a.etag : "*" }]; })), batchSize).catch(() => ({ changed: [] }));
  const etags = { ...delta.snapshot.etags };
  for (const h of stay) etags[hrefPath(h)] = prev[hrefPath(h)] ?? "*";
  let hold = stay.length;
  for (const o of changed) {
    const hp = hrefPath(o.href);
    if (belongs(hp, o.data)) etags[hp] = o.etag;
    else {
      delete etags[hp];
      hold--;
    }
  }
  const kept = new Set(stay.map((h) => hrefPath(h)));
  const without = (hrefs: string[]): string[] => hrefs.filter((h) => !kept.has(hrefPath(h)));
  return {
    delta: { ...delta, changed: [...delta.changed, ...changed], deleted: without(delta.deleted), outOfWindow: without(delta.outOfWindow), snapshot: { ...delta.snapshot, etags, ...(partial > 0 ? { partial } : {}) } },
    stay: [...kept],
    gone: asked.filter((h) => said.get(h) === "gone" && !kept.has(hrefPath(h))),
    open: asked.filter((h) => !said.has(h)).length,
    hold: hold > 0,
  };
}

/** Bis Kit 0.169 galt ein Kontakt als gelesen, sobald der Server seinen etag nannte, auch wenn die Daten ausblieben: Er steht seither ohne Objekt im Schnappschuss, und kein Lauf fragte je wieder nach ihm.
 *  Hier wird er zu einem offenen Eintrag. Nur für Kontakte: ein Termin außerhalb des Zeitraums steht zu Recht ohne Objekt da. */
export function recallLost(snapshot: SyncSnapshot, objects: CollectionState["objects"]): SyncSnapshot {
  const lost = Object.keys(snapshot.etags).filter((hp) => objects[hp] === undefined);
  if (lost.length === 0) return snapshot;
  return {
    ...snapshot,
    etags: Object.fromEntries(Object.entries(snapshot.etags).filter(([hp]) => objects[hp] !== undefined)),
    open: { ...snapshot.open, ...Object.fromEntries(lost.map((hp) => [hp, { etag: "*", runs: GIVE_UP_AFTER }])) },
  };
}

/** Bis Kit 0.168 gingen auch die Bytes von Fotos und Anhängen durch die Erkennung. Wo im gespeicherten Rohtext ein Platzhalter darin steht, kennt nur der Server das Original: hier kommt es zurück, wenn er
 *  noch dieselbe Fassung hat (gleicher etag). Notiz und Vergleichsstand bleiben unberührt. Was offen bleibt, heilt der nächste Lauf; gesendet wird es bis dahin nicht. */
export async function healBytes(t: Transport, col: DavCollection, state: CollectionState, size: number): Promise<CollectionState> {
  const damaged = Object.entries(state.objects).filter(([, o]) => bytesDamaged(o.raw));
  if (damaged.length === 0) return state;
  const fresh = await multiget(t, col, damaged.map(([hp]) => resolveHref(col.href, hp)), size).catch(() => []);
  const byPath = new Map(fresh.map((f) => [decodePercent(hrefPath(f.href)), f]));
  const objects = { ...state.objects };
  for (const [hp, o] of damaged) {
    const f = byPath.get(decodePercent(hp));
    const raw = f !== undefined && f.etag === o.etag ? restoreBytes(o.raw, f.data) : undefined;
    if (raw !== undefined) objects[hp] = { ...o, raw };
  }
  return { ...state, objects };
}
