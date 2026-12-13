/**
 * Appends this plugin's entry to community-plugins.json with a minimal diff.
 *
 * Two things this gets right that a naive `JSON.parse` + `JSON.stringify` does not:
 *  1. the file is appended to, not sorted — entries are in registration order, so ours
 *     goes last;
 *  2. only the inserted lines change, leaving every other byte (and its CRLF endings)
 *     untouched. Re-serialising produced a 58k-line diff.
 *
 * Usage: node add-entry.mjs <path to community-plugins.json>
 */
import { readFileSync, writeFileSync } from "node:fs";

const ENTRY = {
  id: "edgeever-sync",
  name: "EdgeEver Sync",
  author: "yidoer",
  description:
    "Two-way incremental sync between your vault and a self-hosted EdgeEver instance. Conflicts are preserved, never overwritten.",
  repo: "yidoer/edgeever-sync",
};

const file = process.argv[2];
if (!file) {
  console.error("usage: node add-entry.mjs <path to community-plugins.json>");
  process.exit(1);
}

const text = readFileSync(file, "utf8");
const eol = text.includes("\r\n") ? "\r\n" : "\n";

if (text.includes(`"id": "${ENTRY.id}"`)) {
  console.log(`already present: ${ENTRY.id}`);
  process.exit(0);
}
if (text.includes(`"repo": "${ENTRY.repo}"`)) {
  console.error(`repo already listed: ${ENTRY.repo}`);
  process.exit(1);
}

// Find the closing bracket of the array and the last `}` before it.
const closeIndex = text.lastIndexOf("]");
if (closeIndex < 0) {
  console.error("unexpected file shape: no closing bracket");
  process.exit(1);
}
const lastEntryEnd = text.lastIndexOf("}", closeIndex);
if (lastEntryEnd < 0) {
  console.error("unexpected file shape: no entries");
  process.exit(1);
}

const block = [
  ",",
  "  {",
  `    "id": ${JSON.stringify(ENTRY.id)},`,
  `    "name": ${JSON.stringify(ENTRY.name)},`,
  `    "author": ${JSON.stringify(ENTRY.author)},`,
  `    "description": ${JSON.stringify(ENTRY.description)},`,
  `    "repo": ${JSON.stringify(ENTRY.repo)}`,
  "  }",
].join(eol);

const out = text.slice(0, lastEntryEnd + 1) + block + text.slice(lastEntryEnd + 1);
writeFileSync(file, out);

// Verify by parsing, and confirm we really are last.
const parsed = JSON.parse(readFileSync(file, "utf8"));
const index = parsed.findIndex((p) => p.id === ENTRY.id);
if (index < 0) {
  console.error("insertion failed: entry not found after write");
  process.exit(1);
}
if (index !== parsed.length - 1) {
  console.error(`expected the entry to be last, got index ${index} of ${parsed.length}`);
  process.exit(1);
}
console.log(`added ${ENTRY.id} as entry ${index + 1} of ${parsed.length}`);
