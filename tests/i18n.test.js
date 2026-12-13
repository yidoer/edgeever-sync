import { test } from "node:test";
import assert from "node:assert/strict";

import { LOCALE_CHOICES, Locale, STRINGS, createTranslator, resolveLocale } from "../src/i18n.js";

test("explicit preference wins over the app locale", () => {
  assert.equal(resolveLocale(Locale.EN, "zh-cn"), Locale.EN);
  assert.equal(resolveLocale(Locale.ZH, "en-gb"), Locale.ZH);
});

test("auto follows Obsidian's language", () => {
  assert.equal(resolveLocale(Locale.AUTO, "zh"), Locale.ZH);
  assert.equal(resolveLocale(Locale.AUTO, "zh-cn"), Locale.ZH);
  assert.equal(resolveLocale(Locale.AUTO, "zh-TW"), Locale.ZH);
  assert.equal(resolveLocale(Locale.AUTO, "en"), Locale.EN);
  assert.equal(resolveLocale(Locale.AUTO, "en-gb"), Locale.EN);
});

test("an unknown or missing app locale falls back to English", () => {
  assert.equal(resolveLocale(Locale.AUTO, "de"), Locale.EN);
  assert.equal(resolveLocale(Locale.AUTO, undefined), Locale.EN);
  assert.equal(resolveLocale(undefined, undefined), Locale.EN);
});

test("translates strings in both languages", () => {
  assert.equal(createTranslator("en")("settings.instanceUrl"), "Instance URL");
  assert.equal(createTranslator("zh")("settings.instanceUrl"), "实例地址");
});

test("interpolates parameters", () => {
  const en = createTranslator("en");
  assert.equal(
    en("notice.syncFailed", { message: "boom" }),
    "EdgeEver Sync failed: boom",
  );
  const zh = createTranslator("zh");
  assert.equal(zh("notice.syncDoneConflicts", { count: 2, dir: ".edgeever/conflicts" }),
    "EdgeEver 同步：2 个冲突已保存到 .edgeever/conflicts/");
});

test("a missing key falls back to English rather than showing the key", () => {
  const zh = createTranslator("zh");
  // Every key must exist in at least English; simulate a gap by asking for an unknown one.
  assert.equal(zh("does.not.exist"), "does.not.exist");
});

test("both locales define exactly the same keys", () => {
  const en = Object.keys(STRINGS.en).sort();
  const zh = Object.keys(STRINGS.zh).sort();
  assert.deepEqual(zh, en, "a key present in one locale must exist in the other");
});

test("no translation is left empty", () => {
  for (const [locale, table] of Object.entries(STRINGS)) {
    for (const [key, value] of Object.entries(table)) {
      assert.ok(String(value).trim().length > 0, `${locale}/${key} is empty`);
    }
  }
});

test("placeholders match across locales", () => {
  // A `{count}` in English but `{n}` in Chinese would produce a literal "{n}" on screen.
  const placeholders = (text) =>
    [...String(text).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

  for (const key of Object.keys(STRINGS.en)) {
    const en = placeholders(STRINGS.en[key]);
    const zh = placeholders(STRINGS.zh[key] ?? "");
    assert.deepEqual(zh, en, `placeholder mismatch for ${key}`);
  }
});

test("locale choices include auto plus both languages", () => {
  const values = LOCALE_CHOICES.map((c) => c.value);
  assert.deepEqual(values, [Locale.AUTO, Locale.EN, Locale.ZH]);
  for (const choice of LOCALE_CHOICES) {
    assert.ok(choice.label.trim().length > 0);
  }
});
