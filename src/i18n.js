/**
 * Translations for the plugin's UI.
 *
 * Obsidian exposes its own language as `moment.locale()`, so the default follows the
 * app instead of the OS — a user who set Obsidian to English on a Chinese system should
 * see English. The setting can still override it.
 *
 * Kept dependency-free: the strings are small and adding i18next for this would be more
 * code than the translations themselves.
 */

export const Locale = {
  AUTO: "auto",
  EN: "en",
  ZH: "zh",
};

/**
 * @typedef {object} Messages
 * @property {string} idle
 * @property {string} syncing
 * @property {string} error
 * @property {(p: number, l: number, c: number) => string} statusCounts
 * @property {string} cmdSyncNow
 * @property {string} cmdLogin
 * @property {string} cmdReset
 * ...
 */

/** @type {Record<'en'|'zh', Record<string, string>>} */
export const STRINGS = {
  en: {
    // status bar
    "status.idle": "EdgeEver: idle",
    "status.syncing": "EdgeEver: syncing…",
    "status.error": "EdgeEver: error",
    "status.counts": "EdgeEver: ↑{pushed} ↓{pulled}",
    "status.conflicts": "EdgeEver: ↑{pushed} ↓{pulled} !{conflicts}",

    // commands
    "command.syncNow": "Sync now",
    "command.login": "Log in to EdgeEver",
    "command.reset": "Reset sync state (re-bootstrap)",

    // notices
    "notice.notConfigured": "EdgeEver Sync: set the instance URL and log in first.",
    "notice.syncFailed": "EdgeEver Sync failed: {message}",
    "notice.syncDoneConflicts": "EdgeEver Sync: {count} conflict(s) saved to {dir}/",
    "notice.loggedIn": "EdgeEver Sync: logged in.",
    "notice.mfaNeeded": "EdgeEver Sync: enter your authenticator code below.",
    "notice.loginFailed": "Login failed: {message}",
    "notice.verifyFailed": "Verification failed: {message}",
    "notice.stateReset": "EdgeEver Sync: state reset, next sync will re-bootstrap.",
    "notice.needInstance": "EdgeEver Sync: set the instance URL in settings first.",
    "notice.needUsername": "EdgeEver Sync: set your username in settings first.",
    "notice.cleanedFilenames": "EdgeEver Sync: cleaned {count} filename(s).",

    // settings — general
    "settings.language": "Language",
    "settings.languageDesc": "Follows Obsidian's language by default.",
    "settings.languageAuto": "Same as Obsidian",
    "settings.instanceUrl": "Instance URL",
    "settings.instanceUrlDesc": "Base URL of your EdgeEver instance, e.g. https://demo.edgeever.org",
    "settings.username": "Username",
    "settings.usernameDesc": "Your EdgeEver account name",
    "settings.password": "Password",
    "settings.passwordDesc": "Used once to obtain a session; never stored.",
    "settings.login": "Log in",
    "settings.session": "Session",
    "settings.sessionIn": "Logged in",
    "settings.sessionOut": "Not logged in",
    "settings.syncNow": "Sync now",
    "settings.resetState": "Reset sync state",
    "settings.autoSync": "Auto-sync interval (seconds)",
    "settings.autoSyncDesc": "0 disables the timer. A sync also runs at startup when enabled below.",
    "settings.syncOnStart": "Sync on startup",
    "settings.verbose": "Verbose logging",
    "settings.verboseDesc": "Print sync details to the developer console.",

    // settings — MFA
    "mfa.heading": "Two-factor authentication",
    "mfa.intro":
      "This account requires a second factor. Enter the 6-digit code from your authenticator app, or use a recovery code.",
    "mfa.totpName": "Authenticator code",
    "mfa.totpDesc": "6 digits, spaces are ignored",
    "mfa.verify": "Verify",
    "mfa.recoveryName": "Recovery code",
    "mfa.recoveryDesc": "One of the codes saved when you enabled MFA",
    "mfa.useRecovery": "Use recovery code",
  },

  zh: {
    // status bar
    "status.idle": "EdgeEver：空闲",
    "status.syncing": "EdgeEver：同步中…",
    "status.error": "EdgeEver：出错",
    "status.counts": "EdgeEver：↑{pushed} ↓{pulled}",
    "status.conflicts": "EdgeEver：↑{pushed} ↓{pulled} !{conflicts}",

    // commands
    "command.syncNow": "立即同步",
    "command.login": "登录 EdgeEver",
    "command.reset": "重置同步状态（重新拉取全量）",

    // notices
    "notice.notConfigured": "EdgeEver 同步：请先填写实例地址并登录。",
    "notice.syncFailed": "EdgeEver 同步失败：{message}",
    "notice.syncDoneConflicts": "EdgeEver 同步：{count} 个冲突已保存到 {dir}/",
    "notice.loggedIn": "EdgeEver 同步：已登录。",
    "notice.mfaNeeded": "EdgeEver 同步：请在下方输入验证器代码。",
    "notice.loginFailed": "登录失败：{message}",
    "notice.verifyFailed": "验证失败：{message}",
    "notice.stateReset": "EdgeEver 同步：状态已重置，下次同步将重新拉取全量。",
    "notice.needInstance": "EdgeEver 同步：请先在设置中填写实例地址。",
    "notice.needUsername": "EdgeEver 同步：请先在设置中填写用户名。",
    "notice.cleanedFilenames": "EdgeEver 同步：已清理 {count} 个文件名。",

    // settings — general
    "settings.language": "语言",
    "settings.languageDesc": "默认跟随 Obsidian 的语言设置。",
    "settings.languageAuto": "跟随 Obsidian",
    "settings.instanceUrl": "实例地址",
    "settings.instanceUrlDesc": "你的 EdgeEver 实例基础地址，例如 https://demo.edgeever.org",
    "settings.username": "用户名",
    "settings.usernameDesc": "你的 EdgeEver 账号名",
    "settings.password": "密码",
    "settings.passwordDesc": "仅用于换取会话，不会被保存。",
    "settings.login": "登录",
    "settings.session": "会话",
    "settings.sessionIn": "已登录",
    "settings.sessionOut": "未登录",
    "settings.syncNow": "立即同步",
    "settings.resetState": "重置同步状态",
    "settings.autoSync": "自动同步间隔（秒）",
    "settings.autoSyncDesc": "0 表示不定时同步。下方开关打开时，启动时也会同步一次。",
    "settings.syncOnStart": "启动时同步",
    "settings.verbose": "详细日志",
    "settings.verboseDesc": "把同步细节输出到开发者控制台。",

    // settings — MFA
    "mfa.heading": "两步验证",
    "mfa.intro": "该账号启用了两步验证。请输入验证器 App 中的 6 位数字，或使用恢复码。",
    "mfa.totpName": "验证器代码",
    "mfa.totpDesc": "6 位数字，空格会被忽略",
    "mfa.verify": "验证",
    "mfa.recoveryName": "恢复码",
    "mfa.recoveryDesc": "启用两步验证时保存的恢复码之一",
    "mfa.useRecovery": "使用恢复码",
  },
};

/** Locales the user can pick explicitly, in display order. */
export const LOCALE_CHOICES = [
  { value: Locale.AUTO, label: "Same as Obsidian / 跟随 Obsidian" },
  { value: Locale.EN, label: "English" },
  { value: Locale.ZH, label: "中文" },
];

/**
 * Resolves the effective locale.
 *
 * `preference` wins when it is a concrete language; otherwise `obsidianLocale` (whatever
 * `moment.locale()` reports, e.g. "zh-cn", "en-gb") decides, defaulting to English.
 */
export function resolveLocale(preference, obsidianLocale) {
  if (preference === Locale.EN || preference === Locale.ZH) return preference;
  const normalized = String(obsidianLocale ?? "").toLowerCase();
  if (normalized.startsWith("zh")) return Locale.ZH;
  return Locale.EN;
}

/**
 * Builds a translator.
 *
 * Falls back to English for a missing key rather than showing `settings.foo` — a half
 * translated build should still be usable.
 */
export function createTranslator(locale) {
  const table = STRINGS[locale] ?? STRINGS.en;
  const fallback = STRINGS.en;

  const t = (key, params) => {
    let template = table[key] ?? fallback[key] ?? key;
    if (params) {
      for (const [name, value] of Object.entries(params)) {
        template = template.split(`{${name}}`).join(String(value));
      }
    }
    return template;
  };

  t.locale = locale;
  return t;
}
