// vendored from code-kit@0.127.1, src/ts/pure/dav-xml.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** The XML side of CalDAV/CardDAV: parsing a `DAV:multistatus` and building the PROPFIND/REPORT request bodies.
 *
 *  **The XML libraries are injected** (the kit has no npm dependency): {@link davXmlParser} takes `fast-xml-parser`,
 *  `@nodable/entities` and `is-unsafe` and returns the parser with the settings this module relies on. The server's XML is
 *  foreign input: entity expansion is capped, a `DOCTYPE` value that is unsafe as HTML or XML is not registered, and every
 *  document gets its own decoder (the XML version would otherwise carry over to the next response).
 *
 *  Origin: obsidian-kit `apps/calendar-notes/core/dav/{xml,requests}.ts` (Welle 48). Pure, no I/O. */
import { CodedError, type CodedErrorArg } from "./coded-error";
import { escapeHtmlAttr } from "./html-escape";
import { isRecord } from "./is-record";
import { redactUrlCredentials } from "./redact";

/** `fast-xml-parser`, `@nodable/entities` and `is-unsafe`, as the host imports them. */
export interface DavXmlLibraries {
  XMLParser: new (options: object) => { parse(xml: string): unknown };
  EntityDecoder: new (options: object) => unknown;
  ENTITY_ACTION: { ALLOW: unknown; BLOCK: unknown };
  COMMON_HTML: Record<string, string>;
  CURRENCY: Record<string, string>;
  isUnsafe: (value: string, contexts: never[]) => boolean;
  HTML: unknown;
  XML: unknown;
}

/** Turns an XML document into the object tree {@link parseMultistatus} reads. */
export type XmlParse = (xml: string) => unknown;

/** The `fast-xml-parser` configuration for DAV answers. Namespace prefixes are removed, values stay strings. */
export function davXmlParser(libs: DavXmlLibraries): XmlParse {
  return (xml) => {
    const entityDecoder = new libs.EntityDecoder({
      namedEntities: { ...libs.COMMON_HTML, ...libs.CURRENCY },
      numericAllowed: true,
      limit: { maxExpandedLength: 100_000, applyLimitsTo: "all" },
      onInputEntity: (_name: string, value: string) =>
        libs.isUnsafe(value, [libs.HTML, libs.XML] as never[]) ? libs.ENTITY_ACTION.BLOCK : libs.ENTITY_ACTION.ALLOW,
    });
    return new libs.XMLParser({
      removeNSPrefix: true, // "D:href" -> "href": tolerates every server dialect
      ignoreAttributes: false,
      attributeNamePrefix: "@_",
      textNodeName: "#text",
      trimValues: true,
      parseTagValue: false, // "42" stays a string, quoted ETags stay as they are
      processEntities: true,
      entityDecoder,
      isArray: (name: string) => name === "response" || name === "propstat" || name === "href" || name === "privilege" || name === "comp",
    }).parse(xml);
  };
}

export type DavXmlErrorCode = "notMultistatus" | "timeRangeUtc";

export class DavXmlError extends CodedError<DavXmlErrorCode> {
  constructor(code: DavXmlErrorCode, message: string, args: readonly CodedErrorArg[] = []) {
    super(code, message, args);
    this.name = "DavXmlError";
  }
}

export interface PropStat { status: number; props: Record<string, unknown> }
export interface MsResponse { href: string; status?: number; propstats: PropStat[]; props: Record<string, unknown> }
export interface Multistatus { responses: MsResponse[]; syncToken?: string }

function lowerKeys(o: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!isRecord(o)) return out;
  for (const [k, v] of Object.entries(o)) out[k.toLowerCase()] = v;
  return out;
}

export function statusCode(s: string | undefined): number | undefined {
  if (!s) return undefined;
  const m = /\b(\d{3})\b/.exec(s);
  return m ? Number(m[1]) : undefined;
}

export function textOf(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v === "string") return v;
  if (Array.isArray(v)) return textOf(v[0]);
  if (typeof v === "number" || typeof v === "boolean" || typeof v === "bigint") return String(v);
  if (typeof v === "object") {
    const t = (v as Record<string, unknown>)["#text"];
    return t === undefined ? "" : (textOf(t) ?? "");
  }
  return undefined;
}

export function hrefsOf(v: unknown): string[] {
  if (!v || typeof v !== "object") return [];
  const h = (v as Record<string, unknown>)["href"];
  if (h === undefined) return [];
  const arr: unknown[] = Array.isArray(h) ? h : [h];
  return arr.map((x) => textOf(x)).filter((x): x is string => typeof x === "string" && x.length > 0);
}

export function hasChild(v: unknown, name: string): boolean {
  if (!v || typeof v !== "object") return false;
  return Object.keys(v).some((k) => k.toLowerCase() === name.toLowerCase());
}

/** Length and start of a body, so an empty one and an HTML error page look different in a message. */
function describeBody(xml: string): string {
  if (xml === "") return "the body is empty";
  const start = redactUrlCredentials(xml.replace(/\s+/g, " ").trim()).slice(0, 160);
  return `${xml.length} characters, starts with: ${start}`;
}

/** `source` names the request whose answer is parsed (method and URL); it is part of the error text. A missing root is an
 *  error, an empty one (also self-closing) is the regular answer for an empty collection. */
export function parseMultistatus(parseXml: XmlParse, xml: string, source?: string): Multistatus {
  const doc = parseXml(xml);
  const root = isRecord(doc) ? doc["multistatus"] : undefined;
  if (root === undefined) {
    const where = source === undefined ? "" : redactUrlCredentials(source);
    const body = describeBody(xml);
    throw new DavXmlError("notMultistatus", `Response${where === "" ? "" : ` to ${where}`} is not a DAV:multistatus (${body})`, [where, body]);
  }
  const ms: Record<string, unknown> = isRecord(root) ? root : {};
  const responses: MsResponse[] = [];
  for (const r of (ms["response"] as unknown[] | undefined) ?? []) {
    const rr: Record<string, unknown> = isRecord(r) ? r : {};
    const href = textOf(rr["href"]) ?? "";
    const propstats: PropStat[] = [];
    const merged: Record<string, unknown> = {};
    for (const ps of (rr["propstat"] as unknown[] | undefined) ?? []) {
      const p: Record<string, unknown> = isRecord(ps) ? ps : {};
      const status = statusCode(textOf(p["status"])) ?? 0;
      const props = lowerKeys(p["prop"]);
      propstats.push({ status, props });
      if (status >= 200 && status < 300) Object.assign(merged, props);
    }
    const status = statusCode(textOf(rr["status"]));
    responses.push({ href, ...(status === undefined ? {} : { status }), propstats, props: merged });
  }
  const syncToken = textOf(ms["sync-token"]);
  return { responses, ...(syncToken ? { syncToken } : {}) };
}

export const DAV_NS = {
  dav: "DAV:",
  caldav: "urn:ietf:params:xml:ns:caldav",
  carddav: "urn:ietf:params:xml:ns:carddav",
  cs: "http://calendarserver.org/ns/",
  ical: "http://apple.com/ns/ical/",
} as const;

const XMLNS = `xmlns:d="${DAV_NS.dav}" xmlns:c="${DAV_NS.caldav}" xmlns:cr="${DAV_NS.carddav}" xmlns:cs="${DAV_NS.cs}" xmlns:ical="${DAV_NS.ical}"`;
const HEAD = `<?xml version="1.0" encoding="utf-8"?>`;

/** Property names are written as they are (`d:getetag`): pass constants, not foreign text. */
const propTags = (props: string[]) => props.map((p) => `<${p}/>`).join("");
const hrefTags = (hrefs: string[]) => hrefs.map((h) => `<d:href>${escapeHtmlAttr(h)}</d:href>`).join("");

export function propfindBody(props: string[]): string {
  return `${HEAD}<d:propfind ${XMLNS}><d:prop>${propTags(props)}</d:prop></d:propfind>`;
}

export function syncCollectionBody(syncToken: string | undefined, props: string[] = ["d:getetag"]): string {
  return `${HEAD}<d:sync-collection ${XMLNS}><d:sync-token>${syncToken ? escapeHtmlAttr(syncToken) : ""}</d:sync-token><d:sync-level>1</d:sync-level><d:prop>${propTags(props)}</d:prop></d:sync-collection>`;
}

export function calendarMultigetBody(hrefs: string[]): string {
  return `${HEAD}<c:calendar-multiget ${XMLNS}><d:prop><d:getetag/><c:calendar-data/></d:prop>${hrefTags(hrefs)}</c:calendar-multiget>`;
}

export function addressbookMultigetBody(hrefs: string[]): string {
  return `${HEAD}<cr:addressbook-multiget ${XMLNS}><d:prop><d:getetag/><cr:address-data/></d:prop>${hrefTags(hrefs)}</cr:addressbook-multiget>`;
}

const TIME_RANGE_TS = /^\d{8}T\d{6}Z$/;

export function calendarQueryBody(range?: { start: string; end: string }): string {
  if (range && (!TIME_RANGE_TS.test(range.start) || !TIME_RANGE_TS.test(range.end))) {
    throw new DavXmlError("timeRangeUtc", "time-range expects UTC timestamps YYYYMMDDTHHMMSSZ");
  }
  const tr = range ? `<c:time-range start="${range.start}" end="${range.end}"/>` : "";
  return `${HEAD}<c:calendar-query ${XMLNS}><d:prop><d:getetag/></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT">${tr}</c:comp-filter></c:comp-filter></c:filter></c:calendar-query>`;
}
