// vendored from code-kit@0.145.0, src/ts/pure/field-diff.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Which fields differ between two states of a record, as rows `{ field, before?, after? }` for a preview table (obsidian-kit `previewFieldDiff` takes
 *  them as they are). A side without a value has no key, not `undefined` or `""`.
 *
 *  Origin (Welle 47): calendar-notes `core/commands/{contact,event,todo}-commands.ts` (`diffContactFields`, `diffEventFields`, `diffTodoFields`: a key list
 *  and a value per key) and mailstone `core/commands/diff.ts` (`diffFrontmatter`, `show`). The one real difference between them is the `patch` option.
 *  Not here: vault-retrieval's frontmatter rows, which keep raw values and unchanged keys for choosing per key.
 *  Pure, no I/O. */

export interface FieldDiffRow {
  field: string;
  before?: string;
  after?: string;
}

/** A value as the text of a table cell: a list joined with `", "`, `undefined` and `null` empty, strings, numbers and booleans as they print, anything
 *  else as JSON (`""` where JSON has nothing to say; a cycle or a `bigint` inside an object throws, as `JSON.stringify` does). */
export function fieldText(v: unknown): string {
  if (Array.isArray(v)) return v.map((x) => String(x)).join(", ");
  if (v === undefined || v === null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  // `undefined` for a function or a symbol, which the declared type of `stringify` leaves out.
  const json: string | undefined = JSON.stringify(v);
  return json ?? "";
}

export interface DiffFieldsOptions<R extends object, K extends string> {
  /** The text of one field, `undefined` for "has none". Default: {@link fieldText} of an own property, none for a missing one. */
  value?: (record: R, key: K) => string | undefined;
  /** `after` is a patch: a key it does not carry (no own property) is left as it is and has no row. Default: it is a whole state, a missing key is a removal. */
  patch?: boolean;
}

/** One row per key of `keys` (in that order) whose text differs. `before` undefined means there is no earlier record (a creation). */
export function diffFields<R extends object, K extends string = string>(
  before: R | undefined,
  after: R,
  keys: readonly K[],
  options: DiffFieldsOptions<R, K> = {},
): FieldDiffRow[] {
  const value = options.value ?? ((record: R, key: K) => (Object.hasOwn(record, key) ? fieldText((record as Record<string, unknown>)[key]) : undefined));
  const rows: FieldDiffRow[] = [];
  for (const field of keys) {
    if (options.patch === true && !Object.hasOwn(after, field)) continue;
    const b = before === undefined ? undefined : value(before, field);
    const a = value(after, field);
    if (b !== a) rows.push({ field, ...(b !== undefined ? { before: b } : {}), ...(a !== undefined ? { after: a } : {}) });
  }
  return rows;
}
