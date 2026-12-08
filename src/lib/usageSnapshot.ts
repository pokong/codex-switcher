import type { AccountInfo, AccountResetCredits, AccountUsageStats, UsageInfo } from "../types";

interface UsageSnapshots {
  limits: { usage: UsageInfo; updatedAt: number };
  metadata: Pick<AccountInfo, "plan_type" | "subscription_expires_at">;
  resets: AccountResetCredits;
  stats: AccountUsageStats;
}

export function readUsageSnapshot<K extends keyof UsageSnapshots>(
  kind: K,
  accountId: string,
): UsageSnapshots[K] | undefined {
  try {
    const value = window.localStorage.getItem(`codex-switcher:usage:${kind}:${accountId}`);
    return value ? JSON.parse(value) ?? undefined : undefined;
  } catch {
    return undefined;
  }
}

export function writeUsageSnapshot<K extends keyof UsageSnapshots>(
  kind: K,
  accountId: string,
  value: UsageSnapshots[K],
) {
  try {
    window.localStorage.setItem(
      `codex-switcher:usage:${kind}:${accountId}`,
      JSON.stringify(value),
    );
  } catch {
    // A manual refresh still updates the current window if storage is unavailable.
  }
}
