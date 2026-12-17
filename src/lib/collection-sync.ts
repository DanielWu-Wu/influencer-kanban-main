import type { UserDataKey } from './account-data-keys';
import { readRequest, transaction } from './workspace-db';

type Item = Record<string, unknown>;
type Change = { id: string; before?: Item; after?: Item };
type Pending = { id: string; key: UserDataKey; changes: Change[]; legacyId?: string };
export type SyncConflict = { pending: Pending; change: Change; remote?: Item };
type Snapshot = { data: unknown; updatedAt: string | null };

const keyed = (key: UserDataKey) => key === 'daily_mail_tasks_v3' || key === 'mail_account_bindings';
const empty = (key: UserDataKey) => keyed(key) ? {} : [];

function index(key: UserDataKey, value: unknown) {
  const items = value ?? empty(key);
  if (keyed(key)) return new Map(Object.entries(items as Record<string, Item>));
  const rows = items as Item[];
  const map = new Map(rows.map(item => [String(item.id), item]));
  if (map.size !== rows.length || map.has('undefined')) throw new Error('数据编号重复或缺失，未覆盖云端记录。');
  return map;
}

function normalize(_key: string, value: unknown) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const item = value as Item;
    return Object.fromEntries(Object.keys(item).sort().map(k => [k, item[k]]));
  }
  return value;
}
const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a, normalize) === JSON.stringify(b, normalize);

export function collectionChanges(key: UserDataKey, previous: unknown, next: unknown): Change[] {
  const base = index(key, previous);
  const edited = index(key, next);
  const changes: Change[] = [];
  for (const id of new Set([...base.keys(), ...edited.keys()])) {
    const before = base.get(id), after = edited.get(id);
    if (!same(before, after)) changes.push({ id, before, after });
  }
  return changes;
}

// Three-way merge by task, then by field. Changes to the same field require a decision.
// A deletion never silently wins over a different edit.
export function rebaseCollection(key: UserDataKey, latest: unknown, changes: Change[], preferCloud = false) {
  const rows = index(key, latest);
  let conflict: { change: Change; remote?: Item } | undefined;
  for (const change of changes) {
    const { id, before, after } = change;
    const remote = rows.get(id);
    if (same(after, remote)) continue;
    if (same(before, remote)) {
      if (after) rows.set(id, after);
      else rows.delete(id);
      continue;
    }
    if (!before || !after || !remote) {
      conflict ||= { change, remote };
      if (preferCloud) continue;
      if (after) rows.set(id, after);
      else rows.delete(id);
      continue;
    }
    const merged = { ...remote };
    for (const field of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (same(before[field], after[field])) continue;
      if (!same(before[field], remote[field]) && !same(remote[field], after[field])) {
        // Concurrent mailbox scans can update summaries. Keep the newest scan's
        // metadata without letting it reopen a task completed on another device.
        if (key === 'daily_mail_tasks_v3' && field !== 'completedAt') continue;
        if (field === 'completedAt' && remote[field] && after[field]) continue;
        conflict ||= { change, remote };
        if (preferCloud) continue;
      }
      if (after[field] === undefined) delete merged[field];
      else merged[field] = after[field];
    }
    rows.set(id, merged);
  }
  return { data: keyed(key) ? Object.fromEntries(rows) : [...rows.values()], conflict };
}

const legacyKey = (owner: string) => 'influencer-board-todo-cloud-outbox-v1:' + owner;
const fallbackPrefix = (owner: string) => 'kol-pending:' + owner + ':';
let sequence = 0;

export class CollectionSync {
  private queue: Pending[] = [];
  private base = new Map<UserDataKey, Snapshot>();
  private running = false;
  private timer?: ReturnType<typeof setTimeout>;
  private retries = 0;
  private saving = new Map<string, Promise<void>>();
  private unsafe = new Set<string>();
  private stored = new Set<string>();
  private fallback = new Set<string>();
  active = true;
  conflict?: SyncConflict;
  get hasUnsaved() { return this.unsafe.size > 0 || this.saving.size > 0; }
  get hasPending() { return this.queue.length > 0; }

  constructor(private owner: string, private io: {
    write: (key: UserDataKey, snapshot: Snapshot) => Promise<{ conflict: boolean; updatedAt: string | null; data?: unknown }>;
    publish: (key: UserDataKey, data: unknown) => void;
    status: (message: string, conflict?: SyncConflict) => void;
  }) {}

  async load(data: Record<string, unknown>, versions: Record<string, string>) {
    for (const key of Object.keys(data) as UserDataKey[]) {
      this.base.set(key, { data: data[key], updatedAt: versions[key] ?? null });
    }
    let saved: Pending[] = [];
    try {
      saved = await transaction(this.owner, ['outbox'], 'readonly', tx => readRequest(tx.objectStore('outbox').getAll()));
      for (const row of saved) this.stored.add(row.id);
    } catch {
      this.io.status('本机数据库暂不可用，部分离线修改可能尚未载入。');
    }
    try {
      const prefix = fallbackPrefix(this.owner);
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (!key?.startsWith(prefix)) continue;
        const item = JSON.parse(localStorage.getItem(key) || 'null') as Pending;
        if (item) this.fallback.add(item.id);
        if (item && !saved.some(row => row.id === item.id)) saved.push(item);
      }
      // Old snapshots have no merge base. Import additions only and ask about
      // divergent edits rather than treating missing tasks as confirmed deletions.
      const old = JSON.parse(localStorage.getItem(legacyKey(this.owner)) || 'null');
      if (old?.id && Array.isArray(old.data) && !saved.some(row => row.legacyId === old.id)) {
        const changes = collectionChanges('todos', [], old.data);
        if (versions.todos && !(Date.parse(old.queuedAt) > Date.parse(versions.todos))) {
          // An old, previously unsent snapshot may include a since-deleted task.
          // A minimal base forces an explicit choice for such records.
          const current = index('todos', data.todos);
          for (const change of changes) if (!current.has(change.id)) change.before = { id: change.id };
        }
        saved.unshift({ id: '0-' + old.id, key: 'todos', changes, legacyId: old.id });
      }
    } catch { this.io.status('旧版待办缓存读取失败，原记录已保留。'); }
    this.queue = saved.sort((a, b) => a.id.localeCompare(b.id));
    const result = { ...data };
    for (const pending of this.queue) {
      result[pending.key] = rebaseCollection(pending.key, result[pending.key], pending.changes).data;
    }
    return result;
  }

  private persist(item: Pending) {
    const write = transaction(this.owner, ['outbox'], 'readwrite', tx => { tx.objectStore('outbox').put(item); })
      .then(() => { this.stored.add(item.id); this.unsafe.delete(item.id); })
      .catch(() => {
        try {
          localStorage.setItem(fallbackPrefix(this.owner) + item.id, JSON.stringify(item));
          this.fallback.add(item.id);
          this.unsafe.delete(item.id);
        }
        catch {
          this.unsafe.add(item.id);
          if (this.active) this.io.status('本机保存失败，请勿关闭页面，正在尝试同步云端。');
        }
      }).finally(() => this.saving.delete(item.id));
    this.saving.set(item.id, write);
    return write;
  }

  add(key: UserDataKey, previous: unknown, next: unknown) {
    if (!this.active) return;
    const changes = collectionChanges(key, previous, next);
    if (!changes.length) return;
    const id = [Date.now(), String(sequence++).padStart(9, '0'), crypto.randomUUID()].join('-');
    const item = { id, key, changes };
    this.queue.push(item);
    void this.persist(item);
    void this.retry();
  }

  private async finish(item: Pending) {
    if (item.legacyId) {
      const key = legacyKey(this.owner);
      if (JSON.parse(localStorage.getItem(key) || 'null')?.id === item.legacyId) localStorage.removeItem(key);
    }
    if (this.fallback.has(item.id)) {
      localStorage.removeItem(fallbackPrefix(this.owner) + item.id);
      this.fallback.delete(item.id);
    }
    if (this.stored.has(item.id)) {
      await transaction(this.owner, ['outbox'], 'readwrite', tx => { tx.objectStore('outbox').delete(item.id); });
      this.stored.delete(item.id);
    }
    this.unsafe.delete(item.id);
    this.queue = this.queue.filter(entry => entry.id !== item.id);
    this.publish(item.key);
  }

  private publish(key: UserDataKey) {
    if (!this.active) return;
    let value = this.base.get(key)?.data ?? empty(key);
    for (const pending of this.queue) if (pending.key === key) {
      value = rebaseCollection(key, value, pending.changes).data;
    }
    this.io.publish(key, value);
  }

  resolve = async (conflict: SyncConflict, useLocal: boolean) => {
    if (!this.active || conflict !== this.conflict || this.saving.has(conflict.pending.id)) return;
    const item = conflict.pending;
    // Resolve only overlapping fields. Keep independent edits on both sides.
    const latest = this.base.get(item.key)?.data ?? empty(item.key);
    const resolved = rebaseCollection(item.key, latest, [conflict.change], !useLocal);
    const changes = collectionChanges(item.key, latest, resolved.data);
    item.changes = item.changes.flatMap(change => change !== conflict.change ? [change] : changes);
    await this.persist(item);
    this.conflict = undefined;
    this.publish(item.key);
    void this.retry();
  };

  retry = async () => {
    if (!this.active || this.running || this.conflict || !this.queue.length) return;
    this.running = true;
    clearTimeout(this.timer);
    let attempts = 0;
    try {
      while (this.active && this.queue.length) {
        const item = this.queue[0];
        const key = item.key;
        await this.saving.get(item.id);
        if (!this.active) return;
        const snapshot = this.base.get(key) || { data: empty(key), updatedAt: null };
        const { data, conflict } = rebaseCollection(key, snapshot.data, item.changes);
        if (conflict) {
          this.conflict = { ...conflict, pending: item };
          this.io.status('同一条记录在其他页面也有修改，请核对后选择。', this.conflict);
          return;
        }
        if (!same(data, snapshot.data)) {
          const result = await this.io.write(key, { data, updatedAt: snapshot.updatedAt });
          if (!this.active) return;
          this.base.set(key, { data: result.conflict ? result.data : data, updatedAt: result.updatedAt });
          if (result.conflict) {
            this.publish(key);
            if (++attempts > 4) throw new Error('数据正在其他页面更新。');
            continue;
          }
        }
        await this.finish(item);
        attempts = 0;
        this.retries = 0;
      }
      if (this.active) this.io.status('');
    } catch {
      if (!this.active) return;
      this.io.status(this.unsafe.size ? '本机和云端保存失败，请勿关闭页面。' :
        '任务暂未同步云端，系统会在网络恢复后自动重试。');
      this.timer = setTimeout(this.retry, Math.min(60000, 3000 * 2 ** this.retries++));
    } finally { this.running = false; }
  };

  stop() {
    this.active = false;
    clearTimeout(this.timer);
  }
}
