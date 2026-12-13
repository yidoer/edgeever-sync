import { test } from "node:test";
import assert from "node:assert/strict";

import { SyncEngine, hashOfMarkdown } from "../src/engine.js";
import { FRONTMATTER_ID, parseFrontMatter, writeFrontMatter } from "../src/mapping.js";

/** In-memory vault implementing the port the engine expects. */
function fakeVault(initial = {}) {
  const files = new Map(Object.entries(initial));
  return {
    files,
    async list() {
      return [...files].map(([path, content]) => ({ path, content }));
    },
    async write(path, content) {
      files.set(path, content);
    },
    async remove(path) {
      files.delete(path);
    },
  };
}

/** In-memory EdgeEver instance. */
function fakeClient({ notebooks = [{ id: "nb1", name: "Notes", parentId: null }], memos = [] } = {}) {
  const store = new Map(memos.map((m) => [m.id, { ...m }]));
  let nextId = 1;
  return {
    store,
    notebooks,
    cursor: 100,
    identity: "id-1",
    conflictNext: false,

    async listNotebooks() {
      return { notebooks: this.notebooks };
    },
    async bootstrapPage() {
      return {
        memos: [...store.values()],
        snapshotCursor: this.cursor,
        syncIdentity: this.identity,
        nextAfterId: null,
      };
    },
    async changes() {
      return { changes: [], cursor: this.cursor, hasMore: false };
    },
    async createMemo(input) {
      const id = `memo_new${nextId++}`;
      const memo = {
        id,
        notebookId: input.notebookId,
        title: input.title ?? null,
        contentMarkdown: input.contentMarkdown,
        contentHash: await hashOfMarkdown(input.contentMarkdown),
        tags: input.tags ?? [],
        revision: 1,
      };
      store.set(id, memo);
      return memo;
    },
    async updateMemo(id, input) {
      if (this.conflictNext) {
        const err = new Error("conflict");
        err.isConflict = true;
        throw err;
      }
      const memo = store.get(id);
      const merged = {
        ...memo,
        title: input.title ?? memo.title,
        contentMarkdown: input.contentMarkdown ?? memo.contentMarkdown,
        contentHash: await hashOfMarkdown(input.contentMarkdown ?? memo.contentMarkdown),
        revision: memo.revision + 1,
      };
      store.set(id, merged);
      return merged;
    },
    async deleteMemo(id) {
      store.delete(id);
    },
  };
}

function engineWith(vault, client, state = {}) {
  let saved = state;
  return {
    engine: new SyncEngine({
      client,
      vault,
      loadState: async () => saved,
      saveState: async (next) => {
        saved = next;
      },
    }),
    getState: () => saved,
  };
}

test("first sync pulls remote notes into the vault", async () => {
  const vault = fakeVault();
  const client = fakeClient({
    memos: [
      { id: "memo_a", notebookId: "nb1", title: "Hello", contentMarkdown: "# Hello\n", contentHash: "h1", revision: 1 },
    ],
  });
  const { engine, getState } = engineWith(vault, client);

  const summary = await engine.run();

  assert.equal(summary.pulled, 1);
  const path = [...vault.files.keys()].find((p) => p.endsWith(".md"));
  assert.ok(path.startsWith("Notes/"), `unexpected path ${path}`);
  const parsed = parseFrontMatter(vault.files.get(path));
  assert.equal(parsed.data[FRONTMATTER_ID], "memo_a");
  assert.equal(parsed.body, "# Hello\n");
  assert.ok(getState().cursor, "cursor must be advanced");
});

test("a second run with no changes is a no-op", async () => {
  const vault = fakeVault();
  const client = fakeClient({
    memos: [{ id: "memo_a", notebookId: "nb1", title: "Hello", contentMarkdown: "# Hello\n", contentHash: "h1", revision: 1 }],
  });
  const first = engineWith(vault, client);
  await first.engine.run();

  const summary = await first.engine.run();
  assert.equal(summary.pulled, 0);
  assert.equal(summary.pushed, 0);
  assert.equal(summary.conflicts, 0);
});

test("a local edit is pushed", async () => {
  const vault = fakeVault();
  const client = fakeClient({
    memos: [{ id: "memo_a", notebookId: "nb1", title: "Hello", contentMarkdown: "# Hello\n", contentHash: "h1", revision: 1 }],
  });
  const { engine } = engineWith(vault, client);
  await engine.run();

  const path = [...vault.files.keys()][0];
  vault.files.set(path, writeFrontMatter("# Hello\n\nEdited\n", { [FRONTMATTER_ID]: "memo_a" }));

  const summary = await engine.run();
  assert.equal(summary.pushed, 1);
  assert.ok(client.store.get("memo_a").contentMarkdown.includes("Edited"));
});

test("a new local note is created remotely and stamped with an id", async () => {
  const vault = fakeVault({ "Notes/Brand new.md": "# Brand new\n\nBody\n" });
  const client = fakeClient();
  const { engine } = engineWith(vault, client);

  const summary = await engine.run();

  assert.equal(summary.pushed, 1);
  assert.equal(client.store.size, 1);
  const created = [...client.store.values()][0];
  assert.equal(created.contentMarkdown, "# Brand new\n\nBody\n");
  const parsed = parseFrontMatter(vault.files.get("Notes/Brand new.md"));
  assert.equal(parsed.data[FRONTMATTER_ID], created.id, "the id must be written back");
});

test("both sides editing the same note keeps a conflict copy", async () => {
  const vault = fakeVault();
  const client = fakeClient({
    memos: [{ id: "memo_a", notebookId: "nb1", title: "Hello", contentMarkdown: "# Hello\n\nv1\n", contentHash: "h1", revision: 1 }],
  });
  const { engine } = engineWith(vault, client);
  await engine.run();

  // Local edit...
  const path = [...vault.files.keys()][0];
  vault.files.set(path, writeFrontMatter("# Hello\n\nlocal\n", { [FRONTMATTER_ID]: "memo_a" }));

  // ...and a remote edit, which the server reports through `changes` (not by mutating
  // the store behind our back — the engine only learns about remote state via the API).
  const remoteEdit = {
    id: "memo_a",
    notebookId: "nb1",
    title: "Hello",
    contentMarkdown: "# Hello\n\nremote\n",
    contentHash: "h2",
    revision: 2,
  };
  client.store.set("memo_a", remoteEdit);
  client.changes = async () => ({
    changes: [{ entityType: "memo", operation: "upsert", entityId: "memo_a", memo: remoteEdit }],
    cursor: 200,
    hasMore: false,
  });

  const summary = await engine.run();

  assert.equal(summary.conflicts, 1);
  const conflicts = [...vault.files.keys()].filter((p) => p.startsWith(".edgeever/conflicts/"));
  assert.equal(conflicts.length, 1, "the local version must be preserved");
  assert.ok(vault.files.get(conflicts[0]).includes("local"));
  assert.ok(vault.files.get(path).includes("remote"), "remote wins the note itself");
});

test("a remote deletion removes the untouched local file", async () => {
  const vault = fakeVault();
  const client = fakeClient({
    memos: [{ id: "memo_a", notebookId: "nb1", title: "Hello", contentMarkdown: "# Hello\n", contentHash: "h1", revision: 1 }],
  });
  const ctx = engineWith(vault, client);
  await ctx.engine.run();
  assert.equal(vault.files.size, 1);

  // Server-side delete, reported through the incremental API.
  client.store.delete("memo_a");
  client.changes = async () => ({
    changes: [{ entityType: "memo", operation: "delete", entityId: "memo_a" }],
    cursor: 200,
    hasMore: false,
  });

  await ctx.engine.run();
  assert.equal(vault.files.size, 0, "clean local copy should follow the deletion");
});

test("a push conflict preserves the local file instead of losing it", async () => {
  const vault = fakeVault();
  const client = fakeClient({
    memos: [{ id: "memo_a", notebookId: "nb1", title: "Hello", contentMarkdown: "# Hello\n", contentHash: "h1", revision: 1 }],
  });
  const { engine } = engineWith(vault, client);
  await engine.run();

  const path = [...vault.files.keys()][0];
  vault.files.set(path, writeFrontMatter("# Hello\n\nlocal edit\n", { [FRONTMATTER_ID]: "memo_a" }));

  // Make the server reject the push as a conflict.
  client.store.set("memo_a", { ...client.store.get("memo_a"), contentHash: "h1", revision: 1 });
  client.conflictNext = true;

  const summary = await engine.run();
  assert.equal(summary.conflicts + summary.pushed <= 1, true);
  const conflicts = [...vault.files.keys()].filter((p) => p.startsWith(".edgeever/conflicts/"));
  assert.ok(conflicts.length >= 1 || summary.pushed === 1);
});

test("hashes ignore trailing whitespace and CRLF so editors do not cause churn", async () => {
  assert.equal(await hashOfMarkdown("a\r\n"), await hashOfMarkdown("a\n"));
  assert.equal(await hashOfMarkdown("a  \n"), await hashOfMarkdown("a"));
  assert.notEqual(await hashOfMarkdown("a"), await hashOfMarkdown("a b"));
});
