import { useState, useEffect, useCallback, useRef } from "react";
import type {
  AccountInfo,
  AccountResetCredits,
  UsageInfo,
  AccountWithUsage,
  WarmupSummary,
  ImportAccountsSummary,
} from "../types";
import { invokeBackend, type FileSource } from "../lib/platform";
import { queueResetCreditsCheck } from "../lib/resetCredits";
import {
  listenForUsageSnapshot,
  publishUsageSnapshot,
  readUsageSnapshot,
  writeUsageSnapshot,
} from "../lib/usageSnapshot";

export function useAccounts() {
  const [accounts, setAccounts] = useState<AccountWithUsage[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const accountsRef = useRef<AccountWithUsage[]>([]);
  const accountRefreshes = useRef(new Map<string, Promise<void>>());
  const resetCreditRefreshes = useRef(new Set<string>());
  const maxConcurrentUsageRequests = 10;

  useEffect(() => {
    accountsRef.current = accounts;
  }, [accounts]);

  const runWithConcurrency = useCallback(
    async <T,>(
      items: T[],
      worker: (item: T) => Promise<void>,
      concurrency: number
    ) => {
      if (items.length === 0) return;
      const limit = Math.min(Math.max(concurrency, 1), items.length);
      let index = 0;
      const runners = Array.from({ length: limit }, async () => {
        while (true) {
          const current = index++;
          if (current >= items.length) return;
          await worker(items[current]);
        }
      });
      await Promise.allSettled(runners);
    },
    []
  );

  const loadAccounts = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const accountList = await invokeBackend<AccountInfo[]>("list_accounts");
      setAccounts((prev) => {
        const byId = new Map(prev.map((account) => [account.id, account]));
        return accountList.map((account) => {
          const current = byId.get(account.id);
          const limits = readUsageSnapshot("limits", account.id);
          const newerLimits = limits && limits.updatedAt > (current?.usageUpdatedAt ?? 0)
            ? limits
            : undefined;
          return {
            ...account,
            ...readUsageSnapshot("metadata", account.id),
            usage: newerLimits?.usage ?? current?.usage,
            usageUpdatedAt: newerLimits?.updatedAt ?? current?.usageUpdatedAt,
            usageError: newerLimits ? undefined : current?.usageError,
            usageLoading: current?.usageLoading,
            resetCredits: current?.resetCredits ?? readUsageSnapshot("resets", account.id),
            resetCreditsError: current?.resetCreditsError,
          };
        });
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  const updateAccount = useCallback((accountId: string, patch: Partial<AccountWithUsage>) => {
    setAccounts((prev) =>
      prev.map((account) => account.id === accountId ? { ...account, ...patch } : account)
    );
  }, []);

  const refreshMetadata = useCallback(async (accountId: string) => {
    try {
      const { plan_type, subscription_expires_at } = await invokeBackend<AccountInfo>(
        "refresh_account_metadata", { accountId }
      );
      const metadata = { plan_type, subscription_expires_at };
      writeUsageSnapshot("metadata", accountId, metadata);
      updateAccount(accountId, metadata);
    } catch (err) {
      console.warn("Failed to refresh account metadata:", err);
    }
  }, [updateAccount]);

  const refreshResetCredits = useCallback(async (accountId: string) => {
    if (resetCreditRefreshes.current.has(accountId)) return;
    resetCreditRefreshes.current.add(accountId);
    try {
      const resetCredits = await queueResetCreditsCheck(() =>
        invokeBackend<AccountResetCredits>("get_account_reset_credits", { accountId })
      );
      writeUsageSnapshot("resets", accountId, resetCredits);
      updateAccount(accountId, { resetCredits, resetCreditsError: false });
    } catch (err) {
      console.warn("Could not check reset credits:", err);
      updateAccount(accountId, { resetCreditsError: true });
    } finally {
      resetCreditRefreshes.current.delete(accountId);
    }
  }, [updateAccount]);

  const refreshAccountUsage = useCallback(async (account: AccountInfo) => {
    const accountId = account.id;
    const existing = accountRefreshes.current.get(accountId);
    if (existing) return existing;

    const refresh = (async () => {
      updateAccount(accountId, { usageLoading: true });
      const metadata = refreshMetadata(accountId);
      if (account.auth_mode === "chat_g_p_t") void refreshResetCredits(accountId);

      try {
        const usage = await invokeBackend<UsageInfo>("get_usage", { accountId });
        if (usage.error) {
          updateAccount(accountId, { usageError: usage.error });
        } else {
          const snapshot = publishUsageSnapshot("limits", accountId, { usage, updatedAt: Date.now() });
          updateAccount(accountId, {
            usage: snapshot.usage,
            usageUpdatedAt: snapshot.updatedAt,
            usageError: undefined,
          });
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        updateAccount(accountId, { usageError: message });
      } finally {
        updateAccount(accountId, { usageLoading: false });
      }
      await metadata;
    })();

    accountRefreshes.current.set(accountId, refresh);
    try {
      await refresh;
    } finally {
      accountRefreshes.current.delete(accountId);
    }
  }, [refreshMetadata, refreshResetCredits, updateAccount]);

  const refreshSingleUsage = useCallback(async (accountId: string) => {
    const account = accountsRef.current.find((item) => item.id === accountId);
    if (account) await refreshAccountUsage(account);
  }, [refreshAccountUsage]);

  const refreshUsage = useCallback(async () => {
    await runWithConcurrency(accountsRef.current, refreshAccountUsage, maxConcurrentUsageRequests);
  }, [maxConcurrentUsageRequests, refreshAccountUsage, runWithConcurrency]);

  const warmupAccount = useCallback(async (accountId: string) => {
    try {
      await invokeBackend("warmup_account", { accountId });
    } catch (err) {
      console.error("Failed to warm up account:", err);
      throw err;
    }
  }, []);

  const warmupAllAccounts = useCallback(async () => {
    try {
      return await invokeBackend<WarmupSummary>("warmup_all_accounts");
    } catch (err) {
      console.error("Failed to warm up all accounts:", err);
      throw err;
    }
  }, []);

  const switchAccount = useCallback(
    async (accountId: string) => {
      try {
        await invokeBackend("switch_account", { accountId });
        await loadAccounts();
      } catch (err) {
        throw err;
      }
    },
    [loadAccounts]
  );

  const deleteAccount = useCallback(
    async (accountId: string) => {
      try {
        await invokeBackend("delete_account", { accountId });
        // Account activation can change while deletion is in flight. Re-read
        // backend metadata without discarding the latest cached usage.
        await loadAccounts();
      } catch (err) {
        throw err;
      }
    },
    [loadAccounts]
  );

  const renameAccount = useCallback(
    async (accountId: string, newName: string) => {
      try {
        await invokeBackend("rename_account", { accountId, newName });
        await loadAccounts();
      } catch (err) {
        throw err;
      }
    },
    [loadAccounts]
  );

  const importFromFile = useCallback(
    async (source: FileSource, name: string) => {
      try {
        if (typeof source === "string") {
          await invokeBackend<AccountInfo>("add_account_from_file", { path: source, name });
        } else {
          const contents = await source.text();
          await invokeBackend<AccountInfo>("add_account_from_auth_json_text", {
            name,
            contents,
          });
        }
        await loadAccounts();
      } catch (err) {
        throw err;
      }
    },
    [loadAccounts]
  );

  const startOAuthLogin = useCallback(async (accountName: string) => {
    try {
      const info = await invokeBackend<{ auth_url: string; callback_port: number }>(
        "start_login",
        { accountName }
      );
      return info;
    } catch (err) {
      throw err;
    }
  }, []);

  const completeOAuthLogin = useCallback(async () => {
    try {
      const account = await invokeBackend<AccountInfo>("complete_login");
      await loadAccounts();
      void refreshAccountUsage(account);
      return account;
    } catch (err) {
      throw err;
    }
  }, [loadAccounts, refreshAccountUsage]);

  const exportAccountsSlimText = useCallback(async () => {
    try {
      return await invokeBackend<string>("export_accounts_slim_text");
    } catch (err) {
      throw err;
    }
  }, []);

  const importAccountsSlimText = useCallback(
    async (payload: string) => {
      try {
        const summary = await invokeBackend<ImportAccountsSummary>("import_accounts_slim_text", {
          payload,
        });
        await loadAccounts();
        return summary;
      } catch (err) {
        throw err;
      }
    },
    [loadAccounts]
  );

  const exportAccountsFullEncryptedFile = useCallback(
    async (path: string) => {
      try {
        await invokeBackend("export_accounts_full_encrypted_file", { path });
      } catch (err) {
        throw err;
      }
    },
    []
  );

  const importAccountsFullEncryptedFile = useCallback(
    async (path: string) => {
      try {
        const summary = await invokeBackend<ImportAccountsSummary>(
          "import_accounts_full_encrypted_file",
          { path }
        );
        await loadAccounts();
        return summary;
      } catch (err) {
        throw err;
      }
    },
    [loadAccounts]
  );

  const cancelOAuthLogin = useCallback(async () => {
    try {
      await invokeBackend("cancel_login");
    } catch (err) {
      console.error("Failed to cancel login:", err);
    }
  }, []);

  const loadMaskedAccountIds = useCallback(async () => {
    try {
      return await invokeBackend<string[]>("get_masked_account_ids");
    } catch (err) {
      console.error("Failed to load masked account IDs:", err);
      return [];
    }
  }, []);

  const saveMaskedAccountIds = useCallback(async (ids: string[]) => {
    try {
      await invokeBackend("set_masked_account_ids", { ids });
    } catch (err) {
      console.error("Failed to save masked account IDs:", err);
    }
  }, []);

  useEffect(() => {
    void loadAccounts();
  }, [loadAccounts]);

  useEffect(() => listenForUsageSnapshot("limits", ({ accountId, value }) => {
    setAccounts((prev) => prev.map((account) =>
      account.id === accountId && (account.usageUpdatedAt ?? 0) <= value.updatedAt
        ? { ...account, usage: value.usage, usageUpdatedAt: value.updatedAt, usageError: undefined }
        : account,
    ));
  }), []);

  useEffect(() => {
    let unlisten: (() => void) | undefined;

    void (async () => {
      if (!("__TAURI_INTERNALS__" in window)) return;
      const { listen } = await import("@tauri-apps/api/event");
      unlisten = await listen("accounts-changed", () => {
        void loadAccounts();
      });
    })();

    return () => unlisten?.();
  }, [loadAccounts]);

  return {
    accounts,
    loading,
    error,
    loadAccounts,
    refreshUsage,
    refreshSingleUsage,
    warmupAccount,
    warmupAllAccounts,
    switchAccount,
    deleteAccount,
    renameAccount,
    importFromFile,
    exportAccountsSlimText,
    importAccountsSlimText,
    exportAccountsFullEncryptedFile,
    importAccountsFullEncryptedFile,
    startOAuthLogin,
    completeOAuthLogin,
    cancelOAuthLogin,
    loadMaskedAccountIds,
    saveMaskedAccountIds,
  };
}
