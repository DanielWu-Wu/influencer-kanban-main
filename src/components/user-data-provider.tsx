'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { toast } from 'sonner';
import { LoaderCircle } from 'lucide-react';
import { useAuth } from '@/components/auth-provider';
import { ACCOUNT_SECTIONS, USER_DATA_KEYS, VERSIONED_COLLECTIONS, type DeferredSection, type UserDataKey } from '@/lib/account-data-keys';
import { CollectionSync, type SyncConflict } from '@/lib/collection-sync';
import { scopedLocalStorageKey } from '@/lib/account-cache-scope';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { runSafeRequestWithSessionRecovery } from '@/lib/session-recovery';

const LEGACY_STORAGE_KEYS = [
  'influencer-board-influencers',
  'influencer-board-templates',
  'influencer-board-reminders',
  'influencer-board-emails',
  'influencer-board-collaborations',
  'influencer-board-todos',
  'influencer-board-calendar-events',
  'influencer-board-products',
  'influencer-board-settings',
  'gmail-auth',
  'gmail-threads',
  'gmail-translations',
  'gmail-drafts',
  'gmail-ai-suggestions',
  'influencer-board-daily-gmail-summaries-v1',
  'influencer-board-daily-gmail-completions-v1',
  'influencer-board-daily-gmail-tasks-v2',
  'influencer-board-creator-prospects',
  'influencer-board-creator-prospects-deleted',
] as const;

type UserDataContextValue = {
  loadSection: (section: DeferredSection) => Promise<void>;
  data: Record<string, unknown>;
  loading: boolean;
  error: string;
  save: (key: UserDataKey, value: unknown) => void;
  update: (key: UserDataKey, updater: (current: unknown) => unknown) => void;
};

const UserDataContext = createContext<UserDataContextValue | null>(null);

const SAVE_RETRY_DELAYS_MS = [0, 600, 1800] as const;

function waitForRetry(delayMs: number) {
  if (!delayMs) return Promise.resolve();
  return new Promise<void>((resolve) => globalThis.setTimeout(resolve, delayMs));
}

const NETWORK_ERROR_PATTERN = /failed to fetch|network(?:error| request failed)|load failed/i;

function cloudSaveErrorMessage(error: unknown) {
  const message = error instanceof Error ? error.message.trim() : '';
  if (!message || NETWORK_ERROR_PATTERN.test(message)) {
    return '账号数据暂时无法连接云端，请检查网络后重试。';
  }
  return message;
}

function readLegacySnapshot() {
  return Object.fromEntries(
    LEGACY_STORAGE_KEYS.flatMap((key) => {
      const value = window.localStorage.getItem(key);
      return value === null ? [] : [[key, value]];
    }),
  );
}

const LEGACY_SCOPED_CACHE_KEYS = [
  'influencer-board-creator-prospects-deleted',
  'influencer-board-sidebar-collapsed',
  'record-assistant-pending-syncs',
  'record-assistant-logs',
  'record-assistant-floating-position',
] as const;

function copyLegacyScopedCaches(userId: string) {
  for (const key of LEGACY_SCOPED_CACHE_KEYS) {
    const value = window.localStorage.getItem(key);
    const targetKey = scopedLocalStorageKey(key);
    if (value !== null && window.localStorage.getItem(targetKey) === null) {
      window.localStorage.setItem(targetKey, value);
    }
  }

  const followUpPrefix = 'influencer_follow_up_drafts_v1:';
  const targetKey = `${followUpPrefix}${userId}`;
  if (window.localStorage.getItem(targetKey) !== null) return;
  const merged: Record<string, unknown> = {};
  for (let index = 0; index < window.localStorage.length; index += 1) {
    const key = window.localStorage.key(index);
    if (!key?.startsWith(followUpPrefix) || key === targetKey) continue;
    try {
      const value = JSON.parse(window.localStorage.getItem(key) || '{}') as Record<string, unknown>;
      Object.assign(merged, value);
    } catch {
      // Invalid legacy cache entries stay untouched and are ignored.
    }
  }
  if (Object.keys(merged).length) {
    window.localStorage.setItem(targetKey, JSON.stringify(merged));
  }
}

export function UserDataProvider({ children }: { children: React.ReactNode }) {
  const { account, ensureSession } = useAuth();
  const accountUserId = account?.userId;
  const accountStatus = account?.status;
  const accountMustChangePassword = account?.mustChangePassword;
  const accountIsAdmin = account?.isAdmin;
  const [data, setData] = useState<Record<string, unknown>>({});
  const dataRef = useRef<Record<string, unknown>>({});
  const [dataOwnerId, setDataOwnerId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const writeQueues = useRef(new Map<string, Promise<void>>());
  const reportedErrors = useRef(new Set<string>());
  const currentAccountId = useRef<string | null>(accountUserId || null);
  const collections = useRef<CollectionSync | null>(null);
  const sectionRequests = useRef(new Map<DeferredSection, Promise<void>>());
  const [syncWarning, setSyncWarning] = useState<{ message: string; conflict?: SyncConflict } | null>(null);

  const replaceData = useCallback((next: Record<string, unknown>) => {
    // Child mount effects may save immediately after hydration. Keep their
    // merge source current before publishing the new data to consumers.
    dataRef.current = next;
    setData(next);
  }, []);

  const writeCloudValue = useCallback(async (ownerId: string, key: UserDataKey, value: unknown) => {
    let lastError: Error | null = null;
    for (let attempt = 0; attempt < SAVE_RETRY_DELAYS_MS.length; attempt += 1) {
      await waitForRetry(SAVE_RETRY_DELAYS_MS[attempt]);
      if (currentAccountId.current !== ownerId) return;
      try {
        const response = await runSafeRequestWithSessionRecovery(
          ensureSession,
          () => {
            if (currentAccountId.current !== ownerId) throw new Error('账号已变化，本次同步已停止。');
            return fetch('/api/user-data', {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ key, data: value, ownerId }),
              signal: AbortSignal.timeout(20000),
            });
          },
        );
        const result = await response.json().catch(() => ({}));
        if (response.ok && result.success) return;
        lastError = new Error(result.error || '账号数据保存失败。');
        if (![408, 429].includes(response.status) && response.status < 500) break;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error('账号数据保存失败。');
      }
    }
    throw lastError || new Error('账号数据保存失败。');
  }, [ensureSession]);

  const enqueueWrite = useCallback((
    ownerId: string,
    key: UserDataKey,
    value: unknown,
  ) => {
    const previous = writeQueues.current.get(key) || Promise.resolve();
    const next = previous
      .catch(() => undefined)
      .then(async () => {
        if (currentAccountId.current !== ownerId) return;
        await writeCloudValue(ownerId, key, value);
        if (currentAccountId.current !== ownerId) return;
        reportedErrors.current.delete(key);
      })
      .catch((saveError) => {
        if (currentAccountId.current !== ownerId) return;
        if (reportedErrors.current.has(key)) return;
        reportedErrors.current.add(key);
        if (key === USER_DATA_KEYS.EMAIL_GENERATION_TASKS) {
          toast.warning('邮件生成记录暂未同步云端，当前内容仍保留在页面中，请确认同步恢复后再关闭。');
          return;
        }
        toast.error(cloudSaveErrorMessage(saveError));
      })
      .finally(() => {
        if (writeQueues.current.get(key) === next) writeQueues.current.delete(key);
      });
    writeQueues.current.set(key, next);
    return next;
  }, [writeCloudValue]);

  useEffect(() => {
    currentAccountId.current = accountUserId || null;
  }, [accountUserId]);

  useEffect(() => {
    setSyncWarning(null);
    sectionRequests.current = new Map();
    if (!accountUserId || accountStatus !== 'active' || accountMustChangePassword) {
      writeQueues.current.clear();
      replaceData({});
      setDataOwnerId(null);
      setLoading(false);
      setError('');
      return;
    }

    let active = true;
    const sync = new CollectionSync(accountUserId, {
      write: async (key, snapshot) => {
        const response = await runSafeRequestWithSessionRecovery(ensureSession, () => {
          if (!active || currentAccountId.current !== accountUserId) throw new Error('账号已切换。');
          return fetch('/api/user-data', {
            method: 'PUT', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ key, data: snapshot.data, baseUpdatedAt: snapshot.updatedAt, ownerId: accountUserId }),
            signal: AbortSignal.timeout(20000),
          });
        });
        const result = await response.json();
        if (response.status === 409 && 'data' in result) {
          return { conflict: true, data: result.data, updatedAt: result.updatedAt };
        }
        if (!response.ok || !result.success || !result.updatedAt) throw new Error('暂时无法同步。');
        return { conflict: false, updatedAt: result.updatedAt };
      },
      publish: (key, value) => {
        if (active) replaceData({ ...dataRef.current, [key]: value });
      },
      status: (message, conflict) => {
        if (active) setSyncWarning(message ? { message, conflict } : null);
      },
    });
    collections.current = sync;
    const load = async () => {
      setLoading(true);
      setError('');
      replaceData({});
      setDataOwnerId(null);
      try {
        if (accountIsAdmin) {
          try { copyLegacyScopedCaches(accountUserId); } catch {
            setSyncWarning({ message: '本机缓存复制失败，旧数据已保留，请检查存储空间。' });
          }
          let legacy: Record<string, string> = {};
          try { legacy = readLegacySnapshot(); } catch {
            setSyncWarning({ message: '无法读取旧版缓存，请检查浏览器存储权限。' });
          }
          if (Object.keys(legacy).length) {
            const migrationResponse = await fetch('/api/account/migrate-legacy', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ legacy }),
            });
            const migrationResult = await migrationResponse.json();
            if (!migrationResponse.ok || !migrationResult.success) {
              throw new Error(migrationResult.error || '历史数据迁移失败。');
            }
            for (const key of migrationResult.data?.migratedKeys || []) {
              window.localStorage.removeItem(String(key));
            }
          }
        }

        const response = await runSafeRequestWithSessionRecovery(
          ensureSession,
          () => fetch('/api/user-data?section=startup', { cache: 'no-store', signal: AbortSignal.timeout(20000) }),
        );
        const result = await response.json();
        if (!response.ok || !result.success) throw new Error(result.error || '账号数据读取失败。');
        if (result.ownerId && result.ownerId !== accountUserId) throw new Error('账号已切换，请刷新工作台。');
        if (active) {
          const nextData = await sync.load(result.data || {}, result.meta?.updatedAtByKey || {});
          if (!active) return;
          replaceData(nextData);
          setDataOwnerId(accountUserId);
          void sync.retry();
        }
      } catch (loadError) {
        if (active) {
          const message = loadError instanceof Error ? loadError.message : '账号数据读取失败。';
          setError(message);
          replaceData({});
          setDataOwnerId(accountUserId);
        }
      } finally {
        if (active) setLoading(false);
      }
    };
    void load();
    const retry = () => { if (document.visibilityState === 'visible') void sync.retry(); };
    const leave = (event: BeforeUnloadEvent) => {
      if (sync.hasUnsaved) { event.preventDefault(); event.returnValue = ''; }
    };
    window.addEventListener('online', sync.retry);
    window.addEventListener('beforeunload', leave);
    document.addEventListener('visibilitychange', retry);
    return () => {
      active = false;
      sync.stop();
      window.removeEventListener('online', sync.retry);
      window.removeEventListener('beforeunload', leave);
      document.removeEventListener('visibilitychange', retry);
      if (collections.current === sync) collections.current = null;
    };
  }, [accountIsAdmin, accountMustChangePassword, accountStatus, accountUserId, ensureSession, replaceData]);

  const loadSection = useCallback((section: DeferredSection) => {
    const requests = sectionRequests.current;
    const existing = requests.get(section);
    if (existing) return existing;
    const valid = () => accountUserId && currentAccountId.current === accountUserId && requests === sectionRequests.current;
    const request = runSafeRequestWithSessionRecovery(ensureSession, () => {
      if (!valid()) throw new Error('账号已切换。');
      return fetch('/api/user-data?section=' + section, { cache: 'no-store', signal: AbortSignal.timeout(20000) });
    }).then(async response => {
      const result = await response.json();
      if (!response.ok || !result.success || !result.data) throw new Error('模块数据暂时无法读取。');
      if (!valid() || (result.ownerId && result.ownerId !== accountUserId)) throw new Error('账号已切换。');
      const next = { ...dataRef.current };
      for (const key of ACCOUNT_SECTIONS[section]) {
        if (Object.hasOwn(result.data, key) && !Object.hasOwn(next, key)) next[key] = result.data[key];
      }
      replaceData(next);
    }).catch(error => {
      requests.delete(section);
      throw error;
    });
    requests.set(section, request);
    return request;
  }, [accountUserId, ensureSession, replaceData]);

  const save = useCallback((key: UserDataKey, value: unknown) => {
    const ownerId = accountUserId;
    if (!ownerId || currentAccountId.current !== ownerId) return;
    if (VERSIONED_COLLECTIONS.has(key)) {
      if (!collections.current) throw new Error('账号数据尚未加载，请稍后再试。');
      collections.current.add(key, dataRef.current[key], value);
    } else {
      void enqueueWrite(ownerId, key, value);
    }
    replaceData({ ...dataRef.current, [key]: value });
  }, [accountUserId, enqueueWrite, replaceData]);


  const update = useCallback((key: UserDataKey, updater: (current: unknown) => unknown) => {
    save(key, updater(dataRef.current[key]));
  }, [save]);

  const value = useMemo<UserDataContextValue>(
    () => ({ data, loading, error, save, update, loadSection }),
    [data, error, loading, save, update, loadSection],
  );
  if (
    account?.status === 'active'
    && !account.mustChangePassword
    && (loading || dataOwnerId !== account.userId)
  ) {
    return (
      <div className="workspace-shell flex min-h-screen items-center justify-center p-6">
        <div className="flex items-center gap-3 text-sm text-muted-foreground">
          <LoaderCircle className="animate-spin" />正在加载当前账号的数据…
        </div>
      </div>
    );
  }
  if (account?.status === 'active' && !account.mustChangePassword && error) {
    return (
      <div className="workspace-shell flex min-h-screen items-center justify-center p-6">
        <Alert variant="destructive" className="max-w-lg">
          <AlertTitle>当前账号的数据尚未就绪</AlertTitle>
          <AlertDescription className="flex flex-col gap-3">
            <span>{error}</span>
            <Button variant="outline" onClick={() => window.location.reload()}>重新加载</Button>
          </AlertDescription>
        </Alert>
      </div>
    );
  }
  const conflict = syncWarning?.conflict;
  return <UserDataContext.Provider value={value}>
    {children}
    {syncWarning && (
      <div role="alert" className="fixed left-1/2 top-3 z-[150] flex w-max max-w-[96vw] -translate-x-1/2 flex-wrap items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950 shadow-sm">
        <span>{syncWarning.message}</span>
        {conflict ? <>
          <div className="grid max-w-sm gap-1 break-all text-xs">
            <span>本机 · {describeChange(conflict.change.after)}</span>
            <span>云端 · {describeChange(conflict.remote)}</span>
          </div>
          <Button size="sm" variant="outline" onClick={() => void collections.current?.resolve(conflict, false)}>使用云端</Button>
          <Button size="sm" variant="outline" onClick={() => void collections.current?.resolve(conflict, true)}>使用本机</Button>
        </> : collections.current?.hasPending
          ? <Button size="sm" variant="outline" onClick={() => void collections.current?.retry()}>重试</Button>
          : <Button size="sm" variant="outline" onClick={() => window.location.reload()}>重新加载</Button>}
      </div>
    )}
  </UserDataContext.Provider>;
}

function describeChange(item?: Record<string, unknown>) {
  if (!item) return '已移除';
  const priority = ({ high: '高优先级', medium: '中优先级', low: '低优先级' } as Record<string, string>)[String(item.priority)];
  const status = item.completedAt || item.status === 'completed' ? '已完成' : item.status === 'skipped' ? '已跳过' : '待处理';
  return [item.title || item.channelName || item.contactEmail || item.subject, item.date || item.dueDate,
    item.dueTime || item.startTime, item.mailAddress, priority, status, item.description || item.note].filter(Boolean).join(' · ').slice(0, 240);
}

export function useUserDataStore() {
  const value = useContext(UserDataContext);
  if (!value) throw new Error('useUserDataStore 必须在 UserDataProvider 中使用。');
  return value;
}

// Never mount a draft editor with an empty placeholder collection. A save
// against that placeholder would replace existing account drafts.
export function AccountSection({ section, children }: { section: DeferredSection; children: React.ReactNode }) {
  const { loadSection } = useUserDataStore();
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  useEffect(() => {
    if (state !== 'loading') return;
    let active = true;
    void loadSection(section).then(() => { if (active) setState('ready'); },
      () => { if (active) setState('failed'); });
    return () => { active = false; };
  }, [loadSection, section, state]);
  if (state === 'ready') return children;
  return <div className="flex h-full items-center justify-center gap-2 text-sm text-muted-foreground" role="status">
    {state === 'failed'
      ? <>模块数据读取失败<Button variant="outline" size="sm" onClick={() => setState('loading')}>重试</Button></>
      : <><LoaderCircle className="size-4 animate-spin" />正在加载…</>}
  </div>;
}
