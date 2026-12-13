/**
 * One-time cleanup for vaults synced by an earlier version.
 *
 * Filenames used to carry the EdgeEver id (`标题-ec13f8f4bd.md`) as a uniqueness guard.
 * The id already lives in the front-matter, so the suffix was pure noise; new notes are
 * written as `标题.md` and de-duplicated with " 2" instead.
 *
 * This module only *proposes* renames. Applying them is the caller's job so the logic
 * stays free of vault access and can be tested directly.
 */

/** Matches the old suffix: a dash followed by exactly ten lowercase alphanumerics. */
const LEGACY_SUFFIX = /-([a-z0-9]{10})$/i;

/**
 * Extracts the clean name for a legacy path.
 *
 * Returns `null` when the name does not look like a legacy one, so a user's own
 * `notes-2024-report.md` is never mistaken for a generated suffix.
 */
export function cleanLegacyName(path) {
  const slash = path.lastIndexOf("/");
  const folder = slash < 0 ? "" : path.slice(0, slash + 1);
  const filename = slash < 0 ? path : path.slice(slash + 1);
  const base = filename.replace(/\.md$/i, "");

  const match = base.match(LEGACY_SUFFIX);
  if (!match) return null;

  const stem = base.slice(0, match.index).trim();
  if (!stem) return null;

  return `${folder}${stem}.md`;
}

/**
 * Plans renames for legacy filenames.
 *
 * @param {string[]} paths every markdown path in the vault
 * @param {(path: string) => boolean} hasId whether the note carries `edgeever-id`
 * @returns {{from: string, to: string}[]}
 */
export function planLegacyRenames(paths, hasId) {
  const taken = new Set(paths);
  const planned = [];

  // Sort so a run is deterministic; otherwise "Title 2" may land on either note.
  for (const path of [...paths].sort()) {
    if (!hasId(path)) continue;
    const target = cleanLegacyName(path);
    if (!target || target === path) continue;

    const unique = uniqueAmong(target, taken);
    taken.delete(path);
    taken.add(unique);
    planned.push({ from: path, to: unique });
  }
  return planned;
}

/** `Title.md` → `Title 2.md` when taken, matching Obsidian's own de-duplication. */
function uniqueAmong(path, taken) {
  if (!taken.has(path)) return path;
  const slash = path.lastIndexOf("/");
  const folder = slash < 0 ? "" : path.slice(0, slash + 1);
  const base = (slash < 0 ? path : path.slice(slash + 1)).replace(/\.md$/i, "");
  let n = 2;
  for (let guard = 0; guard < 10_000; guard += 1) {
    const candidate = `${folder}${base} ${n}.md`;
    if (!taken.has(candidate)) return candidate;
    n += 1;
  }
  return path;
}
