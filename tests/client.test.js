import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";

import { EdgeEverClient, EdgeEverError, normalizeInstanceUrl } from "../src/client.js";
import { SyncEngine } from "../src/engine.js";
import { parseFrontMatter } from "../src/mapping.js";

/**
 * Stands in for Obsidian's `requestUrl`, which is just an HTTP client. Using Node's
 * fetch here means the client's own request shaping (method, path, headers, body) is
 * exercised for real instead of mocked away.
 */
async function httpRequestUrl({ url, method = "GET", headers = {}, body }) {
  const response = await fetch(url, { method, headers, body });
  const text = await response.text();
  return {
    status: response.status,
    text,
    get json() {
      try {
        return JSON.parse(text);
      } catch {
        return null;
      }
    },
  };
}

/** A tiny EdgeEver stand-in that speaks the real endpoints the client uses. */
async function startServer() {
  const memos = new Map();
  const notebooks = [{ id: "nb1", name: "Notes", parentId: null, position: 0 }];
  let cursor = 1;
  const changes = [];
  let revision = 1;

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const send = (status, payload) => {
      const text = JSON.stringify(payload);
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(text);
    };
    const readBody = async () => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      return chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
    };

    if (url.pathname === "/api/health") return send(200, { ok: true, name: "edgeever-stub" });

    if (url.pathname === "/api/v1/auth/login" && req.method === "POST") {
      const body = await readBody();
      if (body.password !== "secret") {
        return send(401, { error: { code: "invalid_credentials", message: "bad password" } });
      }
      return send(200, { sessionToken: "token-1", user: { username: body.username } });
    }

    const auth = req.headers.authorization;
    if (auth !== "Bearer token-1") {
      return send(401, { error: { code: "unauthorized", message: "no session" } });
    }

    if (url.pathname === "/api/v1/notebooks") return send(200, { notebooks });

    if (url.pathname === "/api/v1/sync/bootstrap") {
      const limit = Number(url.searchParams.get("limit") ?? 100);
      const list = [...memos.values()].sort((a, b) => a.id.localeCompare(b.id));
      return send(200, {
        memos: list.slice(0, limit),
        snapshotCursor: cursor,
        syncIdentity: "identity-1",
        totalCount: list.length,
        nextAfterId: list.length > limit ? list[limit - 1].id : null,
      });
    }

    if (url.pathname === "/api/v1/sync/changes") {
      const from = Number(url.searchParams.get("cursor") ?? 0);
      const page = changes.filter((c) => c.id > from);
      return send(200, {
        changes: page.map(({ id, ...rest }) => ({ ...rest, changeId: id })),
        cursor: page.length ? page[page.length - 1].id : from,
        hasMore: false,
        serverCursor: cursor,
      });
    }

    if (url.pathname === "/api/v1/memos" && req.method === "POST") {
      const body = await readBody();
      const id = `memo_${String(memos.size + 1).padStart(4, "0")}`;
      const memo = {
        id,
        notebookId: body.notebookId,
        title: body.title ?? null,
        contentMarkdown: body.contentMarkdown ?? "",
        contentHash: `hash-${revision++}`,
        tags: body.tags ?? [],
        revision: 1,
        deletedAt: null,
      };
      memos.set(id, memo);
      changes.push({ id: ++cursor, entityType: "memo", operation: "upsert", entityId: id, memo });
      return send(200, { memo });
    }

    const memoMatch = url.pathname.match(/^\/api\/v1\/memos\/([^/]+)$/);
    if (memoMatch) {
      const id = decodeURIComponent(memoMatch[1]);
      if (req.method === "GET") {
        const memo = memos.get(id);
        return memo ? send(200, { memo }) : send(404, { error: { code: "not_found" } });
      }
      if (req.method === "PATCH") {
        const body = await readBody();
        const memo = memos.get(id);
        if (!memo) return send(404, { error: { code: "not_found" } });
        if (body.expectedRevision !== undefined && body.expectedRevision !== memo.revision) {
          return send(409, { error: { code: "revision_conflict", message: "stale revision" } });
        }
        if (body.expectedContentHash && body.expectedContentHash !== memo.contentHash) {
          return send(409, { error: { code: "hash_conflict", message: "stale hash" } });
        }
        const updated = {
          ...memo,
          title: body.title ?? memo.title,
          contentMarkdown: body.contentMarkdown ?? memo.contentMarkdown,
          contentHash: `hash-${revision++}`,
          revision: memo.revision + 1,
        };
        memos.set(id, updated);
        changes.push({ id: ++cursor, entityType: "memo", operation: "upsert", entityId: id, memo: updated });
        return send(200, { memo: updated });
      }
      if (req.method === "DELETE") {
        const memo = memos.get(id);
        memos.delete(id);
        changes.push({ id: ++cursor, entityType: "memo", operation: "delete", entityId: id });
        return send(200, { ok: true, memo });
      }
    }

    return send(404, { error: { code: "not_found", message: url.pathname } });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    memos,
    notebooks,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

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

function makeClient(baseUrl) {
  let token = null;
  const client = new EdgeEverClient({
    requestUrl: httpRequestUrl,
    getBaseUrl: () => baseUrl,
    getToken: () => token,
    onToken: async (next) => {
      token = next;
    },
  });
  return { client, getToken: () => token };
}

test("normalizeInstanceUrl adds a scheme and trims slashes", () => {
  assert.equal(normalizeInstanceUrl("demo.edgeever.org"), "https://demo.edgeever.org");
  assert.equal(normalizeInstanceUrl("http://localhost:8799/"), "http://localhost:8799");
  assert.equal(normalizeInstanceUrl(""), "");
});

test("login stores the session token", async () => {
  const server = await startServer();
  try {
    const { client, getToken } = makeClient(server.baseUrl);
    await client.login("alice", "secret", "device-1", "zh-CN");
    assert.equal(getToken(), "token-1");
  } finally {
    await server.close();
  }
});

test("a bad password surfaces as a typed error", async () => {
  const server = await startServer();
  try {
    const { client } = makeClient(server.baseUrl);
    await assert.rejects(
      () => client.login("alice", "wrong", "device-1"),
      (error) => {
        assert.ok(error instanceof EdgeEverError);
        assert.equal(error.status, 401);
        assert.equal(error.code, "invalid_credentials");
        return true;
      },
    );
  } finally {
    await server.close();
  }
});

test("unauthenticated reads are rejected", async () => {
  const server = await startServer();
  try {
    const { client } = makeClient(server.baseUrl);
    await assert.rejects(() => client.listNotebooks(), (error) => error.isUnauthorized);
  } finally {
    await server.close();
  }
});

test("end-to-end: local note reaches the server, remote note reaches the vault", async () => {
  const server = await startServer();
  try {
    const { client } = makeClient(server.baseUrl);
    await client.login("alice", "secret", "device-1");

    const vault = fakeVault({ "Notes/Local idea.md": "# Local idea\n\nwritten offline\n" });
    let state = { notes: {}, memos: {}, cursor: 0, syncIdentity: null };
    const engine = new SyncEngine({
      client,
      vault,
      loadState: async () => state,
      saveState: async (next) => {
        state = next;
      },
    });

    // --- run 1: push the local note, pull nothing (server is empty) --------
    const first = await engine.run();
    assert.equal(first.pushed, 1);
    assert.equal(server.memos.size, 1);

    const created = [...server.memos.values()][0];
    assert.equal(created.contentMarkdown, "# Local idea\n\nwritten offline\n");

    // --- the server gains a note we have never seen -----------------------
    server.memos.set("memo_remote", {
      id: "memo_remote",
      notebookId: "nb1",
      title: "From elsewhere",
      contentMarkdown: "# From elsewhere\n\nremote\n",
      contentHash: "hash-x",
      tags: [],
      revision: 1,
      deletedAt: null,
    });
    // Force a re-bootstrap so the engine sees it as a full snapshot.
    state = { notes: state.notes, memos: {}, cursor: 0, syncIdentity: null };

    const second = await engine.run();
    assert.equal(second.pulled, 1, "the new remote note must be pulled");

    const pulledPath = [...vault.files.keys()].find((p) => p.includes("From elsewhere"));
    assert.ok(pulledPath, "file should exist: " + [...vault.files.keys()].join(", "));
    const parsed = parseFrontMatter(vault.files.get(pulledPath));
    assert.equal(parsed.data["edgeever-id"], "memo_remote");
    assert.equal(parsed.body, "# From elsewhere\n\nremote\n");

    // --- the local note must not have been disturbed ----------------------
    const localPath = [...vault.files.keys()].find((p) => p.includes("Local idea"));
    assert.ok(localPath, "the pushed note must still be present");
  } finally {
    await server.close();
  }
});

test("a stale revision from the server is surfaced as a conflict, not silently overwritten", async () => {
  const server = await startServer();
  try {
    const { client } = makeClient(server.baseUrl);
    await client.login("alice", "secret", "device-1");

    const memo = await client.createMemo({
      notebookId: "nb1",
      title: "Race",
      contentMarkdown: "v1\n",
      tags: [],
    });

    // Someone else bumps the revision.
    server.memos.set(memo.id, { ...server.memos.get(memo.id), revision: 5, contentMarkdown: "theirs\n" });

    await assert.rejects(
      () =>
        client.updateMemo(memo.id, {
          expectedRevision: memo.revision,
          expectedContentHash: memo.contentHash,
          contentMarkdown: "mine\n",
        }),
      (error) => {
        assert.ok(error.isConflict);
        assert.equal(error.code, "revision_conflict");
        return true;
      },
    );

    // The server's version survived untouched.
    assert.equal(server.memos.get(memo.id).contentMarkdown, "theirs\n");
  } finally {
    await server.close();
  }
});

test("deleting remotely is reported through changes and removes the local file", async () => {
  const server = await startServer();
  try {
    const { client } = makeClient(server.baseUrl);
    await client.login("alice", "secret", "device-1");

    const memo = await client.createMemo({
      notebookId: "nb1",
      title: "Doomed",
      contentMarkdown: "# Doomed\n",
      tags: [],
    });

    const vault = fakeVault();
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
    assert.equal(vault.files.size, 1, "pulled on the first run");

    await client.deleteMemo(memo.id);
    const summary = await engine.run();

    assert.equal(summary.deleted, 1);
    assert.equal(vault.files.size, 0, "the local copy follows the remote deletion");
  } finally {
    await server.close();
  }
});
