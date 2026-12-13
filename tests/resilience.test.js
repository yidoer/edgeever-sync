import { test } from "node:test";
import assert from "node:assert/strict";

import { SyncEngine } from "../src/engine.js";
import { FRONTMATTER_ID, parseFrontMatter } from "../src/mapping.js";

/**
 * The vault port's `write` must survive a path that already exists.
 *
 * In Obsidian `vault.create()` throws "File already exists" — because the file index is
 * eventually consistent, a path can appear taken even to a caller that just checked. That
 * error aborted the whole sync, and because state is saved at the end, the next run
 * started from zero and hit the same wall. These tests pin the behaviour the engine needs
 * from its port: overwrite is always acceptable, because the merge already decided.
 */
function overwritingVault(initial = {}) {
  const files = new Map(Object.entries(initial));
  return {
    files,
    writes: [],
    async list() {
      return [...files].map(([path, content]) => ({ path, content }));
    },
    async write(path, content) {
      this.writes.push(path);
      // Deliberately unconditional: a correct port must not fail on an existing path.
      files.set(path, content);
    },
    async remove(path) {
      files.delete(path);
    },
  };
}

function oneNoteClient(memos) {
  const store = new Map(memos.map((m) => [m.id, m]));
  return {
    store,
    async listNotebooks() {
      return { notebooks: [{ id: "nb1", name: "Notes", parentId: null }] };
    },
    async bootstrapPage() {
      return { memos: [...store.values()], snapshotCursor: 1, syncIdentity: "i1", nextAfterId: null };
    },
    async changes() {
      return { changes: [], cursor: 1, hasMore: false };
    },
    async createMemo(input) {
      const memo = { id: `memo_${store.size + 1}`, ...input, revision: 1, contentHash: "h" };
      store.set(memo.id, memo);
      return memo;
    },
    async updateMemo(id, input) {
      const memo = { ...store.get(id), ...input, revision: 2 };
      store.set(id, memo);
      return memo;
    },
    async deleteMemo(id) {
      store.delete(id);
    },
  };
}

test("writing a note that already exists does not abort the sync", async () => {
  // The exact shape that failed: the note is on disk AND on the server, but state is
  // empty (lost), so the engine decides to create it.
  const existing = [
    "---",
    "edgeever-id: memo_a",
    "---",
    "",
    "# Hello",
    "",
  ].join("\n");

  const vault = overwritingVault({ "Notes/Hello-memoa.md": existing });
  const client = oneNoteClient([
    { id: "memo_a", notebookId: "nb1", title: "Hello", contentMarkdown: "# Hello\n", contentHash: "srv", revision: 1 },
  ]);

  let state = { notes: {}, memos: {}, cursor: 0, syncIdentity: null };
  const engine = new SyncEngine({
    client,
    vault,
    loadState: async () => state,
    saveState: async (next) => {
      state = next;
    },
  });

  await assert.doesNotReject(() => engine.run(), "an existing path must not fail the sync");
  assert.ok(vault.files.has("Notes/Hello-memoa.md"));
});

test("state is checkpointed during the run, not only at the end", async () => {
  const vault = overwritingVault();
  const memos = [
    { id: "memo_1", notebookId: "nb1", title: "One", contentMarkdown: "# One\n", contentHash: "h1", revision: 1 },
    { id: "memo_2", notebookId: "nb1", title: "Two", contentMarkdown: "# Two\n", contentHash: "h2", revision: 1 },
    { id: "memo_3", notebookId: "nb1", title: "Three", contentMarkdown: "# Three\n", contentHash: "h3", revision: 1 },
  ];
  const client = oneNoteClient(memos);

  const saves = [];
  let state = { notes: {}, memos: {}, cursor: 0, syncIdentity: null };
  const engine = new SyncEngine({
    client,
    vault,
    loadState: async () => state,
    saveState: async (next) => {
      // Snapshot as JSON so later mutations of `next` cannot rewrite history.
      saves.push(JSON.parse(JSON.stringify(next)));
      state = next;
    },
  });

  await engine.run();

  assert.ok(saves.length > 1, "state must be written more than once during a run");
  // An early checkpoint must already know about at least one note.
  const withNotes = saves.filter((s) => Object.keys(s.notes ?? {}).length > 0);
  assert.ok(withNotes.length > 0, "at least one intermediate save must carry note state");
});

test("a checkpoint failure does not stop the pull, but a final save failure surfaces", async () => {
  const vault = overwritingVault();
  const client = oneNoteClient([
    { id: "memo_a", notebookId: "nb1", title: "Hello", contentMarkdown: "# Hello\n", contentHash: "h", revision: 1 },
  ]);

  let state = { notes: {}, memos: {}, cursor: 0, syncIdentity: null };
  let calls = 0;
  const engine = new SyncEngine({
    client,
    vault,
    loadState: async () => state,
    saveState: async (next) => {
      calls += 1;
      state = next;
      // Fail only the *checkpoint* (call 1). The final save is call 2 and must succeed,
      // so the distinction between "recoverable" and "fatal" stays observable.
      if (calls === 1) throw new Error("disk full");
    },
  });

  const summary = await engine.run();
  assert.equal(summary.pulled, 1, "a checkpoint failure must not stop the pull");
  // One checkpoint after the note, plus the final save.
  assert.equal(calls, 2, "the run must still reach its final save");
  assert.ok(vault.files.size >= 1, "the note must have been written despite the failures");
});

test("a final state save failure is reported to the caller", async () => {
  // Losing the state file means the next run re-does work and can trip over existing
  // files, so it must not be silent.
  const vault = overwritingVault();
  const client = oneNoteClient([]);

  const engine = new SyncEngine({
    client,
    vault,
    loadState: async () => ({ notes: {}, memos: {}, cursor: 0, syncIdentity: null }),
    saveState: async () => {
      throw new Error("read-only vault");
    },
  });

  await assert.rejects(() => engine.run(), /read-only vault/);
});

test("a note already stamped with an id is recognised even when state is lost", async () => {
  // After a lost state file the on-disk id is the only link back to the memo. The engine
  // must use it to update rather than create a duplicate.
  const stamped = ["---", "edgeever-id: memo_a", "---", "", "# Hello", "", "edited", ""].join("\n");
  const vault = overwritingVault({ "Notes/Hello-memoa.md": stamped });
  const client = oneNoteClient([
    { id: "memo_a", notebookId: "nb1", title: "Hello", contentMarkdown: "# Hello\n", contentHash: "h", revision: 1 },
  ]);

  let state = { notes: {}, memos: {}, cursor: 0, syncIdentity: null };
  const engine = new SyncEngine({
    client,
    vault,
    loadState: async () => state,
    saveState: async (next) => {
      state = next;
    },
  });

  await engine.run();
  assert.equal(client.store.size, 1, "must not create a duplicate memo");
  assert.ok(state.notes.memo_a, "the existing id must be adopted into state");
  const parsed = parseFrontMatter(vault.files.get("Notes/Hello-memoa.md"));
  assert.equal(parsed.data[FRONTMATTER_ID], "memo_a");
});
