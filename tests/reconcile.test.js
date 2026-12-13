import { test } from "node:test";
import assert from "node:assert/strict";

import { Action, conflictPath, formatStamp, pushPrecondition, reconcile } from "../src/reconcile.js";

const h = (v) => ({ hash: v });
const hm = (v, revision = 1) => ({ hash: v, revision });

test("nothing changed on either side", () => {
  assert.equal(reconcile(hm("a"), h("a"), hm("a")), Action.NOOP);
});

test("first sync with both sides present and identical is a noop", () => {
  assert.equal(reconcile(null, h("a"), hm("a")), Action.NOOP);
});

test("only local changed pushes", () => {
  assert.equal(reconcile(hm("a"), h("b"), hm("a")), Action.PUSH);
});

test("only remote changed pulls", () => {
  assert.equal(reconcile(hm("a"), h("a"), hm("b")), Action.PULL);
});

test("both changed to the same content is a noop", () => {
  assert.equal(reconcile(hm("a"), h("b"), hm("b")), Action.NOOP);
});

test("both changed differently conflicts and overwrites nothing", () => {
  assert.equal(reconcile(hm("a"), h("b"), hm("c")), Action.CONFLICT);
});

test("remote deletion with a clean local copy deletes locally", () => {
  assert.equal(reconcile(hm("a"), h("a"), null), Action.DELETE_LOCAL);
});

test("remote deletion of an edited local copy conflicts", () => {
  // Never silently discard edits just because the other side deleted.
  assert.equal(reconcile(hm("a"), h("b"), null), Action.DELETE_CONFLICT);
});

test("local deletion with an unchanged remote deletes remotely", () => {
  assert.equal(reconcile(hm("a"), null, hm("a")), Action.DELETE_REMOTE);
});

test("local deletion of an edited remote conflicts", () => {
  assert.equal(reconcile(hm("a"), null, hm("b")), Action.DELETE_CONFLICT);
});

test("both sides deleted is already done", () => {
  assert.equal(reconcile(hm("a"), null, null), Action.NOOP);
});

test("a brand-new local file pushes", () => {
  assert.equal(reconcile(null, h("new"), null), Action.PUSH);
});

test("a brand-new remote memo pulls", () => {
  assert.equal(reconcile(null, null, hm("new")), Action.PULL);
});

test("a never-synced note is never mistaken for a deletion", () => {
  // Regression: with no base, an absent remote means "not pushed yet", not "deleted
  // remotely". Treating it as a deletion wiped first-run files.
  assert.notEqual(reconcile(null, h("x"), null), Action.DELETE_LOCAL);
  assert.notEqual(reconcile(null, null, hm("x")), Action.DELETE_REMOTE);
});

test("a never-synced note present on both sides with different content conflicts", () => {
  assert.equal(reconcile(null, h("local"), hm("remote")), Action.CONFLICT);
});

test("push carries the optimistic-lock preconditions", () => {
  const pre = pushPrecondition(hm("base", 3), hm("remote", 4));
  assert.equal(pre.expectedRevision, 4);
  assert.equal(pre.expectedContentHash, "remote");
});

test("push without a remote sends no preconditions", () => {
  assert.deepEqual(pushPrecondition(hm("base", 3), null), {});
});

test("conflict copies keep the note name and a readable timestamp", () => {
  const path = conflictPath("Notes/Weekly sync.md", 1700000000000);
  assert.ok(path.startsWith(".edgeever/conflicts/"));
  assert.ok(path.includes("Weekly sync"));
  // Readable, not epoch millis: a human has to open this file.
  assert.match(path, /\(conflict \d{4}-\d{2}-\d{2} \d{4}\)/);
  assert.ok(path.endsWith(".md"));
});

test("formatStamp renders local time", () => {
  assert.match(formatStamp(1700000000000), /^\d{4}-\d{2}-\d{2} \d{4}$/);
});
