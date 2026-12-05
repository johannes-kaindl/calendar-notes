# Third-Party Notices

This file lists code bundled into `main.js` that is not written for this repository, and the licenses that apply to it.

## Runtime dependencies (bundled)

### ical.js — MPL-2.0

- Package: [`ical.js`](https://www.npmjs.com/package/ical.js), currently `^2.2` (installed: 2.2.1).
- Upstream: <https://github.com/kewisch/ical.js>
- License: [Mozilla Public License 2.0](https://www.mozilla.org/en-US/MPL/2.0/).
- **Unmodified.** This project uses the published npm package as-is, with no local patches. Under MPL-2.0 §3.1, distributing unmodified Covered Software imposes no source-disclosure obligation beyond what upstream already provides — its source is public at the repository above. If this ever changes (a vendored fork with local edits), that fork's source must be published alongside the modification.

### fast-xml-parser — MIT

- Package: [`fast-xml-parser`](https://www.npmjs.com/package/fast-xml-parser), currently `^5.12.1` (installed: 5.12.1; raised from 4.5.7 on 2026-08-23 because the Store gate scan flags any version <5.7.0, GHSA-gh4j-gqv2-49f6).
- Upstream: <https://github.com/NaturalIntelligence/fast-xml-parser>
- License: MIT.
- Only `XMLParser` is used (`src/vendor/kit-app/calendar-notes/core/dav/xml.ts`) to parse CalDAV/CardDAV multistatus responses; `XMLBuilder` is not imported anywhere in this codebase — see [`docs/AUDIT.md`](docs/AUDIT.md) for why that matters for the known advisory against this dependency.

### @nodable/entities — MIT

- Package: [`@nodable/entities`](https://www.npmjs.com/package/@nodable/entities), currently `^3.1.0`. The entity decoder `fast-xml-parser` uses; `src/vendor/kit-app/calendar-notes/core/dav/xml.ts` configures it directly.

### is-unsafe — MIT

- Package: [`is-unsafe`](https://www.npmjs.com/package/is-unsafe), currently `^2.0.3`. Rejects unsafe `DOCTYPE` entity values in `src/vendor/kit-app/calendar-notes/core/dav/xml.ts`.

## Vendored source (copied into the tree, not an npm dependency)

`src/vendor/kit/`, `src/vendor/kit-obsidian/` and `src/vendor/kit-app/calendar-notes/` contain code copied from [`obsidian-kit`](https://git.jkaindl.de/jkaindl/obsidian-kit), the maintainer's own shared library for Obsidian plugins; the latter holds the application code of this plugin. `src/vendor/code-kit/` contains modules from `code-kit`, the maintainer's platform-neutral library. Every file carries its origin in the first line, and the `VENDOR.json` next to it records version and commit; `tools/sync-kit.sh` re-vendors them. Both libraries and this plugin are authored by Johannes Kaindl and licensed AGPL-3.0-or-later, so no separate license section applies — see [`LICENSE`](LICENSE).

## Build/test tooling (not bundled)

Development dependencies (esbuild, TypeScript, ESLint, Vitest, and their transitive dependencies) are not part of the distributed `main.js`/`manifest.json`/`styles.css` and are not listed here individually; see `package.json` and `package-lock.json` for the full tree.
