/**
 * MFA (TOTP / recovery code) helpers.
 *
 * Kept separate from the settings UI so the state machine is testable: a login either
 * completes, or pauses on a challenge that the caller must answer exactly once.
 */

export const MfaMode = {
  TOTP: "totp",
  RECOVERY: "recovery",
};

/** Normalises a TOTP input: users paste spaces and dashes, e.g. "123 456". */
export function normalizeTotpCode(raw) {
  return String(raw ?? "").replace(/\D/g, "").slice(0, 6);
}

/**
 * Recovery codes are compared case-insensitively by the server but users type them a
 * hundred ways, so strip every separator.
 */
export function normalizeRecoveryCode(raw) {
  return String(raw ?? "")
    .replace(/[\s-]/g, "")
    .toUpperCase();
}

export function isValidTotpCode(raw) {
  return /^\d{6}$/.test(normalizeTotpCode(raw));
}

export function isValidRecoveryCode(raw) {
  const code = normalizeRecoveryCode(raw);
  return code.length >= 8 && code.length <= 64;
}

/**
 * Builds the request body for `POST /api/v1/auth/login/mfa`.
 *
 * The server accepts *either* `code` or `recoveryCode`, not both.
 */
export function mfaPayload(challengeToken, { mode, code, recoveryCode, deviceId, locale }) {
  if (!challengeToken) throw new Error("missing challenge token");

  if (mode === MfaMode.RECOVERY) {
    const normalized = normalizeRecoveryCode(recoveryCode);
    if (!isValidRecoveryCode(normalized)) throw new Error("invalid recovery code");
    return {
      challengeToken,
      recoveryCode: normalized,
      deviceId,
      ...(locale ? { locale } : {}),
    };
  }

  const normalized = normalizeTotpCode(code);
  if (!isValidTotpCode(normalized)) throw new Error("invalid authenticator code");
  return {
    challengeToken,
    code: normalized,
    deviceId,
    ...(locale ? { locale } : {}),
  };
}

/**
 * Classifies a login response.
 *
 * EdgeEver answers 200 with a `sessionToken` on success; an MFA-gated account instead
 * returns a challenge. Some deployments nest it under `mfa`, so both shapes are handled.
 */
export function describeLoginResult(result) {
  if (!result || typeof result !== "object") {
    return { state: "unknown" };
  }
  if (result.sessionToken) {
    return { state: "authenticated", token: result.sessionToken };
  }
  const challengeToken =
    result.challengeToken ?? result.mfa?.challengeToken ?? result.challenge?.token ?? null;
  if (challengeToken) {
    return {
      state: "mfa-required",
      challengeToken,
      methods: result.methods ?? result.mfa?.methods ?? ["totp", "recovery"],
    };
  }
  return { state: "unknown" };
}
