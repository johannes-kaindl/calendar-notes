// vendored from code-kit@0.140.0, src/ts/pure/vcard.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Reading, changing and creating vCards (3.0 and 4.0).
 *
 *  `createVcard(ICAL)` returns the functions; the library is injected (see `ical-lib`). A mutation keeps what it does not touch
 *  (unknown properties, the version) and sets `REV`.
 *
 *  Origin: obsidian-kit `apps/calendar-notes/core/vcard/{contact,mutate}.ts` (Welle 48). Pure, no I/O. */
import {
  addProperty, addValue, IcalError, lineValue, newComponent, newProperty, parseRoot, readable, removeOne, setTextValue, textValue,
  type IcalComponent, type IcalLib, type IcalProperty,
} from "./ical-lib";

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

export function createVcard(lib: IcalLib) {
  function card(vcf: string): IcalComponent {
    const root = parseRoot(lib, versionFirst(vcf), "notVcard");
    if (root.name !== "vcard") throw new IcalError("notVcard", "Not a VCARD");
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

    applyContactMutation: (vcf: string, m: ContactMutation, opts: { now: Date } = { now: new Date() }): string => readable("notVcard", () => {
      const root = card(vcf);
      const version = asText(root.getFirstPropertyValue("version") ?? "3.0");
      switch (m.kind) {
        case "fn": setTextValue(root, "fn", m.fn); break;
        case "n":
          root.removeAllProperties("n");
          structured(root, "n", nameParts(m.n));
          break;
        case "org":
          root.removeAllProperties("org");
          if (m.org && m.org.length > 0) structured(root, "org", m.org);
          break;
        case "title": setTextValue(root, "title", m.title); break;
        case "note": setTextValue(root, "note", m.note); break;
        // `ical.js` writes the compact form itself; removing the hyphens here turned `--04-15` (no year) into the year 415.
        case "bday": setOrRemove(root, "bday", m.bday === null ? null : lineValue(m.bday, "bday")); break;
        case "setEmail": upsertTyped(root, "email", m.index, m.value, m.types, version); break;
        case "removeEmail": removeTyped(root, "email", m.index); break;
        case "setTel": upsertTyped(root, "tel", m.index, m.value, m.types, version); break;
        case "removeTel": removeTyped(root, "tel", m.index); break;
      }
      setOrRemove(root, "rev", revNow(opts.now, version));
      return root.toString();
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
