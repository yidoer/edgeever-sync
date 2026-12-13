/**
 * Bundles the plugin into the single `main.js` Obsidian loads.
 *
 * `obsidian` is external: the app provides it at runtime, and bundling it would break
 * the plugin on load.
 */
import * as esbuild from "esbuild";
import { copyFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";

const watch = process.argv.includes("--watch");

const options = {
  entryPoints: ["src/main.js"],
  bundle: true,
  external: ["obsidian"],
  format: "cjs",
  target: "es2018",
  platform: "browser",
  logLevel: "info",
  sourcemap: watch ? "inline" : false,
  minify: !watch,
  outfile: "main.js",
};

if (watch) {
  const ctx = await esbuild.context(options);
  await ctx.watch();
  console.log("watching…");
} else {
  await esbuild.build(options);

  // The vault plugin folder needs all three files.
  const target = process.argv.find((a) => a.startsWith("--deploy="))?.slice("--deploy=".length);
  if (target) {
    await mkdir(target, { recursive: true });
    for (const file of ["main.js", "manifest.json", "styles.css"]) {
      if (file === "styles.css" && !existsSync(file)) continue;
      await copyFile(file, `${target}/${file}`);
    }
    console.log(`deployed to ${target}`);
  }
}
