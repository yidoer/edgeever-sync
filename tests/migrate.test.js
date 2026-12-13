import { test } from "node:test";
import assert from "node:assert/strict";

import { cleanLegacyName, planLegacyRenames } from "../src/migrate.js";

test("strips the legacy id suffix", () => {
  assert.equal(cleanLegacyName("奶茶店讨论-ec13f8f4bd.md"), "奶茶店讨论.md");
  assert.equal(cleanLegacyName("Notes/Weekly sync-a1b2c3d4e5.md"), "Notes/Weekly sync.md");
});

test("keeps the folder", () => {
  assert.equal(cleanLegacyName("a/b/c/Title-0123456789.md"), "a/b/c/Title.md");
});

test("leaves ordinary filenames alone", () => {
  assert.equal(cleanLegacyName("Report.md"), null);
  assert.equal(cleanLegacyName("notes-2024.md"), null);
  assert.equal(cleanLegacyName("my-file-name.md"), null);
  // Only exactly ten trailing characters count.
  assert.equal(cleanLegacyName("Title-abc123.md"), null);
  assert.equal(cleanLegacyName("Title-abcdefghijk.md"), null);
});

test("refuses a name that would become empty", () => {
  assert.equal(cleanLegacyName("-0123456789.md"), null);
});

test("plans renames only for notes carrying an id", () => {
  const paths = ["A-0123456789.md", "B.md", "C-0123456789.md"];
  const withId = new Set(["A-0123456789.md", "B.md"]);
  const plan = planLegacyRenames(paths, (p) => withId.has(p));

  assert.deepEqual(plan, [{ from: "A-0123456789.md", to: "A.md" }]);
  // "C-…" has no id, so it is treated as a user file and never touched.
});

test("avoids colliding with an existing file", () => {
  const paths = ["Title.md", "Title-0123456789.md"];
  const plan = planLegacyRenames(paths, () => true);
  assert.deepEqual(plan, [{ from: "Title-0123456789.md", to: "Title 2.md" }]);
});

test("two legacy files with the same stem get numbered", () => {
  const paths = ["T-0123456789.md", "T-9876543210.md"];
  const plan = planLegacyRenames(paths, () => true);
  assert.equal(plan.length, 2);
  // The first one takes the clean name; the second gets " 2". Nothing is left unsuffixed
  // and nothing collides.
  const targets = plan.map((p) => p.to).sort();
  assert.deepEqual(targets, ["T 2.md", "T.md"]);
  assert.equal(new Set(targets).size, 2, "targets must be distinct");
});

test("is deterministic across runs", () => {
  const paths = ["T-0123456789.md", "T-9876543210.md"];
  const a = planLegacyRenames(paths, () => true);
  const b = planLegacyRenames([...paths].reverse(), () => true);
  assert.deepEqual(a, b);
});

test("ignores paths that are already clean", () => {
  assert.deepEqual(planLegacyRenames(["Clean.md"], () => true), []);
});
