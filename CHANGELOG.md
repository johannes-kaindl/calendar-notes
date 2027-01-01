# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html) (without a `v` prefix).

## [Unreleased]

## [0.20.0] — 2027-01-01

### Added

- New setting “Values changed by hand” with “Ask” (default), “Note stays” and “Server wins”. With “Ask” your value stays; a notice and the command “Decide on values changed on both sides” let you choose per field. A field that the server did not change is never overwritten.

### Changed

- A rebuild keeps values changed by hand field by field instead of leaving the whole note on the old state.
- In a pseudonymizing collection, a field you changed by hand and keep stays as you wrote it, even if it holds a name. The preview and a notice list these fields.
- “Sync all” syncs address books before calendars.
- The record of saved passwords on each device is now kept up to date per entry. In some cases you are asked to enter one again.

### Fixed

- A server change to one field no longer overwrites other fields you changed by hand, and a link you set keeps its target.
- “Write hand edits to the server” no longer sends a value of unknown origin over a newer server value, and it holds back start and end while the question about them is open or when the event is all-day on one side only. The notice names these fields.
- Notes of past events and earlier occurrences no longer keep real names after the collection is pseudonymized.
- The task window no longer sends over a change that arrived while it was open; a series that moves no longer leaves a second note when the app closed in between.
- A single broken entry among the ones delivered earlier no longer makes the run take the whole server for down.
- The message after a command no longer shows the internal word “pseudonymizer-waiting”.

## [0.19.1] — 2026-12-30
### Changed

- A collection that is skipped because no password applies on this device no longer counts as a successful run: the settings show the reason, the command line says “with errors”. A sync you start yourself names the account.

### Fixed

- One broken entry no longer stops a whole calendar or address book. Some servers answer the request for up to 50 entries with an error (500) when they cannot read one of them. The sync then ended, no other change or deletion of that collection arrived, and the notice came only once. The sync now divides the request until it finds the entry, brings in the rest and names the entry. It asks for such an entry on its own in later syncs (up to five per sync, in turn), so it arrives once the server can deliver it. If the server answers nothing at all, the sync still ends with the error and changes nothing. If it starts answering with errors in the middle, what has arrived stays, and the entries it was not asked about do not count as broken.
- An entry the server refused for a while now also arrives if, in the very sync that finally gets it, the pseudonymizer waits for your review or the note cannot be written. Before, no later sync asked for it again.
- If a contact, event or task is still on an old version because an earlier version of the app missed its change, “Rebuild from the server…” brings the current one. The sync alone cannot see this gap.
- If the server stops answering in the middle of a sync, the sync ends after the first request that runs into the time limit. Before, it could wait for the full limit up to 50 times, 25 minutes with the default setting.
- An event that moves into the synced period gets its note even if nothing else changes in that calendar, and one that leaves it is archived. The same holds after changing "Days ahead" or "Days back". Before, a calendar without changes on the server was never listed again, and every sync reported success. A calendar is now listed once a day.
- An event also gets its note if the server lists it a day before it falls into the range here. That happens when the calendar uses a time zone east of the device and the event lasts all day; until now it never got a note. The sync asks for its data again each time it lists the calendar, until the day has come.
- If you have deleted the note of a past event, the sync no longer reports the missing note as an error when the event leaves the range.
- A very large number in "Days ahead" or "Days back" no longer stops the sync; the range ends 100 years away.
- An event the server moves past the end of the synced period is archived once and then left alone. No later sync asks for it again, and the list of the calendar counts as complete, so a cut-off list still holds back notes of other events.
- If you delete the note of an event that was moved past the end of the synced period, it stays deleted when the period reaches the event again, unless the server has changed the event since. “Rebuild from the server…” brings it back.
- Text that a calendar entry carries inside a `data:` link is read as plain text by the pseudonymizer, and unchanged parts are written back as they were stored.

## [0.19.0] — 2026-12-30

**Update all devices that share a vault.** A device with an earlier version handles passwords the old way.

### Changed

- Each device keeps the password of an account for the server and user name it was entered for. If another device changes one of them, a notice asks for the password that belongs to it. A password that is stored already keeps working after the update.
- Each device remembers which servers may receive the password of an account. A further server that arrives with synced settings receives it after you run **Test connection and find calendars** on that device.
- Deleting an account deletes its password from the keychain on this device; an older keychain entry you picked yourself stays. The question before deleting says so.
- A request that carries data, for example the connection test, a sync or saving an event or a contact, does not follow a redirect to another server; it stops with an error. Enter the final address of your server.

### Fixed

- Error messages and the sync status name the server, or say that its address cannot be read.
- A sync, an adoption and the clean-up of server text change an open note through its editor, so the change stays. This also holds for a note that is edited in a Canvas card, in the page preview, in a table cell or in a second window. A note that cannot be saved counts as failed and is tried again.
- A backslash in the name of a person and in other parameter values stays a backslash.
- A contact whose birthday is written as free text is read; until now the whole contact could not be read.
- A recurring task comes before its exceptions, whatever order the server sends.
- A structured address is split into postal code and city at any kind of space; if it cannot be split, nothing is sent.
- A damaged or half-synced `data.json`: the notice says what starting over with default settings costs, and several rare cases in which a setting could be lost are closed.

## [0.18.2] — 2026-12-26

**Update all devices that share a vault.** A device with an earlier version writes notes in the old way again.

### Changed

- An image from the web in the text of an event, task or contact stands in the note as text with its address, so Obsidian does not load it when it shows the note. A diagram that would load one is shown as its source. Links, embeds of your own files and other diagrams stay as they are, and what the plugin sends to the server does not change.
- The first sync after the update goes through the existing notes of each collection once more, for these images and for a new spelling of the invisible character. It changes only the properties that come from the server and the part between the two markers; your own text stays.
- The notice about a damaged `data.json` says before the button what **Start over with default settings** costs: accounts, collections and profiles have to be set up again, and your notes stay.
- The settings name the command **Write hand edits to the server** the way it appears in the command palette.

### Fixed

- **Changing a contact could damage other details of the same contact on the server**, in every version so far. A time zone such as `Europe/Berlin` was cut off, a second company, job title or note was deleted when you changed the first one, and some custom fields gained a backslash with every change. Now only the detail you change is written; every other line stays as the server has it.
- A property from the server that you continue by hand keeps fewer invisible characters.

### Known limits

- What earlier versions have already damaged in a contact does not come back by itself. If your last change to a contact did it and the contact has not been changed since, **Undo last change** restores it together with your change. If you pseudonymize the address book and come from 0.18.0 or earlier, undo before you update, because the first sync ends the undo history of these contacts.
- If a contact has two companies, job titles or notes, clearing the first one shows the second, because the second now stays on the server.

## [0.18.1] — 2026-12-25

**Update all devices that share a vault.** A device with an earlier version writes notes in the old way again.

### Security

- **Versions 0.16.0 to 0.18.0 could hand a clear name to a language model or the command line although the collection was set to "Required" or "If available".** The tools for a model (`list_events`, `list_contacts`, `get_item`) and the command line were affected, in two cases:
  - Names with a semicolon, two or more commas or a backslash (`Sample; Kim`, `Sample, Kim, Dr.`). The note showed the placeholder, but the stored copy kept the name.
  - Names that begin or end with something other than a letter or a digit (`'Kim Sample'`, `Kim Sample (Sales)`, `Kim Sample 😀`). They stood in clear text in the note as well, even after you had confirmed them.
- After the update, the tools and the command line leave out entries from an earlier version until a sync has read them again and replaced the names: with "Required" all entries of the collection, with "If available" those that already carry a placeholder. The first sync does that if the pseudonymizer is ready. It takes about as long as a rebuild, ends the undo history of these entries and may ask you about names once more. A note in which you changed a synced property by hand is not rewritten; the sync lists it. A note you have deleted is not created again. If you no longer use the pseudonymizer, set the collection to "Off", and rebuild it if you want the plain text back.
- The settings, the preview and a message after a sync you started yourself say how many entries wait for the pseudonymizer. The tools for a model and the command line name the number of entries they leave out, and no longer show the file name of a note that was created in clear text.
- More spellings of a name are recognized in the text of an entry: further first names, the nickname, `Sample, Kim, Dr.` and names with brackets.

### Changed

- Text from the server (titles, descriptions, places, names) is written so that it stays text in your notes, in the properties and between the two markers. In rare places the plugin adds an invisible character for this. It is not sent to the server and does not count as a hand edit.
- The first sync after the update goes through the existing notes of each collection once, even without a connection. The collection has to be switched on, and its password has to be stored on this device. It changes only these places, also in notes you have edited by hand. A preview changes nothing.
- If `data.json` cannot be read, for example because it is damaged or only half written, the plugin does not start and leaves the file as it is. A notice names the file and offers **Start over with default settings**, which keeps the damaged file under a new name. As soon as a readable version arrives, the plugin starts by itself.
- If a setting could not be saved, for example because the disk is full, a notice says so.
- With "If available", nothing is written in clear text while the pseudonymizer cannot read its own settings. The entries wait on the server. This takes pseudonymizer 0.8.0 or later.
- The question before deleting an account says that the stored password is cleared from the keychain on this device.

### Fixed

- With pseudonymizing on, changing the note of a contact could cut it off at a comma, in Obsidian and after a second change at the provider too. A company or category with a comma or semicolon in its value no longer arrives split in two.
- A semicolon in a contact no longer gains a backslash with every change made in Obsidian, and an address or company with one keeps its parts. Notes that still show such a backslash are corrected by the first sync. Backslashes that earlier versions have already written to the server stay.
- A note no longer goes to the trash because the server lists its entry under a new address and does not deliver it at once.
- A change that the server lists but does not deliver is no longer lost. The entry is requested on its own, and if the server still does not deliver it, the sync names it and asks again next time. An entry the server refuses is asked for again too, but not named. Contacts that went missing this way come back with the following syncs; for calendars and tasks, rebuild the collection once.
- A large address book whose server answers in pages is read to the end.
- Contacts deleted on the server are also removed when the stored sync state has expired.
- A value you changed by hand stays when the server briefly fails to list an unchanged entry, and after a rebuild that could not read every entry.
- Changing an entry that had to be requested on its own no longer fails with a conflict on servers that compress their answers, and the task comparison no longer reports one when the server spells an address differently (`%40` instead of `@`).
- A new note is written in one step. Before, a failure in between left a note without its ID.

### Known limits

- The settings say that with "If available" entries wait while the pseudonymizer cannot read its own settings. That is true with pseudonymizer 0.8.0 or later. Earlier versions start with default settings instead: entries are then usually still pseudonymized, but without your own patterns, with "Required" too. If the pseudonymizer is not ready in that state, "If available" writes plain text, while "Required" lets the entries wait.
- With "If available", an entry from an earlier version that carries no placeholder at all is not left out of the answers of the tools and the command line. A clear name in it can still be handed out until a sync has read the entry again with the pseudonymizer ready.
- Before a tool changes an entry, it passes the paths of the notes to the plugin that called it, for its confirmation. If a file name still carries the clear name, it stands there too.
- If the server refuses an entry under a new address, or does not deliver it in three syncs in a row, its note can still go to the trash. The plugin keeps asking and creates the note again once the server delivers it.
- A note whose block between the markers is damaged or there twice stays as it is until you repair it.
- The file name of an existing note does not change. If it was made from a clear name, rename the note yourself.
- The note of a past event outside the sync range that already carries a clear name keeps it, also after a rebuild. To replace it, raise **Days back** so that the range covers the event, and sync by hand after something has changed in that calendar.
- A company whose name differs from the name of the contact stays in clear text, because nothing marks it as a person.
- A link you set yourself to a person in the attendees is replaced by the link to the contact note when the server invites the same person later, and the sync does not say so.
- If you added somebody to the attendees yourself and the server removes an attendee, that attendee stays in the note. The sync counts the note as edited by hand.

## [0.18.0] — 2026-12-25

### Added

- Plugin API: `collections()` lists the active address books, also empty ones. A new contact can name its `source`, so the right address book is used when two accounts have one with the same ID.

### Fixed

- In a collection with pseudonymizing on, changing an event or contact could send a placeholder (`Person_…_Mail`) to the server or into an invitation instead of the real value. It happened when the value stood right after a line break in the description or note, or when the line folding of the calendar format cut the placeholder in two. Both are put back now.
- Before anything is sent, the text is checked once more. If a placeholder is left that cannot be put back, for example one of a forgotten person, nothing is sent and a message says so. A known placeholder with something stuck to it (`Person_…s`) is put back too; before, it could be sent as it was.
- A name, phone number or address right after a line break, and attendees behind an open code block or a single backtick in the title, stayed in plain text in the stored copy of the event (the note itself was replaced). New and changed objects are stored replaced; for the ones already stored, rebuild the collection. Two rare cases are left (see Known limits).
- With pseudonymizing on, **Remove attendee** removed nobody and still reported success, **Add attendee** could enter a person twice, and answering an invitation failed. All three work now. Removing an address that is not an attendee is reported as an error, also without pseudonymizing.
- With pseudonymizing on, all-day events and contacts with a birthday could not be changed, and changing a series that ends on a plain date sent a broken end date to the server. Both are fixed, and stored copies are repaired by the next sync. An end date that already arrived broken has to be corrected at the provider.
- With pseudonymizing on, an event no longer waits for a decision that would change nothing, such as a known name split over two lines after "Dear Anna".
- With pseudonymizing on, the photo of a contact could arrive damaged at the provider after a change to that contact. Photos and attachments are no longer pseudonymized. A photo that already arrived damaged has to be set again at the provider.
- With pseudonymizing on, a name containing a comma or colon could arrive without its quotation marks, so that the server could no longer read the address.
- If you had pseudonymizing on, search your calendar and address book at the provider for `Person_`, `Organisation_`, `Mail_`, `Telefon_`/`Phone_`, `Adresse_`/`Address_`, `IBAN_` and `Nummer_`/`Number_`. A sync alone does not repair such an event or contact: change it once more from Obsidian and send it, then the value is put back. This only works while Pseudonymizer still knows the placeholder, so do not use **Forget person** and do not delete its table (the `.pseudo` files in your vault) until everything is corrected. Also look at repeating events whose end date looks broken (`UNTIL=Telefon_…`): such an end date has to be corrected at the provider.
- **Rebuild a collection from the server…** now also notices items that were deleted on the server. Before, their notes stayed in the vault for good.
- An event that drops out of the sync range is archived. Before, with pseudonymizing on, the note of an all-day event went to the trash.
- A note is moved to the trash only after the server has confirmed that the entry is gone. Before, an incomplete answer from the server was enough. If the server gives no clear answer, the note stays, the sync says how many entries are unsettled, and the next sync asks again.
- A field that only your note has, or that you changed by hand, is no longer removed when the entry changes on the server.
- A task field that is removed on the server, for example the due date, is now removed from the note too, unless you changed it there. Before, the old value stayed.
- A note whose properties cannot be read, for example because of an open quotation mark, is left alone and reported. Before, a change on the server could create a second note.
- When you send hand edits or a new task to the server, a notice names the fields that cannot be sent (**Not written to the server: …**), and sending no longer overwrites them in the note. Before, they were skipped without a word.
- The list of hand edits in the preview, and the number shown after a sync, now also include a value of yours that is replaced because the server got this field for the first time.
- Links you set yourself are also kept when they are written without quotes in the properties, or, in a field with a single value, when they differ from the server's text only in upper and lower case.
- Settings that cannot be read when Obsidian starts, for example a damaged or half-written `data.json`, are no longer overwritten with defaults during startup. The file is only replaced when you change a setting yourself.
- On the desktop, a sync with many requests is faster: the certificates of the operating system are read once instead of for every request.
- On a phone, long dialog titles no longer run under the close button, and the description next to **Password** keeps a readable width.
- A change on the server that could not be written because the marked block of a note was damaged now arrives after you repair the note. Before, it could stay missing until the entry changed again.
- A note in which you emptied a mirrored field is marked as deleted instead of being moved to the trash when its entry is gone from the server.
- A task you create on the server from a note now also gets its category when `tags` holds a single value instead of a list.
- If a settings file from a version before 0.14.0 arrives from another device while Obsidian is open, an account keeps using the password of this device, and a notice appears if the file names a keychain entry with a different one. Before, it switched to that entry, which could hold an old password or none. If Obsidian is closed when such a file arrives, or soon after, you may still have to enter the password again.
- A first sync on a device without a stored sync state no longer overwrites or empties filled fields of existing notes.
- Links you set yourself in mirrored fields stay links when the server sends the same text.
- **Write hand edits to the server** no longer deletes all categories of a task when `tags` holds a single value.
- **Rebuild a collection** no longer overwrites a hand-edited occurrence of a series that moved to another time.
- A note with a link you set yourself is marked as deleted instead of being moved to the trash.
- Links are sent to the server as their display text, never with square brackets; a date link is sent as its date, and a link without a date is skipped.
- With pseudonymization, a link of yours whose target still carries a name is kept and listed after the sync.
- Text you type while a sync runs is no longer overwritten or moved to the trash; the note is left alone and synced on the next run.
- A series moved to another weekday keeps an occurrence you edited by hand, marked and listed after the sync.
- A rebuild that fails is remembered and repeated on the next sync, still sparing your hand edits.
- An object used as a field value no longer deletes anything on the server, and links inside a sentence keep their target.

### Known limits

- A series that repeats several times a day, or lists its dates as periods, is archived when it is deleted on the server; its note does not go to the trash.
- If the server stores an entry under a new address (URL) and cannot deliver its content during that sync, the note can go to the trash although the entry still exists. The entry on the server is not touched; **Rebuild a collection from the server…** creates the note again. Version 0.17.1 does the same.

With **Pseudonymize** on:

- **Changing the note text of a contact can cut it off.** If the text contains a name or postal address with a comma, the first change still arrives complete, but in Obsidian the text then ends at that comma. If you send it a second time, the rest is lost at the provider too. This affects address books in vCard 3.0. Until this is fixed, change such note texts at the provider. Changing other fields of the contact is safe, and so are events. Version 0.17.1 does the same.
- A company or category that you fill with a placeholder arrives split in two if the value behind it contains a comma or semicolon (`Muster, Anna`).
- Names, addresses and numbers go back to the server in the spelling the pseudonymizer stored first. If a value appears in several spellings, all of them arrive in that one: a meeting ID written once with and once without spaces, for example. A phone number in brackets can lose a bracket.
- When a known name, address or number runs across a line break, it can reach the server in one line after a change. `_Name_` arrives as `*Name*`.
- Names inside code (single backticks or a code block) stay readable, in the note too. A line that starts with three backticks or `~~~` and has no closing line turns the rest of a description into a code block.
- In the plugin's stored copy of an event, two kinds of names can stay readable although the note shows a placeholder: names after a code block at the very start of a description, and a participant's name that contains quotation marks, a caret or a line break.
- While the form for adding or removing an attendee is open, the real address stands in its text field. Obsidian keeps an unencrypted copy of the visible window outside the vault, and the address can end up in it.
- While the pseudonymizer is locked, an event or contact whose text contains a code that looks like a placeholder, such as a link with `mail_5f3a9c2b1d8e`, cannot be changed. Unlock it and try again.
- **Rebuild a collection from the server…** replaces past events outside the sync range without asking. A past event with a name you were never asked about, or every past event if the pseudonymizer is locked during the rebuild, is then hidden from the command line and from tools of other plugins until you rebuild again.

## [0.17.1] — 2026-12-22

### Changed

- README: settings screenshot updated to the current settings page.

## [0.17.0] — 2026-12-22

### Added

- Per calendar, skip recurring events or events by title pattern at import.
- Optional one note per occurrence of a recurring event, linked to a series note.
- `statusFolders` in event and task profiles and placeholders such as `{year}` or `{fn}` in the target folder.
- Command line actions `get` and `commands`.

### Changed

- Command previews, contact links, note matching and the plugin API work with pseudonymizing collections.

### Fixed

- A moved note is removed or archived when its item is deleted on the server.
- A changed filter is no longer lost after a failed sync.
- New tasks are only collected from the whole folder pattern.
- Notes with own content are marked instead of trashed.
- Birthdays of pseudonymizing address books no longer reach model tools, the plugin API or the CLI.
- Invitations carry clear names.

### Changed

- The plugin is built with obsidian-kit 0.161.4 and code-kit 0.131.1.

## [0.16.0] — 2026-12-17

### Added

- Pseudonymize switch per collection (Off / If available / Required): events and contacts are pseudonymized on arrival through the Pseudonymizer plugin. In Required nothing is written while it is not ready, and no placeholder is ever sent to the server. Todo collections are not covered.
- A command and a button to rebuild a collection from the server.

### Fixed

- DAV requests with a body send a Content-Length, so servers such as Radicale no longer read the body as empty.

## [0.15.0] — 2026-12-15

### Security
- The password goes over unencrypted http only to this computer or with **Allow unencrypted on the home network** (per account, off by default). An account that uses https never sends it to an unencrypted address.
- **If your server is reached over http in your home network, turn that switch on** in the settings of the account. Until then, syncing and **Test connection and find calendars** stop with a message and the password is not sent.

### Changed
- Kit pins move to obsidian-kit 0.157.0 and code-kit 0.127.1.

### Fixed
- Categories stay separate, birthdays without a year are kept, line breaks cannot add lines to calendar data, recurrence rules that never match no longer hang.

## [0.14.0] — 2026-12-15

### Security
- The password of each account is now stored in a keychain entry of its own that also depends on the vault. On mobile all vaults share one keychain, so vaults with the same entry name could read, overwrite or remove each other's password. On the first start the existing password is copied to the new entry; the old entry is neither deleted nor overwritten. If the two entries hold different passwords, nothing is overwritten and a notice asks you to enter it again.
- **Update all devices first** if several devices share this plugin's settings file (`data.json`): a device still on 0.13.0 does not find the password under the new entry name and asks you to enter it again (the old entry is kept).

### Changed
- Removing an account now also deletes that account's own keychain entry (0.13.0 kept it). An entry you had linked yourself under another name stays.
- The password is entered in a masked field of the account row; there is no dialog for picking or creating a keychain entry any more.
- The explanation “What this plugin does” is gone from the connection settings; what a sync does is now explained under **Sync**.
- The preview before a command writes to the server, the pickers and the dialogs for pasting and showing text are the ones of the shared library.
- Kit pins move to obsidian-kit 0.155.0 and code-kit 0.126.0.

### Fixed
- The sync state is written so that an interrupted write leaves the previous state readable; a read error on a state file now stops with an error instead of counting as empty (a file with broken JSON still counts as empty).
- A note with a second calendar-notes block behind the first one is left untouched and reported.
- **Test connection and find calendars** uses the account as it is now, not as it was when the settings page was drawn.

## [0.13.0] — 2026-12-10

### Added
- Two commands at the Obsidian command line that only preview: `calendar-notes:plan-create-event` and `calendar-notes:plan-create-contact` show what **Create event…** and **Create contact…** would put into a calendar or address book. Nothing is sent.

### Changed
- Kit pins move to obsidian-kit 0.145.0 and code-kit 0.120.0.

### Fixed
- A double click on the confirm button of a command preview can no longer run the command twice.
- The settings stay on one page after calendars have been discovered; the calendars of an account have their own page behind a single row.

## [0.12.0] — 2026-12-06

### Changed
- The settings page is now an overview with sections (Calendars & address books, Profiles, Sync, Connection) and a help line on top. The language setting is gone; the plugin follows Obsidian's language.
- The code of the plugin moved into the maintainer’s shared library (`obsidian-kit`, app `calendar-notes`) and is vendored from there. Commands, command-line actions, settings, stored data and the plugin API are unchanged.
- Kit pins move to obsidian-kit 0.136.0 and code-kit 0.115.0.

## [0.11.0] — 2026-12-05

### Added
- **Commands at the Obsidian command line** (README, section “Command line”): `calendar-notes:status`, `calendar-notes:events`, `calendar-notes:contacts` and `calendar-notes:profile-export`. All of them only read what the last sync stored; none talks to a server or writes. No answer carries a password, a server address, an account or user name.

### Changed
- Kit pins move to obsidian-kit 0.126.0 and code-kit 0.105.0. Error answers at the command line follow the contract in every case.

## [0.10.0] — 2026-12-02

### Fixed
- **Security:** the XML library that reads the server answers (`fast-xml-parser`) moves to 5.12.1, which closes a denial-of-service advisory (GHSA-7cfw-w2rf-f3jc, in its validator); the entity decoding is now set up through the library's successor of the deprecated `htmlEntities` option and decodes the same as before.
- **A note for a new item goes into the folder that is already there.** If the folder of a profile existed in another upper- or lower-case spelling than the profile names it, the plugin wrote with its own spelling and Obsidian could list the same folder twice. The note now goes into the existing folder; a file in the place of the folder is reported as the error of that one note.

### Changed
- Network requests, folder creation, the Basic-auth encoding, the list cut of the tool answers and the form values come from the library (`requestWithTimeout`, `ensureVaultFolder`, `utf8ToBase64`, `summarizeList`, `scalarToString`) instead of copies in the plugin. Error texts of a failed request are now cleared of secrets by the library.
- **Calendar and Contact Notes now needs Obsidian 1.15.1 or newer** (before: 1.13.0). The building blocks it vendors from the library are measured against that version.
- Kit pins move to obsidian-kit 0.108.0 and code-kit 0.88.0; the kit module `string-list` comes along (the schema check of `validate-input` reads its lists of names through it). No visible change: the plugin writes front matter through Obsidian itself (`processFrontMatter`), so the kit's new quoting of clock times such as `14:55` reaches no write path here.
- Kit pins move on to obsidian-kit 0.116.0 and code-kit 0.97.0 (before: 0.111.0 and 0.91.1).
- Kit pins move on to obsidian-kit 0.111.0 and code-kit 0.91.1. Error texts, folder creation (vault and plugin state), the XML escaping of DAV requests (the apostrophe is now written `&#39;`, read by every XML parser like `&apos;`) and the object check use the library's functions. No visible change. The integration test against Radicale (`npm run test:integration`, 7 tests) is green with that change.

## [0.9.2] — 2026-11-24

### Fixed
- **Adoption could hang on a phone number made of very many blanks.** Normalising a phone number for the match scanned a long run of white space again from each of its positions (50 000 blanks took about 100 seconds on a loaded machine). The shared building block (code-kit `phone`) removes the cause and gives the same result for every input; 50 000 blanks now take a few milliseconds.

### Changed
- Kit pins move to obsidian-kit 0.106.0 and code-kit 0.87.0. No visible change: the plugin writes front matter through Obsidian itself and uses the kit's front matter module only to compare values; the kit's fix for values with a line break (they no longer tear the block apart) therefore does not reach a path of this plugin.

## [0.9.1] — 2026-11-18

### Fixed
- **A command could leave a note on the old state.** Right after a command (a move, an undo) the plugin reads the changed item back from the server. Obsidian's network layer could answer that read from its cache with the state from before the change; the note and the stored state then stayed on the old version, and the next command was refused with a conflict. Every read now asks the server (`Cache-Control: no-cache`). Measured with a read-write-read loop against Radicale: 15 stale answers in 600 without the header, 0 in 600 with it.

### Changed
- Alarm-Dauer über code-kit `ical-duration`: the check for the reminder offsets of `create_event` / `event.create` (`-P1D`, `-PT15M`) now comes from the shared building block instead of a private copy; the accepted offsets are the same.

## [0.9.0] — 2026-11-15

### Added
- **A new event can be bound to an existing note and carry reminders.** `create_event` (and the command `event.create`) take `notePath`: the event is created for exactly that note instead of the sync adding a second one, and a note that already belongs to an event is refused, so a repeated run cannot create a second event. They also take `alarms`, a list of offsets such as `-P1D` and `-PT15M`, which become reminders (`VALARM`) on the server. `create_event` now passes the event's URL on as well; before, the field was accepted and dropped.
- **An event's location, URL and description can be removed.** The new commands *Remove location*, *Remove URL* and *Remove description* (`event.clear-location`, `event.clear-url`, `event.clear-description`) delete the field on the server; until now the *Change …* commands could only set a value, their remove path never ran. They are now an error without a value.

### Changed
- Error messages come from the shared building block `coded-error` (code-kit 0.74.0); when a translation is missing, the English message is shown instead of an internal key.
- Kit pins move to obsidian-kit 0.92.0 and code-kit 0.74.0. One visible effect: a file name derived from a title no longer keeps control characters; a tab or a line break in a title becomes a space (code-kit `filename-template`). The other modules this plugin vendors change only in text this plugin does not reach.

## [0.8.0] — 2026-11-14

### Added
- **A contact's job title and note can now be removed.** The new commands *Remove job title* (`contact.clear-title`) and *Remove note* (`contact.clear-note`) delete the TITLE or NOTE from the contact on the server; until now *Change job title* and *Change note* could only set a value, their remove path never ran. Both change commands without a value are now an error instead of a silent no-op.

## [0.7.0] — 2026-11-12

### Added
- **A contact's birthday can now be removed.** The new command *Remove birthday* (`contact.clear-birthday`) deletes the BDAY from the contact on the server; until now the *Change birthday* command could only set a date, its remove path never ran. *Change birthday* without a date is now an error instead of a silent no-op.

## [0.6.0] — 2026-11-01

### Changed
- **Two commands in the command palette now say what they do.** *New event…* is *Create event…* (German *Termin anlegen…*) and *New contact…* is *Create contact…* (German *Kontakt anlegen…*). In a German Obsidian the preview command is now *Synchronisation als Vorschau anzeigen* (it was *Synchronisation als Vorschau (Trockenlauf)*); its English name *Preview sync (dry run)* stays. Hotkeys you bound to these commands stay, because they hang on the command id, which did not change. The README and the getting-started guide use the new names.

## [0.5.2] — 2026-10-25

### Fixed

- README image alt texts name the labels the screenshots show.

## [0.5.1] — 2026-10-23

### Fixed

- **A gap of 0 now also stops the sync at startup.** Until now, Obsidian started a sync after every launch as soon as one calendar or address book was switched on, even with “Gap between runs” set to 0, although the setting says 0 turns automatic syncing off. The startup sync now runs only if the gap of the platform in use (desktop or mobile) is above 0. If you rely on a sync at startup, check that the gap is not 0; on a phone that is “Gap between runs (mobile, minutes)”.

### Changed

- **README screenshots show the English interface.** All five images were taken again in one run; the event note is cropped tighter.

## [0.5.0] — 2026-10-18

### Added

- **Attendees without a contact note go to their own field.** New event profiles carry a second server field, `attendees_extern`: with linking on, `attendees` holds only links to your contact notes, and every attendee who has no contact note lands there as plain text (`Name <mail>`), instead of plain text sitting between the links of a field your schema wants as a link list. No contact notes are created for them. Profiles you already have are not changed (they have no `attendees_extern` key, so nothing moves); to use it, add `"attendees_extern": "<your field>"` under `fields` in the profile JSON. “Create profile from the open note” maps a `teilnehmer_extern` field.

### Changed

- Internal housekeeping: the shared kit libraries were updated (obsidian-kit 0.63.0, code-kit 0.31.0). The changes in between (a copy button on the thinking block, a text-area suggester, Claude as a language-model provider, LM Studio detection from model metadata, kit texts for image, OCR and audio errors) touch no part this plugin shows; what changes visibly for you is listed separately below.

- **Command input is checked by the shared kit validation.** Forms and the plugin API now reject a date that does not exist (30 February) and a time that does not exist (25:00), and a required field that holds only spaces counts as missing. Forms show the messages in your language as before; the plugin API reports them in English (`title: missing (required)`) instead of the mixed German text it used before.

- **Commands that need no input open no empty form.** A command without fields (for example deleting an event) goes straight to its preview, and so does a command whose only choices have one option each; the confirmation in the preview stays. A choice field without any option (possible only for a command registered by another plugin) shows a notice instead of an unusable form.

### Fixed

- **Linking existing notes no longer pairs the wrong contacts.** A shared e-mail address or phone number (a practice mailbox, a landline two people share) used to count as a sure match on its own, and several people sharing one address were paired in a ring. A feature that more than one server entry or note carries now never counts as sure, a name that contradicts the note title caps the match at “likely”, and the pairing prefers the entry whose name the note carries. A partial name (a note called “Florian” for “Dr. Florian Brandes”) is not a contradiction. The same name on several entries (duplicates) is never sure either.

- **The first sync after linking existing notes no longer overwrites what you maintain.** Where a linked note holds a different, filled value than the server (an organisation written as a link, a different phone number, a job title), the note keeps its value and the fields are listed in the preview as hand edits, with the hint how to decide: send the note's value to the server with “Write hand edits to the server”, or edit the note to take the server's. A link and its plain text count as equal (`[[Hospital]]` and `Hospital`). Empty fields are still filled, and nothing is cleared in this first run. From the second sync on, the server wins again as before, so decide before the server entry changes.

- **“N new notes will be created on the next sync” counts the sync window.** The linking window counted every event on the server (1148 in one family calendar) although the sync only mirrors the days set under “Days back” and “Days ahead” (29 there). It now names the number the next sync really creates and how many entries lie outside the window.

## [0.4.1] — 2026-10-16

### Fixed

- **The sync no longer silently adds to a damaged managed block.** If a note has a `%% dav:begin %%` line without its `%% dav:end %%`, the sync used to read "no block", append a second one and, on the next run, replace everything between the orphaned begin line and the new end line, including text you wrote there. It now leaves that note alone, reports it (the note path and what to fix) and keeps retrying until the markers are in order again.
- **A `%% dav:end %%` inside a server description no longer breaks the block open.** The rest of the description fell out of the block, and the note grew by 33 characters at every sync. The markers in server content are now neutralized before they are written, and the block ends at its first end marker.
- A note that uses Windows line endings keeps them inside the managed block.

### Changed

- Internal housekeeping only, nothing changes for you: the shared kit libraries were updated (obsidian-kit 0.61.0, code-kit 0.28.2). The changes in between (a language-model change for Gemma 4, a new Claude provider, endpoint-manager notifications, a Kit test mock) touch no part this plugin uses in a visible way.

## [0.4.0] — 2026-10-14

### Changed

- Internal housekeeping only, nothing changes for you: the shared kit libraries were updated (obsidian-kit 0.60.1, code-kit 0.27.1). None of the changes in between touch a part this plugin uses in a visible way.

### Added

- “Add profile” now offers templates: events with a time, an all-day calendar (birthdays, holidays), contacts and tasks, instead of always the same default.
- After a sync, each event calendar shows how many events are all-day and how many have a time, and points to the all-day template when nearly all are all-day.
- The plugin API now offers a small set of AI tools to other plugins such as Koda (obsidian-kit's `tool-provider` contract): `list_events`, `list_contacts`, `get_item`, `create_event`, `move_event` and `update_contact`. Every change shows what it will touch (notes, calendar server, invitation mails) and waits for your confirmation first. The previous list of 20 command tools is still available as `commandTools()`; `tools()` now returns the small set (nothing consumed the old list so far).
- File names of mirrored notes can use `{fm:key}` (a value from the profile's `onCreate`) and `{title_slug}` / `{fn_slug}` (title or name as a lowercase slug), so a convention such as `2026-09-01_doctor_dm_dentist` can be built.
- `onCreate` values can contain `{now}` (local time) and `{today}` (local day), so new notes get `created`/`updated` as the vault schema asks. Existing notes are not touched.
- Event profiles can map the server's event status onto your own status words (`eventStatusMap` in the profile JSON). A cancelled event now shows up as cancelled in your notes instead of staying "planned" forever; a status you moved on by hand is left alone.

### Fixed

- The profile dropdown of a tasks calendar is no longer empty: it offers the task profiles and always shows the profile the calendar actually uses. The profile list names task profiles “Tasks” instead of “Events”.
- Errors from the plugin's core are now translated like the rest of the interface. Before, a failed connection test in an English Obsidian said “Zugang verweigert (401)”, and several command, adoption and server-response errors were German-only. Errors that are collected during a sync run and shown later in its summary are still in English.
- Removing an account now asks first, and says what goes (its calendar settings and sync state) and what stays (your notes, the server, the keychain entry).
- Error notices, the saved invitation file name (`invitation-….ics` / `einladung-….ics`) and the name of the “match existing notes” action no longer mix German into an English interface; the command, the settings button and the dialog title now use the same wording.
- The language setting now says that a change takes effect after restarting Obsidian.
- Deriving a profile from a note no longer takes `vcard_uid`, `ical_uid` or `uid` as the identity field when its value is not shaped like a server UID (a UUID or `local@domain`). Before, the later adoption would have overwritten foreign identifiers; the field is now listed as not mapped and `dav_uid` is used.

## [0.3.2] — 2026-10-12

### Changed

- Internal housekeeping only, nothing changes for you: the shared kit libraries were updated (obsidian-kit 0.57.0, code-kit 0.24.0), the sync busy-guard and the file-name length cap now come from the shared library, and the test setup uses the shared mocks.

### Added

- The plugin API now also carries `apiVersion` (same number as `version`, currently `1`). `version` stays; other plugins can check either field.

## [0.3.1] — 2026-10-03

### Added

- The GitHub release now also carries a ready-to-unpack `calendar-notes.zip` (the plugin folder with `main.js`, `manifest.json` and `styles.css`) and a `checksums.sha256` file. For a manual install, download the zip and unpack it into `.obsidian/plugins/` instead of creating the folder and saving three files by hand.

### Changed

- The changelog is now written entirely in English.
- Internal design notes moved out of the repository; the user documentation is unchanged.

## [0.3.0] — 2026-09-26

### Added

- Help row at the top of the settings with links to the documentation and the issue tracker.

## [0.2.1] — 2026-09-24

### Changed

- `authorUrl` in the manifest points to the GitHub profile again.
- Keychain module vendored from obsidian-kit 0.35.0 (previously a separate copy); behaviour unchanged.

## [0.2.0] — 2026-09-05

- **Tasks from the calendar are mirrored as notes.** If you keep your tasks in Thunderbird, the iOS Reminders app or another CalDAV client, you now find them in the vault again — with due date, status, priority and categories in the frontmatter, in the notation TaskNotes expects. A button in the settings reads the status names **from the TaskNotes installation of this vault** and enters them into the profile; bundled defaults would be wrong, because the names can be renamed freely. With most providers, tasks and events live in separate calendars — the plugin now detects this on its own and assigns the matching profile.
- **Tasks now travel in both directions.** If you tick off, move or rename a task in the vault, you send it back with the command **"Sync tasks with the server"** — and a task that was created in the vault is created on the server in the process. The command writes nothing on its own: it first shows **all** differences, grouped into "changed in the vault", "new" and "changed on both sides", and asks per row which side wins. What was evidently intended is preselected — ticked off and newly created go along, a conflict stays untouched until someone decides. What cannot be transferred is shown at the row **before** sending, instead of missing afterwards.
- **A cancelled task is not reinterpreted as a completed one in the process.** In TaskNotes, "done" and "cancelled" often carry the same status; in reverse, it cannot be told which was meant. The plugin therefore does not guess, but leaves the server state as it is as long as it still matches the value in the note.
- **Nothing is deleted.** If you delete a task note in the vault, you delete the note — the task on the server stays. This is intentional: an accidentally deleted mirror must not take data on the server with it.
- An open task is always mirrored, even if it has no date at all — unlike events, which only appear within the configured time window; completed tasks disappear as soon as their completion has run out of the window.

- **The calendars of an account are now offered for selection right at the account.** After "Check connection and find calendars", the list of what was found appears there with a toggle each — setup is thus one path: create the account, check, tick. Until then, the calendars found could only be seen under "Calendars & address books", one level deep behind a page that bears the **account** name; on first contact this read as "I only have one calendar, and it's named after my provider". The menu item stays and still carries the fine-tuning per calendar (profile, folder, sync now, link existing notes). It is the same toggle in both places, not a second state — and the warning "this collection holds no events" now appears at the selection instead of only afterwards.

## [0.1.9] — 2026-08-29

- **Fix (sync): An empty collection aborted the sync with "Response is not a DAV:multistatus".** A calendar without events answers regularly with a root node without children, and mailbox.org sends it self-closing (`<D:multistatus … />`). The XML parser returns an empty *string* for it instead of an empty object — the check took that for "no multistatus at all" and reported a protocol error. This affected **every empty calendar and every newly created address book**, i.e. exactly the state at first setup. Now only a **missing** root node is an error; an empty one simply means "no entries". Verified against mailbox.org: six collections, no error.
- **DAV parser error messages now name the request and the start of the response.** Previously the message read the same at seven different call sites, without saying which request had failed or what the server had sent instead — the error could not be narrowed down from it. This is exactly where the search for the cause above failed first.
- **The settings now explain themselves.** Every row says what it does — until then, they contained words from the DAV protocol without explanation ("collection", "profile", "folder override", "dry run"), and anyone who doesn't know CalDAV had no entry point. Concretely: "Collections" is now called **"Calendars & address books"**, and the page below it now carries the account name **including the count** ("mailbox.org — 6 found") instead of just the account name — before, it looked as if there were exactly one collection named like the provider. **"Create profile from the open note"** has become a labelled row with an explanation instead of an unlabelled wand icon whose meaning was only in the tooltip (so nowhere on mobile devices) — it is the central setup step and was practically undiscoverable. The language choice is no longer under "Synchronisation" but under "Appearance"; it stays because it is needed when you operate Obsidian in a different language than you want to read the plugin in.
- Fix: The hint on collections without events was grammatically without a referent ("It is not mirrored; there would be nothing to find") and did not name the subject. Rephrased.
- Fix (silent, but serious): A settings **list** counts its delete function via the index in the row list. An explanatory row inside it would have hit the **wrong account** on delete. Explanations now sit next to the list instead of in it, secured by a test that checks every list with a delete function for this.

## [0.1.8] — 2026-08-29

- **Fix (collections): A task collection looked like a calendar and was silently not mirrored.** Servers can keep `VEVENT` and `VTODO` in **separate** collections (with mailbox.org this is the normal case) — both report `<c:calendar/>` as the resource type, but only one of them accepts events. Which one is stated by `supported-calendar-component-set`; the plugin did collect the property during discovery, but dropped it afterwards. Anyone who enabled the task collection got a run without result and no hint as to why. The value is now passed all the way to the settings, a collection without `VEVENT` is skipped during sync with `unsupported-components`, and the row in the settings says so. If the server says nothing (Radicale, for instance, does not necessarily return the property), nothing changes — nothing is assumed.

## [0.1.7] — 2026-08-25

- **Fix (discovery): 405 against Nextcloud — the start address was guessed from the request URL instead of read from the response.** `wellKnown()` was built on seeing the redirect from `/.well-known/caldav` itself. Obsidian's `requestUrl`, however, follows redirects itself (and keeps the method), so a `207` arrived there directly — the 301 branch was dead code, and the 207 branch returned the **requested** address plus a slash (`/.well-known/caldav/`). With Nextcloud that is a different route: it redirects to `/index.php/.well-known/caldav/` and answers there with **405**. The correct address has long been in the response — the `<d:href>` of the multistatus names the resource the server actually answered; exactly that is now used. Verified against the real Nextcloud: 16 collections, no warnings.

## [0.1.6] — 2026-08-25

- **Fix (auth): The repair from 0.1.5 did not take effect in the normal case.** It only recognised accounts whose keychain entry carried its own ID as the value — the damage almost always arose differently, though: under the plugin's own ID lay the **name of the entry that the user had assigned in the dialog**. Exactly that is now the detection signature (the value is itself an existing entry), and the case is lossless: the account is re-linked to that entry, the password does not have to be selected again. `repairSelfReferencingSecrets()` is therefore now called `repairSecretLinks()`.

## [0.1.5] — 2026-08-25

- **Fix (auth): No account could log in — every server answered 401.** The password row in the settings uses Obsidian's `SecretComponent`, and that is a *reference* to a keychain entry, not a password field: its `onChange` returns the **ID** of the chosen or newly created entry, not its value. The plugin stored this ID as the password value and from then on logged in with the *name* of the entry. The account now remembers the ID (`account.secretId`), and Obsidian alone manages the value. Affected accounts are repaired automatically at startup by `repairSelfReferencingSecrets()`: they count as unlinked again, the unusable entry is emptied — **the real password is retained under the self-assigned ID and only has to be selected again.**
- Fix: The X on the password row (unlink) called the callback with `null` and ran into an error instead of unlinking.
- When an account is deleted, its keychain entry is no longer overwritten — in the reference model it belongs to the user and may be used by a second account.

## [0.1.4] — 2026-08-25

- Fix: A DAV password copied via the clipboard with a trailing line break (e.g. `pbcopy < file`) ended up unchanged in the keychain and led to 401 on sync despite the correct password. `stripCrLf()` now removes leading/trailing `\r`/`\n` on saving in both `SecretStore` implementations, without touching other whitespace in the password.

## [0.1.3] — 2026-08-23

- `fast-xml-parser` 4.5.7 → 5.11.0: the store gate scan reports every version <5.7.0 (GHSA-gh4j-gqv2-49f6, affects only the unused `XMLBuilder`) as a warning — a verdict by range, not by code path. Parser usage unchanged, all tests green.
## [0.1.2] — 2026-08-23

- Plugin name `Calendar & Contact Notes` → **`Calendar and Contact Notes`**: the Developer Dashboard rejects `&` (manifest rule: no punctuation except hyphen, plus and parentheses — docs.obsidian.md/Reference/Manifest#name); `eslint-plugin-obsidianmd` does not check this, the finding only came up at store registration.
## [0.1.1] — 2026-08-23

- CI gate: `tsconfig.test.json` no longer pulls in `scripts/` — the drivers import the central CDP bridge from the umbrella repo, which is missing in the GitHub checkout; `typecheck:scripts` (with an existence guard) still covers them. 0.1.0 failed exactly on this in the release action (no GitHub release, never in the store) — 0.1.1 is the first published state.
## [0.1.0] — 2026-08-23

- M1: Obsidian-free DAV core — discovery (well-known → principal → home sets), collection sync (sync-collection with fallback to ctag/etag diff), multiget, object client with If-Match/412; VEVENT and vCard parsers/mutations on ical.js; Radicale integration test (`npm run test:integration`).
- M2a: Obsidian-free mirror core — mapping profiles, managed values + attendee wikilinks, body block management, file name (kit template) + hash, time window + recurrence queries; plan types create/update/skip/archive/delete; collection state tracking with snapshot/history.
- M2b: Obsidian layer — settings model (accounts + secrets in the keychain), transport/state/secrets adapters, SyncService with injected interfaces (fully tested in vitest with fakes), settings tab (discovery, profile management, sync options), preview modal, commands (sync-all/sync-preview/sync-collection), start/interval triggers.
- M3: Adoption flow (link existing notes to server entries via modal after matching review), profile derivation from a frontmatter template, staging vault fixture, automated GUI smoke with baseline.
- M5 (addendum 2026-08-23): README images recorded (`npm run shots`, 5 images, contract `docs/images/README.md`); preview modal shows collection **names** instead of internal IDs.
- M4: Explicit commands (move, change fields, add/remove attendees, accept/decline, delete, create, contact fields, write manual edits to the server) with `If-Match`/412 conflict path + targeted re-sync, "Undo last change" from the history (`undo.last`, regular registry entry), invitation path server scheduling → mail transport → `.ics` (route only becomes "transport" when a registered transport also has at least one sender identity), plugin API v1 (`app.plugins.plugins["calendar-notes"].api`: read, plan/execute commands — with schema validation of the input —, `registerMailTransport`, `on`) — `docs/API.md`. The command registry is populated on load (`ensureDefaultCommands()`, idempotent). GUI smoke extended by P10–P13 (command via API, invitation without scheduling/transport, undo, API read) — generic 12/12, pallas 4/4.
- M5: i18n completion of the command titles/summaries (`titleKey`/`descriptionKey`/`summaryKey`), README de/en with recording recipe (`scripts/shots.ts`), release infrastructure per umbrella standard (`release.yml`, `versions.json`, `LICENSE`/`LICENSING.md`/`THIRD-PARTY.md`, `docs/AUDIT.md`), store preparation (`docs/STORE.md` scorecard preview, `docs/RELEASE.md` maintainer handover for remotes + first release + developer dashboard/rescan).
