// vendored from code-kit@0.148.2, src/ts/pure/dav.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** A CalDAV/CardDAV client over an injected {@link DavTransport}: discovery, refresh, scheduling addresses, sync
 *  (`sync-collection` with an ETag comparison as fallback), `GET`/`PUT`/`DELETE` with `If-Match`. It opens no connection
 *  and stores nothing; XML parsing comes from `dav-xml`.
 *
 *  **Credentials** ({@link withBasicAuth}): the server names the addresses that are asked next, so a request that leaves
 *  `https` for `http` is refused. They go only to pinned hosts: the one of the account's address plus `hosts`. Some providers
 *  keep the home sets on another host: at setup the caller passes `learnHost`, runs the discovery and stores what it learned;
 *  later runs pass it as `hosts` and a newly named host throws `unknownHost`. A transport that follows redirects decides for
 *  itself what it sends along.
 *
 *  **Sync does not silently forget an object:** what the server listed but did not deliver is left out of the snapshot, and
 *  the token and ctag do not advance, so the next run asks again. After {@link DAV_SKIP_AFTER} runs without delivery of the
 *  same ETag the object is given up: it is reported in `skipped`, token and ctag advance, and every later run
 *  still asks for it once more, in a request of its own whose failure has no consequence.
 *
 *  Origin: obsidian-kit `apps/calendar-notes/core/dav/{types,transport,url,client,discovery,refresh,scheduling,sync}.ts`
 *  (Welle 48). Pure, no I/O, linear. */
import { utf8ToBase64 } from "./data-url";
import {
  addressbookMultigetBody, calendarMultigetBody, calendarQueryBody, hasChild, hrefsOf, parseMultistatus, propfindBody,
  syncCollectionBody, textOf, type MsResponse, type Multistatus, type XmlParse,
} from "./dav-xml";
import { isHttpsOrLoopbackUrl, mayCarryCredentials } from "./loopback";
import { redactUrlCredentials } from "./redact";

export interface DavRequest { method: string; url: string; headers?: Record<string, string>; body?: string }
/** A status outside 2xx is an answer; a network failure or a timeout is `status: 0` with the reason in `text`. */
export interface DavResponse { status: number; headers: Record<string, string>; text: string }
export type DavTransport = (req: DavRequest) => Promise<DavResponse>;

export interface DavCollection {
  href: string; // absolute
  kind: "calendar" | "addressbook";
  displayName: string;
  ctag?: string;
  syncToken?: string;
  components?: string[]; // calendars: VEVENT/VTODO/...
  readOnly: boolean;
  color?: string;
}
export interface DavObjectRef { href: string; etag: string }
export interface DavObject extends DavObjectRef { data: string }

export type DavErrorCode = "accessDenied" | "noCollectionInResponse" | "insecureRedirect" | "insecureHttp" | "unknownHost";

/** An HTTP status the call cannot continue with. `code` and `args` are set where a user reads the case (`coded-error`).
 *  Addresses in `message`, `url` and `args` carry no credentials. */
export class DavError extends Error {
  readonly url: string;
  constructor(readonly status: number, message: string, url: string, readonly code?: DavErrorCode, readonly args?: readonly (string | number)[]) {
    super(redactUrlCredentials(message));
    this.name = "DavError";
    this.url = redactUrlCredentials(url);
  }
}

export function headerValue(headers: Record<string, string>, name: string): string | undefined {
  const want = name.toLowerCase();
  for (const k of Object.keys(headers)) if (k.toLowerCase() === want) return headers[k];
  return undefined;
}

const isHttps = (url: string) => /^https:/i.test(url.trim());

export interface DavAuthOptions {
  allowInsecureHttp?: boolean;
  /** Hosts pinned at setup (`URL.host`, e.g. `p05-caldav.icloud.com` or `nas.local:5232`), besides the one of `baseUrl`. */
  hosts?: readonly string[];
  /** Setup only: called once for each new host before the password goes there; the caller stores it. */
  learnHost?: (host: string) => void;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

/** Adds `Authorization: Basic` (UTF-8) to every request. `baseUrl` is the account's address: when it is `https`, a request
 *  to anything else is refused with `DavError` `insecureRedirect` and never sent. A password never goes over `http` beyond
 *  this machine (`insecureHttp`) unless the account sets `allowInsecureHttp`; the https downgrade stays refused even then.
 *
 *  A password goes only to a host (name and port, `URL.host`) that is pinned: the one of `baseUrl` and those in `hosts`.
 *  Any other is refused with `unknownHost` (args: the host). With `learnHost` (account setup only) a new host is reported and
 *  pinned instead, only over https or loopback (also with the opt-in). A throw from `learnHost` refuses the host.
 *  Pinned is the host name without its scheme: an account with the opt-in that learned a host over `https` would also send the
 *  password to it over `http` (accepted limit, review Welle 49). */
export function withBasicAuth(
  t: DavTransport,
  user: string,
  pass: string,
  baseUrl: string,
  options: DavAuthOptions = {},
): DavTransport {
  const auth = `Basic ${utf8ToBase64(`${user}:${pass}`)}`;
  const secure = isHttps(baseUrl);
  const pinned = new Set([hostOf(baseUrl), ...(options.hosts ?? []).map((h) => h.toLowerCase())]);
  pinned.delete("");
  return async (req) => {
    if (secure && !isHttps(req.url)) {
      const url = redactUrlCredentials(req.url);
      throw new DavError(0, `Refusing to send credentials without encryption to ${url}`, url, "insecureRedirect", [url]);
    }
    if (!mayCarryCredentials(req.url, options.allowInsecureHttp)) {
      const url = redactUrlCredentials(req.url);
      throw new DavError(0, `Refusing to send credentials without encryption to ${url}`, url, "insecureHttp", [url]);
    }
    const host = hostOf(req.url);
    if (!pinned.has(host)) {
      if (!options.learnHost || host === "") {
        const url = redactUrlCredentials(req.url);
        throw new DavError(0, `Refusing to send credentials to the new host ${host}`, url, "unknownHost", [host]);
      }
      // The opt-in covers the address the user typed, not a host a server names: a new one needs https or loopback.
      if (!isHttpsOrLoopbackUrl(req.url)) {
        const url = redactUrlCredentials(req.url);
        throw new DavError(0, `Refusing to send credentials without encryption to ${url}`, url, "insecureHttp", [url]);
      }
      options.learnHost(host);
      pinned.add(host);
    }
    return t({ ...req, headers: { ...(req.headers ?? {}), Authorization: auth } });
  };
}

export function resolveHref(base: string, href: string): string {
  return new URL(href, base).toString();
}
export function ensureTrailingSlash(u: string): string {
  return u.endsWith("/") ? u : `${u}/`;
}
export function hrefPath(absUrl: string): string {
  return new URL(absUrl).pathname;
}

/** Percent-decoded where it can be: servers encode the same path differently (`%40` and `@`), and a name may be broken. */
function decoded(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

export type PutResult =
  | { ok: true; etag: string | null }
  | { ok: false; conflict: true; status: 412 }
  | { ok: false; conflict: false; status: number; message: string };

export async function getObject(t: DavTransport, href: string): Promise<DavObject> {
  const res = await t({ method: "GET", url: href });
  if (res.status !== 200) throw new DavError(res.status, `GET ${href} → ${res.status}`, href);
  return { href, etag: headerValue(res.headers, "etag") ?? "", data: res.text };
}

export async function headEtag(t: DavTransport, href: string): Promise<string | undefined> {
  const res = await t({ method: "GET", url: href });
  return res.status === 200 ? headerValue(res.headers, "etag") : undefined;
}

function toResult(res: DavResponse, okStatuses: number[]): PutResult {
  if (okStatuses.includes(res.status)) return { ok: true, etag: headerValue(res.headers, "etag") ?? null };
  if (res.status === 412) return { ok: false, conflict: true, status: 412 };
  return { ok: false, conflict: false, status: res.status, message: redactUrlCredentials(res.text).slice(0, 200) || `HTTP ${res.status}` };
}

export async function putObject(
  t: DavTransport, href: string, data: string,
  opts: { ifMatch: string } | { ifNoneMatch: true },
  contentType: "text/calendar" | "text/vcard",
): Promise<PutResult> {
  const headers: Record<string, string> = { "Content-Type": `${contentType}; charset=utf-8` };
  if ("ifMatch" in opts) headers["If-Match"] = opts.ifMatch;
  else headers["If-None-Match"] = "*";
  return toResult(await t({ method: "PUT", url: href, headers, body: data }), [200, 201, 204]);
}

export async function deleteObject(t: DavTransport, href: string, ifMatch: string): Promise<PutResult> {
  return toResult(await t({ method: "DELETE", url: href, headers: { "If-Match": ifMatch } }), [200, 204, 404]);
}

export interface DiscoveryResult {
  principal: string;
  calendarHome?: string;
  addressbookHome?: string;
  collections: DavCollection[];
  warnings: string[];
}
export interface SchedulingInfo { outbox?: string; inbox?: string; addresses: string[] }
/** Runs without delivery after which an object is given up. */
export const DAV_SKIP_AFTER = 3;
export interface SyncSnapshot {
  syncToken?: string;
  ctag?: string;
  etags: Record<string, string>;
  /** Objects listed but not delivered, by path; persist it with the rest, or the count starts again every run.
   *  The ETag kept in `etags` for a given-up object ({@link DAV_SKIP_AFTER}) does not mean that its content is held. */
  failures?: Record<string, { etag: string; runs: number }>;
}
export interface SyncDelta {
  changed: DavObject[];
  deleted: string[];
  outOfWindow: string[];
  /** URLs of the objects currently given up ({@link DAV_SKIP_AFTER}): the caller has no current content of them. */
  skipped: string[];
  snapshot: SyncSnapshot;
  strategy: "sync-collection" | "etag-diff";
  unchanged: boolean;
}
export interface SyncOptions { timeRange?: { start: string; end: string }; batchSize?: number }

const XML = { "Content-Type": "application/xml; charset=utf-8" };
const PRINCIPAL_PROPS = ["d:current-user-principal", "c:calendar-home-set", "cr:addressbook-home-set"];
const SCHEDULING_PROPS = ["c:schedule-outbox-URL", "c:schedule-inbox-URL", "c:calendar-user-address-set"];
const MAILTO = /^mailto:/i;

/** The properties {@link collectionFromResponse} reads. */
export const DAV_COLLECTION_PROPS = [
  "d:resourcetype", "d:displayname", "cs:getctag", "d:sync-token",
  "c:supported-calendar-component-set", "ical:calendar-color", "d:current-user-privilege-set",
];

export function collectionFromResponse(r: MsResponse, base: string): DavCollection | undefined {
  const rt = r.props["resourcetype"];
  if (hasChild(rt, "schedule-inbox") || hasChild(rt, "schedule-outbox")) return undefined;
  const kind: DavCollection["kind"] | undefined = hasChild(rt, "calendar") ? "calendar" : hasChild(rt, "addressbook") ? "addressbook" : undefined;
  if (!kind) return undefined;
  const href = ensureTrailingSlash(resolveHref(base, r.href));
  const priv = r.props["current-user-privilege-set"];
  const privs = JSON.stringify(priv ?? {}).toLowerCase();
  const readOnly = priv !== undefined && !/"(write|write-content|all|bind)"/.test(privs);
  const compSet = r.props["supported-calendar-component-set"] as Record<string, unknown> | undefined;
  const compsRaw = compSet?.["comp"];
  const comps: unknown[] = Array.isArray(compsRaw) ? compsRaw : compsRaw ? [compsRaw] : [];
  const components = comps.map((c) => (c as Record<string, unknown>)["@_name"]).filter((n): n is string => typeof n === "string");
  const col: DavCollection = {
    href, kind, readOnly,
    displayName: textOf(r.props["displayname"]) || decoded(hrefPath(href).split("/").filter(Boolean).pop() ?? href),
  };
  const ctag = textOf(r.props["getctag"]); if (ctag) col.ctag = ctag;
  const token = textOf(r.props["sync-token"]); if (token) col.syncToken = token;
  if (kind === "calendar" && components.length) col.components = components;
  const color = textOf(r.props["calendar-color"]); if (color) col.color = color;
  return col;
}

function firstHref(r: MsResponse | undefined, prop: string, base: string): string | undefined {
  const h = hrefsOf(r?.props[prop])[0];
  return h ? ensureTrailingSlash(resolveHref(base, h)) : undefined;
}

const etagOf = (r: MsResponse): string | undefined => textOf(r.props["getetag"]);
const isCollectionResponse = (r: MsResponse): boolean => hasChild(r.props["resourcetype"], "collection");

export interface DavClient {
  discover: (t: DavTransport, baseUrl: string) => Promise<DiscoveryResult>;
  listCollections: (t: DavTransport, homeUrl: string, kind: DavCollection["kind"]) => Promise<DavCollection[]>;
  /** Reads ctag, sync-token, rights and name of a known collection again; missing properties keep their old value. */
  refreshCollection: (t: DavTransport, col: DavCollection) => Promise<DavCollection>;
  discoverScheduling: (t: DavTransport, principalUrl: string) => Promise<SchedulingInfo>;
  multiget: (t: DavTransport, col: DavCollection, hrefs: string[], batchSize?: number) => Promise<DavObject[]>;
  /** The ETags of a collection, keyed by **href path** (`hrefPath(resolveHref(...))`), not by full URL. */
  listEtags: (t: DavTransport, col: DavCollection, opts: SyncOptions) => Promise<Record<string, string>>;
  /** `col.ctag` / `col.syncToken` must be fresh ({@link DavClient.refreshCollection}), or an unchanged ctag hides changes.
   *  `sync-collection` ignores `timeRange`. With `timeRange`, `outOfWindow` holds every known path the windowed listing
   *  did not name: moved out of the window or deleted, the caller tells them apart. */
  syncCollection: (t: DavTransport, col: DavCollection, prev: SyncSnapshot | undefined, opts?: SyncOptions) => Promise<SyncDelta>;
}

export function createDavClient(parseXml: XmlParse): DavClient {
  const parse = (xml: string, source: string): Multistatus => parseMultistatus(parseXml, xml, source);

  async function propfind(t: DavTransport, url: string, depth: "0" | "1", props: string[]): Promise<MsResponse[]> {
    const res = await t({ method: "PROPFIND", url, headers: { Depth: depth, ...XML }, body: propfindBody(props) });
    if (res.status !== 207) throw new DavError(res.status, `PROPFIND ${url} → ${res.status}`, url);
    return parse(res.text, `PROPFIND ${url}`).responses;
  }

  /** The start address from `/.well-known/<kind>` (RFC 6764), for a transport that returns the redirect (`Location`) and
   *  for one that follows it (the `href` of the 207 names the resource that answered; the request URL would be wrong). */
  async function wellKnown(t: DavTransport, baseUrl: string, kind: "caldav" | "carddav"): Promise<string | undefined> {
    const url = new URL(`/.well-known/${kind}`, baseUrl).toString();
    const res = await t({ method: "PROPFIND", url, headers: { Depth: "0", ...XML }, body: propfindBody(["d:current-user-principal"]) });
    if ([301, 302, 307, 308].includes(res.status)) {
      const loc = headerValue(res.headers, "location");
      return loc ? ensureTrailingSlash(resolveHref(url, loc)) : undefined;
    }
    if (res.status === 207) {
      const self = parse(res.text, `PROPFIND ${url}`).responses[0]?.href;
      return ensureTrailingSlash(resolveHref(url, self && self !== "" ? self : url));
    }
    if (res.status === 401 || res.status === 403) throw new DavError(res.status, `Access denied (${res.status})`, url, "accessDenied", [res.status]);
    return undefined;
  }

  async function listCollections(t: DavTransport, homeUrl: string, kind: DavCollection["kind"]): Promise<DavCollection[]> {
    const out: DavCollection[] = [];
    for (const r of await propfind(t, homeUrl, "1", DAV_COLLECTION_PROPS)) {
      const c = collectionFromResponse(r, homeUrl);
      if (c && c.kind === kind && hrefPath(c.href) !== hrefPath(ensureTrailingSlash(homeUrl))) out.push(c);
    }
    return out;
  }

  async function discover(t: DavTransport, baseUrl: string): Promise<DiscoveryResult> {
    const base = ensureTrailingSlash(baseUrl);
    const warnings: string[] = [];
    const start = (await wellKnown(t, base, "caldav")) ?? (await wellKnown(t, base, "carddav")) ?? base;
    const r0 = await propfind(t, start, "0", PRINCIPAL_PROPS);
    let principal = firstHref(r0[0], "current-user-principal", start);
    if (!principal) {
      warnings.push("current-user-principal missing, using the start address as principal");
      principal = start;
    }
    let calendarHome = firstHref(r0[0], "calendar-home-set", start);
    let addressbookHome = firstHref(r0[0], "addressbook-home-set", start);
    if (!calendarHome || !addressbookHome) {
      const rp = principal === start ? r0 : await propfind(t, principal, "0", PRINCIPAL_PROPS);
      calendarHome ??= firstHref(rp[0], "calendar-home-set", principal);
      addressbookHome ??= firstHref(rp[0], "addressbook-home-set", principal);
    }
    if (!calendarHome) warnings.push("calendar-home-set not found, no calendars");
    if (!addressbookHome) warnings.push("addressbook-home-set not found, no address books");
    const collections: DavCollection[] = [];
    if (calendarHome) collections.push(...(await listCollections(t, calendarHome, "calendar")));
    if (addressbookHome) collections.push(...(await listCollections(t, addressbookHome, "addressbook")));
    const out: DiscoveryResult = { principal, collections, warnings };
    if (calendarHome) out.calendarHome = calendarHome;
    if (addressbookHome) out.addressbookHome = addressbookHome;
    return out;
  }

  async function refreshCollection(t: DavTransport, col: DavCollection): Promise<DavCollection> {
    const res = await t({ method: "PROPFIND", url: col.href, headers: { Depth: "0", ...XML }, body: propfindBody(DAV_COLLECTION_PROPS) });
    if (res.status !== 207) throw new DavError(res.status, `PROPFIND ${col.href} → ${res.status}`, col.href);
    const first = parse(res.text, `PROPFIND ${col.href}`).responses[0];
    const fresh = first ? collectionFromResponse(first, col.href) : undefined;
    if (!fresh) {
      const url = redactUrlCredentials(col.href);
      throw new DavError(res.status, `PROPFIND ${url}: no collection in the response`, url, "noCollectionInResponse", [url]);
    }
    return { ...col, ...fresh };
  }

  async function discoverScheduling(t: DavTransport, principalUrl: string): Promise<SchedulingInfo> {
    const props = (await propfind(t, principalUrl, "0", SCHEDULING_PROPS))[0]?.props ?? {};
    const outbox = hrefsOf(props["schedule-outbox-url"])[0];
    const inbox = hrefsOf(props["schedule-inbox-url"])[0];
    const addresses = hrefsOf(props["calendar-user-address-set"])
      .filter((h) => MAILTO.test(h))
      .map((h) => h.replace(MAILTO, "").toLowerCase());
    const out: SchedulingInfo = { addresses };
    if (outbox) out.outbox = resolveHref(principalUrl, outbox);
    if (inbox) out.inbox = resolveHref(principalUrl, inbox);
    return out;
  }

  async function multiget(t: DavTransport, col: DavCollection, hrefs: string[], batchSize = 50): Promise<DavObject[]> {
    const size = batchSize >= 1 ? Math.floor(batchSize) : 50; // 0 would never advance
    const out: DavObject[] = [];
    for (let i = 0; i < hrefs.length; i += size) {
      const batch = hrefs.slice(i, i + size).map((h) => hrefPath(h));
      const body = col.kind === "calendar" ? calendarMultigetBody(batch) : addressbookMultigetBody(batch);
      const res = await t({ method: "REPORT", url: col.href, headers: { Depth: "0", ...XML }, body });
      if (res.status !== 207) throw new DavError(res.status, `multiget ${col.href} → ${res.status}`, col.href);
      for (const r of parse(res.text, `REPORT multiget ${col.href}`).responses) {
        const data = textOf(r.props["calendar-data"]) ?? textOf(r.props["address-data"]);
        const etag = etagOf(r);
        if (data && etag) out.push({ href: resolveHref(col.href, r.href), etag, data });
      }
    }
    return out;
  }

  /** `etags` of the objects with one; `untagged` names the listed paths without, which are not deletions. */
  async function listing(t: DavTransport, col: DavCollection, opts: SyncOptions): Promise<{ etags: Record<string, string>; untagged: Set<string> }> {
    const req: DavRequest = col.kind === "calendar" && opts.timeRange
      ? { method: "REPORT", url: col.href, headers: { Depth: "1", ...XML }, body: calendarQueryBody(opts.timeRange) }
      : { method: "PROPFIND", url: col.href, headers: { Depth: "1", ...XML }, body: propfindBody(["d:getetag", "d:resourcetype"]) };
    const res = await t(req);
    if (res.status !== 207) throw new DavError(res.status, `Listing ${col.href} → ${res.status}`, col.href);
    const etags: Record<string, string> = {};
    const untagged = new Set<string>();
    for (const r of parse(res.text, `PROPFIND Listing ${col.href}`).responses) {
      if (isCollectionResponse(r)) continue;
      const path = hrefPath(resolveHref(col.href, r.href));
      const e = etagOf(r);
      if (e) etags[path] = e;
      else untagged.add(path);
    }
    return { etags, untagged };
  }

  async function listEtags(t: DavTransport, col: DavCollection, opts: SyncOptions): Promise<Record<string, string>> {
    return (await listing(t, col, opts)).etags;
  }

  /** Fetches `wanted`; a path the server does not deliver keeps its previous ETag (or none) in `etags` and counts in
   *  `failures`. At {@link DAV_SKIP_AFTER} it keeps the listed ETag instead and no longer holds the run back; such an object is
   *  asked for again in every run. */
  async function fetchChanged(
    t: DavTransport, col: DavCollection, wanted: string[], etags: Record<string, string>,
    before: Record<string, string>, failures: NonNullable<SyncSnapshot["failures"]>, batchSize: number | undefined,
  ): Promise<{ changed: DavObject[]; complete: boolean }> {
    const changed = wanted.length ? await multiget(t, col, wanted, batchSize) : [];
    const got = new Set(changed.map((o) => decoded(hrefPath(o.href))));
    const asked = new Set(wanted.map((u) => hrefPath(u)));
    const again = Object.entries(failures).filter(([p, f]) => !asked.has(p) && f.runs >= DAV_SKIP_AFTER).map(([p]) => resolveHref(col.href, p));
    if (again.length) {
      // its own request: what was given up must not take the rest of the run down with it
      const late = await multiget(t, col, again, batchSize).catch(() => []);
      for (const o of late) got.add(decoded(hrefPath(o.href)));
      changed.push(...late);
    }
    let complete = true;
    for (const url of [...wanted, ...again]) {
      const path = hrefPath(url);
      if (got.has(decoded(path))) {
        delete failures[path];
        continue;
      }
      const etag = etags[path] ?? "";
      const known = failures[path];
      // a full refetch (lost token) that leaves out what is already held is not a failed delivery
      if (known === undefined && etag !== "" && before[path] === etag) continue;
      const runs = known?.etag === etag ? Math.min(known.runs + 1, DAV_SKIP_AFTER) : 1;
      failures[path] = { etag, runs };
      if (runs >= DAV_SKIP_AFTER) continue;
      complete = false;
      const old = before[path];
      if (old === undefined) delete etags[path];
      else etags[path] = old;
    }
    return { changed, complete };
  }

  /** Puts `failures` into the snapshot and names the given-up objects. */
  function withFailures(col: DavCollection, snapshot: SyncSnapshot, failures: NonNullable<SyncSnapshot["failures"]>): string[] {
    const entries = Object.entries(failures);
    if (entries.length) snapshot.failures = failures;
    return entries.filter(([, f]) => f.runs >= DAV_SKIP_AFTER).map(([path]) => resolveHref(col.href, path));
  }

  async function viaSyncCollection(t: DavTransport, col: DavCollection, prev: SyncSnapshot | undefined, opts: SyncOptions): Promise<SyncDelta | undefined> {
    const res = await t({ method: "REPORT", url: col.href, headers: { Depth: "0", ...XML }, body: syncCollectionBody(prev?.syncToken) });
    if (res.status === 403 || res.status === 507 || res.status === 400) return undefined; // token invalid or expired
    if (res.status !== 207) throw new DavError(res.status, `sync-collection ${col.href} → ${res.status}`, col.href);
    const ms = parse(res.text, `REPORT sync-collection ${col.href}`);
    const before = prev?.etags ?? {};
    const etags: Record<string, string> = { ...before };
    const failures = { ...prev?.failures };
    const toFetch: string[] = [];
    const deleted: string[] = [];
    const listed = new Set<string>();
    const own = hrefPath(col.href);
    let truncated = false;
    for (const r of ms.responses) {
      const abs = resolveHref(col.href, r.href);
      const path = hrefPath(abs);
      listed.add(path);
      if (r.status === 507) truncated = true; // RFC 6578 section 3.6
      if (r.status === 404) {
        delete failures[path];
        if (path in etags) { delete etags[path]; deleted.push(abs); }
        continue;
      }
      if (isCollectionResponse(r) || path === own) continue;
      const e = etagOf(r);
      if (!e) continue;
      if (etags[path] !== e) { etags[path] = e; toFetch.push(abs); }
    }
    // Without a token the answer is the whole collection and names no deletions: what is missing from it is gone.
    if (!prev?.syncToken && !truncated) {
      for (const path of Object.keys(before)) {
        if (!listed.has(path) && path in etags) { delete etags[path]; deleted.push(resolveHref(col.href, path)); }
      }
      for (const path of Object.keys(failures)) if (!listed.has(path)) delete failures[path];
    }
    const { changed, complete } = await fetchChanged(t, col, toFetch, etags, before, failures, opts.batchSize);
    const snapshot: SyncSnapshot = { etags };
    const token = complete ? (ms.syncToken ?? prev?.syncToken) : prev?.syncToken;
    if (token) snapshot.syncToken = token;
    if (complete && col.ctag) snapshot.ctag = col.ctag;
    const skipped = withFailures(col, snapshot, failures);
    return { changed, deleted, outOfWindow: [], skipped, snapshot, strategy: "sync-collection", unchanged: changed.length === 0 && deleted.length === 0 };
  }

  /** `refetchAll` (after a lost token): every object is loaded again, `prev` still says what was deleted. */
  async function viaEtagDiff(t: DavTransport, col: DavCollection, prev: SyncSnapshot | undefined, opts: SyncOptions, refetchAll = false): Promise<SyncDelta> {
    if (!refetchAll && col.ctag && prev?.ctag === col.ctag) {
      const snapshot: SyncSnapshot = { ...prev, etags: { ...prev.etags } };
      const failures = { ...prev.failures };
      delete snapshot.failures;
      const { changed } = await fetchChanged(t, col, [], snapshot.etags, snapshot.etags, failures, opts.batchSize);
      const skipped = withFailures(col, snapshot, failures);
      return { changed, deleted: [], outOfWindow: [], skipped, snapshot, strategy: "etag-diff", unchanged: changed.length === 0 };
    }
    const { etags: current, untagged } = await listing(t, col, opts);
    const before = prev?.etags ?? {};
    const toFetch = Object.entries(current).filter(([p, e]) => refetchAll || before[p] !== e).map(([p]) => resolveHref(col.href, p));
    const etags: Record<string, string> = { ...current };
    const gone: string[] = [];
    for (const [p, e] of Object.entries(before)) {
      if (p in current) continue;
      if (untagged.has(p)) etags[p] = e;
      else gone.push(resolveHref(col.href, p));
    }
    // A windowed listing cannot tell a deletion from an object that left the window.
    const deleted = opts.timeRange ? [] : gone;
    const outOfWindow = opts.timeRange ? gone : [];
    const failures = Object.fromEntries(Object.entries(prev?.failures ?? {}).filter(([p]) => p in current || untagged.has(p)));
    const { changed, complete } = await fetchChanged(t, col, toFetch, etags, before, failures, opts.batchSize);
    const snapshot: SyncSnapshot = { etags };
    if (complete && col.ctag) snapshot.ctag = col.ctag;
    const skipped = withFailures(col, snapshot, failures);
    return { changed, deleted, outOfWindow, skipped, snapshot, strategy: "etag-diff", unchanged: changed.length === 0 && deleted.length === 0 };
  }

  async function syncCollection(t: DavTransport, col: DavCollection, prev: SyncSnapshot | undefined, opts: SyncOptions = {}): Promise<SyncDelta> {
    if (col.syncToken) {
      const delta = await viaSyncCollection(t, col, prev, opts);
      if (delta) return delta;
      return viaEtagDiff(t, col, prev, opts, true);
    }
    return viaEtagDiff(t, col, prev, opts);
  }

  return { discover, listCollections, refreshCollection, discoverScheduling, multiget, listEtags, syncCollection };
}
