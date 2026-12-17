import { CREATOR_PROSPECTS_DELETED_STORAGE_KEY, CREATOR_PROSPECTS_STORAGE_KEY, migrateProspects, type Prospect } from './creator-prospecting';
import { scopedLocalStorageKeyFor } from './account-cache-scope';
import { readRequest, transaction } from './workspace-db';

export type ProspectRecord = {
  id: string;
  value: Prospect | null;
  // token changes on local edits only, not when a server receipt arrives.
  token: string;
  base?: string | null;
  dirty: boolean;
  deletedAt?: string;
  restores?: string;
  backup?: Prospect;
  conflict?: Prospect;
  conflictPending?: boolean;
};

export type RemoteProspect = {
  id: string;
  updated_at: string;
  data: Partial<Prospect> & { deletedAt?: string; syncToken?: string };
};

export const undoWindow = 24 * 60 * 60 * 1000;

export class ProspectChanged extends Error {
  constructor(readonly row?: ProspectRecord) {
    super('另一页面已更新线索，未覆盖该版本。请核对后重试。');
  }
}

function readLegacy(owner: string, key: string): unknown[] {
  const raw = localStorage.getItem(scopedLocalStorageKeyFor(key, owner));
  let parsed: unknown;
  try { parsed = raw === null ? [] : JSON.parse(raw); }
  catch { throw new Error('旧版线索缓存无法解析，已保留原始数据。'); }
  if (!Array.isArray(parsed)) throw new Error('旧版线索格式异常，已保留原始缓存。');
  return parsed;
}

export async function loadProspectRecords(owner: string, cloudDeleted: string[]) {
  return transaction(owner, ['prospects', 'meta'], 'readwrite', async tx => {
    const store = tx.objectStore('prospects');
    const meta = tx.objectStore('meta');
    if (!await readRequest(meta.get('legacy'))) {
      const legacy = readLegacy(owner, CREATOR_PROSPECTS_STORAGE_KEY);
      const removed = readLegacy(owner, CREATOR_PROSPECTS_DELETED_STORAGE_KEY);
      if (removed.some(id => typeof id !== 'string')) throw new Error('旧版移除记录异常，已保留原始缓存。');
      const hidden = new Set([...removed as string[], ...cloudDeleted]);
      const migrated = migrateProspects(legacy);
      if (legacy.some(item => !item || typeof item !== 'object' || !('id' in item) || typeof item.id !== 'string' || !item.id.trim())
        || migrated.length !== legacy.length || new Set(migrated.map(p => p.id)).size !== migrated.length) {
        throw new Error('旧版线索有缺失或重复编号，已停止迁移并保留原始缓存。');
      }
      const initial: ProspectRecord[] = migrated.filter(p => !hidden.has(p.id))
        .map(value => ({ id: value.id, value, token: crypto.randomUUID(), dirty: true }));
      // Legacy removals stay hidden. Do not replay historical deletes against the cloud.
      for (const id of hidden) initial.push({ id, value: null, token: crypto.randomUUID(), dirty: false });
      for (const row of initial) store.add(row);
      const copies: ProspectRecord[] = await readRequest(store.getAll());
      const expected = new Map(initial.map(row => [row.id, row]));
      if (copies.length !== initial.length || copies.some(row => JSON.stringify(row) !== JSON.stringify(expected.get(row.id)))) {
        throw new Error('线索迁移校验未通过，已保留原始缓存。');
      }
      meta.add({ id: 'legacy', count: initial.length });
      return copies;
    }
    const rows: ProspectRecord[] = await readRequest(store.getAll());
    for (const row of rows) {
      if (row.backup && row.deletedAt && Date.now() - Date.parse(row.deletedAt) >= undoWindow) {
        delete row.backup;
        store.put(row);
      }
    }
    return rows;
  });
}

export function remotePayload(row: ProspectRecord) {
  return row.value
    ? { ...row.value, syncToken: row.token }
    : { id: row.id, deletedAt: row.deletedAt, updatedAt: row.deletedAt, syncToken: row.token };
}

export function mergeProspect(local: ProspectRecord | undefined, remote: RemoteProspect): ProspectRecord {
  const { id, data, updated_at: base } = remote;
  if (local?.value === null && !local.deletedAt) return local;
  if (local && (local.base === base || (local.base && Date.parse(local.base) > Date.parse(base)))) return local;
  if (local && local.token === data.syncToken) return { ...local, base, dirty: false, conflict: undefined };
  const token = data.syncToken || 'server:' + base;
  // A deletion is terminal for stale clients. A restore is a new, explicit conditional edit.
  if (data.deletedAt) {
    // The removal can have succeeded even if its network response was lost.
    if (local?.dirty && local.restores && local.restores === token) return { ...local, base };
    return { id, value: null, token, base, deletedAt: data.deletedAt, dirty: false,
      backup: local?.deletedAt === data.deletedAt ? local.backup : undefined };
  }
  const raw = { ...data, id };
  delete raw.syncToken;
  const [value] = migrateProspects([raw]);
  if (!value) throw new Error('云端线索资料不完整，已保留本机记录。');
  if (local?.dirty) {
    if (local.base !== undefined || local.conflict) return { ...local, base, conflict: value, conflictPending: false };
    // First import of the old cache uses its original per-creator modification time.
    if ((local.value?.updatedAt || local.deletedAt || '') > value.updatedAt) return { ...local, base };
  }
  return { id, value, token, base, dirty: false };
}

export async function commitProspects(owner: string, changes: ProspectRecord[], before: Map<string, ProspectRecord>) {
  if (!changes.length) return;
  await transaction(owner, ['prospects'], 'readwrite', async tx => {
    const store = tx.objectStore('prospects');
    await Promise.all(changes.map(async row => {
      const saved: ProspectRecord | undefined = await readRequest(store.get(row.id));
      const expected = before.get(row.id);
      if (saved?.token !== expected?.token || saved?.base !== expected?.base) {
        throw new ProspectChanged(saved);
      }
      store.put(row);
    }));
  });
}
