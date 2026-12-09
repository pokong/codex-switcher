import { emit, listen } from "@tauri-apps/api/event";
import type { AccountInfo, AccountResetCredits, AccountUsageStats, UsageInfo } from "../types";
import { getTauriWindow } from "./tauriWindow";

export type AccountUsageStatsSnapshot = AccountUsageStats & { updatedAt?: number; updatedBy?: string };

interface UsageSnapshots {
  limits: { usage: UsageInfo; updatedAt: number; updatedBy?: string };
  metadata: Pick<AccountInfo, "plan_type" | "subscription_expires_at">;
  resets: AccountResetCredits;
  stats: AccountUsageStatsSnapshot;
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

type SharedSnapshotKind = "limits" | "stats";

interface SharedSnapshot<K extends SharedSnapshotKind> {
  accountId: string;
  value: UsageSnapshots[K];
}

function isOlderSnapshot(
  incoming: UsageSnapshots[SharedSnapshotKind],
  current: UsageSnapshots[SharedSnapshotKind],
) {
  const incomingTime = incoming.updatedAt ?? 0;
  const currentTime = current.updatedAt ?? 0;
  return incomingTime < currentTime
    || (incomingTime === currentTime && (incoming.updatedBy ?? "") < (current.updatedBy ?? ""));
}

export function publishUsageSnapshot<K extends SharedSnapshotKind>(
  kind: K,
  accountId: string,
  value: UsageSnapshots[K],
) {
  const desktopWindow = getTauriWindow();
  const snapshot = { ...value, updatedBy: desktopWindow?.label };
  const current = readUsageSnapshot(kind, accountId);
  if (current && isOlderSnapshot(snapshot, current)) return current;

  writeUsageSnapshot(kind, accountId, snapshot);
  if (desktopWindow) {
    void emit<SharedSnapshot<K>>(`usage-${kind}-updated`, {
      accountId,
      value: snapshot,
    }).catch((err) => console.warn("Could not send usage snapshot:", err));
  }
  return snapshot;
}

export function listenForUsageSnapshot<K extends SharedSnapshotKind>(
  kind: K,
  receive: (snapshot: SharedSnapshot<K>) => void,
) {
  const desktopWindow = getTauriWindow();
  if (!desktopWindow) return;

  let disposed = false;
  const registration = listen<SharedSnapshot<K>>(`usage-${kind}-updated`, ({ payload }) => {
    if (disposed || payload.value.updatedBy === desktopWindow.label) return;
    const current = readUsageSnapshot(kind, payload.accountId);
    if (current && isOlderSnapshot(payload.value, current)) return;

    if (current?.updatedAt !== payload.value.updatedAt || current?.updatedBy !== payload.value.updatedBy) {
      writeUsageSnapshot(kind, payload.accountId, payload.value);
    }
    receive(payload);
  }).catch((err) => {
    console.warn("Could not listen for usage snapshots:", err);
  });
  return () => {
    disposed = true;
    void registration.then((unlisten) => unlisten?.());
  };
}
