import assert from "node:assert/strict";
import test from "node:test";
import { readPreviousTimedWarmup } from "../src/lib/timedWarmup.ts";

function migrate(settings: Record<string, string>) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { localStorage: { getItem: (key: string) => settings[key] ?? null } },
  });
  try {
    return readPreviousTimedWarmup();
  } finally {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  }
}

test("the old all-accounts switch does not opt accounts into timed warm-up", () => {
  const result = migrate({
    "codex-switcher-auto-warmup-all": "true",
    "codex-switcher-timed-warmup-enabled": "true",
    "codex-switcher-timed-warmup-times": '["07:01"]',
  });
  assert.deepEqual(result.previous, { times: ["07:01"], accountIds: [] });
});

test("an enabled schedule keeps explicit opt-ins and its last fired time", () => {
  const result = migrate({
    "codex-switcher-timed-warmup-enabled": "true",
    "codex-switcher-timed-warmup-times": '["07:01","22:01"]',
    "codex-switcher-auto-warmup-accounts": '["selected",null]',
    "codex-switcher-timed-warmup-last-fire": '{"07:01":"2026-11-8"}',
  });
  assert.deepEqual(result.previous, { times: ["07:01", "22:01"], accountIds: ["selected"] });
  assert.deepEqual(result.lastFired, { "07:01": "2026-11-8" });
});

test("a previously disabled schedule keeps its times without selecting accounts", () => {
  const result = migrate({
    "codex-switcher-timed-warmup-enabled": "false",
    "codex-switcher-timed-warmup-times": '["12:01"]',
    "codex-switcher-auto-warmup-accounts": '["selected"]',
  });
  assert.deepEqual(result.previous, { times: ["12:01"], accountIds: [] });
});
