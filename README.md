# EdgeEver Sync for Obsidian

Two-way sync between an [Obsidian](https://obsidian.md) vault and a self-hosted
[EdgeEver](https://github.com/tianma-if/edgeever) instance.

Keep using Obsidian as your editor. EdgeEver holds the canonical copy, so the same notes
show up on the EdgeEver web app and mobile client.

**Incremental** — only what changed moves. **Conflict-safe** — nothing is ever silently
overwritten.

[中文说明](README.zh-CN.md)

---

## Why this exists

EdgeEver already has a web app and a mobile client. What it does not have is a desktop
editor with Obsidian's plugin ecosystem. Rather than rebuild that UI, this plugin lets
Obsidian be the editor and EdgeEver be the sync backend.

Both sides store markdown, so there is no format conversion in the middle.

## Requirements

- Obsidian **1.15.1** or newer (desktop or mobile) — the version this is tested on
- A running EdgeEver instance you can log into
- Node.js 18+ — only if you build from source

## Install

### From a release (recommended)

1. Download `main.js`, `manifest.json` and `styles.css` from the
   [latest release](../../releases/latest).
2. Put them in `<your vault>/.obsidian/plugins/edgeever-sync/`.
3. Obsidian → **Settings → Community plugins** → turn off **Restricted Mode** if it is on
   → **Enable** "EdgeEver Sync".

> `.obsidian` starts with a dot, so Finder and Explorer hide it by default.
> Press `Cmd+Shift+.` on macOS / `Ctrl+H` on Windows to show hidden files,
> or use the installer below, which does it for you.

### With the installer

```bash
git clone https://github.com/yidoer/edgeever-sync.git
cd edgeever-sync
npm install
npm run build
npm run install-plugin          # auto-detects your vault
```

If you have several vaults:

```bash
npm run install-plugin -- "D:\Notes\My Vault"
```

### On mobile

Community plugins work on Obsidian for iOS and Android. Copy the three files into
`<vault>/.obsidian/plugins/edgeever-sync/` (for example via a synced folder), then enable
the plugin the same way.

The plugin declares `"isDesktopOnly": false` and only uses APIs available on mobile.

## Setup

1. Obsidian → **Settings → EdgeEver Sync**
2. **Instance URL** — e.g. `https://demo.edgeever.org`
3. **Username** and **Password** → **Log in**

The password is used once to obtain a session token and is never written to disk.
If your account has MFA enabled, a second step appears for the authenticator code or a
recovery code.

4. Press **Sync now**, or run the `Sync now` command from the palette.

## What gets synced

| Synced | Notes |
|---|---|
| Markdown notes | Two-way, incremental |
| Tags | From front-matter, all three YAML list forms |
| Notebooks → folders | Server tree maps to vault folders |
| Attachments | Uploaded and the links rewritten; download not implemented yet |

Not synced: Obsidian's own settings, plugin configs, canvas files, workspaces.

## How conflicts are handled

Every sync compares three things: what both sides agreed on last time, the vault file,
and the remote note.

| Situation | Result |
|---|---|
| Only the vault changed | Pushed |
| Only the server changed | Pulled |
| Both changed, same content | Nothing |
| Both changed, different content | **Local copy saved to `.edgeever/conflicts/`, server version pulled** |
| Deleted remotely, vault untouched | Local file removed |
| Deleted remotely, vault edited | **Local copy saved to `.edgeever/conflicts/`** |
| Deleted locally, server untouched | Deleted remotely |

A conflict never deletes an edit. The server's `expectedRevision` + `expectedContentHash`
optimistic lock also catches edits that land between the read and the write.

Conflict filenames carry a readable timestamp: `My note (conflict 2026-12-13 2210).md`.

## How notes map to files

EdgeEver notes have an id; Obsidian files have a path. The front-matter bridges them:

```yaml
---
edgeever-id: memo_0af31c9d
edgeever-notebook: nb_123
---
# My note

Body…
```

- **The filename is just the title** — `My note.md`. The id lives in the front-matter.
- Duplicate titles get ` 2`, ` 3` — the same convention Obsidian uses.
- Your own front-matter keys are preserved untouched.
- Older versions appended an id to filenames; existing files are renamed automatically at
  startup. Only notes carrying `edgeever-id` are touched.

## Commands

| Command | Does |
|---|---|
| `Sync now` | Run a sync immediately |
| `Log in to EdgeEver` | Show where to log in |
| `Reset sync state (re-bootstrap)` | Forget the cursor and pull everything again |

## Language

The settings page has a language selector:

- **Same as Obsidian** (default) — follows Obsidian's own language
- **English** / **中文**

Switching takes effect immediately: command names, the status bar and all notices update
without a restart.

## Security

This plugin sends note content off your machine — that is its entire purpose — so here is
exactly where it goes and what it stores.

**Network destinations.** The plugin talks to **one** host: the instance URL you type into
the settings page. There is no hard-coded server, no telemetry endpoint, no update check.
Every request is built as `` `${instanceUrl}${path}` `` in `src/client.js`; nothing else in
the bundle constructs a URL. It goes through Obsidian's `requestUrl`, which is why a
self-hosted instance on any domain works despite browser CORS.

**Credentials.** The password is used once to exchange for a session token and is never
written to disk. Only the session token is persisted, in `data.json` alongside the instance
URL and username. Logging out is done by clearing that file or the token field.

**What is stored locally.** `.edgeever/state.json` holds a sync cursor and, per note, the
last-consensus content hash plus the EdgeEver id. It contains hashes, not note text.
Conflicting copies are written to `.edgeever/conflicts/`.

**File access.** The plugin reads and writes only inside the vault it is installed in, via
the Vault API. It does not open arbitrary paths, and the bundle contains no `fs`, `path`,
`child_process`, `eval`, or `new Function`.

**Request scope.** Requests are limited to the endpoints the sync needs:
`/api/health`, `/api/v1/auth/*`, `/api/v1/notebooks`, `/api/v1/sync/*`,
`/api/v1/memos/*`, `/api/v1/resources/*`.

If you would rather verify than trust: `src/client.js` is under 300 lines and contains
every network call the plugin makes.

## Development

```bash
npm install
npm test           # 99 unit tests
npm run dev        # rebuild on change
npm run build      # single main.js
```

```
src/mapping.js     paths, front-matter, hashes
src/reconcile.js   pure three-way merge decision
src/engine.js      pull → reconcile → write
src/client.js      EdgeEver REST client
src/attachments.js reference parsing + multipart upload
src/mfa.js         TOTP / recovery code handling
src/i18n.js        translations
src/main.js        plugin entry: settings, commands, vault adapter
tests/             99 tests, no network or Obsidian required
```

`reconcile.js` and `mapping.js` have no Obsidian dependency, so the parts most likely to
be wrong are the parts that are easiest to test.

### Testing against a real vault

```bash
node scripts/verify-tags.mjs "<vault path>"   # front-matter parsing over every note
node scripts/install.mjs --list               # show detected vaults
```

## Limitations

- Attachments upload only; downloading remote resources is not implemented.
- Notebooks are pulled from the server; creating a folder locally does not create a
  remote notebook yet.
- Conflict resolution is manual — the conflicting copy is preserved, but there is no
  merge UI.
- Obsidian settings, canvases and workspaces are not synced.

## License

MIT — see [LICENSE](LICENSE).
