// The named database is private to one workspace account on this origin.
const connections = new Map<string, Promise<IDBDatabase>>();
export type StoreName = 'prospects' | 'meta' | 'outbox';

export function localSaveError(error: unknown) {
  if (error instanceof Error && error.name === 'QuotaExceededError') {
    return '浏览器存储空间不足，请先释放设备空间再重试。不要清除本站数据。';
  }
  if (error instanceof Error && ['SecurityError', 'InvalidStateError'].includes(error.name)) {
    return '无法使用本机数据库，请检查浏览器的站点存储权限后重试。';
  }
  return error instanceof Error && !(error instanceof DOMException) ? error.message : '本机数据读写失败，请重试。';
}

export function openWorkspaceDb(owner: string) {
  if (!owner || owner === 'signed-out') return Promise.reject(new Error('请先登录工作台。'));
  const existing = connections.get(owner);
  if (existing) return existing;
  const pending = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('kol-workspace-v1:' + owner, 1);
    let stopped = false;
    const timer = setTimeout(() => {
      stopped = true;
      reject(new Error('打开本机数据库超时，请关闭其他旧版工作台页面后重试。'));
    }, 12000);
    request.onupgradeneeded = () => {
      for (const store of ['prospects', 'meta', 'outbox']) request.result.createObjectStore(store, { keyPath: 'id' });
    };
    request.onerror = () => { clearTimeout(timer); reject(request.error); };
    request.onsuccess = () => {
      clearTimeout(timer);
      const db = request.result;
      if (stopped) { db.close(); return; }
      const close = () => { db.close(); connections.delete(owner); };
      db.onversionchange = close;
      db.onclose = close;
      resolve(db);
    };
  });
  connections.set(owner, pending);
  void pending.catch(() => connections.delete(owner));
  return pending;
}

export function readRequest<T>(request: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// Resolve only on transaction completion. A successful put can still be rolled back
// (e.g. a quota failure during commit). Never wait for network inside this callback.
export async function transaction<T>(owner: string, stores: StoreName[], mode: IDBTransactionMode,
  work: (tx: IDBTransaction) => Promise<T> | T): Promise<T> {
  const db = await openWorkspaceDb(owner);
  const tx = db.transaction(stores, mode);
  let reason: unknown;
  const done = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      reason = new Error('本机保存超时，请重试。');
      try { tx.abort(); } catch { /* already finished */ }
    }, 15000);
    tx.oncomplete = () => { clearTimeout(timer); resolve(); };
    tx.onabort = () => { clearTimeout(timer); reject(reason || tx.error); };
    tx.onerror = event => { reason ||= (event.target as IDBRequest).error; };
  });
  let result: T;
  try {
    result = await work(tx);
  } catch (error) {
    reason = error;
    try { tx.abort(); } catch { /* already aborted */ }
    await done.catch(() => undefined);
    throw error;
  }
  await done;
  return result;
}
