import test from 'node:test';
import assert from 'node:assert/strict';
import { assertMailReminderCanRestore, assertMailReminderThreadIdentity, buildMailReminderSource, findPendingMailReminder, isSameMailReminderConversation, mailReminderDateAfter, resolveMailReminderOpenSource, saveMailReminderInTodos, type MailReminderSource } from '../src/lib/mail-reminders';
import { createProjectReminder } from '../src/lib/project-reminders';
import type { GmailThread, TodoItem } from '../src/lib/types';
import type { MailAccount } from '../src/lib/mail-accounts';

const source: MailReminderSource = { provider: 'gmail', mailAccountId: 'gmail:one', mailAddress: 'one@example.com', threadRef: 'thread-1', messageRef: 'message-1' };
const draft = { title: ' 跟进红人 ', description: ' 问视频发布时间 ', dueDate: '2026-10-18', dueTime: '09:00', source };
const save = (todos: TodoItem[] = [], patch: Partial<typeof draft> = {}, id?: string) => saveMailReminderInTodos(todos, { ...draft, ...patch }, 'new-id', '2026-10-15T01:00:00Z', id);

test('mail reminders survive cloud JSON without project metadata and preserve unrelated tasks', () => {
  const existing: TodoItem = { id: 'project', createdAt: 'now', ...createProjectReminder({ projectId: 'p', sourceUrl: 'base', title: '项目提醒', description: '', dueDate: '2026-10-16', dueTime: '09:00', target: 'project' }) };
  const todos = save([existing]);
  assert.equal(todos[0], existing);
  const restored = JSON.parse(JSON.stringify(todos[1])) as TodoItem;
  assert.equal(restored.title, '跟进红人');
  assert.equal(restored.description, '问视频发布时间');
  assert.deepEqual(restored.mailReminder, { ...source, relatedMessageIds: [] });
  assert.equal(restored.projectReminder, undefined);
  assert.equal(restored.status, 'pending');
});

test('duplicate saves and newer messages update the same pending Gmail conversation', () => {
  const todos = save();
  const result = save(todos, { source: { ...source, messageRef: 'new-reply' }, dueDate: '2026-10-20', description: '' });
  assert.equal(result.length, 1);
  assert.equal(result[0].id, todos[0].id);
  assert.equal(result[0].dueDate, '2026-10-20');
  assert.equal(result[0].description, undefined);
  assert.equal(findPendingMailReminder(result, source)?.id, todos[0].id);
});

test('same contact, subject or message IDs never merge different accounts, providers or Gmail threads', () => {
  for (const patch of [{ mailAccountId: 'other' }, { mailAddress: 'different@example.com' }, { threadRef: 'other-thread' }, { provider: 'tencent_exmail' as const, folderRef: 'INBOX', rfcMessageId: '<tencent@example.com>' }]) {
    assert.equal(isSameMailReminderConversation(source, { ...source, ...patch }), false);
    assert.equal(save(save(), { source: { ...source, ...patch } }).length, 2);
  }
});

test('Tencent reminders reuse strict relation headers across replies and moves, not reused UIDs', () => {
  const tencent: MailReminderSource = { ...source, provider: 'tencent_exmail', threadRef: 'old', folderRef: 'INBOX', rfcMessageId: '<root@example.com>', relatedMessageIds: ['<root@example.com>'] };
  assert.equal(isSameMailReminderConversation(tencent, { ...tencent, threadRef: 'new', messageRef: '2', folderRef: 'Archive', rfcMessageId: '<reply@example.com>', relatedMessageIds: ['<root@example.com>', '<reply@example.com>'] }), true);
  assert.equal(isSameMailReminderConversation(tencent, { ...tencent, threadRef: 'new', rfcMessageId: '<unrelated@example.com>', relatedMessageIds: ['<unrelated@example.com>'] }), false);
});

test('invalid dates, times, empty titles and incomplete locators are rejected', () => {
  for (const patch of [{ title: '' }, { title: 'x'.repeat(101) }, { description: 'x'.repeat(501) }, { dueDate: '2026-02-30' }, { dueDate: 'bad' }, { dueTime: '24:00' }, { dueTime: '' }, { source: { ...source, threadRef: '' } }, { source: { ...source, provider: 'tencent_exmail' as const } }]) {
    assert.throws(() => save([], patch));
  }
});

test('reschedule preserves identity and unrelated project tasks, and stale edits cannot resurrect tasks', () => {
  const todos = save();
  assert.equal(save(todos, { dueDate: '2026-10-21' }, todos[0].id)[0].id, todos[0].id);
  assert.throws(() => save([], {}, 'missing'));
  assert.throws(() => save([{ ...todos[0], status: 'completed' }], {}, todos[0].id));
  assert.throws(() => save(todos, { source: { ...source, threadRef: 'different' } }, todos[0].id));
});

test('completed reminders allow a new plan but restore cannot create duplicate pending plans', () => {
  const completed = { ...save()[0], id: 'old', status: 'completed' as const };
  const next = save([completed]);
  assert.equal(next.length, 2);
  assert.throws(() => assertMailReminderCanRestore(next, completed));
  assert.doesNotThrow(() => assertMailReminderCanRestore([completed], completed));
});

test('overdue reminders remain persistent independent of the 72-hour incoming-mail window', () => {
  const todos = save([], { dueDate: '2025-01-01' });
  assert.equal(findPendingMailReminder(todos, source)?.dueDate, '2025-01-01');
});

test('quick dates use local calendar days across month/year boundaries', () => {
  assert.equal(mailReminderDateAfter(3, new Date(2026, 11, 30, 23, 50)), '2027-01-02');
  assert.equal(mailReminderDateAfter(1, new Date(2028, 1, 28, 23, 50)), '2028-02-29');
});

test('opening a reminder resolves only current-user tasks and the original connected mailbox', () => {
  const account: MailAccount = { provider: 'gmail', mailAccountId: source.mailAccountId, email: source.mailAddress, displayName: '', connectionStatus: 'connected', isDefault: true, capabilities: { receive: true, drafts: true, send: true }, createdAt: '', updatedAt: '' };
  const todos = save();
  assert.deepEqual(resolveMailReminderOpenSource(todos, todos[0].id, [account]), todos[0].mailReminder);
  assert.throws(() => resolveMailReminderOpenSource([], todos[0].id, [account]));
  for (const patch of [{ connectionStatus: 'disconnected' as const }, { mailAccountId: 'different' }, { email: 'other@example.com' }, { provider: 'tencent_exmail' as const }]) {
    assert.throws(() => resolveMailReminderOpenSource(todos, todos[0].id, [{ ...account, ...patch }]));
  }
});

test('source building rejects drafts, stale account metadata and incomplete Tencent locators', () => {
  const account: MailAccount = { provider: 'gmail', mailAccountId: source.mailAccountId, email: source.mailAddress, displayName: '', connectionStatus: 'connected', isDefault: true, capabilities: { receive: true, drafts: true, send: true }, createdAt: '', updatedAt: '' };
  const thread: GmailThread = { id: 'thread-1', subject: '合作', snippet: '', participantCount: 2, lastMessageDate: '', hasUnread: false, labels: [], isStarred: false, messages: [{ id: 'message-1', threadId: 'thread-1', from: 'creator@example.com', to: account.email, subject: '合作', snippet: '', body: '', date: '2026-10-15', isRead: true, labels: [], hasAttachments: false }] };
  assert.equal(buildMailReminderSource(thread, account)?.messageRef, 'message-1');
  assert.equal(buildMailReminderSource({ ...thread, mailAccountId: 'other' }, account), undefined);
  assert.equal(buildMailReminderSource({ ...thread, messages: [{ ...thread.messages[0], labels: ['DRAFT'] }] }, account), undefined);
  assert.equal(buildMailReminderSource(thread, { ...account, provider: 'tencent_exmail' }), undefined);
  const reusedUidThread = { ...thread, messages: [{ ...thread.messages[0], rfcMessageId: '<other@example.com>' }] };
  assert.throws(() => assertMailReminderThreadIdentity(reusedUidThread, '<qa-root@example.com>'));
  assert.doesNotThrow(() => assertMailReminderThreadIdentity(reusedUidThread, '<other@example.com>'));
});
