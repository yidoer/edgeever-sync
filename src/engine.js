/**
 * The sync engine.
 *
 * All Obsidian access goes through the small `vault` port so the engine can be driven
 * by a fake in tests (see tests/engine.test.js). The real implementation lives in
 * main.js and is a thin wrapper over Obsidian's Vault API.
 *
 * Invariants that matter:
 *  1. Nothing is overwritten before its new content has been persisted somewhere.
 *  2. A conflict never loses an edit — the local copy is written to `.edgeever/conflicts/`.
 *  3. `state` is only advanced after the corresponding write succeeded, so a crash
 *     mid-sync repeats work instead of skipping it.
 */

import {
  FRONTMATTER_HASH,
  FRONTMATTER_ID,
  FRONTMATTER_NOTEBOOK,
  contentHash,
  notePath,
  notebookPath,
  normalizeTags,
  parseFrontMatter,
  uniqueNotePath,
  writeFrontMatter,
} from "./mapping.js";
import { Action, conflictPath, reconcile } from "./reconcile.js";
import {
  findLocalReferences,
  mimeForPath,
  pendingUploads,
  resourceLink,
  rewriteReferences,
} from "./attachments.js";

const STATE_FILE = ".edgeever/state.json";
const CONFLICT_DIR = ".edgeever/conflicts";

/** @typedef {{ path: string, content: string }} VaultFile */

export class SyncEngine {
  /**
   * @param {object} deps
   * @param {import("./client.js").EdgeEverClient} deps.client
   * @param {object} deps.vault  port: see tests/engine.test.js for the shape
   * @param {() => Promise<object>} deps.loadState
   * @param {(state: object) => Promise<void>} deps.saveState
   * @param {(msg: string) => void} [deps.log]
   */
  constructor({ client, vault, loadState, saveState, log }) {
    this.client = client;
    this.vault = vault;
    this.loadState = loadState;
    this.saveState = saveState;
    this.log = log ?? (() => {});
  }

  /**
   * One sync pass: pull everything, reconcile each note, push local edits.
   *
   * Pull is done first so the local base reflects what the server knows; pushing first
   * would make every remote change look like a conflict.
   *
   * `state` is checkpointed after every note. A sync over a few hundred notes can be
   * interrupted (quota, network, a single bad file); without checkpointing, the notes
   * already written keep their `edgeever-id` but the state forgets them, and the next
   * run tries to create them again — which is exactly how "File already exists" became
   * a repeating failure.
   */
  async run() {
    const state = await this.loadState();
    const summary = { pulled: 0, pushed: 0, deleted: 0, conflicts: 0, skipped: 0 };

    const notebooks = await this.pullNotebooks(state);
    const { memos: remoteMemos, full } = await this.pullMemos(state);
    const localFiles = await this.vault.list();

    await this.reconcileAll({ state, notebooks, remoteMemos, localFiles, summary, full });

    await this.saveState(state);
    this.log(
      `sync: +${summary.pulled} pulled, ↑${summary.pushed} pushed, ` +
        `−${summary.deleted} deleted, !${summary.conflicts} conflicts`,
    );
    return summary;
  }

  /** Saves state, tolerating a persistent failure without aborting the sync. */
  async checkpoint(state) {
    if (this.#dirty === 0) return;
    try {
      await this.saveState(state);
      this.#dirty = 0;
    } catch (error) {
      this.log(`state checkpoint failed: ${error.message}`);
    }
  }

  #dirty = 0;

  // ------------------------------------------------------------------ pull

  async pullNotebooks(state) {
    const response = await this.client.listNotebooks();
    const list = response?.notebooks ?? [];
    const byId = new Map(list.map((n) => [n.id, n]));
    const paths = new Map();
    for (const notebook of list) paths.set(notebook.id, notebookPath(notebook, byId));
    state.notebooks = Object.fromEntries([...paths].map(([id, path]) => [id, path]));
    state.notebookList = list;
    return { byId, paths };
  }

  /** Bootstrap paging, then incremental changes from the saved cursor. */
  async pullMemos(state) {
    /** @type {Map<string, any>} */
    const memos = new Map();

    if (!state.cursor || !state.syncIdentity) {
      let afterId = null;
      do {
        const page = await this.client.bootstrapPage({ afterId });
        for (const memo of page.memos ?? []) memos.set(memo.id, memo);
        afterId = page.nextAfterId ?? null;
        if (page.syncIdentity) state.syncIdentity = page.syncIdentity;
        if (page.snapshotCursor !== undefined) state.cursor = page.snapshotCursor;
      } while (afterId);
      state.bootstrapped = true;
      return { memos, full: true };
    }

    // Incremental: `changes` carries upserts and deletes since the cursor.
    //
    // IMPORTANT: the returned map is a *delta*. A key mapped to `null` means the note
    // was deleted; an **absent** key means "unchanged, still exists". Treating absence
    // as deletion deleted every untouched note on the second run.
    let cursor = state.cursor;
    let hasMore = true;
    while (hasMore) {
      const page = await this.client.changes(cursor);
      for (const change of page.changes ?? []) {
        if (change.entityType !== "memo") continue;
        if (change.operation === "delete") {
          memos.set(change.entityId, null);
        } else if (change.memo) {
          memos.set(change.entityId, change.memo);
        }
      }
      cursor = page.cursor ?? cursor;
      hasMore = Boolean(page.hasMore);
    }
    state.cursor = cursor;
    return { memos, full: false };
  }

  // ------------------------------------------------------------- reconcile

  async reconcileAll({ state, notebooks, remoteMemos, localFiles, summary, full }) {
    const base = state.notes ?? {};
    const seenPaths = new Set();

    // Index local files by the EdgeEver id in front-matter, and by path.
    const localById = new Map();
    const localByPath = new Map();
    for (const file of localFiles) {
      if (!file.path.endsWith(".md")) continue;
      if (file.path.startsWith(CONFLICT_DIR)) continue;
      localByPath.set(file.path, file);
      const parsed = parseFrontMatter(file.content);
      const id = parsed.data[FRONTMATTER_ID];
      if (id) localById.set(id, { ...file, parsed });
    }

    // --- apply the remote delta --------------------------------------------
    //
    // The pull is a delta after the first run (`changes`), so the authoritative view of
    // "what exists remotely" is `state.memos` with the delta folded in. Iterating the
    // delta alone would skip every unchanged note, and treating absence in the delta as
    // deletion wiped the vault on the second run.
    //
    // Deletions need their own list: once the id leaves `state.memos` it is no longer
    // reachable by iteration, so the reconciler would never see it.
    state.memos ??= {};
    const deletedRemotely = new Set();
    for (const [id, remote] of remoteMemos) {
      if (remote === null) {
        delete state.memos[id];
        deletedRemotely.add(id);
      } else {
        state.memos[id] = remote;
      }
    }

    // --- notes the server deleted ------------------------------------------
    for (const id of deletedRemotely) {
      const prior = base[id] ?? null;
      const localEntry = localById.get(id) ?? null;
      const localState = localEntry
        ? { hash: await hashOfMarkdown(localEntry.parsed.body), path: localEntry.path }
        : null;

      const action = reconcile(prior ? { hash: prior.remoteHash } : null, localState, null);
      if (action === Action.DELETE_LOCAL && localEntry) {
        await this.vault.remove(localEntry.path);
        delete state.notes[id];
        summary.deleted += 1;
      } else if (action === Action.DELETE_CONFLICT && localEntry) {
        const target = conflictPath(localEntry.path);
        await this.vault.write(target, localEntry.content);
        summary.conflicts += 1;
        this.log(`remote deleted ${id} but local changed; kept ${target}`);
      }
    }

    // --- remote-side notes -------------------------------------------------
    for (const [id, remote] of Object.entries(state.memos)) {
      const prior = base[id] ?? null;
      const localEntry = localById.get(id) ?? null;

      // Compare *content hashes*, not timestamps: an untouched file must not be
      // rewritten just because its mtime moved, and an edited one must never be
      // mistaken for unchanged.
      const localState = localEntry
        ? { hash: await hashOfMarkdown(localEntry.parsed.body), path: localEntry.path }
        : null;

      const remoteState = remote
        ? {
            // Content hash, so it is comparable with the local side.
            hash: await hashOfMarkdown(remote.contentMarkdown ?? ""),
            revision: remote.revision,
            serverContentHash: remote.contentHash ?? "",
          }
        : null;

      const action = reconcile(
        prior ? { hash: prior.remoteHash } : null,
        localState,
        remoteState,
      );

      switch (action) {
        case Action.PULL:
        case Action.CONFLICT: {
          if (action === Action.CONFLICT && localEntry) {
            const target = conflictPath(localEntry.path);
            await this.vault.write(target, localEntry.content);
            summary.conflicts += 1;
            this.log(`conflict kept: ${target}`);
          }
          const path = await this.writeRemoteAsLocal(remote, notebooks, localEntry?.path, state);
          seenPaths.add(path);
          summary.pulled += 1;
          break;
        }
        case Action.DELETE_LOCAL: {
          if (localEntry) {
            await this.vault.remove(localEntry.path);
            summary.deleted += 1;
          }
          delete state.notes[id];
          delete state.memos[id];
          break;
        }
        case Action.PUSH: {
          if (localEntry) {
            await this.pushLocal(localEntry, remote, state);
            summary.pushed += 1;
            seenPaths.add(localEntry.path);
          }
          break;
        }
        case Action.DELETE_REMOTE: {
          try {
            await this.client.deleteMemo(id);
            summary.deleted += 1;
          } catch (error) {
            this.log(`delete failed for ${id}: ${error.message}`);
          }
          break;
        }
        case Action.DELETE_CONFLICT: {
          summary.conflicts += 1;
          this.log(`delete conflict for ${id}; left both sides intact`);
          break;
        }
        default:
          summary.skipped += 1;
          if (localEntry) seenPaths.add(localEntry.path);
      }

      // Persist after every note so an interruption cannot leave the vault stamped with
      // ids that the state does not know about.
      this.#dirty += 1;
      await this.checkpoint(state);
    }

    // --- local notes whose remote disappeared ------------------------------
    // Only a *full* pull can prove a remote note no longer exists. In delta mode an
    // absent id simply means "unchanged", so scanning for missing ids there would
    // delete the whole vault on the second run.
    if (full) {
      for (const [id, entry] of localById) {
        // `state.memos` is the post-delta truth, not `remoteMemos` (which is a delta).
        if (state.memos[id]) continue;
        if (!base[id]) continue;
        await this.vault.remove(entry.path);
        delete state.notes[id];
        summary.deleted += 1;
      }
    }
    for (const file of localFiles) {
      if (!file.path.endsWith(".md")) continue;
      if (file.path.startsWith(CONFLICT_DIR)) continue;
      if (seenPaths.has(file.path)) continue;
      const parsed = parseFrontMatter(file.content);
      if (parsed.data[FRONTMATTER_ID]) continue;
      const pushed = await this.createRemoteFromLocal(file, parsed, notebooks, state);
      if (pushed) summary.pushed += 1;
    }
  }

  // ---------------------------------------------------------------- writes

  /** Writes a remote memo into the vault, stamping our front-matter keys. */
  async writeRemoteAsLocal(remote, notebooks, existingPath, state) {
    const notebookDir = notebooks.paths.get(remote.notebookId) ?? "";
    // Keep an already-settled path (and any user rename) rather than re-deriving it.
    // A new note takes the plain title and falls back to "Title 2.md" on collision, so
    // filenames stay readable — the id lives in the front-matter.
    const path =
      existingPath ??
      uniqueNotePath(notePath(notebookDir, remote.title, remote.id), (candidate) =>
        this.vault.exists ? this.vault.exists(candidate) : false,
      );

    const stamp = {
      [FRONTMATTER_ID]: remote.id,
      [FRONTMATTER_NOTEBOOK]: remote.notebookId,
      [FRONTMATTER_HASH]: remote.contentHash ?? "",
    };
    const body = remote.contentMarkdown ?? "";
    const content = writeFrontMatter(body, stamp);
    await this.vault.write(path, content);

    state.notes ??= {};
    state.notes[remote.id] = {
      path,
      // Compare on the *content* hash, never the server's opaque `contentHash`: the two
      // are different strings for the same text, and mixing them made every note look
      // locally modified on the next run.
      remoteHash: await hashOfMarkdown(body),
      remoteRevision: remote.revision ?? 0,
      // `expectedContentHash` for PATCH must stay the server's own value.
      serverContentHash: remote.contentHash ?? "",
      localHash: await hashOfMarkdown(body),
    };
    return path;
  }

  /**
   * Uploads the attachments a note references and rewrites the links.
   *
   * Returns the rewritten markdown, or `null` when nothing changed. Uploads are recorded
   * in `state.attachments` keyed by vault path, so a note edited ten times uploads each
   * image once.
   *
   * Failures are non-fatal per file: a broken reference must not block the text sync.
   */
  async syncAttachments(memoId, markdown, notePath, state) {
    if (!this.vault.readBinary) return null;

    const references = findLocalReferences(markdown, { notePath });
    if (references.length === 0) return null;

    state.attachments ??= {};
    const known = new Map(Object.entries(state.attachments));
    const pending = pendingUploads(references, known, () => true);
    if (pending.length === 0) return null;

    let uploaded = 0;
    for (const path of pending) {
      try {
        const bytes = await this.vault.readBinary(path);
        if (!bytes) continue;
        const resource = await this.client.uploadResource(memoId, {
          filename: path.split("/").pop() ?? path,
          mimeType: mimeForPath(path),
          bytes,
        });
        const link = resourceLink(resource);
        if (!link) continue;
        state.attachments[path] = link;
        known.set(path, link);
        uploaded += 1;
      } catch (error) {
        this.log(`attachment ${path} failed: ${error.message}`);
      }
    }

    if (uploaded === 0) return null;
    this.log(`uploaded ${uploaded} attachment(s) for ${notePath}`);
    return rewriteReferences(markdown, notePath, (path) => known.get(path) ?? null);
  }

  async pushLocal(entry, remote, state) {
    const body = entry.parsed.body;
    const tags = normalizeTags(entry.parsed.data.tags);
    const title = entry.parsed.data[FRONTMATTER_ID]
      ? (entry.parsed.data.title ?? null)
      : deriveTitle(entry.path, body);

    // Upload any attachments this note references before pushing the markdown, then
    // rewrite the references so other clients can resolve them.
    const rewritten = await this.syncAttachments(remote.id, body, entry.path, state);
    const nextBody = rewritten ?? body;

    try {
      const updated = await this.client.updateMemo(remote.id, {
        expectedRevision: remote.revision,
        // The server compares against its own hash, not ours.
        expectedContentHash: remote.contentHash,
        title: title ?? undefined,
        contentMarkdown: nextBody,
        tags,
      });
      state.notes ??= {};
      state.notes[remote.id] = {
        path: entry.path,
        remoteHash: await hashOfMarkdown(nextBody),
        remoteRevision: updated?.revision ?? remote.revision,
        serverContentHash: updated?.contentHash ?? remote.contentHash,
        localHash: await hashOfMarkdown(nextBody),
      };

      // If references were rewritten, the vault copy must match what we just pushed,
      // otherwise the next run sees a local edit that does not exist.
      if (rewritten && rewritten !== body) {
        await this.vault.write(entry.path, writeFrontMatter(rewritten, entry.parsed.data));
      }
    } catch (error) {
      if (error.isConflict) {
        const target = conflictPath(entry.path);
        await this.vault.write(target, entry.content);
        this.log(`push conflict kept: ${target}`);
        return;
      }
      throw error;
    }
  }

  async createRemoteFromLocal(file, parsed, notebooks, state) {
    const notebookId = parsed.data[FRONTMATTER_NOTEBOOK] ?? notebooks.byId.keys().next().value;
    if (!notebookId) {
      this.log(`skip ${file.path}: no notebook to place it in`);
      return false;
    }
    const body = parsed.body;
    const created = await this.client.createMemo({
      notebookId,
      title: deriveTitle(file.path, body),
      contentMarkdown: body,
      tags: normalizeTags(parsed.data.tags),
      createdAt: isoOrUndefined(parsed.data.created),
      updatedAt: isoOrUndefined(parsed.data.updated),
    });

    // Stamp the new id back into the file so the next run recognises it.
    await this.vault.write(
      file.path,
      writeFrontMatter(file.content, {
        [FRONTMATTER_ID]: created.id,
        [FRONTMATTER_NOTEBOOK]: created.notebookId,
        [FRONTMATTER_HASH]: created.contentHash ?? "",
      }),
    );
    state.notes ??= {};
    const createdHash = await hashOfMarkdown(created.contentMarkdown ?? body);
    state.notes[created.id] = {
      path: file.path,
      remoteHash: createdHash,
      remoteRevision: created.revision ?? 0,
      serverContentHash: created.contentHash ?? '',
      localHash: createdHash,
    };
    return true;
  }
}

/** Hash of the bare markdown, ignoring the front-matter block we manage. */
export async function hashOfMarkdown(markdown) {
  return contentHash(String(markdown ?? "").replace(/\r\n/g, "\n").trimEnd());
}

function deriveTitle(path, body) {
  const heading = String(body ?? "").match(/^#\s+(.+)$/m);
  if (heading) return heading[1].trim().slice(0, 160);
  const name = path.split("/").pop() ?? "";
  return name.replace(/\.md$/i, "").replace(/-[A-Za-z0-9]{10}$/, "") || null;
}

function isoOrUndefined(value) {
  if (!value) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

export { STATE_FILE, CONFLICT_DIR };
