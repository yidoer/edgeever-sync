/**
 * Minimal EdgeEver REST client.
 *
 * Uses Obsidian's `requestUrl` rather than `fetch`: the plugin runs inside the app's
 * renderer, where `fetch` is subject to CORS and custom instance URLs are cross-origin.
 * `requestUrl` goes through Electron/Android's network stack and is not.
 *
 * Only the endpoints the sync engine needs are implemented; everything else is
 * intentionally absent so the surface stays auditable.
 */

const JSON_HEADERS = { "Content-Type": "application/json" };

export class EdgeEverError extends Error {
  constructor(message, status, code, details) {
    super(message);
    this.name = "EdgeEverError";
    this.status = status;
    this.code = code;
    this.details = details;
  }

  get isConflict() {
    return this.status === 409;
  }

  get isUnauthorized() {
    return this.status === 401;
  }

  get isMfaRequired() {
    return this.status === 401 && this.code === "mfa_required";
  }
}

export function normalizeInstanceUrl(input) {
  const trimmed = String(input ?? "").trim();
  if (!trimmed) return "";
  const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  return withProtocol.replace(/\/+$/, "");
}

export class EdgeEverClient {
  /**
   * @param {object} options
   * @param {(req: import("obsidian").RequestUrlParam) => Promise<import("obsidian").RequestUrlResponse>} options.requestUrl
   * @param {() => string} options.getBaseUrl
   * @param {() => string|null} options.getToken
   * @param {(token: string) => Promise<void>} [options.onToken]
   */
  constructor({ requestUrl, getBaseUrl, getToken, onToken }) {
    this._requestUrl = requestUrl;
    this._getBaseUrl = getBaseUrl;
    this._getToken = getToken;
    this._onToken = onToken;
  }

  async _send(path, { method = "GET", body, token = true } = {}) {
    const base = normalizeInstanceUrl(this._getBaseUrl());
    if (!base) throw new EdgeEverError("No EdgeEver instance configured", 0, "no_instance");

    const headers = body === undefined ? {} : { ...JSON_HEADERS };
    const authToken = token ? this._getToken() : null;
    if (authToken) headers.Authorization = `Bearer ${authToken}`;

    let response;
    try {
      response = await this._requestUrl({
        url: `${base}${path}`,
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        throw: false,
      });
    } catch (cause) {
      throw new EdgeEverError(cause?.message ?? "Network request failed", 0, "network", cause);
    }

    if (response.status >= 200 && response.status < 300) {
      return response.json ?? safeJson(response.text);
    }

    const payload = safeJson(response.text);
    const error = payload?.error;
    throw new EdgeEverError(
      error?.message ?? `Request failed (${response.status})`,
      response.status,
      error?.code,
      error?.details,
    );
  }

  // ------------------------------------------------------------------- auth

  health() {
    return this._send("/api/health", { token: false });
  }

  session() {
    return this._send("/api/v1/auth/session");
  }

  async login(username, password, deviceId, locale) {
    const result = await this._send("/api/v1/auth/login", {
      method: "POST",
      token: false,
      body: { username, password, deviceId, ...(locale ? { locale } : {}) },
    });
    if (result?.sessionToken && this._onToken) await this._onToken(result.sessionToken);
    return result;
  }

  async loginMfa(challengeToken, { code, recoveryCode }, deviceId, locale) {
    const result = await this._send("/api/v1/auth/login/mfa", {
      method: "POST",
      token: false,
      body: {
        challengeToken,
        ...(recoveryCode ? { recoveryCode } : { code }),
        deviceId,
        ...(locale ? { locale } : {}),
      },
    });
    if (result?.sessionToken && this._onToken) await this._onToken(result.sessionToken);
    return result;
  }

  // --------------------------------------------------------------- resources

  /**
   * Uploads one attachment to a memo.
   *
   * The endpoint wants `multipart/form-data`, which `requestUrl` cannot produce from a
   * `FormData` — but it does accept an ArrayBuffer, so the body is assembled by hand.
   * `_send` is bypassed here because it always JSON-encodes the body.
   */
  async uploadResource(memoId, { filename, mimeType, bytes }) {
    const base = normalizeInstanceUrl(this._getBaseUrl());
    if (!base) throw new EdgeEverError("No EdgeEver instance configured", 0, "no_instance");

    const { buildMultipartBody } = await import("./attachments.js");
    const { body, contentType } = buildMultipartBody({ filename, mimeType, bytes });

    const headers = { "Content-Type": contentType };
    const token = this._getToken();
    if (token) headers.Authorization = `Bearer ${token}`;

    let response;
    try {
      response = await this._requestUrl({
        url: `${base}/api/v1/memos/${encodeURIComponent(memoId)}/resources`,
        method: "POST",
        headers,
        body,
        throw: false,
      });
    } catch (cause) {
      throw new EdgeEverError(cause?.message ?? "Upload failed", 0, "network", cause);
    }

    if (response.status >= 200 && response.status < 300) {
      const parsed = response.json ?? safeJson(response.text);
      return parsed?.resource ?? parsed;
    }
    const payload = safeJson(response.text);
    throw new EdgeEverError(
      payload?.error?.message ?? `Upload failed (${response.status})`,
      response.status,
      payload?.error?.code,
    );
  }

  /** Downloads a resource blob, used when pulling attachments that are missing locally. */
  async downloadResource(resourceId) {
    const base = normalizeInstanceUrl(this._getBaseUrl());
    if (!base) throw new EdgeEverError("No EdgeEver instance configured", 0, "no_instance");
    const headers = {};
    const token = this._getToken();
    if (token) headers.Authorization = `Bearer ${token}`;

    const response = await this._requestUrl({
      url: `${base}/api/v1/resources/${encodeURIComponent(resourceId)}/blob`,
      method: "GET",
      headers,
      throw: false,
    });
    if (response.status >= 200 && response.status < 300) {
      return response.arrayBuffer;
    }
    throw new EdgeEverError(`Download failed (${response.status})`, response.status, "download");
  }

  // ---------------------------------------------------------------- notebooks

  listNotebooks() {
    return this._send("/api/v1/notebooks");
  }

  // --------------------------------------------------------------- sync pull

  /** `nextAfterId` paging; the server caps `limit` at 200. */
  bootstrapPage({ afterId = null, limit = 200 } = {}) {
    const params = new URLSearchParams({ limit: String(limit) });
    if (afterId) {
      params.set("afterId", afterId);
      params.set("includeMetadata", "0");
    }
    return this._send(`/api/v1/sync/bootstrap?${params}`);
  }

  /** Cursor paging; `cursor` is the change id, `hasMore` is computed server-side. */
  changes(cursor, limit = 200) {
    return this._send(`/api/v1/sync/changes?cursor=${cursor}&limit=${limit}`);
  }

  // ----------------------------------------------------------------- memos

  async getMemo(id) {
    const body = await this._send(`/api/v1/memos/${encodeURIComponent(id)}`);
    return body.memo;
  }

  async createMemo({ notebookId, title, contentMarkdown, tags, createdAt, updatedAt }) {
    const body = await this._send("/api/v1/memos", {
      method: "POST",
      body: {
        notebookId,
        ...(title ? { title } : {}),
        contentMarkdown,
        tags: tags ?? [],
        ...(createdAt ? { createdAt } : {}),
        ...(updatedAt ? { updatedAt } : {}),
      },
    });
    return body.memo;
  }

  /**
   * Patch with optimistic locking.
   *
   * `expectedRevision` + `expectedContentHash` make the server answer 409 when someone
   * else wrote in between, which is what lets the engine keep both versions.
   */
  async updateMemo(id, { expectedRevision, expectedContentHash, title, contentMarkdown, tags }) {
    const body = await this._send(`/api/v1/memos/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: {
        ...(expectedRevision !== undefined ? { expectedRevision } : {}),
        ...(expectedContentHash ? { expectedContentHash } : {}),
        ...(title !== undefined ? { title } : {}),
        ...(contentMarkdown !== undefined ? { contentMarkdown } : {}),
        ...(tags !== undefined ? { tags } : {}),
      },
    });
    return body.memo;
  }

  async deleteMemo(id, permanent = false) {
    await this._send(`/api/v1/memos/${encodeURIComponent(id)}${permanent ? "?permanent=1" : ""}`, {
      method: "DELETE",
    });
  }
}

function safeJson(text) {
  if (typeof text !== "string" || !text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
