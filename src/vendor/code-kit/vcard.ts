// vendored from code-kit@0.152.0, src/ts/pure/vcard.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Reading, changing and creating vCards (3.0 and 4.0).
 *
 *  `createVcard(ICAL)` returns the functions; the library is injected (see `ical-lib`). A mutation keeps what it does not touch, down to
 *  the spelling of the line (`kept-spelling`), and sets `REV`. Of several companies, titles or notes it changes the first, the one that is read.
 *
 *  Origin: obsidian-kit `apps/calendar-notes/core/vcard/{contact,mutate}.ts` (Welle 48). Pure, no I/O. */
import {
  addProperty, addValue, IcalError, lineValue, newComponent, newProperty, parseRoot, readable, removeOne, setTextValue, textValue,
  type IcalComponent, type IcalLib, type IcalProperty,
} from "./ical-lib";
import { keepSpelling } from "./kept-spelling";

export interface Typed { value: string; types: string[]; pref: boolean }
export interface PostalAddress { types: string[]; street?: string; city?: string; zip?: string; region?: string; country?: string; pobox?: string; ext?: string; pref: boolean }
export interface ContactData {
  uid: string; version: "3.0" | "4.0"; fn: string;
  n?: { family?: string; given?: string; additional?: string; prefix?: string; suffix?: string };
  nickname?: string; org?: string[]; title?: string; role?: string;
  emails: Typed[]; tels: Typed[]; urls: Typed[]; adrs: PostalAddress[];
  bday?: string; note?: string; photo?: { mediaType?: string; data?: string; uri?: string }; categories: string[]; rev?: string;
}

export type ContactMutation =
  | { kind: "fn"; fn: string }
  | { kind: "n"; n: NonNullable<ContactData["n"]> }
  | { kind: "org"; org: string[] | null }
  | { kind: "title"; title: string | null }
  | { kind: "setEmail"; index: number | "new"; value: string; types?: string[] }
  | { kind: "removeEmail"; index: number }
  | { kind: "setTel"; index: number | "new"; value: string; types?: string[] }
  | { kind: "removeTel"; index: number }
  | { kind: "note"; note: string | null }
  | { kind: "bday"; bday: string | null };

export interface NewContact { uid: string; fn: string; n?: ContactData["n"]; email?: string; tel?: string; org?: string }

export function normalizeDate(s: string): string {
  const m = /^(\d{4})-?(\d{2})-?(\d{2})/.exec(s);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : s;
}

export function primaryEmail(c: ContactData): string | undefined {
  return (c.emails.find((e) => e.pref) ?? c.emails[0])?.value;
}

export function primaryTel(c: ContactData, kind?: "cell" | "home" | "work"): string | undefined {
  const pool = kind ? c.tels.filter((t) => t.types.includes(kind)) : c.tels;
  return (pool.find((t) => t.pref) ?? pool[0])?.value;
}

/** One line out of a postal address: `street, zip city, region, country`; empty parts are left out. `pobox` and `ext` are not used.
 *  Origin: obsidian-kit `apps/calendar-notes/core/mirror/fields.ts` (Welle 48). */
export function formatAddress(a: PostalAddress): string {
  const cityLine = [a.zip, a.city].filter((x) => x && x.length).join(" ");
  return [a.street, cityLine, a.region, a.country].filter((x): x is string => !!x && x.length > 0).join(", ");
}

const asText = (v: unknown): string => String((v as string | null | undefined) ?? "");

function typeList(p: IcalProperty): string[] {
  const raw = p.getParameter("type");
  return (Array.isArray(raw) ? raw : raw ? [raw] : []).map((t) => asText(t));
}

function typesOf(p: IcalProperty): { types: string[]; pref: boolean } {
  const list = typeList(p).map((t) => t.toLowerCase());
  const pref = list.includes("pref") || asText(p.getParameter("pref")) === "1";
  return { types: list.filter((t) => t !== "pref"), pref };
}

function typed(p: IcalProperty, strip?: RegExp): Typed {
  const value = asText(p.getFirstValue());
  return { value: strip ? value.replace(strip, "") : value, ...typesOf(p) };
}

function clean<T extends object>(o: T): T {
  for (const k of Object.keys(o) as (keyof T)[]) if (o[k] === undefined || o[k] === "") delete o[k];
  return o;
}

function structuredParts(v: unknown): string[] {
  const arr: unknown[] = Array.isArray(v) ? v : [v];
  return arr.map((x) => (Array.isArray(x) ? x.join(" ") : asText(x)));
}

const parameter = (p: IcalProperty, name: string): string => {
  const v = p.getParameter(name);
  return asText(Array.isArray(v) ? v[0] : v).toLowerCase();
};

/** `ical.js` takes a card for 4.0 until it meets `VERSION`; 3.0 does not require that line to come first. */
function versionFirst(vcf: string): string {
  const lines = vcf.split(/\r\n|\n/);
  const begin = lines.findIndex((l) => l.toUpperCase() === "BEGIN:VCARD");
  const at = lines.findIndex((l) => /^VERSION[;:]/i.test(l));
  if (begin === -1 || at <= begin + 1) return vcf;
  lines.splice(begin + 1, 0, ...lines.splice(at, 1));
  return lines.join("\r\n");
}

/** Lines whose value is one text, a list of texts, an address or a place: no `;` in them is masked for a reason. Servers mask it in addresses too (Radicale: `PHOTO:data:image/png\;base64\,…`). Not here: the
 *  structured ones ({@link readParts}), and what `ical.js` does not know and hands through as it stands (`X-…`). */
const TEXT_LINE = new RegExp(`^(?:[a-z0-9-]+\\.)?(?:${[
  "FN|NICKNAME|NOTE|TITLE|ROLE|CATEGORIES|LABEL|EMAIL|TEL|MAILER|PRODID|SORT-STRING|CLASS|UID|KIND|RELATED|XML|TZ|GEO",
  "URL|PHOTO|LOGO|SOUND|KEY|IMPP|SOURCE|MEMBER|FBURL|CALURI|CALADRURI",
].join("|")})[;:]`, "i");

/** Where the value of an unfolded line starts; the end of the line when no `:` stands outside quotes. */
function valueStart(line: string): number {
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line.charAt(i);
    if (c === '"') quoted = !quoted;
    else if (c === ":" && !quoted) return i + 1;
  }
  return line.length;
}

/** RFC 2426 demands `\;` in a text and RFC 6350 allows it. `ical.js` 2.2.1 resolves it only in the values it takes apart at `;`: anywhere else it kept the backslash as text and wrote it back doubled, so every other
 *  device showed it from then on. */
function plainSemicolons(vcf: string): string {
  if (!/\\(?:\r?\n[ \t])*;/.test(vcf)) return vcf;
  return vcf.replace(/\r?\n[ \t]/g, "").split("\n").map((line) => {
    if (!line.includes("\\;") || !TEXT_LINE.test(line)) return line;
    const at = valueStart(line);
    return line.slice(0, at) + line.slice(at).replace(/\\[^]/g, (pair) => (pair === "\\;" ? ";" : pair));
  }).join("\n");
}

/** What `ical.js` takes apart: at `;` and the parts at `,`, at `;` only (the second group in vCard 4.0 only, in 3.0 it does not know them), and lists at `,`. */
const PARTED_LINE = /^(?:[a-z0-9-]+\.)?(?:(N|ADR)|(ORG)|(GENDER|CLIENTPIDMAP)|(NICKNAME|CATEGORIES))[;:]/i;
/** `value` in the pieces `by` parts, not at a masked one; the pieces stay as written. */
function piecesOf(value: string, by: string): string[] {
  const out: string[] = [];
  let from = 0;
  for (let i = 0; i < value.length; i++) {
    if (value.charAt(i) === "\\") i++;
    else if (value.charAt(i) === by) { out.push(value.slice(from, i)); from = i + 1; }
  }
  return [...out, value.slice(from)];
}
const unmasked = (piece: string): string => piece.replace(/\\([\\;,nN])/g, (_pair, c: string) => (c === "n" || c === "N" ? "\n" : c));

/** The lines whose value `ical.js` takes for a date. In vCard 3.0 it does so even with `VALUE=text`, and what is no date (`BDAY:around 1980`) throws when it is read: the whole contact was unreadable for it. */
const DATE_LINE = /^(?:[a-z0-9-]+\.)?(BDAY|REV)[;:]/i;
function readsAsDate(property: ReturnType<IcalComponent["getAllProperties"]>[number]): boolean {
  try { property.getFirstValue(); return true; } catch { return false; }
}

/** Three things `ical.js` 2.2.1 gets wrong are read here from the line itself. It takes `\\;` and `\\,` (a masked backslash, then a separator) for a masked separator, so company and department became one, and street and
 *  city. It writes a value with one part (`ORG:Vogel\; Roth`) with its `;` unmasked: two parts from then on. And it makes parts of a list in a value with one part (`N:Muster, Eva`). `text` is what `root` was read from,
 *  unfolded; the lines and the fields of a name stand in the same order. A date that is none becomes a text ({@link DATE_LINE}). */
function readParts(root: IcalComponent, text: string): void {
  const older = asText(root.getFirstPropertyValue("version") ?? "") === "3.0";
  const fields = new Map<string, { at: number; list: ReturnType<IcalComponent["getAllProperties"]> }>();
  let depth = 0;
  for (const line of text.split(/\r?\n/)) {
    if (/^BEGIN:/i.test(line)) depth++;
    else if (/^END:/i.test(line)) depth--;
    const date = depth === 1 ? DATE_LINE.exec(line) : null;
    const m = depth === 1 ? date ?? PARTED_LINE.exec(line) : null;
    if (m === null || (older && m[3] !== undefined)) continue;
    const name = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? "").toLowerCase();
    const field = fields.get(name) ?? { at: 0, list: root.getAllProperties(name) };
    fields.set(name, field);
    const property = field.list[field.at++];
    const value = line.slice(valueStart(line));
    if (property === undefined) continue;
    if (date !== null) {
      if (!readsAsDate(property)) { property.resetType("text"); property.setValue(unmasked(value)); }
    } else if (m[4] !== undefined) {
      if (value.includes("\\\\,")) property.setValues(piecesOf(value, ",").map(unmasked));
    } else if (/\\;|\\\\,/.test(value) || (m[1] !== undefined && value.includes(",") && !value.includes(";"))) {
      property.setValue(piecesOf(value, ";").map((part) => {
        const items = m[1] !== undefined ? piecesOf(part, ",").map(unmasked) : [unmasked(part)];
        return items.length > 1 ? items : items[0] ?? "";
      }));
    }
  }
}

export function createVcard(lib: IcalLib) {
  function card(vcf: string): IcalComponent {
    const text = plainSemicolons(vcf);
    const root = parseRoot(lib, versionFirst(text), "notVcard");
    if (root.name !== "vcard") throw new IcalError("notVcard", "Not a VCARD");
    readParts(root, text.replace(/\r?\n[ \t]/g, ""));
    return root;
  }

  function read(root: IcalComponent): ContactData {
    const str = (n: string): string | undefined => {
      const v = root.getFirstPropertyValue(n);
      return v === null || v === undefined ? undefined : asText(v);
    };
    const c: ContactData = {
      uid: str("uid") ?? "", version: str("version") === "4.0" ? "4.0" : "3.0", fn: str("fn") ?? "",
      emails: [], tels: [], urls: [], adrs: [], categories: [],
    };
    const nProp = root.getFirstProperty("n");
    if (nProp) {
      const [family, given, additional, prefix, suffix] = structuredParts(nProp.getValues()[0]);
      c.n = clean({ family, given, additional, prefix, suffix });
    }
    const nick = str("nickname");
    if (nick) c.nickname = nick;
    const orgProp = root.getFirstProperty("org");
    if (orgProp) {
      const org = orgProp.getValues()[0];
      c.org = (Array.isArray(org) ? (org as unknown[]) : [org]).map((x) => String(x as string)).filter((s) => s.length > 0);
    }
    const title = str("title");
    if (title) c.title = title;
    const role = str("role");
    if (role) c.role = role;
    for (const p of root.getAllProperties("email")) c.emails.push(typed(p, /^mailto:/i));
    for (const p of root.getAllProperties("tel")) c.tels.push(typed(p, /^tel:/i));
    for (const p of root.getAllProperties("url")) c.urls.push(typed(p));
    for (const p of root.getAllProperties("adr")) {
      const [pobox, ext, street, city, region, zip, country] = structuredParts(p.getValues()[0]);
      c.adrs.push(clean({ ...typesOf(p), pobox, ext, street, city, region, zip, country }));
    }
    const bday = str("bday");
    if (bday) c.bday = normalizeDate(bday);
    const note = str("note");
    if (note) c.note = note;
    for (const p of root.getAllProperties("categories")) for (const v of p.getValues()) c.categories.push(String(v));
    const photo = root.getFirstProperty("photo");
    if (photo) {
      const val = asText(photo.getFirstValue());
      const enc = parameter(photo, "encoding");
      const type = parameter(photo, "type");
      if (val.startsWith("data:")) {
        const m = /^data:([^;]+);base64,(.*)$/s.exec(val);
        c.photo = m ? { mediaType: m[1], data: m[2] } : { uri: val };
      } else if (enc === "b" || enc === "base64") {
        c.photo = clean({ mediaType: type ? `image/${type}` : undefined, data: val });
      } else {
        c.photo = { uri: val };
      }
    }
    const rev = str("rev");
    if (rev) {
      const m = /^(\d{4})-?(\d{2})-?(\d{2})T(\d{2}):?(\d{2}):?(\d{2})Z?$/.exec(rev);
      c.rev = m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z` : rev;
    }
    return c;
  }

  function setOrRemove(root: IcalComponent, name: string, value: string | null): void {
    root.removeAllProperties(name);
    if (value !== null && value !== "") addValue(root, name, value);
  }

  function revNow(now: Date, version: string): string {
    const iso = now.toISOString().replace(/\.\d{3}Z$/, "Z");
    return version === "4.0" ? iso.replace(/[-:]/g, "") : iso;
  }

  /** A preference mark (`TYPE=PREF`) survives new types: the read side reports it as `pref`, not as a type. */
  function setTypes(p: IcalProperty, types: string[] | undefined, version: string): void {
    if (!types) return;
    const pref = typeList(p).filter((t) => t.toLowerCase() === "pref");
    p.removeParameter("type");
    const next = types.filter((t) => t.toLowerCase() !== "pref").map((t) => {
      // A type is a token: `ical.js` reads a `,` as two types and breaks a quoted one in a list.
      if (/[,;:"]/.test(t)) throw new IcalError("invalidValue", "Not a vCard type", ["type"]);
      return lineValue(version === "4.0" ? t.toLowerCase() : t.toUpperCase(), "type");
    });
    const norm = [...next, ...pref];
    if (norm.length === 0) return;
    p.setParameter("type", norm.length === 1 ? norm.join("") : norm);
  }

  function upsertTyped(root: IcalComponent, name: "email" | "tel", index: number | "new", value: string, types: string[] | undefined, version: string): void {
    lineValue(value, name);
    // The `phone-number` value of 3.0 drops every backslash when it is read.
    if (name === "tel" && version !== "4.0" && value.includes("\\")) throw new IcalError("invalidValue", "Backslash in tel", ["tel"]);
    const wire = name === "tel" && version === "4.0" && !value.startsWith("tel:") ? `tel:${value}` : value;
    const existing = index === "new" ? undefined : root.getAllProperties(name)[index];
    const p = existing ?? newProperty(lib, name, root);
    p.setValue(wire);
    setTypes(p, types, version);
    if (!existing) addProperty(root, p);
  }

  function removeTyped(root: IcalComponent, name: "email" | "tel", index: number): void {
    const p = root.getAllProperties(name)[index];
    if (p) removeOne(root, p);
  }

  /** Changes the first property of that name, the one {@link read} takes; further ones are other values, not its old ones. */
  function setFirstText(root: IcalComponent, name: "title" | "note", value: string | null): void {
    const [first, ...rest] = root.getAllProperties(name);
    if (rest.length === 0 || first === undefined) { setTextValue(root, name, value); return; }
    const text = textValue(value ?? "");
    if (text === "") { removeOne(root, first); return; }
    if (asText(first.getFirstValue()) === text) return;
    for (const param of ["altrep", "encoding", "charset"]) first.removeParameter(param);
    first.setValue(text);
  }

  /** The company the card is read with; its group and its other parameters stay. */
  function setOrg(root: IcalComponent, org: string[] | null): void {
    const first = root.getFirstProperty("org");
    if (!org || org.length === 0) {
      if (first) removeOne(root, first);
    } else if (first) {
      first.removeParameter("sort-as");
      first.setValue(org.map(textValue));
    } else structured(root, "org", org);
  }

  /** A structured value (N, ORG): one property whose single value is the list of its parts. */
  function structured(root: IcalComponent, name: "n" | "org", parts: string[]): void {
    const p = newProperty(lib, name, root);
    // ORG as a list even with one part: a single string is written with its `;` unescaped.
    if (name === "org") p.setValue(parts.map(textValue));
    else p.setValues([parts.map(textValue)]);
    addProperty(root, p);
  }

  const nameParts = (n: NonNullable<ContactData["n"]>): string[] => [n.family ?? "", n.given ?? "", n.additional ?? "", n.prefix ?? "", n.suffix ?? ""];

  return {
    parseContact: (vcf: string): ContactData => {
      const root = card(vcf);
      return readable("notVcard", () => read(root));
    },

    /** The card as the library writes it back, with nothing changed: it spells some lines anew (`\N`, `\;`, the case of a name). A mutation keeps the lines it does not touch as they are. */
    rewriteContact: (vcf: string): string => readable("notVcard", () => card(vcf).toString()),

    applyContactMutation: (vcf: string, m: ContactMutation, opts: { now: Date } = { now: new Date() }): string => readable("notVcard", () => {
      const root = card(vcf);
      const version = asText(root.getFirstPropertyValue("version") ?? "3.0");
      switch (m.kind) {
        case "fn": setTextValue(root, "fn", m.fn); break;
        case "n":
          root.removeAllProperties("n");
          structured(root, "n", nameParts(m.n));
          break;
        case "org": setOrg(root, m.org); break;
        case "title": setFirstText(root, "title", m.title); break;
        case "note": setFirstText(root, "note", m.note); break;
        // `ical.js` writes the compact form itself; removing the hyphens here turned `--04-15` (no year) into the year 415.
        case "bday": setOrRemove(root, "bday", m.bday === null ? null : lineValue(m.bday, "bday")); break;
        case "setEmail": upsertTyped(root, "email", m.index, m.value, m.types, version); break;
        case "removeEmail": removeTyped(root, "email", m.index); break;
        case "setTel": upsertTyped(root, "tel", m.index, m.value, m.types, version); break;
        case "removeTel": removeTyped(root, "tel", m.index); break;
      }
      setOrRemove(root, "rev", revNow(opts.now, version));
      return keepSpelling(versionFirst(vcf), root.toString(), (text) => card(text).toString());
    }),

    newContactVcf: (c: NewContact, opts: { now: Date; version?: "3.0" | "4.0" }): string => {
      const version = opts.version ?? "3.0";
      const root = newComponent(lib, "vcard");
      addValue(root, "version", version);
      addValue(root, "uid", textValue(c.uid));
      addValue(root, "fn", textValue(c.fn));
      if (c.n) structured(root, "n", nameParts(c.n));
      if (c.org) structured(root, "org", [c.org]);
      if (c.email) upsertTyped(root, "email", "new", c.email, undefined, version);
      if (c.tel) upsertTyped(root, "tel", "new", c.tel, ["cell"], version);
      addValue(root, "rev", revNow(opts.now, version));
      return root.toString();
    },
  };
}
