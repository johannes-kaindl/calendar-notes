// vendored from code-kit@0.131.0, src/ts/pure/command-registry.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** A registry of command descriptors: register arrays of commands, fill in the built-in set on demand, look them up by id or
 *  by what they apply to. One registry per call, no import side effects — the composing code decides what goes in.
 *
 *  Origin: calendar-notes `core/commands/registry.ts` and its copy in mailstone (2026-08-30). The two differed in the context
 *  type and in the language of the duplicate-id message; both are parameters here. calendar-notes' `toolDefinitions` stays with
 *  calendar-notes (one consumer, two lines over `all()`). The input schema of a command is `ObjectSchema` of `validate-input`.
 */
export interface CommandLike<C> {
  id: string;
  appliesTo(context: C): boolean;
}

export interface CommandRegistry<C, D extends CommandLike<C>> {
  /** Appends the commands. Throws on an id that is already registered or occurs twice in the call; then nothing is added. */
  register: (commands: readonly D[]) => void;
  /** Registers those built-in commands whose id is not there yet, so a second call (plugin reload) is harmless. */
  ensureDefaults: () => void;
  reset: () => void;
  /** A copy, in registration order. */
  all: () => D[];
  find: (id: string) => D | undefined;
  /** The commands whose `appliesTo` accepts the context, in registration order. */
  for: (context: C) => D[];
}

export interface CommandRegistryOptions {
  /** Text of the error for a duplicate id. Default: `Duplicate command id: <id>`. */
  duplicateMessage?: (id: string) => string;
}

/** `defaults` is called on every `ensureDefaults`, not at creation, so command modules may import the registry's module. The
 *  methods use no `this` and can be passed around on their own. */
export function createCommandRegistry<C, D extends CommandLike<C>>(
  defaults: () => readonly D[],
  options: CommandRegistryOptions = {},
): CommandRegistry<C, D> {
  const duplicateMessage = options.duplicateMessage ?? ((id: string) => `Duplicate command id: ${id}`);
  let registered: D[] = [];

  const register = (commands: readonly D[]): void => {
    const seen = new Set(registered.map((c) => c.id));
    for (const c of commands) {
      if (seen.has(c.id)) throw new Error(duplicateMessage(c.id));
      seen.add(c.id);
    }
    registered = [...registered, ...commands];
  };

  return {
    register,
    ensureDefaults: () => {
      const ids = new Set(registered.map((c) => c.id));
      const missing = defaults().filter((c) => !ids.has(c.id));
      if (missing.length > 0) register(missing);
    },
    reset: () => {
      registered = [];
    },
    all: () => [...registered],
    find: (id) => registered.find((c) => c.id === id),
    for: (context) => registered.filter((c) => c.appliesTo(context)),
  };
}
