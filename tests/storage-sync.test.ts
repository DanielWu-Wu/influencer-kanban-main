import assert from 'node:assert/strict';
import test from 'node:test';
import { collectionChanges, rebaseCollection } from '../src/lib/collection-sync';
import { migrateProspects } from '../src/lib/creator-prospecting';
import { mergeProspect, remotePayload, type ProspectRecord } from '../src/lib/prospect-storage';
import { executeProspectWriteTask, executeProspectWriteTaskBatch, type ProspectWriteTask } from '../src/lib/prospect-feishu-write';

const a = { id: 'a', title: '报价', status: 'pending' };
const b = { id: 'b', title: '物流', status: 'pending' };
const done = { ...a, status: 'completed' };
const edit = { ...b, title: '确认地址' };

test('两端完成不同待办，保留新增、移除与另一端的更新', () => {
  const changes = collectionChanges('todos', [a, b], [a, edit]);
  const result = rebaseCollection('todos', [done, b, { id: 'c' }], changes);
  assert.equal(result.conflict, undefined);
  assert.deepEqual(result.data, [done, edit, { id: 'c' }]);
  assert.deepEqual(rebaseCollection('todos', [b], changes).data, [edit]);
});

test('同一待办的不同字段可合并，重放已确认修改不重复插入', () => {
  const delta = collectionChanges('todos', [a], [done, b]);
  const result = rebaseCollection('todos', [{ ...a, title: '新报价' }], delta);
  assert.deepEqual(result.data, [{ ...done, title: '新报价' }, b]);
  assert.deepEqual(rebaseCollection('todos', result.data, delta), result);
});

test('两端改同一标题、删除与编辑并发时要求确认，保留双方值', () => {
  const cloud = { ...b, title: '云端备注' };
  for (const next of [[edit], []]) {
    const conflict = rebaseCollection('todos', [cloud], collectionChanges('todos', [b], next)).conflict;
    assert.deepEqual(conflict?.remote, cloud);
    assert.deepEqual(conflict?.change.after, next[0]);
  }
});

test('确认冲突时，仅根据选择处理冲突字段，两端不同字段都保留', () => {
  const changes = collectionChanges('todos', [a], [{ ...a, title: '本机报价', priority: 'high' }]);
  const cloud = [{ ...done, title: '云端报价' }];
  for (const remote of [true, false]) {
    const { data } = rebaseCollection('todos', cloud, changes, remote);
    assert.deepEqual(data, [{ ...done, title: remote ? '云端报价' : '本机报价', priority: 'high' }]);
  }
});

test('邮箱任务刷新摘要不重置另一端的完成时间', () => {
  const changes = collectionChanges('daily_mail_tasks_v3', { m: { summary: '旧' } }, { m: { summary: '新' } });
  const result = rebaseCollection('daily_mail_tasks_v3', { m: { summary: '旧', completedAt: 'today' } }, changes);
  assert.deepEqual(result.data, { m: { summary: '新', completedAt: 'today' } });
});

test('不同红人的邮箱绑定可并行保存，相同账号不同字段顺序不产生冲突', () => {
  const changes = collectionChanges('mail_account_bindings', {}, { b: { email: 'b@example.test', provider: 'gmail' } });
  const latest = { a: { email: 'a@example.test' }, b: { provider: 'gmail', email: 'b@example.test' } };
  assert.deepEqual(rebaseCollection('mail_account_bindings', latest, changes), { data: latest, conflict: undefined });
});

const base = '2026-12-01T00:00:00.000Z';
const later = '2026-12-02T00:00:00.000Z';
const [value] = migrateProspects([{ id: 'p', inputUrl: '@test', updatedAt: base, publicEmail: 'test@example.test' }]);
const local: ProspectRecord = { id: 'p', value, token: 'local', base, dirty: true };

test('云端移除标记优先于旧设备上的编辑，移除上传不含备份和邮箱', () => {
  const data = remotePayload({ ...local, token: 'removed', value: null, backup: value, deletedAt: later });
  assert.deepEqual(data, { id: 'p', updatedAt: later, deletedAt: later, syncToken: 'removed' });
  const result = mergeProspect(local, { id: 'p', updated_at: later, data });
  assert.equal(result.value, null);
  assert.equal(result.dirty, false);
  assert.equal(result.backup, undefined);
});

test('写入回执丢失时用操作标识核实，撤销副本仅留本机', () => {
  const removed = { ...local, value: null, backup: value, deletedAt: later };
  const result = mergeProspect(removed, { id: 'p', updated_at: later, data: remotePayload(removed) });
  assert.equal(result.dirty, false);
  assert.deepEqual(result.backup, value);
  const restored = { ...result, value, token: 'restore', dirty: true };
  assert.equal(mergeProspect(restored, { id: 'p', updated_at: later, data: remotePayload(removed) }), restored);
});

test('撤销时若上一笔移除回执丢失，只恢复对应的那次移除', () => {
  const restoring = { ...local, restores: 'removed' };
  const removed = { id: 'p', updated_at: later, data: { deletedAt: later, syncToken: 'removed' } };
  assert.deepEqual(mergeProspect(restoring, removed), { ...restoring, base: later });
  assert.equal(mergeProspect(restoring, { ...removed, data: { deletedAt: later, syncToken: 'other' } }).value, null);
});

test('不同版本的线索保留冲突，旧云端快照不会覆盖新版本', () => {
  const result = mergeProspect(local, { id: 'p', updated_at: later, data: { ...value, title: '云端' } });
  assert.equal(result.conflict?.title, '云端');
  assert.equal(result.value, value);
  assert.equal(mergeProspect(result, { id: 'p', updated_at: base, data: value }), result);
});

test('旧版线索首次合并按更新时间保留未上传修改，不重放历史删除', () => {
  const legacy = { ...local, base: undefined, value: { ...value, updatedAt: later } };
  const remote = { id: 'p', updated_at: base, data: value };
  assert.equal(mergeProspect(legacy, remote).dirty, true);
  assert.equal(mergeProspect({ ...legacy, value: null, dirty: false }, remote).value, null);
});

const task: ProspectWriteTask = { id: 'op', scope: 'u', resourceUrl: 'r', developmentUrl: 'd',
  mappingSignature: 'm', kind: 'resource', status: 'pending', steps: [
    { key: 'resource', url: 'r', action: 'batchCreate', fields: { a: 'b' }, operationId: 'one', status: 'pending' },
  ] };

test('单条与批量飞书任务必须等待本机提交完成，异步失败禁止发出写入', async () => {
  let calls = 0;
  const io = { current: () => true, validate: async () => undefined, applied: () => {},
    save: async () => { await Promise.resolve(); throw new Error('quota'); } };
  await assert.rejects(executeProspectWriteTask(task, { ...io, write: async () => { calls++; throw Error(); } }), /quota/);
  await assert.rejects(executeProspectWriteTaskBatch([{ clientId: 'a', task }], {
    ...io, write: async () => { calls++; return []; },
  }), /quota/);
  assert.equal(calls, 0);
});

test('等待本机提交期间账号切换，中止单条和批量操作', async () => {
  let active = true, calls = 0;
  const io = { current: () => active, validate: async () => undefined, applied: () => {},
    save: async () => { await Promise.resolve(); active = false; } };
  await executeProspectWriteTask(task, { ...io, write: async () => { calls++; throw Error(); } });
  active = true;
  await executeProspectWriteTaskBatch([{ clientId: 'a', task }], { ...io, write: async () => { calls++; return []; } });
  assert.equal(calls, 0);
});
