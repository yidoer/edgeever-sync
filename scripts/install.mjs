#!/usr/bin/env node
/**
 * Installs the built plugin into a vault.
 *
 * The alternative is telling people to "copy main.js, manifest.json and styles.css into
 * .obsidian/plugins/edgeever-sync" — which is where most first-time plugin users give
 * up, because dot-folders are hidden in Finder and Explorer by default.
 *
 * Usage:
 *   node scripts/install.mjs                       # auto-detect from Obsidian's config
 *   node scripts/install.mjs "D:\My Vault"         # explicit vault path
 *   node scripts/install.mjs --list                # show known vaults
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import { homedir, platform } from "node:os";
import { join } from "node:path";

const PLUGIN_ID = "edgeever-sync";
const FILES = ["main.js", "manifest.json", "styles.css"];

/** Obsidian stores the vault list at a platform-specific path. */
function configPath() {
  const home = homedir();
  if (platform() === "win32") {
    return join(process.env.APPDATA ?? join(home, "AppData", "Roaming"), "obsidian", "obsidian.json");
  }
  if (platform() === "darwin") {
    return join(home, "Library", "Application Support", "obsidian", "obsidian.json");
  }
  return join(home, ".config", "obsidian", "obsidian.json");
}

export function listVaults() {
  const path = configPath();
  if (!existsSync(path)) return [];
  try {
    const config = JSON.parse(readFileSync(path, "utf8"));
    const vaults = Object.values(config?.vaults ?? {});
    return vaults
      .map((v) => ({ path: v.path, open: Boolean(v.open) }))
      .filter((v) => v.path && existsSync(v.path));
  } catch {
    return [];
  }
}

function pickVault(explicit) {
  if (explicit) return explicit;

  const vaults = listVaults();
  if (vaults.length === 0) {
    console.error(
      "Could not find any Obsidian vault.\n" +
        "Pass the path explicitly:\n" +
        '  node scripts/install.mjs "C:\\Users\\you\\Documents\\My Vault"',
    );
    process.exit(1);
  }
  // An open vault is almost always the one the user means.
  const open = vaults.find((v) => v.open);
  if (open) return open.path;
  if (vaults.length === 1) return vaults[0].path;

  console.error("Several vaults found — pick one:");
  for (const v of vaults) console.error(`  node scripts/install.mjs "${v.path}"`);
  process.exit(1);
}

function main() {
  const arg = process.argv[2];

  if (arg === "--list") {
    const vaults = listVaults();
    if (vaults.length === 0) console.log("No vaults found.");
    for (const v of vaults) console.log(`${v.open ? "*" : " "} ${v.path}`);
    return;
  }

  const vault = pickVault(arg);
  if (!existsSync(vault)) {
    console.error(`Vault not found: ${vault}`);
    process.exit(1);
  }

  const missing = FILES.filter((f) => !existsSync(f));
  if (missing.includes("main.js")) {
    console.error("main.js is missing — run `npm run build` first.");
    process.exit(1);
  }

  const target = join(vault, ".obsidian", "plugins", PLUGIN_ID);
  mkdirSync(target, { recursive: true });
  for (const file of FILES) {
    if (!existsSync(file)) continue;
    copyFileSync(file, join(target, file));
  }

  console.log(`Installed to ${target}`);
  console.log("");
  console.log("Next: open Obsidian → Settings → Community plugins →");
  console.log("      turn off Restricted Mode if needed, then enable “EdgeEver Sync”.");
}

// Only run when invoked directly, so the module can be imported by tests.
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/").split("/").pop())) {
  main();
}
