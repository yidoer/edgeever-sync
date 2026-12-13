import { test } from "node:test";
import assert from "node:assert/strict";

import {
  MfaMode,
  describeLoginResult,
  isValidRecoveryCode,
  isValidTotpCode,
  mfaPayload,
  normalizeRecoveryCode,
  normalizeTotpCode,
} from "../src/mfa.js";

test("normalizeTotpCode strips separators and caps at six digits", () => {
  assert.equal(normalizeTotpCode("123 456"), "123456");
  assert.equal(normalizeTotpCode("123-456"), "123456");
  assert.equal(normalizeTotpCode("1234567"), "123456");
  assert.equal(normalizeTotpCode("abc"), "");
  assert.equal(normalizeTotpCode(null), "");
});

test("isValidTotpCode requires exactly six digits", () => {
  assert.ok(isValidTotpCode("123456"));
  assert.ok(isValidTotpCode("123 456"));
  assert.ok(!isValidTotpCode("12345"));
  assert.ok(!isValidTotpCode(""));
});

test("an over-long TOTP input is truncated rather than rejected", () => {
  // Users paste "123456 789" by accident; trimming to the first six digits is friendlier
  // than refusing the code outright.
  assert.equal(normalizeTotpCode("1234567"), "123456");
  assert.ok(isValidTotpCode("1234567"));
});

test("recovery codes are normalised consistently", () => {
  assert.equal(normalizeRecoveryCode("abcd-efgh"), "ABCDEFGH");
  assert.equal(normalizeRecoveryCode(" abcd efgh "), "ABCDEFGH");
  assert.ok(isValidRecoveryCode("abcd-efgh"));
  assert.ok(!isValidRecoveryCode("short"));
});

test("mfaPayload sends only the code for TOTP", () => {
  const payload = mfaPayload("chal-1", {
    mode: MfaMode.TOTP,
    code: "123 456",
    deviceId: "d1",
    locale: "zh-CN",
  });
  assert.deepEqual(payload, {
    challengeToken: "chal-1",
    code: "123456",
    deviceId: "d1",
    locale: "zh-CN",
  });
  assert.equal(payload.recoveryCode, undefined, "must not send both");
});

test("mfaPayload sends only the recovery code in recovery mode", () => {
  const payload = mfaPayload("chal-1", {
    mode: MfaMode.RECOVERY,
    recoveryCode: "abcd-efgh",
    deviceId: "d1",
  });
  assert.equal(payload.recoveryCode, "ABCDEFGH");
  assert.equal(payload.code, undefined, "must not send both");
});

test("mfaPayload rejects malformed input instead of sending it", () => {
  assert.throws(() => mfaPayload("", { mode: MfaMode.TOTP, code: "123456" }));
  assert.throws(() => mfaPayload("c", { mode: MfaMode.TOTP, code: "12" }));
  assert.throws(() => mfaPayload("c", { mode: MfaMode.RECOVERY, recoveryCode: "x" }));
});

test("describeLoginResult recognises a session token", () => {
  const result = describeLoginResult({ sessionToken: "t1", user: {} });
  assert.equal(result.state, "authenticated");
  assert.equal(result.token, "t1");
});

test("describeLoginResult recognises a flat challenge", () => {
  const result = describeLoginResult({ challengeToken: "c1" });
  assert.equal(result.state, "mfa-required");
  assert.equal(result.challengeToken, "c1");
});

test("describeLoginResult recognises a nested challenge", () => {
  assert.equal(describeLoginResult({ mfa: { challengeToken: "c2" } }).challengeToken, "c2");
  assert.equal(describeLoginResult({ challenge: { token: "c3" } }).challengeToken, "c3");
});

test("describeLoginResult never guesses", () => {
  assert.equal(describeLoginResult({}).state, "unknown");
  assert.equal(describeLoginResult(null).state, "unknown");
});
