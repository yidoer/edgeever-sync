import { test } from "node:test";
import assert from "node:assert/strict";

import {
  contentHash,
  notePath,
  notebookPath,
  parseFrontMatter,
  normalizeTags,
  sanitizeSegment,
  uniqueNotePath,
  writeFrontMatter,
} from "../src/mapping.js";

test("sanitizeSegment strips filesystem metacharacters", () => {
  assert.equal(sanitizeSegment('a/b:c*d?e"f<g>h|i'), "a-b-c-d-e-f-g-h-i");
  assert.equal(sanitizeSegment("   "), "Untitled");
  assert.equal(sanitizeSegment(null, "Fallback"), "Fallback");
  assert.ok(sanitizeSegment("x".repeat(200)).length <= 80);
});

test("notePath is just the title — the id lives in front-matter", () => {
  // Filenames used to carry a 10-char id suffix, which made the vault unreadable.
  assert.equal(notePath("Notes", "Meeting", "memo_0af31c9d1111"), "Notes/Meeting.md");
  assert.equal(notePath(null, "Meeting", "memo_x"), "Meeting.md");
});

test("same-titled notes are de-duplicated with a counter, not a hash", () => {
  const taken = new Set();
  const isTaken = (p) => taken.has(p);
  const first = uniqueNotePath(notePath("Notes", "Meeting"), isTaken);
  taken.add(first);
  const second = uniqueNotePath(notePath("Notes", "Meeting"), isTaken);
  taken.add(second);
  const third = uniqueNotePath(notePath("Notes", "Meeting"), isTaken);

  assert.equal(first, "Notes/Meeting.md");
  assert.equal(second, "Notes/Meeting 2.md");
  assert.equal(third, "Notes/Meeting 3.md");
});

test("notePath handles a missing folder and a missing title", () => {
  assert.equal(notePath(null, "T", "memo_abc123def456"), "T.md");
  assert.equal(notePath("", null, "memo_abc123def456"), "Untitled.md");
});

test("untitled notes de-duplicate cleanly", () => {
  const taken = new Set(["Untitled.md"]);
  assert.equal(uniqueNotePath("Untitled.md", (p) => taken.has(p)), "Untitled 2.md");
});

test("notebookPath walks parents and survives a cycle", () => {
  const byId = new Map([
    ["root", { id: "root", name: "Work", parentId: null }],
    ["child", { id: "child", name: "Q1", parentId: "root" }],
  ]);
  assert.equal(notebookPath(byId.get("child"), byId), "Work/Q1");

  // A malformed tree must terminate instead of looping forever.
  const cyclic = new Map([
    ["a", { id: "a", name: "A", parentId: "b" }],
    ["b", { id: "b", name: "B", parentId: "a" }],
  ]);
  assert.doesNotThrow(() => notebookPath(cyclic.get("a"), cyclic));
});

test("parseFrontMatter reads our keys and tags", () => {
  const raw = [
    "---",
    "edgeever-id: memo_1",
    "edgeever-notebook: nb_1",
    "tags:",
    "  - work",
    "  - idea",
    "---",
    "",
    "# Title",
    "",
    "Body",
  ].join("\n");

  const { data, body } = parseFrontMatter(raw);
  assert.equal(data["edgeever-id"], "memo_1");
  assert.deepEqual(data.tags, ["work", "idea"]);
  assert.equal(body, "# Title\n\nBody");
});

// Regression: the parser used to return the *string* "[excalidraw]" for flow-style lists,
// which the engine forwarded to EdgeEver's schema and got a 400 back
// ("expected array, received string") — the whole sync failed.
test("flow-style tag lists parse as arrays", () => {
  assert.deepEqual(parseFrontMatter("---\ntags: [excalidraw]\n---\nbody").data.tags, ["excalidraw"]);
  assert.deepEqual(parseFrontMatter("---\ntags: [a, b]\n---\nbody").data.tags, ["a", "b"]);
  assert.deepEqual(
    parseFrontMatter('---\ntags: [a, "c, d"]\n---\nbody').data.tags,
    ["a", "c, d"],
  );
});

test("a scalar tag parses as a one-element array", () => {
  assert.deepEqual(parseFrontMatter("---\ntags: zhihu-answer\n---\nbody").data.tags, [
    "zhihu-answer",
  ]);
});

test("quoted scalar tags are unquoted", () => {
  assert.deepEqual(parseFrontMatter('---\ntags: "my tag"\n---\nbody').data.tags, ["my tag"]);
});

test("an empty tag block yields no tags key", () => {
  assert.equal(parseFrontMatter("---\ntags:\n---\nbody").data.tags, undefined);
});

test("normalizeTags always produces a string array", () => {
  assert.deepEqual(normalizeTags(["a", "b"]), ["a", "b"]);
  assert.deepEqual(normalizeTags("a"), ["a"]);
  assert.deepEqual(normalizeTags("[a, b]"), ["a", "b"]);
  assert.deepEqual(normalizeTags(undefined), []);
  assert.deepEqual(normalizeTags(null), []);
  assert.deepEqual(normalizeTags("  "), []);
  assert.deepEqual(normalizeTags([" a ", "", "b"]), ["a", "b"]);
});

test("a note with flow tags survives a parse→normalize round trip", () => {
  // This is the exact shape that broke: parse must not hand a string to the API.
  const parsed = parseFrontMatter("---\ntags: [excalidraw]\n---\n# Drawing\n");
  const tags = normalizeTags(parsed.data.tags);
  assert.ok(Array.isArray(tags), "tags must be an array");
  assert.deepEqual(tags, ["excalidraw"]);
});

test("parseFrontMatter leaves plain notes alone", () => {
  const { data, body } = parseFrontMatter("just text");
  assert.deepEqual(data, {});
  assert.equal(body, "just text");
});

test("parseFrontMatter tolerates an unterminated block", () => {
  const raw = "---\nedgeever-id: x\nno end";
  assert.equal(parseFrontMatter(raw).body, raw);
});

test("writeFrontMatter preserves foreign keys", () => {
  // Users keep their own properties; clobbering them would be hostile.
  const original = ["---", "aliases: [A]", "my-key: keep-me", "---", "", "Body"].join("\n");
  const out = writeFrontMatter(original, { "edgeever-id": "memo_9" });

  assert.ok(out.includes("my-key: keep-me"));
  assert.ok(out.includes("aliases: [A]"));
  assert.ok(out.includes("edgeever-id: memo_9"));
  assert.ok(out.endsWith("Body"));
});

test("writeFrontMatter is idempotent", () => {
  const values = { "edgeever-id": "memo_1", "edgeever-notebook": "nb_1" };
  const once = writeFrontMatter("Body\n", values);
  const twice = writeFrontMatter(once, values);
  assert.equal(once, twice);
});

test("contentHash is stable sha-256 hex", async () => {
  const hash = await contentHash("hello");
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.equal(hash, await contentHash("hello"));
  assert.notEqual(hash, await contentHash("hello "));
});
