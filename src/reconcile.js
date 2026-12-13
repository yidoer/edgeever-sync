/**
 * Three-way reconciliation for a single note.
 *
 * `base` is the state both sides last agreed on; `local` is the vault file; `remote` is
 * the EdgeEver memo. Inputs are already normalised to `{ hash, updatedAt }` or `null`.
 *
 * The rules are intentionally boring and predictable:
 *  - only one side changed        → take that side (fast path, the common case);
 *  - neither changed             → noop;
 *  - both changed, same content  → noop (a rename/metadata-only edit on one side);
 *  - both changed, different     → conflict, and *nothing* is overwritten.
 *
 * A conflict never deletes information: the caller writes the local copy to
 * `.edgeever/conflicts/` and then accepts the remote version.
 */

export const Action = {
  /** Nothing to do; both sides agree. */
  NOOP: "noop",
  /** Write the vault file from the remote memo. */
  PULL: "pull",
  /** Push the vault file to EdgeEver. */
  PUSH: "push",
  /** Both sides changed differently — keep both, then pull. */
  CONFLICT: "conflict",
  /** Remote deleted; local untouched → delete the local file. */
  DELETE_LOCAL: "delete-local",
  /** Local deleted; remote untouched → delete the memo. */
  DELETE_REMOTE: "delete-remote",
  /** One side deleted, the other edited → conflict (never silently destroy edits). */
  DELETE_CONFLICT: "delete-conflict",
};

const same = (a, b) => (a?.hash ?? null) === (b?.hash ?? null);
const absent = (v) => v == null;

/**
 * @param {{hash:string|null}|null} base
 * @param {{hash:string}|null} local
 * @param {{hash:string, revision?:number}|null} remote
 * @returns {string} one of `Action`
 */
export function reconcile(base, local, remote) {
  const localGone = absent(local);
  const remoteGone = absent(remote);

  // Both gone: already in the desired state.
  if (localGone && remoteGone) return Action.NOOP;

  // A note that has never been synced (no base) exists on exactly one side.
  // This is the *creation* case, not a deletion — deletions only exist once there is a
  // base to delete from. Without this branch a first-run file would be treated as a
  // remote deletion and wiped.
  if (!base) {
    if (localGone) return Action.PULL;
    if (remoteGone) return Action.PUSH;
    return same(local, remote) ? Action.NOOP : Action.CONFLICT;
  }

  // Deletions: the destructive branch, never guessed.
  if (remoteGone) {
    // Remote deleted. If local still matches base, honour the deletion.
    if (same(local, base)) return Action.DELETE_LOCAL;
    // Local was edited after the deletion → keep the local edit.
    return Action.DELETE_CONFLICT;
  }
  if (localGone) {
    if (same(remote, base)) return Action.DELETE_REMOTE;
    return Action.DELETE_CONFLICT;
  }

  // Both present, with a base to compare against.
  const localChanged = !same(local, base);
  const remoteChanged = !same(remote, base);

  if (!localChanged && !remoteChanged) return Action.NOOP;
  if (localChanged && !remoteChanged) return Action.PUSH;
  if (!localChanged && remoteChanged) return Action.PULL;
  return same(local, remote) ? Action.NOOP : Action.CONFLICT;
}

/** Applies `expectedRevision`/`expectedContentHash` semantics to a push. */
export function pushPrecondition(base, remote) {
  if (!remote) return {};
  return {
    expectedRevision: remote.revision ?? base?.revision,
    expectedContentHash: remote.hash,
  };
}

/**
 * Filename for a preserved local copy when a conflict is detected.
 *
 * Uses a readable local timestamp (`2026-12-13 2210`) rather than epoch millis: these
 * files are meant to be opened by a human, and "1797170708864" tells them nothing.
 */
export function conflictPath(vaultRelativePath, timestamp = Date.now()) {
  const dir = ".edgeever/conflicts";
  const name = vaultRelativePath.split("/").pop() ?? "note.md";
  const base = name.replace(/\.md$/i, "");
  return `${dir}/${base} (conflict ${formatStamp(timestamp)}).md`;
}

/** `YYYY-MM-DD HHmm` in local time. */
export function formatStamp(timestamp) {
  const date = new Date(timestamp);
  const pad = (n) => String(n).padStart(2, "0");
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const time = `${pad(date.getHours())}${pad(date.getMinutes())}`;
  return `${day} ${time}`;
}
