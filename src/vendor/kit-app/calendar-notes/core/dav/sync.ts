// vendored from obsidian-kit@0.171.1, src/apps/calendar-notes/core/dav/sync.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { DavError, type DavCollection, type DavObject, type Transport } from "./types";
import { parseMultistatus, textOf, hasChild, type MsResponse } from "./xml";
import { syncCollectionBody, calendarMultigetBody, addressbookMultigetBody, propfindBody, calendarQueryBody } from "./requests";
import { getObject } from "./client";
import { resolveHref, hrefPath } from "./url";
import { decodePercent } from "../../../../kit/link-target";

/** Nach so vielen Läufen ohne Daten hält ein Eintrag die Sammlung nicht mehr auf. */
export const GIVE_UP_AFTER = 3;
/** Ein Eintrag, den der Server nennt und nicht liefert: der etag der Liste und die Läufe ohne Daten. `refused`: der Server verneint oder verweigert ihn, statt gestört zu sein. */
export interface OpenEntry { etag: string; runs: number; refused?: true }
export interface SyncSnapshot {
  syncToken?: string;
  ctag?: string;
  etags: Record<string, string>;
  /** Nach Pfad. Ab `GIVE_UP_AFTER` rücken ctag und syncToken trotzdem vor; danach fragt jeder Lauf eigens nach dem Eintrag, denn die Liste nennt ihn vielleicht nie wieder. */
  open?: Record<string, OpenEntry>;
  /** So viele Läufe in Folge war die Liste nachweislich unvollständig (`settleMissing`). */
  partial?: number;
}
export interface SyncDelta { changed: DavObject[]; deleted: string[]; outOfWindow: string[]; snapshot: SyncSnapshot; strategy: "sync-collection" | "etag-diff"; unchanged: boolean }
/** Was ein Lauf vom Server weiß, ehe jemand nachfragt. */
export interface ServerDelta extends SyncDelta {
  /** Steht in `deleted` oder `outOfWindow`, weil eine vollständige Liste es nicht nennt. Das belegt keine Löschung (`settleMissing`). */
  unlisted: string[];
  /** Die Pfade der genannten Einträge, die ohne Daten und ohne klare Antwort blieben. Sie behalten ihren alten etag, und ctag und syncToken rücken nicht vor: der nächste Lauf fragt wieder. */
  undelivered: string[];
  /** Dasselbe nach `GIVE_UP_AFTER` Läufen: der Eintrag hält nichts mehr auf, jeder Lauf fragt weiter nach ihm. Verweigerte stehen nicht darin. */
  givenUp: string[];
  /** Der Server hat die Liste abgeschnitten. */
  cut: boolean;
  /** Darunter ist einer, den der Stand nicht kennt: ein „gelöschtes“ Objekt kann dorthin umgezogen sein. */
  undeliveredNew: boolean;
}
/** `known`: die Pfade der gespeicherten Objekte, damit eine andere Schreibweise desselben Pfads kein neues Objekt ergibt. */
export interface SyncOptions { timeRange?: { start: string; end: string }; batchSize?: number; known?: readonly string[] }

const XML = { "Content-Type": "application/xml; charset=utf-8" };

function etagOf(r: MsResponse): string | undefined { return textOf(r.props["getetag"]); }
function isCollectionResponse(r: MsResponse): boolean { return hasChild(r.props["resourcetype"], "collection"); }
/** Ob ein Pfad die Sammlung selbst nennt, in welcher Schreibweise auch immer. */
function selfOf(col: DavCollection): (path: string) => boolean {
  const plain = (path: string): string => decodePercent(path).replace(/\/$/, "");
  const own = plain(hrefPath(col.href));
  return (path) => plain(path) === own;
}
/** Der Server nennt den Eintrag, kommt gerade aber nicht an ihn heran (503). Ohne etag und ohne einen solchen Status ist es kein Eintrag der Sammlung. */
function isFailing(r: MsResponse): boolean { return [r.status ?? 0, ...r.propstats.map((p) => p.status)].some((s) => s >= 500); }
/** Der etag, den kein Server vergibt: steht für „Daten holen“, bis der echte da ist. */
const UNKNOWN_ETAG = "*";

/** Holt die Daten in Paketen. `refused`: die Pfade (dekodiert), die der Server im Paket selbst mit 403 verweigert. */
async function multigetAnswers(t: Transport, col: DavCollection, hrefs: string[], batchSize = 50): Promise<{ objects: DavObject[]; refused: Set<string> }> {
  const objects: DavObject[] = [];
  const refused = new Set<string>();
  for (let i = 0; i < hrefs.length; i += batchSize) {
    const batch = hrefs.slice(i, i + batchSize).map((h) => hrefPath(h));
    const body = col.kind === "calendar" ? calendarMultigetBody(batch) : addressbookMultigetBody(batch);
    const res = await t({ method: "REPORT", url: col.href, headers: { Depth: "0", ...XML }, body });
    if (res.status !== 207) throw new DavError(res.status, `multiget ${col.href} → ${res.status}`, col.href);
    for (const r of parseMultistatus(res.text, `REPORT multiget ${col.href}`).responses) {
      const data = textOf(r.props["calendar-data"]) ?? textOf(r.props["address-data"]);
      const etag = etagOf(r);
      const href = resolveHref(col.href, r.href);
      if (data && etag) objects.push({ href, etag, data });
      else if (r.status === 403 || r.propstats.some((p) => p.status === 403 && ("calendar-data" in p.props || "address-data" in p.props))) refused.add(decodePercent(hrefPath(href)));
    }
  }
  return { objects, refused };
}

export async function multiget(t: Transport, col: DavCollection, hrefs: string[], batchSize = 50): Promise<DavObject[]> {
  return (await multigetAnswers(t, col, hrefs, batchSize)).objects;
}

/**
 * Die ETags einer Sammlung, verschluesselt auf **href-Pfade** (nicht volle URLs).
 *
 * Exportiert seit M6b: der Aufgaben-Abgleich braucht den Serverstand, ohne die Rohdaten zu
 * holen — ein Request je Sammlung statt einer je Notiz. Wer die Karte benutzt, muss seine
 * eigenen href-Werte durch dieselbe Normalisierung schicken (`hrefPath(resolveHref(...))`),
 * sonst trifft kein Schluessel und alles sieht nach Konflikt aus.
 */
export async function listEtags(t: Transport, col: DavCollection, opts: SyncOptions): Promise<Record<string, string>> {
  return Object.fromEntries(Object.entries((await listing(t, col, opts)).etags).filter(([, e]) => e !== UNKNOWN_ETAG));
}

/** Die Liste einer Sammlung. Ein Eintrag mit Serverfehler steht mit `UNKNOWN_ETAG` darin; `cut`: der Server hat die Liste abgeschnitten (507). */
async function listing(t: Transport, col: DavCollection, opts: SyncOptions): Promise<{ etags: Record<string, string>; cut: boolean }> {
  let res;
  if (col.kind === "calendar" && opts.timeRange) {
    res = await t({ method: "REPORT", url: col.href, headers: { Depth: "1", ...XML }, body: calendarQueryBody(opts.timeRange) });
  } else {
    res = await t({ method: "PROPFIND", url: col.href, headers: { Depth: "1", ...XML }, body: propfindBody(["d:getetag", "d:resourcetype"]) });
  }
  if (res.status !== 207) throw new DavError(res.status, `Listing ${col.href} → ${res.status}`, col.href);
  const etags: Record<string, string> = {};
  const isSelf = selfOf(col);
  let cut = false;
  for (const r of parseMultistatus(res.text, `PROPFIND Listing ${col.href}`).responses) {
    const path = hrefPath(resolveHref(col.href, r.href));
    if (isSelf(path) && isFailing(r)) cut = true;
    if (isCollectionResponse(r) || isSelf(path)) continue;
    const e = etagOf(r) ?? (isFailing(r) ? UNKNOWN_ETAG : undefined);
    if (e) etags[path] = e;
  }
  return { etags, cut };
}

/** Der Pfad in der Schreibweise, unter der das Objekt schon bekannt ist. Gespeicherte Objekte gehen vor, und unter ihnen die mit etag: ein etag allein kann aus einem Lauf stammen, der die Daten nie bekam.
 *  Nennt der Server beide Schreibweisen (`listed`), bleibt jede, wie sie ist. */
function knownSpelling(listed: readonly string[], objects: readonly string[], etags: Record<string, string>): (hp: string) => string {
  const own = new Set(objects);
  const here = new Set(listed);
  const first = new Map<string, string>();
  for (const hp of [...objects.filter((o) => o in etags), ...objects, ...Object.keys(etags)]) {
    const d = decodePercent(hp);
    if (!first.has(d)) first.set(d, hp);
  }
  return (hp) => {
    if (own.has(hp)) return hp;
    const known = first.get(decodePercent(hp));
    return known === undefined || here.has(known) ? hp : known;
  };
}

/** Der Server verneint oder verweigert den Eintrag: Wiederholen im selben Lauf hilft nicht. Anmeldung (401), Zeitüberschreitung, Sperre und zu viele Anfragen sind keine Aussage über ihn. */
const isRefusal = (status: number): boolean => status === 501 || (status >= 400 && status < 500 && ![401, 408, 423, 425, 429].includes(status));

/** Ein Eintrag, dessen Daten fehlen: sein Pfad, wie der Server ihn schreibt, und der etag der Liste. */
export interface Wanted { path: string; etag: string }

/** Holt die Daten zu genannten Einträgen (Schlüssel im Stand → Eintrag). Was das Paket weglässt, wird einzeln geholt; `singly` wählt aus dem Rest, wonach gefragt wird (sonst so viele, wie ein Paket groß ist).
 *  Einzeln Geholtes trägt den etag der Liste: der aus der Antwort kann fehlen oder schwach sein, und mit ihm scheiterte jedes Senden. `open`: ohne Daten und ohne klare Antwort; `refused`: verneint, verweigert oder
 *  eine Datei, die weder Termin noch Kontakt ist. */
export async function fetchWanted(t: Transport, col: DavCollection, wanted: ReadonlyMap<string, Wanted>, batchSize = 50, singly = (left: string[]): string[] => left.slice(0, batchSize)): Promise<{ changed: DavObject[]; open: string[]; refused: string[] }> {
  if (wanted.size === 0) return { changed: [], open: [], refused: [] };
  const keyOf = new Map([...wanted].map(([key, w]) => [decodePercent(w.path), key]));
  const left = new Map(wanted);
  const changed: DavObject[] = [];
  const refused: string[] = [];
  const said = await multigetAnswers(t, col, [...wanted.values()].map((w) => resolveHref(col.href, w.path)), batchSize);
  for (const o of said.objects) {
    const key = keyOf.get(decodePercent(hrefPath(o.href)));
    if (key !== undefined) left.delete(key);
    changed.push(key === undefined ? o : { ...o, href: resolveHref(col.href, key) });
  }
  const refuse = (key: string): void => { left.delete(key); refused.push(key); };
  for (const path of said.refused) {
    const key = keyOf.get(path);
    if (key !== undefined && left.has(key)) refuse(key);
  }
  for (const key of singly([...left.keys()])) {
    const w = left.get(key);
    if (w === undefined) continue;
    try {
      const o = await getObject(t, resolveHref(col.href, w.path));
      if (!/BEGIN:V(?:CALENDAR|CARD)/i.test(o.data)) { refuse(key); continue; }
      const etag = w.etag === UNKNOWN_ETAG ? o.etag.replace(/^W\//, "") : w.etag;
      if (etag === "") continue;
      changed.push({ href: resolveHref(col.href, key), etag, data: o.data });
      left.delete(key);
    } catch (e) {
      if (!(e instanceof DavError) || e.status === 429) break;
      if (isRefusal(e.status)) refuse(key);
    }
  }
  return { changed, open: [...left.keys()], refused };
}

/** Einträge, die schon aufgegeben sind, bekommen je Lauf höchstens so viele einzelne Anfragen, reihum. */
const LATE_SINGLES = 5;

/** Holt, was ein Lauf braucht (`wanted`), und fragt nach dem, was frühere Läufe nicht bekamen (`waiting`: solange nichts dagegen spricht, dass es den Eintrag noch gibt). Ergibt die etags und die offenen Einträge des
 *  neuen Schnappschusses. */
async function deliver(t: Transport, col: DavCollection, wanted: ReadonlyMap<string, Wanted>, etags: Record<string, string>, prev: SyncSnapshot | undefined, waiting: (key: string) => boolean, opts: SyncOptions): Promise<{
  changed: DavObject[]; etags: Record<string, string>; open: Record<string, OpenEntry>; undelivered: string[]; givenUp: string[]; undeliveredNew: boolean;
}> {
  const before = prev?.etags ?? {};
  const known = prev?.open ?? {};
  const same = (o: OpenEntry, etag: string): boolean => o.etag === etag || o.etag === UNKNOWN_ETAG || etag === UNKNOWN_ETAG;
  const fresh = new Map<string, Wanted>();
  const late = new Map<string, Wanted>();
  const isLate = (o: OpenEntry | undefined, etag: string): boolean => o !== undefined && o.runs >= GIVE_UP_AFTER && same(o, etag);
  for (const [key, w] of wanted) (isLate(known[key], w.etag) ? late : fresh).set(key, w);
  for (const [key, o] of Object.entries(known)) if (!wanted.has(key) && waiting(key)) (isLate(o, o.etag) ? late : fresh).set(key, { path: key, etag: o.etag });
  const got = await fetchWanted(t, col, fresh, opts.batchSize);
  // Eine eigene Anfrage: was aufgegeben ist, darf den Rest des Laufs nicht mitreißen.
  const again = await fetchWanted(t, col, late, opts.batchSize, (left) => {
    const disturbed = left.filter((key) => known[key]?.refused !== true);
    const from = disturbed.length === 0 ? 0 : (known[disturbed[0] ?? ""]?.runs ?? 0) % disturbed.length;
    return [...disturbed.slice(from), ...disturbed.slice(0, from)].slice(0, LATE_SINGLES);
  }).catch(() => ({ changed: [], open: [...late.keys()], refused: [] }));
  const open: Record<string, OpenEntry> = {};
  const next = { ...etags };
  const missed = (key: string, refused: boolean): void => {
    const o = known[key];
    const etag = (fresh.get(key) ?? late.get(key))?.etag ?? UNKNOWN_ETAG;
    const runs = (o !== undefined && same(o, etag) ? o.runs : 0) + 1;
    open[key] = refused ? { etag, runs: Math.max(runs, GIVE_UP_AFTER), refused: true } : { etag, runs };
    // Ein etag gilt erst, wenn die Daten dazu da sind: was ohne blieb, behält den alten Stand; war es nicht genannt, kommt sein etag mit den Daten.
    const old = before[key];
    if (old === undefined) delete next[key];
    else next[key] = old;
  };
  for (const key of got.open) missed(key, false);
  for (const key of again.open) missed(key, known[key]?.refused === true);
  for (const key of [...got.refused, ...again.refused]) missed(key, true);
  // Nannte die Liste den Eintrag nicht oder ohne etag (503) und ist er derselbe wie im Stand, hat sich nichts geändert; als Änderung geschrieben, überschriebe er einen Handwert.
  const changed = [...got.changed, ...again.changed].filter((o) => {
    const key = hrefPath(o.href);
    const listed = wanted.get(key)?.etag ?? UNKNOWN_ETAG;
    if (listed !== UNKNOWN_ETAG) return true;
    next[key] = o.etag;
    return before[key] !== o.etag;
  });
  const held = Object.keys(open).filter((key) => (open[key]?.runs ?? 0) < GIVE_UP_AFTER);
  return {
    changed, etags: next, open, undelivered: held,
    givenUp: Object.keys(open).filter((key) => !held.includes(key) && open[key]?.refused !== true),
    undeliveredNew: held.some((key) => !(opts.known ?? []).includes(key)),
  };
}

/** So viele Seiten liest ein Lauf höchstens, ehe er die ganze Sammlung auflistet. */
const MAX_PAGES = 500;

/** Liest sync-collection bis zum Ende: ein Server mit großer Sammlung antwortet in Seiten (507 für die Sammlung, RFC 6578 3.6) und nennt zu jeder das Token der nächsten. Eine Seite allein ist keine Liste; was auf ihr
 *  fehlt, ist nicht gelöscht. `undefined`: das Token gilt nicht mehr, oder der Server kommt nicht voran; dann hilft nur die ganze Liste. */
async function syncPages(t: Transport, col: DavCollection, token: string | undefined): Promise<{ named: { r: MsResponse; path: string }[]; syncToken?: string } | undefined> {
  const isSelf = selfOf(col);
  const named = new Map<string, { r: MsResponse; path: string }>();
  const asked = new Set<string | undefined>();
  let next = token;
  while (!asked.has(next) && asked.size < MAX_PAGES) {
    asked.add(next);
    const res = await t({ method: "REPORT", url: col.href, headers: { Depth: "0", ...XML }, body: syncCollectionBody(next, ["d:getetag", "d:resourcetype"]) });
    if (res.status === 403 || res.status === 507 || res.status === 400) return undefined;
    if (res.status !== 207) throw new DavError(res.status, `sync-collection ${col.href} → ${res.status}`, col.href);
    const ms = parseMultistatus(res.text, `REPORT sync-collection ${col.href}`);
    let more = false;
    for (const r of ms.responses) {
      const path = hrefPath(resolveHref(col.href, r.href));
      if (isSelf(path)) more ||= isFailing(r);
      else if (!isCollectionResponse(r)) named.set(path, { r, path });
    }
    if (!more) return { named: [...named.values()], ...(ms.syncToken !== undefined ? { syncToken: ms.syncToken } : {}) };
    if (ms.syncToken === undefined) return undefined;
    next = ms.syncToken;
  }
  return undefined;
}

async function viaSyncCollection(t: Transport, col: DavCollection, prev: SyncSnapshot | undefined, opts: SyncOptions): Promise<ServerDelta | undefined> {
  const ms = await syncPages(t, col, prev?.syncToken);
  if (ms === undefined) return undefined;
  const before = prev?.etags ?? {};
  const etags: Record<string, string> = { ...before };
  const isGone = (r: MsResponse): boolean => r.status === 404 || r.status === 410;
  const live = ms.named.filter(({ r }) => !isGone(r));
  const spell = knownSpelling(live.map(({ path }) => path), opts.known ?? [], before);
  const listed = new Set(live.map(({ path }) => spell(path)));
  const wanted = new Map<string, Wanted>();
  /** Genannt, aber ohne etag und ohne Störung: ob es ihn noch gibt, sagt erst die Nachfrage. */
  const unclear: string[] = [];
  for (const { r, path } of live) {
    const key = spell(path);
    const e = etagOf(r) ?? (isFailing(r) ? UNKNOWN_ETAG : undefined);
    if (e === undefined && key in before) unclear.push(key);
    if (!e || (e !== UNKNOWN_ETAG && etags[key] === e)) continue;
    etags[key] = e;
    wanted.set(key, { path, etag: e });
  }
  // Mit Token nennt der Server Gelöschtes selbst; ohne Token ist die Antwort eine Liste, und was darin fehlt, ist nur nicht genannt.
  const goneKeys = [...new Set(ms.named.filter(({ r }) => isGone(r)).map(({ path }) => spell(path)))].filter((k) => !listed.has(k));
  const unlisted = [...unclear, ...(prev?.syncToken === undefined ? Object.keys(before).filter((k) => !listed.has(k) && !goneKeys.includes(k)) : [])];
  const got = await deliver(t, col, wanted, etags, prev, (key) => !goneKeys.includes(key) && !unlisted.includes(key), opts);
  const known = goneKeys.filter((k) => k in before);
  const deleted = [...(got.undeliveredNew ? [] : known), ...unlisted];
  for (const k of deleted) delete got.etags[k];
  const held = got.undelivered.length > 0;
  const syncToken = held ? prev?.syncToken : ms.syncToken ?? prev?.syncToken;
  return {
    changed: got.changed, deleted: deleted.map((k) => resolveHref(col.href, k)), outOfWindow: [],
    snapshot: snapshotOf(got, { syncToken, ctag: held ? undefined : col.ctag }),
    strategy: "sync-collection", unchanged: got.changed.length === 0 && deleted.length === 0,
    unlisted: unlisted.map((k) => resolveHref(col.href, k)), undelivered: got.undelivered, undeliveredNew: got.undeliveredNew, givenUp: got.givenUp, cut: false,
  };
}

function snapshotOf(got: Pick<SyncSnapshot, "etags" | "open">, mark: { syncToken?: string | undefined; ctag?: string | undefined }): SyncSnapshot {
  return {
    etags: got.etags,
    ...(mark.syncToken !== undefined ? { syncToken: mark.syncToken } : {}), ...(mark.ctag ? { ctag: mark.ctag } : {}),
    ...(Object.keys(got.open ?? {}).length > 0 ? { open: got.open } : {}),
  };
}

async function viaEtagDiff(t: Transport, col: DavCollection, prev: SyncSnapshot | undefined, opts: SyncOptions): Promise<ServerDelta> {
  if (col.ctag && prev?.ctag === col.ctag) {
    const got = await deliver(t, col, new Map(), prev.etags, prev, () => true, opts);
    return {
      changed: got.changed, deleted: [], outOfWindow: [], snapshot: snapshotOf(got, prev), strategy: "etag-diff", unchanged: got.changed.length === 0,
      unlisted: [], undelivered: got.undelivered, undeliveredNew: got.undeliveredNew, givenUp: got.givenUp, cut: false,
    };
  }
  const { etags: current, cut } = await listing(t, col, opts);
  const prevEtags = prev?.etags ?? {};
  const spell = knownSpelling(Object.keys(current), opts.known ?? [], prevEtags);
  const etags: Record<string, string> = {};
  const wanted = new Map<string, Wanted>();
  for (const [path, e] of Object.entries(current)) {
    const key = spell(path);
    etags[key] = e;
    if (e === UNKNOWN_ETAG || prevEtags[key] !== e) wanted.set(key, { path, etag: e });
  }
  const got = await deliver(t, col, wanted, etags, prev, (key) => cut || key in etags, opts);
  // Ein offener Eintrag, den eine abgeschnittene Liste verschweigt und der jetzt doch kam, lebt. Blieb er wieder ohne Daten, sagt erst die Nachfrage, ob es ihn noch gibt; mit etag gälte er dort als gelistet.
  const absent = Object.keys(prevEtags).filter((p) => !(p in etags) && (!(p in got.etags) || p in got.open));
  for (const p of absent) delete got.etags[p];
  const missing = absent.map((p) => resolveHref(col.href, p));
  // Bei aktivem timeRange listet listEtags nur das Fenster: Objekte, die dadurch fehlen, sind nicht
  // zwangsläufig gelöscht — sie können außerhalb des Fensters liegen. Ohne timeRange ist die Listung
  // vollständig, "fehlt" bedeutet dort wirklich "gelöscht".
  const deleted = opts.timeRange ? [] : missing;
  const outOfWindow = opts.timeRange ? missing : [];
  return {
    changed: got.changed, deleted, outOfWindow,
    // Eine abgeschnittene Liste gilt nicht als gelesen: mit ihrem ctag hieße es beim nächsten Lauf „unverändert“, und der Rest käme nie.
    snapshot: snapshotOf(got, { ctag: got.undelivered.length === 0 && !cut ? col.ctag : undefined }),
    strategy: "etag-diff", unchanged: got.changed.length === 0 && deleted.length === 0,
    unlisted: missing, undelivered: got.undelivered, undeliveredNew: got.undeliveredNew, givenUp: got.givenUp, cut,
  };
}

/**
 * Synct eine Collection gegen den Server.
 *
 * (a) Die sync-collection-Strategie ignoriert `opts.timeRange` — sync-collection listet immer
 *     vollständig (RFC 6578 kennt kein Zeitfenster). Ein Fenster wendet der Aufrufer (M2s Mirror)
 *     selbst auf die geparsten Daten an; `outOfWindow` ist in diesem Zweig deshalb immer leer.
 * (b) PRECONDITION: `col.ctag`/`col.syncToken` müssen frisch gelesen sein (PROPFIND Depth 0),
 *     bevor diese Funktion aufgerufen wird — sonst meldet der ctag-Kurzschluss dauerhaft
 *     `unchanged`, weil der Vergleich gegen einen veralteten Stand läuft.
 * (c) `outOfWindow` (etag-diff mit `timeRange`) meldet JEDEN href, der aus der gefensterten
 *     Listing-Antwort fehlt — das deckt sowohl "aus dem Fenster gewandert" als auch "vom Server
 *     geloescht" ab; die Unterscheidung anhand des gespeicherten `raw`-Stands trifft erst
 *     `applyDelta` in `src/core/mirror/apply.ts`.
 */
export async function syncCollection(t: Transport, col: DavCollection, prev: SyncSnapshot | undefined, opts: SyncOptions = {}): Promise<ServerDelta> {
  if (col.syncToken) {
    const d = await viaSyncCollection(t, col, prev, opts);
    if (d) return d;
    const { syncToken: _t, ctag: _c, ...rest } = prev ?? { etags: {} };
    return viaEtagDiff(t, col, rest, opts);      // Token kaputt oder Seiten ohne Ende: Vollabgleich gegen den bekannten Stand, sonst fiele Gelöschtes nicht auf
  }
  return viaEtagDiff(t, col, prev, opts);
}
