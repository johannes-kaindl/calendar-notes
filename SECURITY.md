# Security Policy

## Supported Versions

Security updates are provided for the most recently released version of Calendar and Contact Notes. Older versions do not receive backported fixes; please update to the latest release.

## Reporting a Vulnerability

Please do **not** report security vulnerabilities through public issues. Report them privately by email to **code@jkaindl.de** (PGP-encrypted mail is welcome). You will receive a prompt acknowledgement and updates as the fix progresses.

## Data Handling / Scope

Calendar and Contact Notes holds a password for your calendar and contact server and stores personal data about you and other people in your vault.

- **The plugin contacts your server on its own.** Once a calendar or address book is switched on, it syncs 10 seconds after Obsidian starts and every 15 minutes, on the phone every 60; an interval of 0 turns this off. An automatic sync only reads from the server.
- **The password goes to your account's server and to servers it names during setup.** **Test connection and find calendars** also sends it to another host if your server names one, over `https` or on your own computer. These hosts are remembered; the plugin refuses to send the password to a new host that turns up later.
- **The password is kept in Obsidian's keychain, not in `data.json`.** `data.json` holds the server address, the user name and the names of your calendars as plain text. Deleting an account empties its keychain entry; an entry linked by an earlier version stays.
- **Plain `http` to another computer needs a switch per account, which is off by default.** The switch is stored in `data.json`, so it also applies on other devices that receive this file, and it covers the hosts found during setup too. An account with an `https` address refuses `http` addresses that the server names.
- **Redirects are handled differently on desktop and phone.** On the desktop a redirect from `https` to `http` is refused. On a redirect to another server the password is left out there, but the request goes on, and an event, task or contact that is being saved goes along. On the phone Obsidian's own request function follows redirects itself and can pass the password on to the other server; the plugin cannot prevent that there.
- **A sync changes notes without asking.** It creates notes, updates the synced properties and its own marked block, and moves the note of an item deleted on the server to the trash; a note with your own text, your own properties or backlinks is only marked as deleted. A synced property that you changed by hand is overwritten when the item changes on the server.
- **The plugin folder holds a plain-text copy of your data.** The files in `state/` contain the full original of every synced item and up to ten earlier versions of it. Switching a calendar off keeps its file; deleting the account removes it.
- **Pseudonymization is off by default and has limits.** It covers events and contacts, not tasks, and replaces what the pseudonymizer plugin recognizes in notes, file names and the copy in `state/`. Times, status, categories and IDs stay readable, and a birthday stays in that copy. With **If available**, items are written as plain text while that plugin is not ready. Before an item is sent to the server, the placeholders are replaced by the real values; if that is not possible, the item is not sent. Items that are already stored stay as they are until **Rebuild a collection from the server…**, and what cannot be replaced then can remain in the copy as plain text.
- **The plugin's own commands write to the server only after you confirm.** You see a preview of the changes, or for **Sync tasks with the server** a list with the names of the changed fields. **Delete event** deletes the event on the server; deleting a note does not. Invitations are sent by your server or by a mail plugin that has registered itself; otherwise you get a text that you can save as an `.ics` file in the vault.
- **Text from the server is not made harmless.** Descriptions and contact notes are written into the note as they arrive, so links, images, HTML and code blocks in them work as in any other note. Anyone who can put an event into your calendar can put such text into your vault.
- **Other plugins can read and change your data through the plugin's API, and this plugin does not ask you.** They get events and contacts as plain text, also from a pseudonymized calendar while the placeholders can be resolved, can change or delete items on the server, and can register as sender for invitations. The command line only reads, and it shows placeholders for pseudonymized calendars.
- **There is no telemetry.** The last error of a sync is kept in `state/` and shown as a notice; it can contain addresses on your server and note paths. The developer console gets a few warnings and errors.

If you have questions about the plugin's data handling beyond what is described here, the same private contact applies.
