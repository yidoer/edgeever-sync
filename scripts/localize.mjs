/**
 * Replaces hard-coded UI strings in src/main.js with translator calls.
 *
 * Written as a script rather than a pile of manual edits so the mapping is auditable in
 * one place. Run with `node scripts/localize.mjs`; it is idempotent.
 */
import { readFileSync, writeFileSync } from "node:fs";

const file = new URL("../src/main.js", import.meta.url);
let source = readFileSync(file, "utf8");

/** [literal or regex, replacement] — applied in order. */
const REPLACEMENTS = [
  // ---- ribbon + commands (names are re-applied by refreshCommands) ----
  ['"EdgeEver: idle"', 'this.t("status.idle")'],
  ['"EdgeEver: syncing…"', 'this.t("status.syncing")'],
  ['"EdgeEver: error"', 'this.t("status.error")'],
  ['"EdgeEver: Syncing…"', 'this.t("status.syncing")'],

  // ---- notices ----
  ['"EdgeEver Sync: set the instance URL and log in first."', 'this.t("notice.notConfigured")'],
  ['"EdgeEver Sync: set the instance URL in settings first."', 'this.t("notice.needInstance")'],
  ['"EdgeEver Sync: set your username in settings first."', 'this.t("notice.needUsername")'],
  ['"EdgeEver Sync: logged in."', 'this.t("notice.loggedIn")'],
  ['"EdgeEver Sync: enter your authenticator code below."', 'this.t("notice.mfaNeeded")'],
  ['"EdgeEver Sync: state reset, next sync will re-bootstrap."', 'this.t("notice.stateReset")'],
  ['`EdgeEver Sync failed: ${message}`', 'this.t("notice.syncFailed", { message })'],
  ['`EdgeEver Sync: cleaned ${renamed} filename(s).`', 'this.t("notice.cleanedFilenames", { count: renamed })'],
  ['`Login failed: ${error.message}`', 'this.t("notice.loginFailed", { message: error.message })'],
  ['`Verification failed: ${error.message}`', 'this.t("notice.verifyFailed", { message: error.message })'],

  // ---- settings: general ----
  ['.setName("Instance URL")', '.setName(this.plugin.t("settings.instanceUrl"))'],
  [
    '.setDesc("Base URL of your EdgeEver instance, e.g. https://demo.edgeever.org")',
    '.setDesc(this.plugin.t("settings.instanceUrlDesc"))',
  ],
  ['.setName("Username")', '.setName(this.plugin.t("settings.username"))'],
  ['.setDesc("Your EdgeEver account name")', '.setDesc(this.plugin.t("settings.usernameDesc"))'],
  ['.setName("Password")', '.setName(this.plugin.t("settings.password"))'],
  ['.setDesc("Used once to obtain a session; never stored.")', '.setDesc(this.plugin.t("settings.passwordDesc"))'],
  ['.setButtonText("Log in")', '.setButtonText(this.plugin.t("settings.login"))'],
  ['.setName("Session")', '.setName(this.plugin.t("settings.session"))'],
  ['.setButtonText("Sync now")', '.setButtonText(this.plugin.t("settings.syncNow"))'],
  ['.setName("Auto-sync interval (seconds)")', '.setName(this.plugin.t("settings.autoSync"))'],
  [
    '.setDesc("0 disables the timer. A sync also runs at startup when enabled below.")',
    '.setDesc(this.plugin.t("settings.autoSyncDesc"))',
  ],
  ['.setName("Sync on startup")', '.setName(this.plugin.t("settings.syncOnStart"))'],
  ['.setName("Verbose logging")', '.setName(this.plugin.t("settings.verbose"))'],
  ['.setDesc("Print sync details to the developer console.")', '.setDesc(this.plugin.t("settings.verboseDesc"))'],

  // ---- settings: MFA ----
  ['containerEl.createEl("h3", { text: "Two-factor authentication" });', 'containerEl.createEl("h3", { text: this.plugin.t("mfa.heading") });'],
  ['.setName("Authenticator code")', '.setName(this.plugin.t("mfa.totpName"))'],
  ['.setDesc("6 digits, spaces are ignored")', '.setDesc(this.plugin.t("mfa.totpDesc"))'],
  ['.setButtonText("Verify")', '.setButtonText(this.plugin.t("mfa.verify"))'],
  ['.setName("Recovery code")', '.setName(this.plugin.t("mfa.recoveryName"))'],
  ['.setDesc("One of the codes saved when you enabled MFA")', '.setDesc(this.plugin.t("mfa.recoveryDesc"))'],
  ['.setButtonText("Use recovery code")', '.setButtonText(this.plugin.t("mfa.useRecovery"))'],
];

let applied = 0;
const missing = [];
for (const [from, to] of REPLACEMENTS) {
  if (!source.includes(from)) {
    missing.push(from);
    continue;
  }
  source = source.split(from).join(to);
  applied += 1;
}

writeFileSync(file, source);
console.log(`applied ${applied}/${REPLACEMENTS.length} replacements`);
if (missing.length) {
  console.log("not found (already localized or wording changed):");
  for (const m of missing) console.log("  -", m);
}
