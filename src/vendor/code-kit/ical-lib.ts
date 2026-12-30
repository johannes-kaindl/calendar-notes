// vendored from code-kit@0.152.0, src/ts/pure/ical-lib.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** The part of `ical.js` that `ical`, `ical-write` and `vcard` use, written down as types, plus the error those modules throw.
 *
 *  **The library is injected** (the kit has no npm dependency): the host passes its `ical.js` default export (`ICAL`) to the
 *  `create…` functions. Measured against `ical.js` 2.2.1.
 *
 *  Calendar and address data are foreign input. No error of these modules quotes a line of the input (`ical.js` puts the
 *  broken line into its own message).
 *
 *  Origin: obsidian-kit `apps/calendar-notes/core/{ical,vcard,errors}.ts` (Welle 48). Pure, no I/O. */
import { CodedError, type CodedErrorArg } from "./coded-error";

export interface IcalTime {
  isDate: boolean;
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  zone?: unknown;
  toString(): string;
  toJSDate(): Date;
}

export interface IcalProperty {
  getFirstValue(): unknown;
  getValues(): unknown[];
  getParameter(name: string): unknown;
  setParameter(name: string, value: string | string[]): void;
  removeParameter(name: string): void;
  setValue(value: unknown): void;
  setValues(values: unknown[]): void;
  resetType(type: string): void;
  toICALString(): string;
}

export interface IcalComponent {
  name: string;
  getFirstProperty(name?: string): IcalProperty | null;
  getAllProperties(name?: string): IcalProperty[];
  getFirstPropertyValue(name?: string): unknown;
  getAllSubcomponents(name?: string): IcalComponent[];
  addSubcomponent(component: never): unknown;
  addProperty(property: never): unknown;
  addPropertyWithValue(name: string, value: never): unknown;
  removeProperty(property: never): boolean;
  removeAllProperties(name?: string): boolean;
  toString(): string;
}

/** An RRULE value, as far as moving a series needs it. */
export interface IcalRecur {
  until?: IcalTime | null;
  parts: Record<string, unknown>;
}

/** Private in the types of `ical.js`: the method every step of a rule passes, on which `eventOccursWithin` hangs its limit. */
export interface IcalRecurIterator {
  check_contracting_rules?: () => boolean;
}

export interface IcalEvent {
  uid: string;
  summary: string;
  startDate: IcalTime;
  endDate: IcalTime;
  isRecurring(): boolean;
  iterator(): { next(): IcalTime | null | undefined };
}

export interface IcalLib {
  parse(input: string): unknown;
  Component: new (jcal: never) => IcalComponent;
  Property: new (name: string, parent?: never) => IcalProperty;
  Event: new (component: never, options?: never) => IcalEvent;
  RecurIterator: { prototype: object };
  Time: {
    fromData(data: { year: number; month: number; day: number; hour?: number; minute?: number; second?: number; isDate: boolean }, zone?: never): IcalTime;
    fromJSDate(date: Date, useUtc: boolean): IcalTime;
  };
  Timezone: {
    new (data: { tzid: string }): unknown;
    utcTimezone: unknown;
  };
  Duration: { fromString(text: string): unknown };
}

export type IcalErrorCode =
  | "notVcalendar"
  | "notVcard"
  | "notVevent"
  | "notVtodo"
  | "invalidIsoDate"
  | "invalidValue"
  | "alarmInvalid";

export class IcalError extends CodedError<IcalErrorCode> {
  constructor(code: IcalErrorCode, message: string, args: readonly CodedErrorArg[] = []) {
    super(code, message, args);
    this.name = "IcalError";
  }
}

// The members of IcalComponent/IcalLib that take another library object are typed `never` so that the real classes are assignable;
// these casts are the one place that hands such an object back in.
export const newComponent = (lib: IcalLib, jcalOrName: unknown): IcalComponent => new lib.Component(jcalOrName as never);
export const newProperty = (lib: IcalLib, name: string, parent: IcalComponent): IcalProperty => new lib.Property(name, parent as never);
export const addProperty = (c: IcalComponent, p: IcalProperty): void => void c.addProperty(p as never);
export const addValue = (c: IcalComponent, name: string, value: unknown): void => void c.addPropertyWithValue(name, value as never);
export const addChild = (c: IcalComponent, child: IcalComponent): void => void c.addSubcomponent(child as never);
export const removeOne = (c: IcalComponent, p: IcalProperty): void => void c.removeProperty(p as never);

/** Longest text the modules read, in characters (UTF-16 code units, so up to 30 MiB of UTF-8), not bytes. */
const MAX_INPUT_CHARS = 10 * 1024 * 1024;
/** Longest parameter part of an unfolded line (everything before the `:` that starts the value). `ical.js` searches the rest of
 *  the line anew for every parameter, so its time grows with the square of this part (6 MiB: 34 s). */
const MAX_PARAMETER_CHARS = 4096;

/** The `:` that starts the value of a line, following the walk of `ical.js` 2.2.1 (`parse._parseParameters`): a quote opens only
 *  right behind the `=` of a parameter, and a `;` in front of the `:` starts the next one. -1: none within the first
 *  {@link MAX_PARAMETER_CHARS}. `multi` are the parameters whose quoted values continue with `,"`, `seen` is told where the value
 *  of every parameter stands. */
function valueColon(line: string, multi: readonly string[], seen?: (name: string, from: number, to: number) => void): number {
  const colon = line.indexOf(":");
  const semi = line.indexOf(";");
  if (semi === -1 || (colon !== -1 && colon < semi)) return colon; // no parameters
  if (semi > MAX_PARAMETER_CHARS) return -1;
  const head = line.slice(0, MAX_PARAMETER_CHARS + 1);
  let start = semi;
  let pos = semi;
  for (;;) {
    const eq = head.indexOf("=", pos + 1);
    if (eq === -1) return -1;
    const name = head.slice(start + 1, eq).toLowerCase();
    let from = eq + 1;
    const quoted = head.charAt(from) === '"';
    if (quoted) {
      from = head.indexOf('"', eq + 2);
      if (multi.includes(name)) {
        while (from !== -1 && head.charAt(from + 1) === "," && head.charAt(from + 2) === '"') from = head.indexOf('"', from + 3);
      }
      if (from === -1) return -1;
    }
    const next = head.indexOf(";", from);
    const value = head.indexOf(":", from);
    if (value !== -1 && (next === -1 || next > value)) {
      seen?.(name, eq + 1, quoted ? from + 1 : value);
      return value;
    }
    if (next === -1) return -1;
    seen?.(name, eq + 1, quoted ? from + 1 : next);
    start = next;
    pos = quoted ? from : next;
  }
}

/** A logical line: its text and the pieces it was folded into, each with the place where it starts in the input. */
interface Line {
  text: string;
  pieces: readonly { at: number; length: number }[];
  vcard: boolean;
}

/** Unfolds like `ical.js` and hands every logical line to `use`, until it says `false`. */
function eachLine(text: string, use: (line: Line) => boolean): boolean {
  let vcard: boolean | undefined;
  let parts: string[] = [];
  let pieces: { at: number; length: number }[] = [];
  const done = (): boolean => {
    const line = parts.join("");
    if (vcard === undefined && /^\s*BEGIN:/i.test(line)) vcard = /:vcard\s*$/i.test(line);
    return use({ text: line, pieces, vcard: vcard === true });
  };
  let at = 0;
  for (const raw of text.split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (line.startsWith(" ") || line.startsWith("\t")) {
      parts.push(line.slice(1));
      pieces.push({ at: at + 1, length: line.length - 1 });
    } else {
      if (!done()) return false;
      parts = [line];
      pieces = [{ at, length: line.length }];
    }
    at += raw.length + 1;
  }
  return done();
}

const multiValued = (vcard: boolean): readonly string[] => (vcard ? ["type"] : ["member", "delegated-to", "delegated-from"]);

/** The parameter part of every line is short enough. */
const linesWithinLimit = (text: string): boolean =>
  eachLine(text, ({ text: line, vcard }) => line.length <= MAX_PARAMETER_CHARS || valueColon(line, multiValued(vcard)) !== -1);

/** `ical.js` reads `\n` in a parameter value as a line break and `\\` as one backslash, but RFC 5545 and 6868 know no escape with a
 *  backslash there: `CN="DOMAIN\nutzer"` would come back as `DOMAIN^nutzer`. So every backslash of a parameter value is read as a
 *  character the text does not hold (`mark`) and put back into the parsed object. `LABEL` of a vCard stays as it is: there `\n` is
 *  how a line break is commonly written. */
function hideBackslashes(text: string): { text: string; mark: string } {
  const none = { text, mark: "" };
  if (!text.includes("\\")) return none;
  const places: number[] = [];
  eachLine(text, ({ text: line, pieces, vcard }) => {
    if (!line.includes("\\")) return true;
    const ranges: [number, number][] = [];
    if (valueColon(line, multiValued(vcard), (name, from, to) => {
      if (!(vcard && name === "label")) ranges.push([from, to]);
    }) === -1) return true;
    let piece = 0;
    let before = 0; // characters of the line in front of the piece
    for (const [from, to] of ranges) {
      for (let i = line.indexOf("\\", from); i !== -1 && i < to; i = line.indexOf("\\", i + 1)) {
        for (let p = pieces[piece]; p !== undefined && i >= before + p.length; p = pieces[++piece]) before += p.length;
        const p = pieces[piece];
        if (p !== undefined) places.push(p.at + i - before);
      }
    }
    return true;
  });
  if (places.length === 0) return none;
  const taken = new Set(text.match(/[\ue000-\uf8ff]/g));
  let code = 0xe000;
  while (code <= 0xf8ff && taken.has(String.fromCharCode(code))) code++;
  if (code > 0xf8ff) return none;
  const mark = String.fromCharCode(code);
  let out = "";
  let done = 0;
  for (const at of places) {
    out += text.slice(done, at) + mark;
    done = at + 1;
  }
  return { text: out + text.slice(done), mark };
}

/** Puts the backslashes back into the parameter values of a jCal component and those in it. */
function restoreBackslashes(component: unknown, mark: string): void {
  // A text with several objects at the top level is a list of components.
  const open: unknown[] = typeof (component as unknown[])[0] === "string" ? [component] : [...(component as unknown[])];
  const back = (value: unknown): unknown => (typeof value === "string" ? value.split(mark).join("\\") : Array.isArray(value) ? value.map(back) : value);
  while (open.length > 0) {
    const [, properties, components] = open.pop() as [string, [string, Record<string, unknown>][], unknown[]];
    for (const [, params] of properties) for (const name of Object.keys(params)) params[name] = back(params[name]);
    for (const c of components) open.push(c);
  }
}

/** Runs `run` over foreign data: what `ical.js` throws on it (a property named `__proto__`, a date that is none) is no library
 *  error with the input in it but an `IcalError`. */
export function readable<T>(code: "notVcalendar" | "notVcard", run: () => T): T {
  try {
    return run();
  } catch (e) {
    if (e instanceof IcalError) throw e;
    throw new IcalError(code, code === "notVcard" ? "Not a readable VCARD" : "Not a readable VCALENDAR");
  }
}

/** Parses `text` into its root component. `ical.js` errors quote the broken line, so they are replaced. A backslash in a parameter value stays a backslash. Refuses
 *  more than 10 Mi characters and a line whose parameters are longer than 4 KiB. */
export function parseRoot(lib: IcalLib, text: string, code: "notVcalendar" | "notVcard"): IcalComponent {
  const fail = (): IcalError => new IcalError(code, code === "notVcard" ? "Not a VCARD" : "Not a VCALENDAR");
  if (text.length > MAX_INPUT_CHARS || !linesWithinLimit(text)) throw fail();
  const hidden = hideBackslashes(text);
  let jcal: unknown;
  try {
    jcal = lib.parse(hidden.text);
  } catch {
    throw fail();
  }
  if (!Array.isArray(jcal)) throw fail();
  if (hidden.mark !== "") restoreBackslashes(jcal, hidden.mark);
  return newComponent(lib, jcal);
}

/** A TEXT value: `ical.js` escapes `\n` but writes a `\r` raw, which a server reads as a line break. */
export const textValue = (s: string): string => s.replace(/\r\n?/g, "\n");

/** Writes a TEXT value into the first property of that name, keeping its parameters (`LANGUAGE`) and group; further ones are
 *  removed, `null` or "" removes all. A changed text drops what described the old one (`ALTREP`, `ENCODING`, `CHARSET`). */
export function setTextValue(c: IcalComponent, name: string, value: string | null): void {
  const [first, ...rest] = c.getAllProperties(name);
  if (value === null || value === "") {
    c.removeAllProperties(name);
    return;
  }
  const text = textValue(value);
  if (!first) {
    addValue(c, name, text);
    return;
  }
  for (const p of rest) removeOne(c, p);
  if (String(first.getFirstValue()) === text) return;
  for (const param of ["altrep", "encoding", "charset"]) first.removeParameter(param);
  first.setValue(text);
}

/** A value `ical.js` writes unescaped (address, URI, phone, date, parameter): a control character would start a new line. */
export function lineValue(s: string, field: string): string {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) throw new IcalError("invalidValue", `Control character in ${field}`, [field]);
  }
  return s;
}

/** An RRULE property as its value text (no `RRULE:`, no line folding). */
export const ruleText = (p: IcalProperty): string => p.toICALString().replace(/\r?\n[ \t]/g, "").replace(/^RRULE:/i, "");

export const finiteOr = <T>(value: unknown, fallback: T): number | T => {
  const n = value === null || value === undefined ? Number.NaN : Number(value);
  return Number.isFinite(n) ? n : fallback;
};
