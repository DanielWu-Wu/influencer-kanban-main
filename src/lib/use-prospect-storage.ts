'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { getAccountCacheScope } from './account-cache-scope';
import { migrateProspects, type Prospect } from './creator-prospecting';
import { prospectCloud } from './prospect-cloud';
import { commitProspects, loadProspectRecords, mergeProspect, ProspectChanged, undoWindow, type ProspectRecord } from './prospect-storage';
import { localSaveError, transaction } from './workspace-db';

type Snapshot = {
  prospects: Prospect[];
  loaded: boolean;
  cloudReady: boolean;
  status: string;
  error: string;
  capacityWarning?: string;
  undoCount: number;
  conflict?: ProspectRecord;
};
const empty: Snapshot = { prospects: [], loaded: false, cloudReady: false, status: '', error: '', undoCount: 0 };

// Serialize only short local transactions. Network calls never block typing or removal.
class ProspectSession {
  rows = new Map<string, ProspectRecord>();
  pending = new Map<string, Prospect>();
  serial = Promise.resolve();
  active = true;
  ready = false;
  checked = false;
  syncing = false;
  retryCount = 0;
  localError = '';
  cloudError = '';
  capacityWarning = '';
  refresh = true;
  timer?: ReturnType<typeof setTimeout>;
  undoTimer?: ReturnType<typeof setTimeout>;
  channel?: BroadcastChannel;

  constructor(readonly owner: string, readonly hidden: string[],
    readonly ref: { current: Prospect[] }, readonly render: (view: Snapshot) => void) {}

  current = () => this.active && getAccountCacheScope() === this.owner;

  enqueue(fn: () => Promise<void>) {
    const work = this.serial.then(fn);
    this.serial = work.catch(() => undefined);
    return work;
  }

  undoRows() {
    const deleted = [...this.rows.values()].filter(r => r.backup && r.deletedAt && !r.value && !r.conflict
      && Date.now() - Date.parse(r.deletedAt) < undoWindow);
    const last = deleted.reduce((max, r) => r.deletedAt! > max ? r.deletedAt! : max, '');
    return deleted.filter(r => r.deletedAt === last);
  }

  publish(rebuild = false) {
    if (!this.current()) return;
    let count = 0;
    let conflict: ProspectRecord | undefined;
    let undoCount = 0, lastRemoved = 0;
    const now = Date.now();
    const visible: Prospect[] = [];
    for (const row of this.rows.values()) {
      if (row.dirty) count++;
      if (!conflict && row.conflict) conflict = row;
      if (row.backup && row.deletedAt && !row.value && !row.conflict) {
        const removed = Date.parse(row.deletedAt);
        if (now - removed < undoWindow && removed >= lastRemoved) {
          undoCount = removed === lastRemoved ? undoCount + 1 : 1;
          lastRemoved = removed;
        }
      }
      if (rebuild) {
        const value = this.pending.get(row.id) || row.value;
        if (value) visible.push(value);
      }
    }
    if (rebuild) {
      for (const value of this.pending.values()) if (!this.rows.has(value.id)) visible.push(value);
      this.ref.current = visible.sort((a,b) => b.updatedAt.localeCompare(a.updatedAt));
    }
    clearTimeout(this.undoTimer);
    if (undoCount) this.undoTimer = setTimeout(() => this.publish(), Math.max(100, lastRemoved + undoWindow - now));
    this.render({
      prospects: this.ref.current, loaded: this.ready, cloudReady: this.checked,
      error: this.localError || this.cloudError, conflict,
      capacityWarning: this.capacityWarning,
      status: this.localError ? this.pending.size ? '未保存，请勿关闭页面' : '本机操作未完成' :
        this.pending.size ? '正在保存到本机' : this.syncing ? '正在同步' :
        count ? count + ' 条待同步' : this.checked && !this.cloudError ? '已同步' : '本机已保存',
      undoCount,
    });
  }

  async checkCapacity() {
    try {
      const estimate = await navigator.storage?.estimate?.();
      this.capacityWarning = estimate?.quota && estimate.usage && estimate.usage / estimate.quota > 0.9
        ? '本站存储已使用超过 90%，请留意剩余空间。' : '';
      this.publish();
    } catch { /* An estimate is optional and must not prevent a real save. */ }
  }

  async start() {
    try {
      const rows = await loadProspectRecords(this.owner, this.hidden);
      if (!this.current()) return;
      for (const row of rows) {
        if (row.value) row.value = migrateProspects([row.value])[0];
        this.rows.set(row.id, row);
      }
      this.localError = '';
      this.ready = true;
      this.publish(true);
      void this.checkCapacity();
      void this.sync();
    } catch (e) {
      this.localError = localSaveError(e);
      this.publish();
    }
  }

  async commit(changes: ProspectRecord[]) {
    if (!changes.length) return;
    try {
      await commitProspects(this.owner, changes, this.rows);
      for (const row of changes) this.rows.set(row.id, row);
      this.localError = '';
    } catch (e) {
      if (e instanceof ProspectChanged && e.row) {
        const latest = e.row;
        const previous = this.rows.get(latest.id);
        const pending = this.pending.get(latest.id);
        this.rows.set(latest.id, latest);
        // A stale tab must never resurrect a deleted row. Surface divergent edits
        // for an explicit choice instead of looping on an obsolete local token.
        if (!latest.value) this.pending.delete(latest.id);
        else if (pending && !latest.conflict && latest.token !== previous?.token) {
          this.rows.set(latest.id, { ...latest, conflict: latest.value, conflictPending: latest.dirty });
        }
        this.refresh = true;
        this.schedule();
        this.publish(true);
      }
      this.localError = localSaveError(e);
      this.publish();
      throw new Error(this.localError);
    }
  }

  schedule(delay = 650) {
    clearTimeout(this.timer);
    if (this.current()) this.timer = setTimeout(() => void this.sync(), delay);
  }

  async flush() {
    if (!this.pending.size) return;
    for (const id of this.pending.keys()) {
      if (this.rows.get(id)?.value === null) this.pending.delete(id);
    }
    const changes = Array.from(this.pending.values(), value => ({
      ...this.rows.get(value.id), id: value.id, value, dirty: true, token: crypto.randomUUID(),
      deletedAt: undefined, backup: undefined,
    }));
    await this.commit(changes);
    for (const { id, value } of changes) if (this.pending.get(id) === value) this.pending.delete(id);
    this.publish();
    this.schedule();
  }

  edit(next: Prospect[]) {
    if (!this.current() || !this.ready) return Promise.reject(new Error('账号已变化，已停止保存。'));
    for (const item of next) {
      const current = this.pending.get(item.id) ?? this.rows.get(item.id)?.value;
      if (item !== current) this.pending.set(item.id, item);
    }
    this.ref.current = next;
    this.publish();
    if (!this.pending.size) return Promise.resolve();
    return this.enqueue(() => this.flush());
  }

  async remove(ids: string[]) {
    await this.enqueue(async () => {
      await this.flush();
      const deletedAt = new Date().toISOString();
      const changes = ids.map(id => {
        const row = this.rows.get(id);
        if (!row?.value || row.conflict || ['checking','writing'].includes(row.value.feishuWriteTask?.status || '')) {
          throw new Error('线索正在处理或有冲突，请核对后再移除。');
        }
        return { id, token: crypto.randomUUID(), value: null, base: row.base, backup: row.value, deletedAt, dirty: true };
      });
      await this.commit(changes);
      for (const id of ids) this.pending.delete(id);
      this.publish(true);
      this.schedule();
    });
  }

  restore = () => this.enqueue(async () => {
    const rows = this.undoRows();
    if (!rows.length) throw new Error('已超过撤销时间或记录已变化。');
    await this.commit(rows.map(row => ({
      id: row.id, value: { ...row.backup!, updatedAt: new Date().toISOString() }, restores: row.token,
      token: crypto.randomUUID(), base: row.base, dirty: true,
    })));
    this.publish(true);
    this.schedule();
  });

  resolve = (snapshot: ProspectRecord, local: boolean) => this.enqueue(async () => {
    await this.flush();
    const row = this.rows.get(snapshot.id);
    if (!row?.conflict || row.token !== snapshot.token || row.base !== snapshot.base) throw new Error('记录已变化，请重新核对。');
    await this.commit([local
      ? { ...row, conflict: undefined, dirty: true, token: crypto.randomUUID() }
      : { id: row.id, base: row.base, value: row.conflict, token: crypto.randomUUID(), dirty: Boolean(row.conflictPending) }]);
    this.publish(true);
    this.schedule();
  });

  retry = () => {
    if (!this.current()) return;
    if (!this.ready) { void this.start(); return; }
    this.refresh = true;
    void this.checkCapacity();
    void this.sync();
  };

  async sync() {
    if (!this.current() || !this.ready || this.syncing) return;
    this.syncing = true;
    this.publish();
    try {
      await this.enqueue(() => this.flush());
      if (this.localError) {
        await transaction(this.owner, ['meta'], 'readwrite', tx => {
          tx.objectStore('meta').put({ id: 'check', at: Date.now() });
        });
        this.localError = '';
      }
      const cloud = await prospectCloud(this.owner);
      if (this.refresh) {
        this.refresh = false;
        const remote = await cloud.read();
        await this.enqueue(async () => {
          if (!this.current()) return;
          // Re-read other tabs' committed records. Do not discard in-flight local edits.
          const stored = await loadProspectRecords(this.owner, this.hidden);
          if (!this.current()) return;
          let changed = false;
          for (const row of stored) {
            const old = this.rows.get(row.id);
            if (this.pending.has(row.id) || (old && old.token === row.token && old.base === row.base)) continue;
            if (row.value) row.value = migrateProspects([row.value])[0];
            this.rows.set(row.id, row);
            changed = true;
          }
          const updates: ProspectRecord[] = [];
          for (const item of remote) {
            const row = this.rows.get(item.id);
            if (row?.base === item.updated_at) continue;
            if (this.pending.has(item.id)) { this.refresh = true; continue; }
            const next = mergeProspect(row, item);
            if (next !== row) updates.push(next);
          }
          await this.commit(updates);
          if (changed || updates.length) this.publish(true);
        });
      }
      const dirty = [...this.rows.values()].filter(row => row.dirty && !row.conflict);
      const groups: ProspectRecord[][] = dirty.filter(r => r.base).map(r => [r]);
      const inserts = dirty.filter(r => !r.base);
      for (let i = 0; i < inserts.length; i += 25) groups.push(inserts.slice(i, i+25));
      for (let i = 0; i < groups.length && this.current(); i += 4) {
        const results = await Promise.allSettled(groups.slice(i, i + 4).map(async group => {
          const batch = group.filter(row => this.rows.get(row.id) === row);
          if (!batch.length) return;
          const receipts = await cloud.write(batch);
          await this.enqueue(async () => {
            if (!this.current()) return;
            const updates: ProspectRecord[] = [];
            for (const receipt of receipts) {
              const sent = batch.find(row => row.id === receipt.id);
              const row = this.rows.get(receipt.id);
              if (!row || !sent || row.base !== sent.base) continue;
              updates.push({ ...row, base: receipt.updated_at, dirty: row.token !== sent.token });
            }
            await this.commit(updates);
            if (updates.length) this.channel?.postMessage('changed');
          });
          if (receipts.length !== batch.length) throw new Error('另一页面已更新，正在核对云端版本。');
        }));
        const failure = results.find(result => result.status === 'rejected');
        if (failure) throw failure.reason;
      }
      this.cloudError = '';
      this.retryCount = 0;
    } catch (e) {
      this.cloudError = e instanceof Error ? e.message : '同步中断，稍后自动重试。';
      this.refresh = true;
      this.schedule(Math.min(60000, 2000 * 2 ** this.retryCount++));
    } finally {
      this.syncing = false;
      this.checked = true;
      this.publish();
      if (!this.cloudError && (this.refresh || [...this.rows.values()].some(r => r.dirty && !r.conflict))) this.schedule();
    }
  }
}

export function useProspectStorage(owner: string, removed: unknown, visible = true) {
  const [view, setView] = useState<Snapshot>(empty);
  const prospectsRef = useRef<Prospect[]>([]);
  const session = useRef<ProspectSession | null>(null);
  const initialRemoved = useRef(removed);
  const viewVisible = useRef(visible);
  const refreshOnReturn = useRef(false);
  useEffect(() => {
    viewVisible.current = visible;
    if (visible && refreshOnReturn.current) {
      refreshOnReturn.current = false;
      session.current?.retry();
    }
  }, [visible]);
  useEffect(() => {
    const hidden = Array.isArray(initialRemoved.current) ? initialRemoved.current.filter(id => typeof id === 'string') : [];
    const db = new ProspectSession(owner, hidden, prospectsRef, setView);
    session.current = db;
    void db.start();
    const visible = () => {
      if (document.visibilityState !== 'visible' || !db.ready) return;
      if (viewVisible.current || db.pending.size || db.cloudError || db.localError) db.retry();
      else refreshOnReturn.current = true;
    };
    const leave = (e: BeforeUnloadEvent) => {
      if (db.pending.size) { e.preventDefault(); e.returnValue = ''; }
    };
    if (typeof BroadcastChannel !== 'undefined') {
      db.channel = new BroadcastChannel('prospect-changes:' + owner);
      db.channel.onmessage = () => {
        if (viewVisible.current) { db.refresh = true; db.schedule(1000); }
        else refreshOnReturn.current = true;
      };
    }
    window.addEventListener('online', db.retry);
    window.addEventListener('beforeunload', leave);
    document.addEventListener('visibilitychange', visible);
    return () => {
      db.active = false;
      clearTimeout(db.timer);
      clearTimeout(db.undoTimer);
      db.channel?.close();
      window.removeEventListener('online', db.retry);
      window.removeEventListener('beforeunload', leave);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [owner]);
  const persistProspects = useCallback(async (items: Prospect[]) => {
    const db = session.current;
    if (!db || db.owner !== owner) throw new Error('账号已切换，未保存。');
    const changed = items.filter(item => (db.pending.get(item.id) ?? db.rows.get(item.id)?.value) !== item);
    if (changed.some(item => db.rows.get(item.id)?.conflict)) throw new Error('请先处理线索的版本冲突。');
    await db.edit(items);
    if (!db.current()) throw new Error('账号已切换，已停止处理。');
    if (changed.some(item => !db.rows.get(item.id)?.value || db.rows.get(item.id)?.conflict)) {
      throw new Error('线索已移除或存在版本冲突，已停止处理。');
    }
  }, [owner]);
  const setProspects = useCallback((update: (items: Prospect[]) => Prospect[]) => {
    const db = session.current;
    if (db?.owner === owner && db.current()) {
      void db.edit(update(prospectsRef.current)).catch(() => { /* visible status retains the failed edits */ });
    }
  }, [owner]);
  const alert = (e: unknown) => toast.error(localSaveError(e));
  return {
    ...view, prospectsRef, setProspects, persistProspects,
    remove: async (ids: string[]) => {
      if (!session.current?.current()) throw new Error('账号已变化。');
      await session.current.remove(ids);
    },
    retry: () => session.current?.retry(),
    restore: () => void session.current?.restore().catch(alert),
    resolve: (row: ProspectRecord, local: boolean) => void session.current?.resolve(row, local).catch(alert),
  };
}
