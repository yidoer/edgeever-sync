import { test } from "node:test";
import assert from "node:assert/strict";

import {
  buildMultipartBody,
  findLocalReferences,
  mimeForPath,
  pendingUploads,
  resolveRelative,
  resourceLink,
  rewriteReferences,
} from "../src/attachments.js";

test("mimeForPath maps common attachments", () => {
  assert.equal(mimeForPath("a/b/photo.PNG"), "image/png");
  assert.equal(mimeForPath("spec.pdf"), "application/pdf");
  assert.equal(mimeForPath("clip.mp4"), "video/mp4");
  assert.equal(mimeForPath("weird.zzz"), "application/octet-stream");
  assert.equal(mimeForPath(null), "application/octet-stream");
});

test("resolveRelative walks up and down", () => {
  assert.equal(resolveRelative("Notes/a.md", "img/p.png"), "Notes/img/p.png");
  assert.equal(resolveRelative("Notes/a.md", "../img/p.png"), "img/p.png");
  assert.equal(resolveRelative("a.md", "p.png"), "p.png");
  assert.equal(resolveRelative("Notes/a.md", "/abs/p.png"), "abs/p.png");
});

test("finds wikilink embeds", () => {
  const refs = findLocalReferences("![[photo.png]] and ![[doc.pdf|the doc]]", { notePath: "n.md" });
  assert.deepEqual(refs.sort(), ["doc.pdf", "photo.png"]);
});

test("finds markdown embeds and links", () => {
  const refs = findLocalReferences("![](img/a.png)\n[spec](files/spec.pdf)", { notePath: "n.md" });
  assert.deepEqual(refs.sort(), ["files/spec.pdf", "img/a.png"]);
});

test("finds angle-bracket paths with spaces", () => {
  const refs = findLocalReferences("![](<my image.png>)", { notePath: "n.md" });
  assert.deepEqual(refs, ["my image.png"]);
});

test("ignores external and already-uploaded references", () => {
  const md = [
    "![](https://example.com/x.png)",
    "![](data:image/png;base64,AAA)",
    "![](/api/v1/resources/abc/blob)",
    "[[Some note]]",
  ].join("\n");
  assert.deepEqual(findLocalReferences(md, { notePath: "n.md" }), []);
});

test("deduplicates repeated references", () => {
  const refs = findLocalReferences("![](a.png)\n![](a.png)\n![[a.png]]", { notePath: "n.md" });
  assert.deepEqual(refs, ["a.png"]);
});

test("rewrites references to resource urls", () => {
  const md = "![[photo.png]]\n![](img/a.png)";
  const uploads = new Map([
    ["photo.png", "/api/v1/resources/r1/blob"],
    ["img/a.png", "/api/v1/resources/r2/blob"],
  ]);
  const out = rewriteReferences(md, "n.md", (path) => uploads.get(path) ?? null);
  assert.ok(out.includes("/api/v1/resources/r1/blob"));
  assert.ok(out.includes("/api/v1/resources/r2/blob"));
  assert.ok(!out.includes("![[photo.png]]"));
});

test("leaves references untouched when the upload was skipped", () => {
  const md = "![[missing.png]] ![](https://x/y.png)";
  const out = rewriteReferences(md, "n.md", () => null);
  assert.equal(out, md);
});

test("multipart body is well formed and matches its content type", () => {
  const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
  const { body, contentType } = buildMultipartBody({
    filename: "a.png",
    mimeType: "image/png",
    bytes,
  });

  const boundary = contentType.split("boundary=")[1];
  assert.ok(boundary, "content type must carry the boundary");

  const text = new TextDecoder("latin1").decode(new Uint8Array(body));
  assert.ok(text.startsWith(`--${boundary}\r\n`), "must open with the boundary");
  assert.ok(text.includes('name="file"'));
  assert.ok(text.includes('filename="a.png"'));
  assert.ok(text.includes("Content-Type: image/png"));
  assert.ok(text.endsWith(`\r\n--${boundary}--\r\n`), "must close with the terminator");

  // The binary payload must survive byte-for-byte.
  const view = new Uint8Array(body);
  const index = new TextEncoder().encode("Content-Type: image/png\r\n\r\n");
  assert.ok(Buffer.from(view).includes(Buffer.from(bytes)));
});

test("resourceLink prefers an explicit url", () => {
  assert.equal(resourceLink({ id: "r1", url: "https://x/r1" }), "https://x/r1");
  assert.equal(resourceLink({ id: "r1" }), "/api/v1/resources/r1/blob");
  assert.equal(resourceLink(null), null);
});

test("pendingUploads skips known and missing files", () => {
  const known = new Map([["a.png", { id: "r1" }]]);
  const exists = (path) => path !== "gone.png";
  const pending = pendingUploads(["a.png", "b.png", "gone.png"], known, exists);
  assert.deepEqual(pending, ["b.png"]);
});
