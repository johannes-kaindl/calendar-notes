# Calendar and Contact Notes

> 🇬🇧 English · [🇩🇪 Deutsch](https://github.com/johannes-kaindl/calendar-notes/blob/main/README.de.md)

**Mirror CalDAV events and tasks and CardDAV contacts as notes in your vault — the server stays the source of truth, and every change back to it goes through an explicit command.**

[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue.svg)](https://github.com/johannes-kaindl/calendar-notes/blob/main/LICENSE) [![Docs: CC BY-SA 4.0](https://img.shields.io/badge/docs-CC%20BY--SA%204.0-lightgrey.svg)](https://github.com/johannes-kaindl/calendar-notes/blob/main/LICENSE-DOCS) [![Release](https://img.shields.io/github/v/release/johannes-kaindl/calendar-notes?label=release)](https://github.com/johannes-kaindl/calendar-notes/releases) ![Obsidian](https://img.shields.io/badge/obsidian-1.16.2%2B%20·%20desktop%20%26%20mobile-7c3aed)

<p align="center"><img src="https://raw.githubusercontent.com/johannes-kaindl/calendar-notes/main/docs/images/hero-clip.webp" width="800" alt="The sync preview lists five changes, Run now is clicked, five notes appear in the file list, and the note “Robin's birthday” opens with start, end and location."></p>

<p align="center">First sync against a local test server: the preview lists five changes, <i>Run now</i> creates the notes, then one event note is opened. The clip stretches the wait; here the sync took under 0.2 s.</p>

Calendars, tasks and contacts usually live on a server you never see from inside Obsidian — not linkable, not queryable, not part of your vault. This plugin mirrors CalDAV calendars and CardDAV address books as Markdown notes, one note per event, task or contact, kept in sync on an interval. The mirror is read-only by convention: editing a note's frontmatter by hand does not write to the server. Changes go back through explicit commands — move an event, change a phone number, add an attendee — each previewed before anything is sent.

## Features

- **Two-way visibility, one-way writes.** The server's state becomes your notes automatically; your notes only change the server through a command you run and confirm.
- **Tasks, too — from your calendar server into your vault.** If you keep tasks in Thunderbird, the iOS Reminders app or any other CalDAV client, they show up as notes with due date, status, priority and categories in the frontmatter, written the way [TaskNotes](https://github.com/callumalpass/tasknotes) expects it. A button in the settings reads the status names **out of this vault's own TaskNotes installation** and writes them into the profile — shipping defaults would be wrong, because those names are freely renamable. Most providers keep tasks and events in separate calendars; the plugin detects that itself and assigns the matching profile. An open task is always mirrored, even without a date — unlike events, which only appear inside the configured time window.
- **And tasks go back the other way, too.** Tick a task off in your vault, move its due date or rename it, then run **Sync tasks with the server** — a task you created in the vault is created on the server in the same pass. The command never writes on its own: it first lists **every** task that differs, grouped into *changed in the vault*, *new* and *changed on both sides*, with the names of the changed fields (not their values), and asks per row which side wins. Preselected is what you evidently meant — ticking off and creating go along, a conflict stays untouched until someone decides. Fields that cannot be transferred are named **before** you send, not missing afterwards. A cancelled task is never reinterpreted as a completed one, even though TaskNotes usually gives both the same status.
- **CalDAV and CardDAV in one plugin**, sharing a transport, with server-agnostic discovery (RFC 4791/6352/6578) — tested against [Radicale](https://radicale.org), and designed to the same standards as mailbox.org and Nextcloud (not yet verified against either live server).
- **A managed block, not a managed note.** Frontmatter fields and a `%% dav:begin %%…%% dav:end %%` body block are kept in sync; everything else in the note — your own notes, links, whatever you add — survives every sync untouched.
- **Adopt notes you already have.** Point the plugin at an existing folder of contact or event notes and it proposes matches (by email, phone, fuzzy title/name) with a confidence level, so you link instead of duplicate.
- **Explicit commands for writing**, not free-text editing: move/resize an event, change a location or attendee, edit a contact field, undo the last change, delete an event — each shows a preview of what will happen and writes only once you confirm.
- **A read/write API for other plugins** (`app.plugins.plugins["calendar-notes"].api`, versioned) — events/contacts as data, commands as LLM tool definitions, a `plan()` → `execute()` step for anything that writes. See [`docs/API.md`](https://github.com/johannes-kaindl/calendar-notes/blob/main/docs/API.md).
- **No mail sending built in.** An invitation goes out via the server's own scheduling (RFC 6638) if it has one, otherwise via a mail plugin that registers itself with `calendar-notes`, otherwise as an `.ics` file you copy or save yourself.
- **Pseudonymize per calendar or address book** (optional, with the [pseudonymizer](https://github.com/johannes-kaindl/pseudonymizer) plugin) — notes hold placeholders instead of names, addresses and phone numbers. See [Pseudonymization](#pseudonymization).

## Requirements

- **Obsidian 1.16.2 or newer**, desktop or mobile (`isDesktopOnly` is not set).
- **A CalDAV/CardDAV server reachable over HTTPS** with Basic Auth — mailbox.org or Nextcloud are the intended targets; the plugin has been tested end-to-end against [Radicale](https://radicale.org) and follows the same standards (RFC 4791/6352/6578) those two servers implement, but neither has been verified live yet. Report a mismatch as an issue.
- **A server without HTTPS in your home network** works only after you turn on **Allow unencrypted on the home network** for that account (off by default). Without it the password is sent over http only to this computer.
- Nothing else. There is no telemetry and no third-party service beyond the DAV server and, optionally, a mail plugin you register yourself.

## Install

### From Obsidian's Community plugins browser (recommended)

1. **Settings → Community plugins → Browse**, search for **"Calendar and Contact Notes"**, select **Install**.
2. **Enable** it.

Updates then arrive like any other community plugin update.

### With AnySource Sideloader

[AnySource Sideloader](https://git.jkaindl.de/jkaindl/anysource-sideloader) installs and updates plugins from any git forge, independent of the Community Store. Add this repository as a source: `https://git.jkaindl.de/jkaindl/calendar-notes`, then install **Calendar and Contact Notes** and enable it.

### Manual install

Download `main.js`, `manifest.json` and `styles.css` from the [latest Forgejo release](https://git.jkaindl.de/jkaindl/calendar-notes/releases/latest) and copy them into your vault. Releases from 0.1.10 on also ship `checksums.sha256`, so you can verify what you downloaded with `shasum -a 256 -c checksums.sha256`.

```bash
cp main.js manifest.json styles.css "<your-vault>/.obsidian/plugins/calendar-notes/"
```

Then: Obsidian → **Settings → Community plugins → reload** → enable **Calendar and Contact Notes**.

### From source

```bash
git clone https://git.jkaindl.de/jkaindl/calendar-notes
cd calendar-notes && npm install && npm run build
# main.js manifest.json styles.css → <vault>/.obsidian/plugins/calendar-notes/
```

Repository: [git.jkaindl.de/jkaindl/calendar-notes](https://git.jkaindl.de/jkaindl/calendar-notes)

## Usage

### Setup: account → discovery → collections → profile

<img src="https://raw.githubusercontent.com/johannes-kaindl/calendar-notes/main/docs/images/preview.png" width="584" alt="The dialog “Preview” after discovery: a card with the heading “8 change(s)”, one line each for “Kalender: 3 created”, “Aufgaben: 3 created” and “Kontakte: 2 created”, below it the group “Create: 8”, with the buttons “Close” and “Run now” — nothing is written yet">

1. **Settings → Calendar and Contact Notes → Connection → + (Add account).** Enter a name, the server's base URL and your username, then **Test connection and find calendars**. The password goes into Obsidian's own secret storage — see [Security](#security--privacy).
2. Successful discovery adds every calendar and address book the server reports under **Calendars & address books**, each with a **Mirror as notes** toggle (off by default) and a **Profile** dropdown. Turn on the ones you want mirrored.
3. Each collection uses a **mapping profile** — which frontmatter fields to write, which folder, which filename pattern. Two defaults ship (`Contacts (default)`, `Events (default)`, writing to `Contacts/`/`Events/`); under **Profiles** you can edit one as JSON, import/export, or generate one from an existing note's frontmatter shape (**Create from note**, or the command **Create mapping profile from active note**) — handy if your vault already has a contact/event structure you want to keep.
4. Run **Sync all collections** (or **Sync everything now** under **Actions**, or wait for the interval) to pull the first batch of notes. **Preview sync (dry run)** (in the settings: **Preview: what would a sync change?**) shows what would happen — creates/updates/archives/deletes per collection — without writing anything, any time.

A mirrored event note then looks like this:

<img src="https://raw.githubusercontent.com/johannes-kaindl/calendar-notes/main/docs/images/event-note.png" width="820" alt="A mirrored event note in reading view: frontmatter with type, dav_uid, dav_source, dav_etag, dav_state, title, start, end, all_day, online and rrule">

### Adoption: link existing notes instead of duplicating them

<img src="https://raw.githubusercontent.com/johannes-kaindl/calendar-notes/main/docs/images/adoption.png" width="584" alt="The dialog “Match existing notes” proposing to link the note “2026-09-01 Zahnärztin” to the server entry “Zahnärztin Dr. Müller” (“start+title (likely, 0.75)”), with the buttons “Adopt all sure matches”, “Cancel” and “Link”">

If a collection's target folder already has notes — migrated from another system, written by hand — run **Match existing notes…** (or the button next to a collection). The plugin proposes matches between server entries and your notes (email/phone exact, name/title fuzzy) at three confidence levels — `sure` and `likely` link by default, `weak` is left for you to confirm — shown in a table you can override row by row before anything is written. Linked notes get their `dav_uid`/`dav_source` fields set and start updating in place on the next sync instead of generating a duplicate.

### Commands

<a href="https://raw.githubusercontent.com/johannes-kaindl/calendar-notes/main/docs/images/command-form.png"><img src="https://raw.githubusercontent.com/johannes-kaindl/calendar-notes/main/docs/images/thumbs/command-form.png" width="380" alt="The schema-generated form “Create event”: “Title”, “Start”, “End”, “All day”, “Location”, “Description” and “URL”, with the buttons “Cancel” and “Save” — nothing is written until “Save”"></a><br><sub>Click the preview for full size</sub>

The middle column is what you type in the command palette; on a German Obsidian the commands appear under their German names instead.

| Command | In the command palette | What it does |
|---|---|---|
| Sync everything | `Sync all collections` | Runs a real sync across every enabled collection |
| Preview | `Preview sync (dry run)` | Shows planned operations without writing |
| Sync one collection | `Sync one collection…` | Picks a single collection to sync |
| Match existing notes | `Match existing notes…` | Opens the adoption review for a collection |
| Profile from note | `Create mapping profile from active note` | Derives a mapping profile from the active note's frontmatter |
| Change event/contact | `Change event/contact…` | Suggests applicable commands for the active note, opens a form, shows a preview |
| Create event | `Create event…` | Creates an event on the server (and its note) via a form |
| Create contact | `Create contact…` | Creates a contact on the server (and its note) via a form |
| Undo | `Undo last change` | Reverts the target's last recorded change |
| Sync tasks | `Sync tasks with the server` | Lists every task that differs between your notes and the server, with the changed field names, and asks per row which side wins |
| Push hand edits | `Write hand edits to the server` | Diffs your manual frontmatter edits against the server and offers to write them |
| Rebuild a collection | `Rebuild a collection from the server…` | Previews, then rebuilds every note of one collection from the server, so existing notes follow its **Pseudonymize** setting |

### Configuration

<a href="https://raw.githubusercontent.com/johannes-kaindl/calendar-notes/main/docs/images/settings.png"><img src="https://raw.githubusercontent.com/johannes-kaindl/calendar-notes/main/docs/images/thumbs/settings.png" width="380" alt="The settings tab: the “Connection” group with “Name”, “Server address”, “Allow unencrypted on the home network”, “Username”, “Password” and the button “Test connection and find calendars”, below it “Found — what should be mirrored?” with a toggle each for “Kalender”, “Aufgaben” and “Kontakte”"></a><br><sub>Click the preview for full size</sub>

| Setting | What it does | Default |
|---|---|---|
| Connection | One entry per account: server URL, username; password in Obsidian's secret storage | — |
| Connection → Allow unencrypted on the home network | Lets the password of this account go over http to a server that is not this computer | off |
| Calendars & address books → Mirror as notes | Whether a discovered calendar/address book is synced | off |
| Calendars & address books → Profile | Which mapping profile a collection uses | the matching default profile |
| Calendars & address books → Different target folder | Overrides the profile's folder for this collection only | profile's folder |
| Calendars → One note per occurrence of a series | Every occurrence within the sync window gets its own note, linked to a series note | off |
| Calendars → Skip recurring events | Events of a series get no new note | off |
| Calendars → Skip events by title | One pattern per line, ignoring case; a plain word matches anywhere in the title, with `*` the pattern describes the whole title (`Holiday *`). Skipped events are counted in the status line | empty |
| Calendars & address books → Pseudonymize | Off, If available or Required (events and contacts, not tasks), see [Pseudonymization](#pseudonymization) | Off |
| Gap between runs (desktop, minutes) | Minutes between automatic syncs; 0 turns them off, including the sync at startup | 15 |
| Gap between runs (mobile, minutes) | Minutes between automatic syncs on mobile; 0 turns them off there, including the sync at startup | 60 |
| Days back | How far into the past events are mirrored (older ones are archived, not deleted) | 90 |
| Days ahead | How far into the future events are mirrored | 365 |
| Wait after startup (seconds) | Seconds after Obsidian loads before the first sync runs (only if the gap between runs of the platform is above 0) | 10 |
| Language of the plugin's texts | UI language: Automatic (follows Obsidian), English, German | Automatic |

## Pseudonymization

With the pseudonymizer plugin, a calendar or address book can be written with placeholders instead of names, mail addresses, phone numbers, postal addresses and free text. It is a setting of each collection (**Pseudonymize**); tasks are not covered.

- **Off:** items are written as they arrive.
- **If available:** items are pseudonymized while the pseudonymizer plugin is ready. If it is missing, not set up or locked, they are written as plain text; if it cannot read its own settings, they wait on the server. The last part takes pseudonymizer 0.8.0 or later. Earlier versions start with default settings instead: items are then usually still pseudonymized, but without your own patterns, with **Required** too. If the plugin is not ready in that state, **If available** writes plain text, while **Required** lets the items wait.
- **Required:** without a ready pseudonymizer plugin (missing, not set up or locked) **no note is written**. The item waits on the server and a later sync fetches it.

The setting applies to items that arrive from then on. To bring existing notes in line, run **Rebuild a collection from the server…** (also a button below the setting): you get a preview, notes you edited by hand are left as they are and listed, and the undo history of the collection is dropped, because it held the earlier plain text. Switching to **Off** and rebuilding brings the plain text back.

- What goes to the server gets its placeholders replaced first; if one cannot be resolved, nothing is sent.
- Command previews show the clear text while the plugin can resolve it. The plugin API returns clear text or an error; the tools for a model and the command line actions show the placeholders, leave out entries that wait for the pseudonymizer and name their number. Before a tool changes an entry, the plugin that called it gets the paths of the notes for its confirmation, also a file name that still carries the clear name.
- Attendees are linked to contact notes only when both are pseudonymized.
- A link you set yourself in a mirrored field stays when the server sends the same text, even if its target still carries a name; the sync lists such notes.
- A birthday is not shown in pseudonymized notes. It stays in the plugin's stored copy, so that writing back does not delete it at the provider.
- **A company stays in clear text if its name differs from the name of the contact**, in the note, in the stored copy and for a model, with **Required** too: nothing marks it as a person. The same goes for other parts the recognition does not find, for example a lone place name. Check what matters to you. A name you replace once in a note with **Pseudonymize selection** is known from then on; a rebuild then replaces it in the existing notes.
- **Versions 0.16.0 to 0.18.0 could hand a clear name to a language model or the command line**, with **Required** too, in two cases. A name with a semicolon, two or more commas or a backslash stood in clear text in the stored copy although the note showed a placeholder. A name that begins or ends with something other than a letter or a digit (`'Kim Sample'`, `Kim Sample (Sales)`, `Kim Sample 😀`) stood in clear text in the note as well, even after you had confirmed it. Newer versions leave entries from such a version out of those answers until a sync has read them again and replaced the names: with **Required** all entries of the collection, with **If available** those that already carry a placeholder; an entry without any stays in the answers until then. The first sync after the update does that if the pseudonymizer is ready. It takes about as long as a rebuild, ends the undo history of these entries and may ask you about these names once more. A note in which you changed a synced property by hand is not rewritten; the sync lists it. **Update all devices that share the vault:** a device with an older version writes notes the old way.
- **The file name of an existing note does not change.** If it was made from a clear name, before you switched pseudonymizing on or by one of these versions, the name stays readable there. Rename the note yourself; the sync still finds it.

Known limits with pseudonymized events and contacts:

- Names, addresses and numbers go back to the server in the spelling the pseudonymizer stored first. If a value appears in several spellings, all of them arrive in that one: a meeting ID written once with and once without spaces, for example. A phone number in brackets can lose a bracket.
- When a known name, address or number runs across a line break, it can reach the server in one line after a change. With a version of the pseudonymizer before 0.8.0, `_Name_` arrives as `*Name*`.
- In the text of an event or contact, names inside code (single backticks or a code block), a tag (`#Kim`), a formula, a comment or a link address stay readable, in the note too. A line that starts with three backticks or `~~~` and has no closing line turns the rest of a description into a code block.
- **Only the full name is recognized.** A title that names just the last name of a participant (`Call with Sample`) keeps it, in the note too. So does a full name that an underscore joins to a word or a number (`Callback_Kim Sample`, `Kim Sample_2`).
- In the note, a name stays readable that is itself a category, or that stands between two lines of `---` at the start of a text.
- In the plugin's stored copy of an event, two kinds of names can stay readable although the note shows a placeholder: names after a code block at the very start of a description, which the tools for a model and the command line then show as well, and names in the formatted copy of a description that Thunderbird adds, which neither of them shows.
- While the form for adding or removing an attendee is open, the real address stands in its text field. Obsidian keeps an unencrypted copy of the visible window outside the vault, and the address can end up in it.
- While the pseudonymizer is locked, an event or contact whose text contains a code that looks like a placeholder, such as a link with `mail_5f3a9c2b1d8e`, cannot be changed. Unlock it and try again.
- The note of a past event outside the sync range that already carries a clear name keeps it, also after a rebuild; only the stored copy is replaced. To replace the note as well, raise **Days back** so that the range covers the event, and sync by hand after something has changed in that calendar.
- A past event outside the sync range with a name you were never asked about stays out of the command line and the tools of other plugins until you start a sync yourself and answer. The sync says how many entries wait.

### Folders for new notes

The folder of a profile (or **Different target folder** of a collection) takes placeholders: `{year}` (events and tasks), `{fn}`, `{family}`, `{given}`, `{org}` (contacts) and the other file name placeholders, for example `Contacts/{fn}` or `Events/{year}`. An event or task profile can also sort new notes by status with `"statusFolders": { "planned": "1_planned", "cancelled": "9_cancelled" }` in its JSON; the keys are the values of the status field in your notes, an unknown status stays in the folder. Both apply to new notes only: existing notes do not move.

## How it works

**The server is the source of truth; the note is a mirror.** Every sync pulls the server's current state — via sync-token or ctag/etag comparison, whichever the server supports — and turns it into a plan: create a note, update its managed fields, archive it (fell outside the sync window), or send it to Obsidian's trash (deleted on the server, unless the note has backlinks, text or properties of your own, a synced property you changed by hand, or a copy with the same ID, in which case it's marked `dav_state: deleted` instead so nothing you wrote is silently lost). **Editing a note's frontmatter does not write to the server** — there is no merge, in either direction, outside of an explicit command.

Writing goes the other way, deliberately narrow: a **command** takes the last-synced server object, applies one mutation (move a date, change a field, add an attendee), and sends a `PUT` with `If-Match: <etag>`. A conflicting change on the server (412) is surfaced as "sync the fresh version and try again," never silently overwritten. **Change event/contact…** and **Write hand edits to the server** show a preview before anything is sent (the changed fields; for **Delete event** a one-line summary), **Sync tasks with the server** lists the changed field names per task, and the previous state stays in a per-object history — **Undo last change** reverts it. This is why editing a note by hand never reaches the server: a mirror that could be pushed back by editing text would need a bidirectional merge, and this plugin deliberately doesn't have one (see [Limits](#limits)).

## Plugin API

Other plugins can read events/contacts, get the plugin's commands as LLM tool definitions, and write through the same `plan()` → `execute()` step the UI uses — never bypassing the diff, and the API itself never opens a modal (confirmation is the caller's job). Full reference, versioning rules and a mail-transport integration contract: [`docs/API.md`](https://github.com/johannes-kaindl/calendar-notes/blob/main/docs/API.md).

## Command line

The plugin adds commands to Obsidian's command line interface (it has to be switched on in Obsidian's general settings; the interface exists since Obsidian 1.12.2, and this plugin needs 1.16.2 anyway). They run as `obsidian <command>`, work against the running desktop app and answer in English. **All of them only read:** what the last sync stored, or what creating an item would send. None talks to a server, writes a note or changes a setting. Syncing, matching, the task sync and every change on the server stay in the app.

| Command | Parameters | What it does |
|---|---|---|
| `calendar-notes:status` | | Lists the commands, the sync settings and one line per collection (id, kind, enabled, profile, folder, last run) |
| `calendar-notes:events` | `from=`, `to=`, `collection=`, `limit=` | The stored events of the enabled calendars, soonest first |
| `calendar-notes:contacts` | `query=`, `collection=`, `limit=` | The stored contacts of the enabled address books; `query=` searches name and email |
| `calendar-notes:get` | `uid=` (required), `source=` | One stored event or contact |
| `calendar-notes:commands` | | The write commands of the app and the fields they take; none can be run here |
| `calendar-notes:profile-export` | `id=` (required) | One mapping profile as the JSON that **Export** in the settings copies |
| `calendar-notes:plan-create-event` | `collection=`, `title=`, `start=` (required), `end=`, `all-day`, `location=`, `description=` | A preview of what **Create event…** would put into that calendar; nothing is sent |
| `calendar-notes:plan-create-contact` | `collection=`, `name=` (required), `email=`, `phone=`, `org=` | A preview of what **Create contact…** would put into that address book; nothing is sent |

`limit=` is 40 unless given (1 to 500); the answer says how many items were left out. `from=` and `to=` take `2026-09-01` or `2026-09-01T10:00` (no time zone offset) and are compared as text with the stored start, so a bare date in `to=` leaves out timed events of that day. Add `format=json` for scripts.

```text
$ obsidian calendar-notes:events
2 events in the enabled collections, as of the last sync.
- 2026-09-01T10:00:00 · Planting @ Room 1 [uid: soon | source: acc1/col-cal | collectionId: col-cal]
- 2026-10-02T10:00:00 · Harvest @ Room 1 [uid: late | source: acc1/col-cal | collectionId: col-cal]

$ obsidian calendar-notes:contacts query=KIM@ collection=col-book format=json
{"contract":1,"ok":true,"command":"calendar-notes:contacts","effect":"none","paths":[],"data":{"total":1,"omitted":0,"contacts":[{"uid":"kim","source":"acc1/col-book","collection_id":"col-book","path":"Mirror/kim.md","name":"Kim Sample","organization":["Example Works"],"emails":["kim@example.test"]}]}}

$ obsidian calendar-notes:events collection=col-off format=json
{"contract":1,"ok":false,"command":"calendar-notes:events","error":{"code":"refused","message":"the collection \"col-off\" is disabled, so what is stored for it may be out of date","hint":"Enable it in the settings of the plugin and sync."}}
```

- **What an answer contains:** events with title, start, end, location and note path; contacts with name, organisation, email addresses and note path. In a pseudonymized collection the path is missing while the file name still carries the clear name. Titles and locations are shown as stored. Descriptions, attendees, phone numbers, postal addresses and notes of a contact are left out. No answer carries a password, a server address, an account or user name, or the error text of a sync run.
- Put `vault=<name>` **in front of** the command to pick a vault. A plugin command in a vault that is not the default vault is only reached that way; without it the command line answers `Error: Command … not found`.
- The exit code of `obsidian` is 0 for errors too: read `ok` in the JSON answer. `obsidian-shell run` turns a failed answer into exit code 20.

## Security & privacy

- **Passwords live in Obsidian's own secret storage (keychain), per device.** They are not written into your notes, your settings file, or synced with the vault — a second device needs its own password entered once.
- **The password is not sent unencrypted by default.** It goes over http only to this computer, or when you turn on **Allow unencrypted on the home network** for the account; anyone on that network can then read it. An account that uses https never sends it to an unencrypted address.
- **On a phone or tablet, a redirect can take the password along.** There Obsidian follows redirects itself and can pass the password on, even to another server. Enter the final address of your server as **Server address**, one that does not redirect. On the desktop the plugin follows redirects itself and leaves the password out when the target is another server.
- **No mail is sent by this plugin.** An invitation goes through the server's own scheduling if it offers one, otherwise through a mail plugin you explicitly register, otherwise you get an `.ics` file to send yourself.
- **Text from the server stays text.** Titles, descriptions, places and names in your calendars and address books are often written by other people. The plugin writes such text into your notes so that it stays text. This is a precaution, not complete protection. The rest works as in any note: formatting, links, tags, task boxes, embeds and code blocks. An image from the web stands in the note as text with its address, so Obsidian does not load it when it shows the note. A diagram that would load one is shown as its source, and an `<img` inside a code block reads `&lt;img`. In rare places the plugin adds an invisible character for this; if you copy exactly such a place out of the note, you copy the character too. The plugin does not send it to the server, and it does not count as a hand edit.
  - The first sync after the update goes through the existing notes of each collection once, even without a connection. The collection has to be switched on, and its password has to be stored on this device. It changes only these places, also in notes you have edited by hand; a preview changes nothing.
  - Update all devices that share the vault. A device with an older version writes such text without this protection.
- **No telemetry, no analytics, no third-party service.** The only network traffic of the plugin is to the DAV server(s) you configure and, if you use it, the mail transport you registered.

## Limits

- **No bidirectional merge.** The server is the source of truth; a note's frontmatter is read-only from the plugin's perspective outside of an explicit command (**Write hand edits to the server** and **Sync tasks with the server** are the deliberate exceptions: both send what you changed in a note only after you confirm, never as a silent merge).
- **Deleting a note never deletes on the server.** Delete an event, task or contact note in your vault and the item on the server stays. That is deliberate: an accidentally deleted mirror must not take server data with it. The other direction is mirrored: what is deleted on the server sends its note to Obsidian's trash, or only marks it `dav_state: deleted` if it has backlinks, text or properties of your own, a synced property you changed by hand or a copy with the same ID (see [How it works](#how-it-works)). To delete an event on the server from Obsidian, run **Change event/contact…** on its note and choose **Delete event**.
- **Writing tasks back covers the fields the mapping knows** — title, due date, start, description, status, priority and categories. Progress and completion time follow from the status change instead of being writable by hand, and recurrence rules are not written back at all. Whatever a change touches beyond that is listed in the dialog before you send.
- **Recurring events are one note per series** unless **One note per occurrence of a series** is on for the calendar. Without it, a server-side exception to a single occurrence gets its own note.
- **With one note per occurrence:** the series note keeps the rule and carries no start, each occurrence note links to it in `series`. Past occurrences are archived; an excluded one (EXDATE, shortened series) is removed, or only marked as deleted if you added text or properties or edited a value. An occurrence that moves to another time on the same day keeps its note. Turning the switch off archives the occurrence notes. Commands run on the series note, not on an occurrence note. Series that repeat more often than daily, or with more than 1000 occurrences in the window, stay one note.
- **A contact with two companies, job titles or notes** shows the first one in the note. The others stay on the server; if you clear the first one, the next one takes its place.
- **Import filters only keep new notes from being created.** Notes that already exist stay and are still synced; nothing is deleted or archived because of a filter.
- **Attendees you changed yourself:** if you linked a person yourself and the server invites the same person later, the link to the contact note takes the place of yours, and the sync does not say so. If you added somebody and the server removes an attendee, that attendee stays in the note; the sync counts the note as edited by hand.
- **On mobile, the secret is per device** — there is no cross-device credential sync, by design (see [Security](#security--privacy)).
- **Calendars sync within a time window** (90 days back / 365 days ahead by default); events outside it are archived, not deleted, and reappear if the window is widened. A series that repeats several times a day, or lists its dates as periods, is archived when it is deleted on the server; its note does not go to the trash. If the server stores an entry under a new address (URL) and refuses its content, or does not deliver it in three syncs in a row, the note can go to the trash although the entry still exists. The entry on the server is not touched; the plugin keeps asking for it and creates the note again once the server delivers it.
- **Not yet verified against mailbox.org or Nextcloud live** — the plugin follows the same standards those servers implement and has been tested end-to-end against Radicale; report a live mismatch as an issue.

## Development

```bash
npm install
npm run gate    # lint + typecheck + unit tests + build — the full pre-commit check
npm test        # unit tests only
npm run test:integration   # starts a disposable Radicale via uvx, runs integration tests
```

Architecture, milestone-by-milestone status and the manual smoke procedure: [`AGENTS.md`](https://github.com/johannes-kaindl/calendar-notes/blob/main/AGENTS.md). GUI smoke checklist (runs against a live, running Obsidian via CDP): [`docs/SMOKE.md`](https://github.com/johannes-kaindl/calendar-notes/blob/main/docs/SMOKE.md).

## Documentation

- [Documentation index](https://github.com/johannes-kaindl/calendar-notes/blob/main/docs/README.md)
- [Getting started](https://github.com/johannes-kaindl/calendar-notes/blob/main/docs/getting-started.md) — from the install to your first mirrored event note
- [Troubleshooting](https://github.com/johannes-kaindl/calendar-notes/blob/main/docs/troubleshooting.md) — the messages you may see, what they mean and what to do
- [Plugin API](https://github.com/johannes-kaindl/calendar-notes/blob/main/docs/API.md) — for plugin authors (in German)

## License

- **Code:** AGPL-3.0-or-later ([`LICENSE`](https://github.com/johannes-kaindl/calendar-notes/blob/main/LICENSE)).
- **Documentation:** CC BY-SA 4.0 ([`LICENSE-DOCS`](https://github.com/johannes-kaindl/calendar-notes/blob/main/LICENSE-DOCS)).
- **Third-party:** [`ical.js`](https://github.com/kewisch/ical.js) (MPL-2.0, iCalendar/vCard parsing), [`fast-xml-parser`](https://github.com/NaturalIntelligence/fast-xml-parser) (MIT, WebDAV multistatus parsing).
- Full third-party notices: [`THIRD-PARTY.md`](https://github.com/johannes-kaindl/calendar-notes/blob/main/THIRD-PARTY.md). A commercial license is available on request if AGPL-3.0's copyleft doesn't fit your use case: [`LICENSING.md`](https://github.com/johannes-kaindl/calendar-notes/blob/main/LICENSING.md).

Copyright © 2026 Johannes Kaindl.
