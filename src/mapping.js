/**
 * EdgeEver ⇄ Obsidian mapping rules.
 *
 * Deliberately pure: no Obsidian API, no network. The sync engine depends on these, and
 * they are the part most likely to be wrong, so they are unit-tested directly.
 *
 * The two systems both store markdown, so the only real work is:
 *  - give every note a stable EdgeEver id that survives renames (front-matter);
 *  - derive a filesystem-safe path from a notebook tree;
 *  - decide, given local + remote + last-synced state, who wins.
 */

export const FRONTMATTER_ID = "edgeever-id";
export const FRONTMATTER_NOTEBOOK = "edgeever-notebook";
export const FRONTMATTER_UPDATED = "edgeever-updated";
export const FRONTMATTER_HASH = "edgeever-hash";

const ILLEGAL = /[\\/:*?"<>|\u0000-\u001f]/g;

/** Filesystem-safe single path segment, mirroring EdgeEver's own note naming. */
export function sanitizeSegment(raw, fallback = "Untitled") {
  const cleaned = String(raw ?? "")
    .replace(ILLEGAL, "-")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[-.\s]+|[-.\s]+$/g, "");
  const safe = cleaned || fallback;
  return safe.length > 80 ? safe.slice(0, 80).trim() : safe;
}

/**
 * Obsidian path for a note.
 *
 * EdgeEver ids look like `memo_0af31c9d…`. Using the *tail* keeps two notes with the
 * same title apart; a prefix collides because those ids share a prefix. (This exact bug
 * cost us a data-loss incident in the Kotlin client.)
 */
/**
 * Obsidian file path for a note.
 *
 * The filename is just the title — the EdgeEver id lives in the front-matter, which is
 * the durable link, so repeating it in the name only made the vault ugly.
 *
 * Collisions are the caller's problem: [uniqueNotePath] appends " 2", " 3" the way
 * Obsidian itself de-duplicates, instead of embedding a hash.
 */
export function notePath(notebookPath, title, _id) {
  const folder = (notebookPath ?? "").replace(/^\/+|\/+$/g, "");
  const safeTitle = sanitizeSegment(title, "Untitled");
  const filename = `${safeTitle}.md`;
  return folder ? `${folder}/${filename}` : filename;
}

/**
 * Returns `path` if free, else "Title 2.md", "Title 3.md", … within the same folder.
 *
 * `isTaken(candidate)` is supplied by the caller so this stays free of vault access.
 */
export function uniqueNotePath(path, isTaken) {
  if (!isTaken(path)) return path;
  const slash = path.lastIndexOf("/");
  const folder = slash < 0 ? "" : path.slice(0, slash + 1);
  const name = slash < 0 ? path : path.slice(slash + 1);
  const base = name.replace(/\.md$/i, "");
  // If the title already ends in a number, continue from it rather than nesting "2 2".
  const match = base.match(/^(.*?)(?:\s+(\d+))?$/);
  const stem = match?.[1] || base;
  let n = Number.parseInt(match?.[2] ?? "1", 10) + 1;
  if (!Number.isFinite(n) || n < 2) n = 2;
  for (let guard = 0; guard < 10_000; guard += 1) {
    const candidate = `${folder}${stem} ${n}.md`;
    if (!isTaken(candidate)) return candidate;
    n += 1;
  }
  return path;
}

/** Folder path for a notebook, given its ancestors. */
export function notebookPath(notebook, byId) {
  const parts = [];
  let current = notebook;
  const guard = new Set();
  while (current && !guard.has(current.id)) {
    guard.add(current.id);
    parts.unshift(sanitizeSegment(current.name, "Notebook"));
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return parts.join("/");
}

/**
 * Parses the YAML front-matter Obsidian notes carry.
 *
 * Only the keys we read are handled, but all three shapes Obsidian itself writes for a
 * list must be understood, because Getting them wrong sends a string where EdgeEver's
 * schema wants an array:
 *
 *   tags:                      ← block form
 *     - work
 *     - idea
 *   tags: [work, idea]         ← flow form (Excalidraw, Dataview, many plugins)
 *   tags: work                 ← scalar; Obsidian treats a bare value as one tag
 */
export function parseFrontMatter(raw) {
  const text = String(raw ?? "");
  if (!text.startsWith("---\n")) return { data: {}, body: text };
  const end = text.indexOf("\n---", 4);
  if (end < 0) return { data: {}, body: text };
  const header = text.slice(4, end);
  const body = text.slice(end + 4).replace(/^\n+/, "");

  const data = {};
  const tags = [];
  let inTags = false;
  for (const line of header.split("\n")) {
    // Continuation of a block list under any key, e.g. "  - value".
    if (inTags && /^\s+-\s+/.test(line)) {
      tags.push(line.replace(/^\s+-\s+/, "").trim());
      continue;
    }
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const key = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim();
    inTags = false;

    if (key === "tags") {
      if (value === "") {
        // Block list follows on the next lines.
        inTags = true;
      } else if (value.startsWith("[") && value.endsWith("]")) {
        // Flow sequence: `[a, b, "c d"]`
        for (const item of splitFlowSequence(value.slice(1, -1))) {
          if (item) tags.push(item);
        }
      } else {
        // Scalar: one tag.
        const scalar = unquote(value);
        if (scalar) tags.push(scalar);
      }
      continue;
    }
    if (value !== "") data[key] = value;
  }
  if (tags.length) data.tags = tags;
  return { data, body };
}

/** Splits `a, b, "c, d"` respecting quotes. */
function splitFlowSequence(source) {
  const out = [];
  let current = "";
  let quote = null;
  for (const char of source) {
    if (quote) {
      if (char === quote) quote = null;
      else current += char;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === ",") {
      out.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  out.push(current.trim());
  return out;
}

function unquote(value) {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/**
 * Writes our keys into existing front-matter without disturbing other keys.
 *
 * Obsidian users keep their own properties here; clobbering the block would be hostile.
 */
export function writeFrontMatter(raw, values) {
  const text = String(raw ?? "");
  const { data, body } = parseFrontMatter(text);
  const merged = { ...data, ...values };

  const lines = ["---"];
  for (const [key, value] of Object.entries(merged)) {
    if (key === "tags") continue;
    if (value === undefined || value === null || value === "") continue;
    lines.push(`${key}: ${value}`);
  }
  const tags = Array.isArray(merged.tags) ? merged.tags : [];
  if (tags.length) {
    lines.push("tags:");
    for (const tag of tags) lines.push(`  - ${tag}`);
  }
  lines.push("---", "");
  return lines.join("\n") + body;
}

/**
 * Coerces anything to the `string[]` EdgeEver's schema requires.
 *
 * Defence in depth: the parser above normalises the three YAML shapes, but a malformed
 * or hand-edited note must never send `"zhihu-answer"` where the API wants `["zhihu-answer"]`
 * — that fails the whole sync with a 400 and the user just sees "sync failed".
 */
export function normalizeTags(value) {
  if (Array.isArray(value)) {
    return value
      .map((tag) => String(tag ?? "").trim())
      .filter(Boolean);
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return [];
    // A string that still looks like a flow sequence, e.g. "[a, b]".
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      return splitFlowSequence(trimmed.slice(1, -1)).filter(Boolean);
    }
    return [trimmed];
  }
  if (value == null) return [];
  return [String(value)];
}

/** Content hash EdgeEver uses for `expectedContentHash` (sha-256 hex of the markdown). */
export async function contentHash(markdown) {
  const bytes = new TextEncoder().encode(markdown);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
