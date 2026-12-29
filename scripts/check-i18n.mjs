// Validates translation dictionaries:
//  1. en.json is the source of truth; every locale has exactly the same keys, no empty values.
//  2. Every ErrorCode variant in crates/rinse-core/src/errors.rs has errors.<code> in every locale.
//  3. Every literal t("key") call in src/ resolves to a key in en.json.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, extname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const localesDir = join(root, "src", "locales");
const errors = [];

const flatten = (obj, prefix = "", out = new Map()) => {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) flatten(v, key, out);
    else out.set(key, v);
  }
  return out;
};

const placeholders = (value) =>
  [...new Set([...String(value).matchAll(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g)].map((m) => m[1]))].sort();

const en = flatten(JSON.parse(readFileSync(join(localesDir, "en.json"), "utf8")));
const localeFiles = readdirSync(localesDir).filter((f) => f.endsWith(".json"));
for (const file of localeFiles) {
  let data;
  try {
    data = flatten(JSON.parse(readFileSync(join(localesDir, file), "utf8")));
  } catch (e) {
    errors.push(`${file}: invalid JSON (${e.message})`);
    continue;
  }
  for (const key of en.keys()) {
    if (!data.has(key)) errors.push(`${file}: missing key "${key}"`);
  }
  for (const [key, value] of data) {
    if (!en.has(key)) errors.push(`${file}: extra key "${key}" not present in en.json`);
    if (typeof value !== "string" || value.trim() === "") errors.push(`${file}: empty value for "${key}"`);
    if (en.has(key)) {
      const expected = placeholders(en.get(key)).join(",");
      const actual = placeholders(value).join(",");
      if (expected !== actual) {
        errors.push(`${file}: placeholders mismatch for "${key}" (expected ${expected || "none"}, got ${actual || "none"})`);
      }
    }
  }
  if (!data.has("meta.locale")) errors.push(`${file}: missing meta.locale`);
}

// ErrorCode parity.
const errorsRs = readFileSync(join(root, "crates", "rinse-core", "src", "errors.rs"), "utf8");
const enumMatch = errorsRs.match(/pub enum ErrorCode\s*\{([\s\S]*?)\n\}/);
if (!enumMatch) {
  errors.push("errors.rs: ErrorCode enum not found");
} else {
  const snake = (name) =>
    name
      .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
      .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
      .toLowerCase();
  const variants = [...enumMatch[1].matchAll(/^\s*([A-Z][A-Za-z0-9]*)\s*,/gm)].map((m) => m[1]);
  for (const locale of localeFiles) {
    const data = flatten(JSON.parse(readFileSync(join(localesDir, locale), "utf8")));
    for (const v of variants) {
      const key = `errors.${snake(v)}`;
      if (!data.has(key)) errors.push(`${locale}: missing error message "${key}" (from ErrorCode::${v})`);
    }
  }
}

// Literal t("...") usage.
const walk = (dir, out = []) => {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if ([".ts", ".tsx"].includes(extname(full)) && !full.endsWith(".test.ts") && !full.endsWith(".test.tsx")) out.push(full);
  }
  return out;
};
const hasKey = (key) => en.has(key) || (en.has(`${key}_one`) && en.has(`${key}_other`));
for (const file of walk(join(root, "src"))) {
  const source = readFileSync(file, "utf8");
  for (const m of source.matchAll(/\bt\(\s*["']([A-Za-z0-9_.]+)["']/g)) {
    if (!hasKey(m[1])) errors.push(`${file.slice(root.length + 1)}: t("${m[1]}") has no key in en.json`);
  }
}

if (errors.length) {
  console.error("i18n check failed:\n  " + errors.join("\n  "));
  process.exit(1);
}
console.log(`i18n OK: ${localeFiles.length} locales, ${en.size} keys`);
