/**
 * Attachment sync.
 *
 * Obsidian notes reference local files with markdown/embed syntax:
 *   ![[photo.png]]           wikilink embed
 *   ![](attachments/a.png)   standard markdown
 *   [doc](files/spec.pdf)    plain link
 *
 * EdgeEver stores attachments as "resources" on a memo, and the note's markdown must be
 * rewritten to point at the uploaded resource. So the job is:
 *   1. find references in a note,
 *   2. upload each referenced binary once,
 *   3. rewrite the reference so other clients can resolve it.
 *
 * `requestUrl` cannot send a `FormData`, but it can send `ArrayBuffer`, so the multipart
 * body is assembled by hand (see `buildMultipartBody`).
 */

/** Mime types by extension. Anything unknown is sent as octet-stream. */
const MIME_BY_EXT = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  bmp: "image/bmp",
  avif: "image/avif",
  pdf: "application/pdf",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  wav: "audio/wav",
  ogg: "audio/ogg",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  zip: "application/zip",
  json: "application/json",
  txt: "text/plain",
  csv: "text/csv",
};

export function mimeForPath(path) {
  const ext = String(path ?? "").split(".").pop()?.toLowerCase() ?? "";
  return MIME_BY_EXT[ext] ?? "application/octet-stream";
}

/**
 * Finds local file references a note points at.
 *
 * Returns vault-relative paths. External URLs and already-uploaded EdgeEver resources
 * are skipped: re-uploading them would duplicate data and churn the note.
 */
export function findLocalReferences(markdown, { notePath = "" } = {}) {
  const text = String(markdown ?? "");
  const found = new Set();

  // ![[target]] / [[target]] — the embed/link form Obsidian uses by default.
  for (const match of text.matchAll(/!?\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/g)) {
    const target = match[1].trim();
    if (isLocalTarget(target)) found.add(resolveRelative(notePath, target));
  }

  // ![](path) / [text](path)
  for (const match of text.matchAll(/!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
    const target = decodeURI(match[1].trim());
    if (isLocalTarget(target)) found.add(resolveRelative(notePath, target));
  }

  // ![](<path>) — Obsidian wraps paths containing spaces in angle brackets.
  for (const match of text.matchAll(/!?\[[^\]]*\]\(<([^>]+)>\)/g)) {
    const target = match[1].trim();
    if (isLocalTarget(target)) found.add(resolveRelative(notePath, target));
  }

  return [...found];
}

function isLocalTarget(target) {
  if (!target) return false;
  if (/^(https?:|data:|obsidian:|mailto:|app:|edgeever:)/i.test(target)) return false;
  // Already an EdgeEver resource reference.
  if (target.startsWith("/api/v1/resources/")) return false;
  // Bare note links without an extension are note-to-note references, not attachments.
  return /\.[A-Za-z0-9]{1,8}$/.test(target);
}

/** Resolves `../img/a.png` against the note's folder. */
export function resolveRelative(notePath, target) {
  if (target.startsWith("/")) return target.slice(1);
  const baseParts = String(notePath ?? "").split("/").slice(0, -1).filter(Boolean);
  const parts = [...baseParts];
  for (const segment of target.split("/")) {
    if (segment === "." || segment === "") continue;
    if (segment === "..") parts.pop();
    else parts.push(segment);
  }
  return parts.join("/");
}

/**
 * Rewrites a note's references so they point at EdgeEver resources.
 *
 * `resolveUpload(path)` returns the uploaded resource or `null` when it was skipped, in
 * which case the original reference is left untouched.
 */
export function rewriteReferences(markdown, notePath, resolveUpload) {
  let out = String(markdown ?? "");

  const replaceTarget = (original, target) => {
    const resolved = resolveRelative(notePath, target);
    const uploaded = resolveUpload(resolved);
    if (!uploaded) return original;
    return original.split(target).join(uploaded);
  };

  out = out.replace(/!?\[\[([^\]|#]+)((?:[|#])[^\]]*)?\]\]/g, (whole, target) =>
    replaceTarget(whole, target.trim()),
  );
  out = out.replace(/!?\[[^\]]*\]\(<([^>]+)>\)/g, (whole, target) =>
    replaceTarget(whole, target.trim()),
  );
  out = out.replace(/!?\[([^\]]*)\]\(([^)\s]+)((?:\s+"[^"]*")?)\)/g, (whole, label, target, title) => {
    const resolved = resolveRelative(notePath, decodeURI(target));
    const uploaded = resolveUpload(resolved);
    if (!uploaded) return whole;
    return `${whole.startsWith("!") ? "!" : ""}[${label}](${uploaded}${title ?? ""})`;
  });

  return out;
}

/**
 * Assembles a `multipart/form-data` payload.
 *
 * `requestUrl` accepts an ArrayBuffer body, so the boundary and part headers are built
 * here. Returns the body plus the Content-Type the caller must send (it carries the
 * boundary; getting them out of sync is the classic failure).
 */
export function buildMultipartBody({ fieldName = "file", filename, mimeType, bytes }) {
  const boundary = `----edgeever${Math.random().toString(16).slice(2)}${Date.now().toString(16)}`;
  const encoder = new TextEncoder();

  const head = encoder.encode(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="${fieldName}"; filename="${filename}"\r\n` +
      `Content-Type: ${mimeType}\r\n\r\n`,
  );
  const tail = encoder.encode(`\r\n--${boundary}--\r\n`);

  const body = new Uint8Array(head.length + bytes.length + tail.length);
  body.set(head, 0);
  body.set(bytes, head.length);
  body.set(tail, head.length + bytes.length);

  return {
    body: body.buffer,
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

/** Resource URL the note should point at once uploaded. */
export function resourceLink(resource) {
  if (!resource) return null;
  if (resource.url) return resource.url;
  if (resource.id) return `/api/v1/resources/${resource.id}/blob`;
  return null;
}

/**
 * Chooses which references still need uploading.
 *
 * `known` maps vault path → resource so repeat syncs are free.
 */
export function pendingUploads(references, known, exists) {
  return references.filter((path) => !known.has(path) && exists(path));
}
