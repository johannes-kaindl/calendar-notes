// vendored from obsidian-kit@0.178.0, src/apps/calendar-notes/core/dav/sync.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { DavError, type DavCollection, type DavObject, type Transport } from "./types";
import { parseMultistatus, textOf, hasChild, type MsResponse } from "./xml";
import { syncCollectionBody, calendarMultigetBody, addressbookMultigetBody, propfindBody, calendarQueryBody } from "./requests";
import { getObject } from "./client";
import { resolveHref, hrefPath } from "./url";
import { decodePercent } from "../../../../kit/link-target";
import { isUnansweredStatus } from "../../../../kit/unanswered-status";

/** Nach so vielen Läufen ohne Daten hält ein Eintrag die Sammlung nicht mehr auf. */
export const GIVE_UP_AFTER = 3;
/** Ein Eintrag, den der Server nennt und nicht liefert: der etag der Liste und die Läufe ohne Daten. `refused`: der Server verneint oder verweigert ihn, statt gestört zu sein. `breaks`: der Server scheitert an jedem
 *  Paket mit ihm; er wird nur noch einzeln geholt, sonst suchte jeder Lauf ihn von neuem. */
export interface OpenEntry { etag: string; runs: number; refused?: true; breaks?: true }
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

/** Der Server scheitert am Inhalt des Pakets, nicht an der Anfrage überhaupt: ein einziger Eintrag kann der Grund sein (500, zu groß, zu langsam). Anmeldung, Sperre, Wartung (503) und zu viele Anfragen gelten für alle;
 *  Teilen hilft dort nicht. */
const blamesContent = (status: number): boolean => [400, 413, 422].includes(status) || (status >= 500 && status !== 501 && status !== 503);
/** So viel zählt eine Anfrage, auf die niemand antwortete, gegen die beiden Grenzen darunter: sonst wartete ein Lauf bis zu 20-mal die volle Frist ab. */
const SILENT_WEIGHT = 5;
/** Ein Fehler, der so lange braucht, zählt wie eine Anfrage ohne Antwort. */
const SLOW_MS = 10_000;
/** So viele gescheiterte Anfragen hintereinander: wohl ist der Server gestört, nicht ein Eintrag. */
const SERVER_DOWN = 20;
/** So viele Anfragen dürfen in einem Abruf scheitern, danach wird nicht weiter geteilt. Was dann ohne Daten ist, bleibt offen, und der nächste Lauf fragt wieder. */
const MAX_FAILED = 40;
/** `at`: die Stelle des ersten Eintrags unter allen verlangten. */
interface Pack { at: number; paths: string[] }

/** Holt die Daten in Paketen. Scheitert der Server an einem Paket, wird es geteilt, bis der Eintrag gefunden ist, an dem es liegt: sonst hielte er alle übrigen für immer auf.
 *  Pfade sind dekodiert. `refused`: der Server verweigert den Eintrag im Paket selbst mit 403; `breaks`: er scheitert an ihm allein. Scheitern viele Anfragen hintereinander, fragt eine Gegenprobe nach etwas schon
 *  Geliefertem: einem Eintrag aus diesem Abruf, sonst bis zu drei aus `proven` (früher geliefert; einer allein kann inzwischen selbst kaputt sein). Kommt einer, ist nicht der Server gestört, sondern alles Verlangte
 *  kaputt. Kommt keiner, endet der Abruf (`down`); `unasked`: wonach er bis dahin nur zusammen mit anderen oder gar nicht fragte. */
async function multigetAnswers(t: Transport, col: DavCollection, hrefs: string[], batchSize = 50, proven: readonly string[] = []): Promise<{ objects: DavObject[]; refused: Set<string>; breaks: Set<string>; unasked: Set<string>; down: boolean }> {
  const answers: { at: number; responses: MsResponse[] }[] = [];
  const breaks = new Set<string>();
  let failed = 0;
  /** Was seit der letzten Antwort scheiterte. */
  let row = 0;
  /** Einzelne Einträge, an denen er seither scheiterte. */
  let doubtful: Pack[] = [];
  let down = false;
  const dataOf = (r: MsResponse): string | undefined => textOf(r.props["calendar-data"]) ?? textOf(r.props["address-data"]);
  /** Die Antworten zu einem Paket, oder warum der Server an ihm scheiterte. */
  const read = async (paths: string[]): Promise<MsResponse[] | Error> => {
    const body = col.kind === "calendar" ? calendarMultigetBody(paths) : addressbookMultigetBody(paths);
    const res = await t({ method: "REPORT", url: col.href, headers: { Depth: "0", ...XML }, body });
    if (res.status !== 207) {
      const e = new DavError(res.status, `multiget ${col.href} → ${res.status}`, col.href);
      if (blamesContent(res.status)) return e;
      throw e;
    }
    try {
      return parseMultistatus(res.text, `REPORT multiget ${col.href}`).responses;
    } catch (e) {
      // Der Server brach mitten in der Antwort ab, oder ein Eintrag macht sie unlesbar.
      return e instanceof Error ? e : new Error(String(e));
    }
  };
  /** Blieb die Antwort aus? */
  const silent = (said: Error, asked: number): boolean => (said instanceof DavError && isUnansweredStatus(said.status)) || Date.now() - asked > SLOW_MS;
  /** Liefert der Server noch, was er schon geliefert hat? */
  const alive = async (): Promise<boolean> => {
    const here = answers.flatMap((a) => a.responses).find((r) => dataOf(r) !== undefined)?.href;
    // Anfang, Mitte und Ende: Kaputtes liegt oft beieinander.
    for (const href of new Set(here !== undefined ? [here] : [proven[0], proven[proven.length >> 1], proven.at(-1)])) {
      if (href === undefined) continue;
      const asked = Date.now();
      const said = await read([hrefPath(resolveHref(col.href, href))]).catch(() => undefined);
      if (Array.isArray(said)) return true;
      if (said === undefined || silent(said, asked)) return false;
    }
    return false;
  };
  /** Fragt nach einem Paket. Ergibt, was davon noch zu teilen ist. */
  const ask = async ({ at, paths }: Pack): Promise<Pack[]> => {
    const asked = Date.now();
    const said = await read(paths);
    if (Array.isArray(said)) {
      answers.push({ at, responses: said });
      row = 0;
      doubtful = [];
      return [];
    }
    const weight = silent(said, asked) ? SILENT_WEIGHT : 1;
    failed += weight;
    row += weight;
    if (row >= SERVER_DOWN) {
      row = 0;
      down = !(await alive());
      if (down && answers.length === 0) throw said;
      if (down) {
        // Woran er zuletzt einzeln scheiterte, lag nicht am Eintrag.
        for (const p of doubtful) breaks.delete(decodePercent(p.paths[0] ?? ""));
        return [...doubtful, { at, paths }];
      }
      doubtful = [];
    }
    if (paths.length > 1) return [{ at, paths }];
    breaks.add(decodePercent(paths[0] ?? ""));
    doubtful.push({ at, paths });
    return [];
  };
  const broken: Pack[] = [];
  const askUnlessDown = async (pack: Pack): Promise<Pack[]> => (down ? [pack] : ask(pack));
  for (let at = 0; at < hrefs.length; at += batchSize) broken.push(...(await askUnlessDown({ at, paths: hrefs.slice(at, at + batchSize).map((h) => hrefPath(h)) })));
  // Beide Hälften, ehe es tiefer geht: ist eine gesund, steht sofort fest, dass der Server antwortet.
  while (broken.length > 0 && failed < MAX_FAILED && !down) {
    const pack = broken.shift() as Pack;
    const half = Math.ceil(pack.paths.length / 2);
    const left = await ask({ at: pack.at, paths: pack.paths.slice(0, half) });
    broken.unshift(...left, ...(await askUnlessDown({ at: pack.at + half, paths: pack.paths.slice(half) })));
  }
  const objects: DavObject[] = [];
  const refused = new Set<string>();
  for (const { responses } of answers.sort((a, b) => a.at - b.at)) for (const r of responses) {
    const data = dataOf(r);
    const etag = etagOf(r);
    const href = resolveHref(col.href, r.href);
    if (data && etag) objects.push({ href, etag, data });
    else if (r.status === 403 || r.propstats.some((p) => p.status === 403 && ("calendar-data" in p.props || "address-data" in p.props))) refused.add(decodePercent(hrefPath(href)));
  }
  return { objects, refused, breaks, unasked: new Set(broken.flatMap((p) => p.paths.map(decodePercent))), down };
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

/** Ein Eintrag, dessen Daten fehlen: sein Pfad, wie der Server ihn schreibt, und der etag der Liste. `breaks` wie in `OpenEntry`. */
export interface Wanted { path: string; etag: string; breaks?: true }

/** Holt die Daten zu genannten Einträgen (Schlüssel im Stand → Eintrag). Was das Paket weglässt oder zum Scheitern bringt (`breaks`), wird einzeln geholt; `singly` wählt aus dem Rest, wonach gefragt wird (sonst so viele, wie ein Paket groß ist).
 *  Einzeln Geholtes trägt den etag der Liste: der aus der Antwort kann fehlen oder schwach sein, und mit ihm scheiterte jedes Senden. `open`: ohne Daten und ohne klare Antwort; `refused`: verneint, verweigert oder
 *  eine Datei, die weder Termin noch Kontakt ist. `misses`: so viele einzelne Anfragen dürfen vergeblich sein; solange der Server liefert, geht es weiter. `unasked`: offen, aber in diesem Lauf nie für sich gefragt.
 *  `proven` wie in `multigetAnswers`. */
export async function fetchWanted(t: Transport, col: DavCollection, wanted: ReadonlyMap<string, Wanted>, batchSize = 50, singly = (left: string[]): string[] => left.slice(0, batchSize), proven?: readonly string[], misses = Infinity): Promise<{ changed: DavObject[]; open: string[]; refused: string[]; breaks: string[]; unasked: string[] }> {
  if (wanted.size === 0) return { changed: [], open: [], refused: [], breaks: [], unasked: [] };
  const keyOf = new Map([...wanted].map(([key, w]) => [decodePercent(w.path), key]));
  const left = new Map(wanted);
  const changed: DavObject[] = [];
  const refused: string[] = [];
  const said = await multigetAnswers(t, col, [...wanted.values()].filter((w) => w.breaks !== true).map((w) => resolveHref(col.href, w.path)), batchSize, proven);
  for (const o of said.objects) {
    const key = keyOf.get(decodePercent(hrefPath(o.href)));
    if (key !== undefined) left.delete(key);
    changed.push(key === undefined ? o : { ...o, href: resolveHref(col.href, key) });
  }
  const refuse = (key: string): void => { left.delete(key); refused.push(key); };
  // Was schon einzeln scheiterte, steht in keinem Paket: nach ihm ist erst gefragt, wenn es unten an der Reihe war.
  const unasked = new Set([...said.unasked, ...[...wanted.values()].filter((w) => w.breaks === true).map((w) => decodePercent(w.path))]);
  for (const path of said.refused) {
    const key = keyOf.get(path);
    if (key !== undefined && left.has(key)) refuse(key);
  }
  for (const key of said.down ? [] : singly([...left.keys()])) {
    const w = left.get(key);
    if (w === undefined) continue;
    if (misses <= 0) break;
    misses--;
    unasked.delete(decodePercent(w.path));
    try {
      const o = await getObject(t, resolveHref(col.href, w.path));
      if (!/BEGIN:V(?:CALENDAR|CARD)/i.test(o.data)) { refuse(key); continue; }
      const etag = w.etag === UNKNOWN_ETAG ? o.etag.replace(/^W\//, "") : w.etag;
      if (etag === "") continue;
      changed.push({ href: resolveHref(col.href, key), etag, data: o.data });
      left.delete(key);
      misses++;
    } catch (e) {
      if (!(e instanceof DavError) || e.status === 429 || isUnansweredStatus(e.status)) break;
      if (isRefusal(e.status)) refuse(key);
    }
  }
  return { changed, open: [...left.keys()], refused, breaks: [...wanted].filter(([, w]) => w.breaks === true || said.breaks.has(decodePercent(w.path))).map(([key]) => key), unasked: [...left].filter(([, w]) => unasked.has(decodePercent(w.path))).map(([key]) => key) };
}

/** Einträge, die schon aufgegeben sind, bekommen je Lauf höchstens so viele einzelne Anfragen, reihum. */
const LATE_SINGLES = 5;

/** Holt, was ein Lauf braucht (`wanted`), und fragt nach dem, was frühere Läufe nicht bekamen (`waiting`: solange nichts dagegen spricht, dass es den Eintrag noch gibt). Ergibt die etags und die offenen Einträge des
 *  neuen Schnappschusses. `back`: die Liste nennt den Eintrag wieder in der Fassung, die der Stand hat; dann fehlt nichts mehr. */
async function deliver(t: Transport, col: DavCollection, wanted: ReadonlyMap<string, Wanted>, etags: Record<string, string>, prev: SyncSnapshot | undefined, waiting: (key: string) => boolean, opts: SyncOptions, back: (key: string) => boolean = () => false): Promise<{
  changed: DavObject[]; etags: Record<string, string>; open: Record<string, OpenEntry>; undelivered: string[]; givenUp: string[]; undeliveredNew: boolean;
}> {
  const before = prev?.etags ?? {};
  const known = prev?.open ?? {};
  const same = (o: OpenEntry, etag: string): boolean => o.etag === etag || o.etag === UNKNOWN_ETAG || etag === UNKNOWN_ETAG;
  const fresh = new Map<string, Wanted>();
  const late = new Map<string, Wanted>();
  const isLate = (o: OpenEntry | undefined, etag: string): boolean => o !== undefined && o.runs >= GIVE_UP_AFTER && same(o, etag);
  const ask = (key: string, w: Wanted): void => {
    const o = known[key];
    (isLate(o, w.etag) ? late : fresh).set(key, o?.breaks === true && same(o, w.etag) ? { ...w, breaks: true } : w);
  };
  for (const [key, w] of wanted) ask(key, w);
  for (const [key, o] of Object.entries(known)) if (!wanted.has(key) && waiting(key) && !back(key)) ask(key, { path: key, etag: o.etag });
  const proven = Object.keys(etags).filter((key) => before[key] === etags[key] && etags[key] !== UNKNOWN_ETAG && !fresh.has(key) && !(key in known));
  const got = await fetchWanted(t, col, fresh, opts.batchSize, undefined, proven);
  // Eine eigene Anfrage: was aufgegeben ist, darf den Rest des Laufs nicht mitreißen.
  const again = await fetchWanted(t, col, late, opts.batchSize, (left) => {
    const disturbed = left.filter((key) => known[key]?.refused !== true || late.get(key)?.breaks === true);
    const from = disturbed.length === 0 ? 0 : (known[disturbed[0] ?? ""]?.runs ?? 0) % disturbed.length;
    return [...disturbed.slice(from), ...disturbed.slice(0, from)];
  }, proven, LATE_SINGLES).catch(() => ({ changed: [], open: [...late.keys()], refused: [], breaks: [...late].filter(([, w]) => w.breaks === true).map(([key]) => key), unasked: [] }));
  const breaks = new Set([...got.breaks, ...again.breaks]);
  const unasked = new Set(got.unasked);
  const open: Record<string, OpenEntry> = {};
  const next = { ...etags };
  const missed = (key: string, refused: boolean): void => {
    const o = known[key];
    const etag = (fresh.get(key) ?? late.get(key))?.etag ?? UNKNOWN_ETAG;
    // Ein Lauf zählt nur gegen den Eintrag, wenn nach ihm gefragt wurde: fiel der Server vorher aus, gälte sonst nach drei Läufen die halbe Sammlung als aufgegeben, und mit ihr ginge der Halt vor dem Löschen.
    const runs = (o !== undefined && same(o, etag) ? o.runs : 0) + (unasked.has(key) ? 0 : 1);
    open[key] = { etag, runs: refused ? Math.max(runs, GIVE_UP_AFTER) : runs, ...(refused ? { refused } : {}), ...(breaks.has(key) ? { breaks: true } : {}) };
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
  const same = new Set<string>();
  /** Genannt, aber ohne etag und ohne Störung: ob es ihn noch gibt, sagt erst die Nachfrage. */
  const unclear: string[] = [];
  for (const { r, path } of live) {
    const key = spell(path);
    const e = etagOf(r) ?? (isFailing(r) ? UNKNOWN_ETAG : undefined);
    if (e === undefined && key in before) unclear.push(key);
    if (e !== undefined && e !== UNKNOWN_ETAG && before[key] === e) same.add(key);
    if (!e || (e !== UNKNOWN_ETAG && etags[key] === e)) continue;
    etags[key] = e;
    wanted.set(key, { path, etag: e });
  }
  // Mit Token nennt der Server Gelöschtes selbst; ohne Token ist die Antwort eine Liste, und was darin fehlt, ist nur nicht genannt.
  const goneKeys = [...new Set(ms.named.filter(({ r }) => isGone(r)).map(({ path }) => spell(path)))].filter((k) => !listed.has(k));
  const unlisted = [...unclear, ...(prev?.syncToken === undefined ? Object.keys(before).filter((k) => !listed.has(k) && !goneKeys.includes(k)) : [])];
  const got = await deliver(t, col, wanted, etags, prev, (key) => !goneKeys.includes(key) && !unlisted.includes(key), opts, (key) => same.has(key));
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
  const got = await deliver(t, col, wanted, etags, prev, (key) => cut || key in etags, opts, (key) => etags[key] !== undefined && etags[key] !== UNKNOWN_ETAG && etags[key] === prevEtags[key]);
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
