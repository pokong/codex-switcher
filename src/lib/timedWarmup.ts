export interface TimedWarmupSettings {
  times: string[];
  accountIds: string[];
}

export type TimedWarmupChange =
  | { kind: "addTime" | "removeTime"; time: string }
  | { kind: "setAccount"; accountId: string; enabled: boolean };

export function readPreviousTimedWarmup(): {
  previous: TimedWarmupSettings;
  lastFired: Record<string, string>;
} {
  const previous: TimedWarmupSettings = { times: [], accountIds: [] };
  let lastFired: Record<string, string> = {};

  try {
    const read = (key: string): unknown => {
      try {
        return JSON.parse(window.localStorage.getItem(key) ?? "null");
      } catch {
        return null;
      }
    };
    const strings = (value: unknown): string[] =>
      Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];
    previous.times = strings(read("codex-switcher-timed-warmup-times"));
    // Only carry over explicit account choices for an already enabled schedule.
    if (read("codex-switcher-timed-warmup-enabled") === true) {
      previous.accountIds = strings(read("codex-switcher-auto-warmup-accounts"));
    }
    const saved = read("codex-switcher-timed-warmup-last-fire");
    if (saved && typeof saved === "object" && !Array.isArray(saved)) {
      lastFired = Object.fromEntries(
        Object.entries(saved).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
      );
    }
  } catch {
    // Storage can be unavailable in a new browser context.
  }

  return { previous, lastFired };
}
