import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const packageJson = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const lockfile = readFileSync(new URL("../pnpm-lock.yaml", import.meta.url), "utf8").replace(/\r\n/g, "\n");

function assertCompatibleCli(version: string) {
  const match = /^(?:\^|~)?2\.(\d+)\.(\d+)$/.exec(version);
  assert.ok(match && Number(match[1]) >= 10, `Incompatible Tauri CLI: ${version}`);
}

test("the declared and locked CLI support the runtime's bundle marker", () => {
  const specifier = packageJson.devDependencies["@tauri-apps/cli"];
  assertCompatibleCli(specifier);
  const importer = /      '@tauri-apps\/cli':\n        specifier: (.+)\n        version: (.+)\n/.exec(lockfile);
  assert.ok(importer, "Missing root CLI lockfile entry");
  assert.equal(importer[1], specifier);
  assertCompatibleCli(importer[2]);
});

test("all locked CLI binaries and optional references use the root CLI version", () => {
  const rootVersion = /      '@tauri-apps\/cli':\n        specifier: .+\n        version: (.+)\n/.exec(lockfile)?.[1];
  assert.ok(rootVersion);
  const packages = [...lockfile.matchAll(/^  '@tauri-apps\/cli(?:-[^@'\n]+)?@([^'\n]+)':/gm)];
  const references = [...lockfile.matchAll(/^      '@tauri-apps\/cli-[^'\n]+': ([^\n]+)$/gm)];
  assert.ok(packages.length > 0, "Missing CLI packages/snapshots");
  assert.ok(references.length > 0, "Missing platform binary dependencies");
  for (const [, version] of [...packages, ...references]) {
    assert.equal(version, rootVersion);
    assertCompatibleCli(version);
  }
});

test("the updater uses only the personal release feed and requires signed artifacts", () => {
  const config = JSON.parse(readFileSync(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8"));
  assert.deepEqual(config.plugins.updater.endpoints, [
    "https://github.com/pokong/codex-switcher/releases/latest/download/latest.json",
  ]);
  const [comment, key] = Buffer.from(config.plugins.updater.pubkey, "base64").toString("utf8").trim().split("\n");
  assert.match(comment, /^untrusted comment: minisign public key: [0-9A-F]+$/i);
  assert.notEqual(comment, "untrusted comment: minisign public key: B41D82192316C1F8");
  assert.equal(Buffer.from(key, "base64").length, 42);
  assert.equal(config.bundle.createUpdaterArtifacts, true);
});
