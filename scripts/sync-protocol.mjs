// Copies the Smart Box protocol library and the public effect catalogue from a checkout of the Smart Box Editor
// (klaushofrichter/smartbox-editor, public) into src/smartbox/, and records where they came from (E-004).
//
//   node scripts/sync-protocol.mjs ../smartbox-editor   copy <checkout>/src/lib/protocol and
//                                                       <checkout>/src/lib/catalog/public-catalog.json,
//                                                       write src/smartbox/synced.json
//   node scripts/sync-protocol.mjs --check              the copies still equal what src/smartbox/synced.json records
//
// The library is developed in the Smart Box research repository (private), synced unchanged into the editor, and
// copied unchanged from there to here: fixes go there first, then come here with this script. Nothing else is
// copied: no evidence, no vendor data beyond the public catalogue. `npm test` runs the --check part
// (tests/synced.test.ts). After a sync: `npm run build:assets` and commit games/smartbox/assets/smartbox.js.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PROTOCOL = join(root, "src/smartbox/protocol");
const CATALOG = join(root, "src/smartbox/catalog/public-catalog.json");
const MANIFEST = join(root, "src/smartbox/synced.json");
/** Where both come from in the editor's checkout. */
const FROM = { protocol: "src/lib/protocol", catalog: "src/lib/catalog/public-catalog.json", upstream: "src/lib/protocol.synced.json", catalogUpstream: "src/lib/catalog/public-catalog.synced.json" };

const sha256 = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");

/** Every file below `dir`, as sorted paths relative to it. */
function listFiles(dir) {
  const out = [];
  (function walk(d) {
    for (const name of readdirSync(d).sort()) {
      const path = join(d, name);
      if (statSync(path).isDirectory()) walk(path);
      else out.push(relative(dir, path).split("\\").join("/"));
    }
  })(dir);
  return out;
}

/** What differs between the copies and the manifest; empty when nothing does. */
export function checkSynced() {
  if (!existsSync(MANIFEST)) return ["src/smartbox/synced.json is missing"];
  const manifest = JSON.parse(readFileSync(MANIFEST, "utf8"));
  const problems = [];
  const present = new Set(existsSync(PROTOCOL) ? listFiles(PROTOCOL) : []);
  for (const [file, hash] of Object.entries(manifest.protocol.files)) {
    if (!present.delete(file)) problems.push(`protocol/${file} is missing`);
    else if (sha256(join(PROTOCOL, file)) !== hash) problems.push(`protocol/${file} differs from the synced copy`);
  }
  for (const file of present) problems.push(`protocol/${file} is not part of the synced copy`);
  if (!existsSync(CATALOG)) problems.push("catalog/public-catalog.json is missing");
  else if (sha256(CATALOG) !== manifest.catalog.sha256) problems.push("catalog/public-catalog.json differs from the synced copy");
  return problems;
}

function sync(checkout) {
  const editor = resolve(checkout);
  const source = join(editor, FROM.protocol);
  if (!existsSync(join(source, "client.js"))) throw new Error(`${source} is not the protocol library (no client.js): is ${checkout} a checkout of smartbox-editor?`);
  if (!existsSync(join(editor, FROM.catalog))) throw new Error(`${join(editor, FROM.catalog)} does not exist`);
  const git = (...args) => execFileSync("git", ["-C", editor, ...args], { encoding: "utf8" }).trim();
  const dirty = git("status", "--porcelain", "--", FROM.protocol, FROM.catalog);
  if (dirty) throw new Error(`the library or the catalogue has uncommitted changes in ${checkout}:\n${dirty}`);
  const catalog = JSON.parse(readFileSync(join(editor, FROM.catalog), "utf8"));
  if (catalog.format !== 1 || catalog.public !== true || !Array.isArray(catalog.modules)) throw new Error("the catalogue is not a public catalogue (format 1, \"public\": true)");

  rmSync(PROTOCOL, { recursive: true, force: true });
  cpSync(source, PROTOCOL, { recursive: true });
  mkdirSync(dirname(CATALOG), { recursive: true });
  cpSync(join(editor, FROM.catalog), CATALOG);

  const upstream = (p) => (existsSync(join(editor, p)) ? JSON.parse(readFileSync(join(editor, p), "utf8")) : null);
  const libUp = upstream(FROM.upstream);
  const catUp = upstream(FROM.catalogUpstream);
  const manifest = {
    note: "Copied by scripts/sync-protocol.mjs. Do not edit src/smartbox/protocol/ or src/smartbox/catalog/ here: change them where they are made, then sync again.",
    source: "klaushofrichter/smartbox-editor (public)",
    commit: git("rev-parse", "HEAD"),
    committed: git("log", "-1", "--format=%cI"),
    protocol: {
      from: FROM.protocol,
      fileCommit: git("log", "-1", "--format=%H", "--", FROM.protocol),
      // the editor's own record of where it took the library from (the research repository, private)
      upstreamCommit: libUp?.commit ?? null,
      files: Object.fromEntries(listFiles(PROTOCOL).map((f) => [f, sha256(join(PROTOCOL, f))])),
    },
    catalog: {
      from: FROM.catalog,
      fileCommit: git("log", "-1", "--format=%H", "--", FROM.catalog),
      upstreamCommit: catUp?.commit ?? null,
      sha256: sha256(CATALOG),
      counts: catalog.counts ?? null,
    },
  };
  writeFileSync(MANIFEST, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`synced ${Object.keys(manifest.protocol.files).length} library files and the catalogue from smartbox-editor ${manifest.commit.slice(0, 7)}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [arg] = process.argv.slice(2);
  if (arg === "--check") {
    const problems = checkSynced();
    for (const p of problems) console.error(p);
    if (problems.length) process.exit(1);
    console.log("src/smartbox equals the synced copy");
  } else if (arg) {
    sync(arg);
  } else {
    console.error("usage: node scripts/sync-protocol.mjs <checkout of smartbox-editor> | --check");
    process.exit(2);
  }
}
