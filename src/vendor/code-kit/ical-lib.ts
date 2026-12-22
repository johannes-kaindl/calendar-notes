// vendored from code-kit@0.131.1, src/ts/pure/ical-lib.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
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

/** Where the value of a line longer than the limit starts, following the walk of `ical.js` 2.2.1 (`parse._parseParameters`):
 *  a quote opens only right behind the `=` of a parameter, and a `;` in front of the `:` starts the next one. `false`: not within
 *  the limit. `multi` are the parameters whose quoted values continue with `,"`. */
function parametersWithinLimit(line: string, multi: readonly string[]): boolean {
  const colon = line.indexOf(":");
  const semi = line.indexOf(";");
  if (semi === -1 || (colon !== -1 && colon < semi)) return true; // no parameters
  if (semi > MAX_PARAMETER_CHARS) return false;
  const head = line.slice(0, MAX_PARAMETER_CHARS + 1);
  let start = semi;
  let pos = semi;
  for (;;) {
    const eq = head.indexOf("=", pos + 1);
    if (eq === -1) return false;
    let from = eq + 1;
    const quoted = head.charAt(from) === '"';
    if (quoted) {
      from = head.indexOf('"', eq + 2);
      if (multi.includes(head.slice(start + 1, eq).toLowerCase())) {
        while (from !== -1 && head.charAt(from + 1) === "," && head.charAt(from + 2) === '"') from = head.indexOf('"', from + 3);
      }
      if (from === -1) return false;
    }
    const next = head.indexOf(";", from);
    const value = head.indexOf(":", from);
    if (value !== -1 && (next === -1 || next > value)) return true;
    if (next === -1) return false;
    start = next;
    pos = quoted ? from : next;
  }
}

/** Unfolds like `ical.js` and measures the parameter part of every line. */
function linesWithinLimit(text: string): boolean {
  let multi: readonly string[] | undefined;
  let parts: string[] = [];
  const fits = (): boolean => {
    const line = parts.join("");
    if (multi === undefined && /^\s*BEGIN:/i.test(line)) {
      multi = /:vcard\s*$/i.test(line) ? ["type"] : ["member", "delegated-to", "delegated-from"];
    }
    return line.length <= MAX_PARAMETER_CHARS || parametersWithinLimit(line, multi ?? []);
  };
  for (const raw of text.split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (line.startsWith(" ") || line.startsWith("\t")) {
      parts.push(line.slice(1));
      continue;
    }
    if (!fits()) return false;
    parts = [line];
  }
  return fits();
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

/** Parses `text` into its root component. `ical.js` errors quote the broken line, so they are replaced. Refuses more than 10 Mi characters
 *  and a line whose parameters are longer than 4 KiB. */
export function parseRoot(lib: IcalLib, text: string, code: "notVcalendar" | "notVcard"): IcalComponent {
  const fail = (): IcalError => new IcalError(code, code === "notVcard" ? "Not a VCARD" : "Not a VCALENDAR");
  if (text.length > MAX_INPUT_CHARS || !linesWithinLimit(text)) throw fail();
  let jcal: unknown;
  try {
    jcal = lib.parse(text);
  } catch {
    throw fail();
  }
  if (!Array.isArray(jcal)) throw fail();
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
