// Checks that the app version is identical in package.json, tauri.conf.json and Cargo.toml,
// and (in CI) matches the release tag passed as argv[2] or GITHUB_REF_NAME.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(root, p), "utf8");

const readCargoVersion = (path) => {
  const section = read(path).match(/\[package\]([\s\S]*?)(?:\n\[|$)/);
  return section ? section[1].match(/^\s*version\s*=\s*"([^"]+)"/m)?.[1] : undefined;
};

const pkg = JSON.parse(read("package.json")).version;
const tauri = JSON.parse(read("src-tauri/tauri.conf.json")).version;
const cargo = readCargoVersion("src-tauri/Cargo.toml");
const coreCargo = readCargoVersion("crates/rinse-core/Cargo.toml");

const errors = [];
if (!pkg) errors.push("package.json: version not found");
if (pkg !== tauri) errors.push(`package.json (${pkg}) != tauri.conf.json (${tauri})`);
if (pkg !== cargo) errors.push(`package.json (${pkg}) != src-tauri/Cargo.toml (${cargo})`);
if (pkg !== coreCargo) errors.push(`package.json (${pkg}) != crates/rinse-core/Cargo.toml (${coreCargo})`);

const rawTag = process.argv[2] || process.env.GITHUB_REF_NAME || "";
if (rawTag && /^v\d/.test(rawTag)) {
  const tag = rawTag.replace(/^v/, "");
  if (tag !== pkg) errors.push(`release tag (${rawTag}) != app version (${pkg})`);
}

if (errors.length) {
  console.error("Version check failed:\n  " + errors.join("\n  "));
  process.exit(1);
}
console.log(`Version OK: ${pkg}${rawTag ? ` (tag ${rawTag})` : ""}`);
