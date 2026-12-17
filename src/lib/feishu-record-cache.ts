import { ACCOUNT_SCOPE_CHANGED_EVENT, getAccountCacheScope } from '@/lib/account-cache-scope';
import type { FeishuFieldMapping } from './feishu-mapping';

export type CachedFeishuRecord = {
  record_id: string;
  fields: Record<string, unknown>;
};

export type FeishuRecordSnapshot = {
  records: CachedFeishuRecord[];
  fetchedAt: number;
  expiresAt: number;
  cacheHit: boolean;
  cacheKey: string;
  fieldNames: string[];
};

type FeishuRecordListResult = {
  success?: boolean;
  error?: string;
  data?: {
    items?: CachedFeishuRecord[];
    has_more?: boolean;
    page_token?: string;
  };
};

type CacheEntry = {
  snapshot: Omit<FeishuRecordSnapshot, 'cacheHit'>;
};

export const FEISHU_RECORD_CACHE_TTL_MS = 60_000;
const recordCache = new Map<string, CacheEntry>();
const pendingRequests = new Map<string, Promise<FeishuRecordSnapshot>>();

// Inbox avatars and message details share a projection, including linked channel names.
export function mailCreatorFields(mapping: FeishuFieldMapping) {
  return [mapping.email, mapping.channelId, mapping.channelName, mapping.channelUrl,
    mapping.region, mapping.platform, mapping.followers, mapping.collaborationStatus, mapping.hasReply]
    .filter((name): name is string => Boolean(name));
}

function normalizeFieldNames(fieldNames: string[] = []) {
  return Array.from(new Set(fieldNames.map((name) => name.trim()).filter(Boolean))).sort();
}

function buildCacheKey(url: string, fieldNames: string[]) {
  return `${getAccountCacheScope()}::${url.trim()}::${fieldNames.length ? fieldNames.join('\u001f') : '*'}`;
}

async function loadFeishuRecords(url: string, fieldNames: string[], current: () => boolean) {
  const records: CachedFeishuRecord[] = [];
  const cursors = new Set<string>();
  const ids = new Set<string>();
  let stalled = 0;
  let pageToken: string | undefined;

  for (;;) {
    const response = await fetch('/api/feishu/records', {
      method: 'POST',
      signal: AbortSignal.timeout(30000),
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: fieldNames.length ? 'search' : 'list',
        url,
        pageSize: 500,
        pageToken,
        fieldNames: fieldNames.length ? fieldNames : undefined,
      }),
    });
    const result = await response.json() as FeishuRecordListResult;
    if (!response.ok || !result.success) {
      throw new Error(result.error || '读取飞书红人资料失败。');
    }

    if (!current()) throw new Error('飞书资料已更新，请重新读取。');
    if (!result.data || !Array.isArray(result.data.items) || typeof result.data.has_more !== 'boolean') {
      throw new Error('飞书分页信息不完整，无法确认查重结果。');
    }
    for (const row of result.data.items) {
      if (!row?.record_id || !row.fields || ids.has(row.record_id)) {
        throw new Error('飞书记录缺失或跨页重复，无法完整查重，请刷新后重试。');
      }
      ids.add(row.record_id);
      records.push(row);
    }
    if (!result.data.has_more) break;
    stalled = result.data.items.length ? 0 : stalled + 1;
    if (!result.data.page_token || cursors.has(result.data.page_token) || stalled >= 10) {
      throw new Error('飞书分页信息不完整或未推进，无法确认查重结果。');
    }
    pageToken = result.data.page_token;
    cursors.add(pageToken);
  }

  return records;
}

export function fetchFeishuRecordSnapshot(
  url: string,
  options: { force?: boolean; fieldNames?: string[] } = {},
) {
  const normalizedUrl = url.trim();
  const fieldNames = normalizeFieldNames(options.fieldNames);
  const cacheKey = buildCacheKey(normalizedUrl, fieldNames);
  // A refresh may bypass a stored snapshot, but must join an active refresh.
  const pending = pendingRequests.get(cacheKey);
  if (pending) return pending.then((snapshot) => ({ ...snapshot, cacheHit: true }));
  if (options.force) recordCache.delete(cacheKey);
  const now = Date.now();
  for (const [key, entry] of recordCache) if (entry.snapshot.expiresAt <= now) recordCache.delete(key);
  const cached = recordCache.get(cacheKey);
  if (cached && cached.snapshot.expiresAt > Date.now()) {
    return Promise.resolve({ ...cached.snapshot, cacheHit: true });
  }

  const current = (): boolean => pendingRequests.get(cacheKey) === request;
  const request: Promise<FeishuRecordSnapshot> = loadFeishuRecords(normalizedUrl, fieldNames, current)
    .then((records) => {
      const fetchedAt = Date.now();
      const snapshot: Omit<FeishuRecordSnapshot, 'cacheHit'> = {
        records,
        fetchedAt,
        expiresAt: fetchedAt + FEISHU_RECORD_CACHE_TTL_MS,
        cacheKey,
        fieldNames,
      };
      if (current()) {
        recordCache.set(cacheKey, { snapshot });
      }
      return { ...snapshot, cacheHit: false };
    })
    .finally(() => {
      if (pendingRequests.get(cacheKey) === request) {
        pendingRequests.delete(cacheKey);
      }
    });

  pendingRequests.set(cacheKey, request);
  return request;
}

export async function fetchFeishuRecordsCached(
  url: string,
  options: { force?: boolean; fieldNames?: string[] } = {},
) {
  const snapshot = await fetchFeishuRecordSnapshot(url, options);
  return snapshot.records;
}

export function invalidateFeishuRecordsCache(url: string) {
  const prefix = `${getAccountCacheScope()}::${url.trim()}::`;
  const keys = new Set([...recordCache.keys(), ...pendingRequests.keys()]);
  for (const key of keys) {
    if (!key.startsWith(prefix)) continue;
    recordCache.delete(key);
    pendingRequests.delete(key);
  }
}

export function clearFeishuRecordsCache() {
  recordCache.clear();
  pendingRequests.clear();
}

if (typeof window !== 'undefined') {
  window.addEventListener(ACCOUNT_SCOPE_CHANGED_EVENT, clearFeishuRecordsCache);
}
