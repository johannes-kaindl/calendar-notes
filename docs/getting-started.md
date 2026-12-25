# Getting started

This walks you from the install to your first mirrored event note: an account, the calendars found on your server, a dry run and the first real sync. You need a CalDAV/CardDAV account — for example at mailbox.org or on a Nextcloud — and its address, user name and password. The plugin never changes anything on the server while you set up.

## 1. Install

*Settings* → *Community plugins* → *Browse* → search for **Calendar and Contact Notes** → *Install* → *Enable*. For the other ways see the [Install section of the README](https://github.com/johannes-kaindl/calendar-notes/blob/main/README.md#install). Obsidian 1.16.2 or newer is required.

## 2. Add an account

Open *Settings* → *Calendar and Contact Notes* → **Connection** and press **+** (*Add account*). Fill in:

- **Name** — anything you like; it only tells several accounts apart.
- **Server address** — for example `https://dav.mailbox.org/` or the address of your Nextcloud. The plugin finds the calendars underneath by itself.
- **Username** — usually your full email address.
- **Password** — stored in Obsidian's keychain, not in the plugin settings. Type it into the masked field of the account row. Many providers want an **app password** with calendar permission here, not your account password.

Then press **Test connection and find calendars**. A notice says how many collections were found, for example *3 collection(s) found (0 warning(s)).*

## 3. Choose what to mirror

Under **Calendars & address books** every calendar and address book of the account is listed. Switch on **Mirror as notes** for the ones you want; each one shows a **Profile** — the mapping between server fields and note fields, and the target folder. The defaults write events to `Events/` and contacts to `Contacts/`.

If you already have notes for these contacts or events, press **Match existing notes…** first, so the first sync links them instead of creating duplicates.

## 4. Preview, then sync

Under **Actions** press **Preview: what would a sync change?**. It works out a full sync and shows how many notes would be created, updated or deleted, and writes nothing. When it looks right, press **Sync everything now** (or run the command **Sync all collections**).

You should now find notes in `Events/` and `Contacts/`. Open an event note: the frontmatter carries `dav_uid`, `dav_source`, `start`, `end` and more, and the block between `%% dav:begin %%` and `%% dav:end %%` is kept in sync. Everything you write outside that block stays.

From here the plugin syncs on its own while Obsidian is open: every 15 minutes, on the phone every 60.

## Where next

- Change an event or contact on the server through a command — **Change event/contact…**, **Create event…**, **Undo last change**. Each one shows a preview before anything is sent.
- Tasks from your calendar server show up as TaskNotes-compatible notes; the README explains how to build the profile from your own TaskNotes settings.
- **Add profile** (under Profiles) offers templates for the usual cases. Under each calendar the status line tells you after a sync how many events are all-day and how many have a time — pick the *All-day calendar* template for birthday and holiday calendars.
- To name notes after a convention like `2026-09-01_doctor_dm_dentist`, use `{start_date}_{fm:category}_{fm:short}_{title_slug}` as the file name of a profile: `{fm:key}` takes the value of `key` from the profile's `onCreate` (empty if it is not set), and `{title_slug}` (events, tasks) or `{fn_slug}` (contacts) is the title in lower case with `-` between words and no accents.
- To stamp new notes with their creation time, put `"{now}"` (local time, `2026-10-14T19:05:07`) or `"{today}"` into a value of the profile's `onCreate`, for example `"created": "{now}"`. Existing notes are never re-stamped.
- To carry a cancelled event over into your own status vocabulary, set `fields.status` of an event profile to your status key and add `"eventStatusMap": { "confirmed": "planned", "tentative": "planned", "cancelled": "cancelled" }` (your words on the right). A cancelled event sets the cancelled word; if the cancellation is withdrawn, a note that still carries it goes back to the confirmed word. Any other status you set by hand is never overwritten.
- For one note per occurrence of a recurring event, or to leave out series and titles, use the switches of the calendar under **Calendars & address books**. Folder placeholders (`Events/{year}`, `Contacts/{fn}`) and `statusFolders` are described in the README.
- Something went differently? See [Troubleshooting](troubleshooting.md).
