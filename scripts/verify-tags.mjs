/**
 * Checks tag parsing against every note in a real vault.
 *
 * Run after touching front-matter handling: this is the guard that the three YAML list
 * shapes all come out as arrays, which is what EdgeEver's schema requires.
 *
 * Usage: node scripts/verify-tags.mjs "<vault path>"
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

import { normalizeTags, parseFrontMatter } from "../src/mapping.js";

const vault = process.argv[2];
if (!vault) {
  console.error('usage: node scripts/verify-tags.mjs "<vault path>"');
  process.exit(1);
}

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    if (entry === ".obsidian" || entry === ".git" || entry === ".edgeever") continue;
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) walk(full, out);
    else if (entry.endsWith(".md")) out.push(full);
  }
  return out;
}

const files = walk(vault);
const TAG_LINE = new RegExp("^tags:", "m");
const FLOW = new RegExp("^tags:\\s*\\[");
const SCALAR = new RegExp("^tags:\\s*\\S");

let total = 0;
let flow = 0;
let scalar = 0;
let block = 0;
let bad = 0;
const samples = [];

for (const path of files) {
  let raw;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    continue;
  }
  if (!TAG_LINE.test(raw)) continue;
  total += 1;

  const { data } = parseFrontMatter(raw);
  const tags = normalizeTags(data.tags);
  if (!Array.isArray(tags)) {
    bad += 1;
    continue;
  }
  const line = (raw.match(new RegExp("^tags:.*$", "m")) ?? [""])[0].trim();
  if (FLOW.test(line)) flow += 1;
  else if (SCALAR.test(line)) scalar += 1;
  else block += 1;

  if (samples.length < 6) samples.push({ line, tags });
}

console.log(`扫描 ${files.length} 个 .md，其中 ${total} 个含 tags`);
console.log(`  内联数组 ${flow} · 单值 ${scalar} · 多行块 ${block}`);
console.log(`  非数组结果 ${bad} ${bad === 0 ? "✓ 全部正确" : "✗ 仍有问题"}`);
console.log("样例:");
for (const { line, tags } of samples) {
  console.log(`  ${line.padEnd(34)} → ${JSON.stringify(tags)}`);
}

process.exit(bad === 0 ? 0 : 1);
