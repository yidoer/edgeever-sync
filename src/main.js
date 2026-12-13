import { Notice, Plugin, PluginSettingTab, Setting, requestUrl, normalizePath } from "obsidian";

import { EdgeEverClient, EdgeEverError, normalizeInstanceUrl } from "./client.js";
import { SyncEngine, STATE_FILE, CONFLICT_DIR } from "./engine.js";
import { MfaMode, describeLoginResult, mfaPayload } from "./mfa.js";
import { planLegacyRenames } from "./migrate.js";
import { LOCALE_CHOICES, Locale, createTranslator, resolveLocale } from "./i18n.js";

const DEFAULT_SETTINGS = {
  instanceUrl: "",
  username: "",
  sessionToken: "",
  deviceId: "",
  autoSyncSeconds: 0,
  syncOnStart: true,
  /** "auto" follows Obsidian's own language. */
  language: Locale.AUTO,
};

export default class EdgeEverSyncPlugin extends Plugin {
  settings = { ...DEFAULT_SETTINGS };
  client = null;
  engine = null;
  #timer = null;
  #running = false;
  #statusBarEl = null;
  #ribbonEl = null;
  /** Set when a login paused on MFA; never persisted, so a stale challenge cannot be replayed. */
  #pendingChallenge = null;
  /** Translation function, rebuilt whenever the language setting changes. */
  t = createTranslator("en");

  /**
   * Rebuilds the translator from the setting, falling back to Obsidian's own locale.
   *
   * `moment.locale()` is how Obsidian exposes its language; it is read through the
   * bundled moment rather than `navigator.language` so a user who set Obsidian to English
   * on a Chinese system gets English.
   */
  refreshTranslator() {
    const appLocale = this.app?.workspace ? window.moment?.locale?.() : undefined;
    const locale = resolveLocale(this.settings.language, appLocale);
    this.t = createTranslator(locale);
    return locale;
  }

  async onload() {
    await this.loadSettings();
    this.refreshTranslator();
    this.client = new EdgeEverClient({
      requestUrl,
      getBaseUrl: () => this.settings.instanceUrl,
      getToken: () => this.settings.sessionToken,
      onToken: async (token) => {
        this.settings.sessionToken = token;
        await this.saveSettings();
      },
    });

    this.engine = new SyncEngine({
      client: this.client,
      vault: (this.vaultPort = this.createVaultPort()),
      loadState: () => this.loadState(),
      saveState: (state) => this.saveState(state),
      log: (message) => {
        if (this.settings.verbose) console.info(`[edgeever-sync] ${message}`);
      },
    });

    this.#statusBarEl = this.addStatusBarItem();
    this.#statusBarEl.setText(this.t("status.idle"));

    this.#ribbonEl = this.addRibbonIcon("refresh-cw", this.t("command.syncNow"), () =>
      void this.syncNow(),
    );

    // Command names are registered once and cannot be renamed in place, so they are
    // added through a helper that can be re-run when the language changes.
    this.registerCommands();

    this.addSettingTab(new EdgeEverSettingTab(this.app, this));

    if (this.settings.autoSyncSeconds > 0) this.startTimer();
    if (this.settings.syncOnStart) {
      // Let Obsidian finish loading the vault before touching files.
      this.app.workspace.onLayoutReady(async () => {
        await this.cleanLegacyFilenames();
        void this.syncNow({ silent: true });
      });
    }
  }

  /**
   * Renames files written by older versions, which appended the EdgeEver id to every
   * filename (`标题-ec13f8f4bd.md`). New notes use the bare title; this brings existing
   * vaults in line so the tree is readable.
   *
   * Runs once per load and only touches notes that actually carry `edgeever-id`, so a
   * user's own `report-2024abcd.md` is never rewritten.
   */
  async cleanLegacyFilenames() {
    try {
      const paths = this.app.vault.getFiles().filter((f) => f.extension === "md").map((f) => f.path);
      const carriesId = (path) => {
        const file = this.app.vault.getAbstractFileByPath(path);
        if (!file) return false;
        // Cheap check: the cache is populated at this point, so no file read is needed.
        const cache = this.app.metadataCache.getFileCache(file);
        const frontmatter = cache?.frontmatter;
        return Boolean(frontmatter?.["edgeever-id"]);
      };

      const plan = planLegacyRenames(paths, carriesId);
      if (plan.length === 0) return 0;

      let renamed = 0;
      for (const { from, to } of plan) {
        if (await this.vaultPort.rename(from, to)) renamed += 1;
      }
      if (renamed > 0) {
        this.log?.(`cleaned ${renamed} legacy filename(s)`);
        // The path→memo map now points at old names; drop the cached paths so the next
        // sync re-derives them instead of writing to a file that no longer exists.
        const state = await this.loadState();
        for (const record of Object.values(state.notes ?? {})) {
          if (record?.path && !this.app.vault.getAbstractFileByPath(record.path)) {
            delete record.path;
          }
        }
        await this.saveState(state);
        new Notice(this.t("notice.cleanedFilenames", { count: renamed }));
      }
      return renamed;
    } catch (error) {
      console.error("[edgeever-sync] legacy filename cleanup failed", error);
      return 0;
    }
  }

  /**
   * Registers (or re-registers) the three commands.
   *
   * Obsidian keys commands by id, and `addCommand` overwrites an existing id, so calling
   * this again after a language change updates the visible names without leaving stale
   * duplicates behind.
   */
  registerCommands() {
    this.addCommand({
      id: "sync-now",
      name: this.t("command.syncNow"),
      callback: () => void this.syncNow(),
    });
    this.addCommand({
      id: "login",
      name: this.t("command.login"),
      callback: () => void this.promptLogin(),
    });
    this.addCommand({
      id: "reset-sync-state",
      name: this.t("command.reset"),
      callback: () => void this.resetState(),
    });
  }

  /** Rebuilds every piece of chrome whose text depends on the language. */
  applyLanguage() {
    const locale = this.refreshTranslator();
    this.registerCommands();
    this.#ribbonEl?.setAttribute("aria-label", this.t("command.syncNow"));
    this.#statusBarEl?.setText(this.t("status.idle"));
    return locale;
  }

  onunload() {
    this.stopTimer();
  }

  // ------------------------------------------------------------------ sync

  async syncNow({ silent = false } = {}) {
    // Serialise runs: two overlapping syncs would both read stale state and could
    // write conflicting files.
    if (this.#running) return null;
    if (!this.settings.instanceUrl || !this.settings.sessionToken) {
      if (!silent) new Notice(this.t("notice.notConfigured"));
      return null;
    }

    this.#running = true;
    this.#statusBarEl?.setText(this.t("status.syncing"));
    try {
      const summary = await this.engine.run();
      const counts = { pushed: summary.pushed, pulled: summary.pulled };
      this.#statusBarEl?.setText(
        summary.conflicts
          ? this.t("status.conflicts", { ...counts, conflicts: summary.conflicts })
          : this.t("status.counts", counts),
      );
      if (!silent && summary.conflicts) {
        new Notice(
          this.t("notice.syncDoneConflicts", {
            count: summary.conflicts,
            dir: CONFLICT_DIR,
          }),
          8000,
        );
      }
      return summary;
    } catch (error) {
      const message = error instanceof EdgeEverError ? error.message : String(error?.message ?? error);
      this.#statusBarEl?.setText(this.t("status.error"));
      if (!silent) new Notice(this.t("notice.syncFailed", { message }), 8000);
      console.error("[edgeever-sync]", error);
      return null;
    } finally {
      this.#running = false;
    }
  }

  startTimer() {
    this.stopTimer();
    if (this.settings.autoSyncSeconds <= 0) return;
    this.#timer = window.setInterval(() => void this.syncNow({ silent: true }), this.settings.autoSyncSeconds * 1000);
    this.registerInterval(this.#timer);
  }

  stopTimer() {
    if (this.#timer !== null) {
      window.clearInterval(this.#timer);
      this.#timer = null;
    }
  }

  // ------------------------------------------------------------------ auth

  async promptLogin() {
    const base = normalizeInstanceUrl(this.settings.instanceUrl);
    if (!base) {
      new Notice(this.t("notice.needInstance"));
      return;
    }
    const username = this.settings.username;
    if (!username) {
      new Notice(this.t("notice.needUsername"));
      return;
    }
    new Notice("EdgeEver Sync: use the settings tab to enter your password and log in.");
    this.app.setting?.openTabById?.("edgeever-sync");
  }

  /**
   * Called from the settings tab so the password never lands in `data.json`.
   *
   * Returns `{ mfaRequired: true, challengeToken }` when the account is MFA-gated; the
   * caller must then call [loginMfa]. The challenge is held in memory only — persisting
   * it would let a stale challenge be replayed after a restart.
   */
  async login(username, password) {
    if (!this.settings.deviceId) {
      this.settings.deviceId = randomId();
      await this.saveSettings();
    }
    this.#pendingChallenge = null;

    const result = await this.client.login(username, password, this.settings.deviceId, "zh-CN");
    const described = describeLoginResult(result);

    if (described.state === "authenticated") {
      this.settings.username = username;
      await this.saveSettings();
      new Notice(this.t("notice.loggedIn"));
      return { mfaRequired: false };
    }
    if (described.state === "mfa-required") {
      this.#pendingChallenge = described.challengeToken;
      return { mfaRequired: true, challengeToken: described.challengeToken };
    }
    throw new Error("Unexpected login response from the server");
  }

  /** Answers the stored MFA challenge with a TOTP code or a recovery code. */
  async loginMfa({ mode, code, recoveryCode }) {
    if (!this.#pendingChallenge) {
      throw new Error("No pending MFA challenge; log in again");
    }
    const payload = mfaPayload(this.#pendingChallenge, {
      mode,
      code,
      recoveryCode,
      deviceId: this.settings.deviceId,
      locale: "zh-CN",
    });
    const result = await this.client.loginMfa(
      payload.challengeToken,
      { code: payload.code, recoveryCode: payload.recoveryCode },
      payload.deviceId,
      payload.locale,
    );
    if (!result?.sessionToken) {
      throw new Error("MFA was accepted but no session token came back");
    }
    this.#pendingChallenge = null;
    new Notice(this.t("notice.loggedIn"));
    return result;
  }

  get hasPendingChallenge() {
    return Boolean(this.#pendingChallenge);
  }

  // ----------------------------------------------------------------- vault

  /**
   * Adapter over Obsidian's Vault API.
   *
   * Normalisation matters: Obsidian rejects paths with leading slashes or `..`, and a
   * bad path throws mid-sync after some files were already written.
   */
  createVaultPort() {
    const vault = this.app.vault;
    return {
      async list() {
        const files = [];
        for (const file of vault.getFiles()) {
          if (file.extension !== "md") continue;
          files.push({ path: file.path, content: await vault.read(file) });
        }
        return files;
      },
      /**
       * Writes a file, creating folders as needed.
       *
       * `vault.create` throws "File already exists" when the path is taken. That happens
       * in practice even though the caller just checked: Obsidian's file index is
       * eventually consistent, and a sync that wrote the file a moment ago can still see
       * a stale (missing) entry. Treating it as fatal aborted the whole sync and lost the
       * state file with it, so the next run started from zero and re-created everything.
       * Falling back to a modify is always correct here: we own the merge decision.
       */
      async write(path, content) {
        const normalized = normalizePath(path);
        const existing = vault.getAbstractFileByPath(normalized);
        if (existing) {
          await vault.modify(existing, content);
          return;
        }
        const dir = normalized.split("/").slice(0, -1).join("/");
        if (dir) await ensureFolder(vault, dir);
        try {
          await vault.create(normalized, content);
        } catch (error) {
          // Lost a race with the index (or another writer): fall back to modify.
          const raced = vault.getAbstractFileByPath(normalized);
          if (raced) {
            await vault.modify(raced, content);
            return;
          }
          // Still absent according to the index — write through the adapter, which
          // bypasses it entirely.
          await vault.adapter.write(normalized, content);
        }
      },
      async remove(path) {
        const file = vault.getAbstractFileByPath(normalizePath(path));
        if (file) await vault.delete(file);
      },
      exists(path) {
        return Boolean(vault.getAbstractFileByPath(normalizePath(path)));
      },
      async rename(from, to) {
        const file = vault.getAbstractFileByPath(normalizePath(from));
        if (!file) return false;
        const dir = normalizePath(to).split("/").slice(0, -1).join("/");
        if (dir) await ensureFolder(vault, dir);
        try {
          await vault.rename(file, normalizePath(to));
          return true;
        } catch (error) {
          console.error("[edgeever-sync] rename failed", from, "→", to, error);
          return false;
        }
      },
    };
  }

  async loadState() {
    const file = this.app.vault.getAbstractFileByPath(STATE_FILE);
    if (!file) return { notes: {}, memos: {}, cursor: 0, syncIdentity: null };
    try {
      return JSON.parse(await this.app.vault.read(file));
    } catch {
      // A corrupt state file must not wedge sync forever.
      return { notes: {}, memos: {}, cursor: 0, syncIdentity: null };
    }
  }

  /**
   * Persists sync state.
   *
   * Written through the adapter rather than `vault.create`: the state file lives in a
   * dot-folder, and a failed create here used to abort the entire sync *after* the vault
   * had already been modified, leaving notes stamped with ids that the state did not
   * know about. That is what produced repeated "File already exists" failures.
   */
  async saveState(state) {
    const content = JSON.stringify(state, null, 2);
    try {
      if (!this.app.vault.getAbstractFileByPath(".edgeever")) {
        await this.app.vault.createFolder(".edgeever").catch(() => {});
      }
      await this.app.vault.adapter.write(STATE_FILE, content);
    } catch (error) {
      console.error("[edgeever-sync] could not persist state", error);
      throw new Error(`Could not save sync state: ${error.message}`);
    }
  }

  async resetState() {
    await this.saveState({ notes: {}, memos: {}, cursor: 0, syncIdentity: null });
    new Notice(this.t("notice.stateReset"));
  }

  async loadSettings() {
    this.settings = { ...DEFAULT_SETTINGS, ...(await this.loadData()) };
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }
}

async function ensureFolder(vault, path) {
  if (!path || vault.getAbstractFileByPath(path)) return;
  const parent = path.split("/").slice(0, -1).join("/");
  if (parent) await ensureFolder(vault, parent);
  await vault.createFolder(path).catch(() => {});
}

function randomId() {
  return "obsidian-" + Math.random().toString(36).slice(2, 10);
}

class EdgeEverSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  /**
   * The MFA step: a 6-digit authenticator field and a recovery-code fallback.
   *
   * Both paths are kept visible rather than behind a toggle — someone who lost their
   * authenticator should not have to guess where the recovery entry is.
   */
  renderMfaSection(containerEl) {
    containerEl.createEl("h3", { text: this.plugin.t("mfa.heading") });
    containerEl.createEl("p", {
      cls: "setting-item-description",
      text: this.plugin.t("mfa.intro"),
    });

    let totp = "";
    new Setting(containerEl)
      .setName(this.plugin.t("mfa.totpName"))
      .setDesc(this.plugin.t("mfa.totpDesc"))
      .addText((text) => {
        text.inputEl.inputMode = "numeric";
        text.inputEl.maxLength = 8;
        text.setPlaceholder("123456");
        text.onChange((value) => {
          totp = value;
        });
      })
      .addButton((button) =>
        button
          .setButtonText(this.plugin.t("mfa.verify"))
          .setCta()
          .onClick(async () => {
            try {
              await this.plugin.loginMfa({ mode: MfaMode.TOTP, code: totp });
              this.display();
            } catch (error) {
              new Notice(this.t("notice.verifyFailed", { message: error.message }));
            }
          }),
      );

    let recovery = "";
    new Setting(containerEl)
      .setName(this.plugin.t("mfa.recoveryName"))
      .setDesc(this.plugin.t("mfa.recoveryDesc"))
      .addText((text) => {
        text.setPlaceholder("abcd-efgh");
        text.onChange((value) => {
          recovery = value;
        });
      })
      .addButton((button) =>
        button.setButtonText(this.plugin.t("mfa.useRecovery")).onClick(async () => {
          try {
            await this.plugin.loginMfa({ mode: MfaMode.RECOVERY, recoveryCode: recovery });
            this.display();
          } catch (error) {
            new Notice(this.t("notice.verifyFailed", { message: error.message }));
          }
        }),
      );
  }

  display() {
    const { containerEl } = this;
    containerEl.empty();

    // Language first: switching it redraws this page, so putting it at the top keeps the
    // control where the user just looked.
    new Setting(containerEl)
      .setName(this.plugin.t("settings.language"))
      .setDesc(this.plugin.t("settings.languageDesc"))
      .addDropdown((dropdown) => {
        for (const choice of LOCALE_CHOICES) {
          // The "auto" label stays bilingual on purpose: it must be readable to someone
          // who picked the wrong language and is looking for the way back.
          const label =
            choice.value === Locale.AUTO ? this.plugin.t("settings.languageAuto") : choice.label;
          dropdown.addOption(choice.value, label);
        }
        dropdown.setValue(this.plugin.settings.language ?? Locale.AUTO);
        dropdown.onChange(async (value) => {
          this.plugin.settings.language = value;
          await this.plugin.saveSettings();
          this.plugin.applyLanguage();
          this.display();
        });
      });

    new Setting(containerEl)
      .setName(this.plugin.t("settings.instanceUrl"))
      .setDesc(this.plugin.t("settings.instanceUrlDesc"))
      .addText((text) =>
        text
          .setPlaceholder("https://demo.edgeever.org")
          .setValue(this.plugin.settings.instanceUrl)
          .onChange(async (value) => {
            this.plugin.settings.instanceUrl = value;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName(this.plugin.t("settings.username"))
      .setDesc(this.plugin.t("settings.usernameDesc"))
      .addText((text) =>
        text.setValue(this.plugin.settings.username).onChange(async (value) => {
          this.plugin.settings.username = value;
          await this.plugin.saveSettings();
        }),
      );

    let password = "";
    new Setting(containerEl)
      .setName(this.plugin.t("settings.password"))
      .setDesc(this.plugin.t("settings.passwordDesc"))
      .addText((text) => {
        text.inputEl.type = "password";
        text.onChange((value) => {
          password = value;
        });
      })
      .addButton((button) =>
        button.setButtonText(this.plugin.t("settings.login")).onClick(async () => {
          try {
            const result = await this.plugin.login(this.plugin.settings.username, password);
            password = "";
            if (result.mfaRequired) {
              new Notice(this.t("notice.mfaNeeded"));
            }
            this.display();
          } catch (error) {
            new Notice(this.t("notice.loginFailed", { message: error.message }));
          }
        }),
      );

    // The MFA step only exists while a challenge is pending, mirroring the two-request
    // flow the server enforces: password first, then code with the challenge token.
    if (this.plugin.hasPendingChallenge) {
      this.renderMfaSection(containerEl);
    }

    new Setting(containerEl)
      .setName(this.plugin.t("settings.session"))
      .setDesc(
        this.plugin.settings.sessionToken
          ? this.plugin.t("settings.sessionIn")
          : this.plugin.t("settings.sessionOut"),
      )
      .addButton((button) =>
        button.setButtonText(this.plugin.t("settings.syncNow")).onClick(() => void this.plugin.syncNow()),
      )
      .addExtraButton((button) =>
        button.setIcon("rotate-ccw").setTooltip("Reset sync state").onClick(async () => {
          await this.plugin.resetState();
          this.display();
        }),
      );

    new Setting(containerEl)
      .setName(this.plugin.t("settings.autoSync"))
      .setDesc(this.plugin.t("settings.autoSyncDesc"))
      .addText((text) =>
        text.setValue(String(this.plugin.settings.autoSyncSeconds)).onChange(async (value) => {
          const parsed = Number.parseInt(value, 10);
          this.plugin.settings.autoSyncSeconds = Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
          await this.plugin.saveSettings();
          this.plugin.startTimer();
        }),
      );

    new Setting(containerEl)
      .setName(this.plugin.t("settings.syncOnStart"))
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.syncOnStart).onChange(async (value) => {
          this.plugin.settings.syncOnStart = value;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName(this.plugin.t("settings.verbose"))
      .setDesc(this.plugin.t("settings.verboseDesc"))
      .addToggle((toggle) =>
        toggle.setValue(Boolean(this.plugin.settings.verbose)).onChange(async (value) => {
          this.plugin.settings.verbose = value;
          await this.plugin.saveSettings();
        }),
      );
  }
}
