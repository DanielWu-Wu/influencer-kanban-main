import type { GmailThread, TodoItem } from './types';
import type { MailAccount, MailProvider } from './mail-accounts';
import { formatLocalDateKey, parseLocalDateKey } from './local-date';

/** A manual mail task. Deliberately independent of cooperation projects/bindings. */
export type MailReminderSource = {
  provider: MailProvider;
  mailAccountId: string;
  mailAddress: string;
  threadRef?: string;
  messageRef: string;
  folderRef?: string;
  rfcMessageId?: string;
  relatedMessageIds?: string[];
};

export type MailReminderDraft = {
  title: string;
  description: string;
  dueDate: string;
  dueTime: string;
  source: MailReminderSource;
};

function rfcIds(value?: string): string[] {
  return value?.match(/<[^<>\s]+>/g) || [];
}

export function isUsableMailReminderSource(source?: MailReminderSource): source is MailReminderSource {
  return Boolean(source?.mailAccountId?.trim() && source.mailAddress?.trim() && source.messageRef?.trim()
    && (source.provider === 'gmail' ? source.threadRef?.trim()
      : source.provider === 'tencent_exmail' && source.folderRef?.trim() && rfcIds(source.rfcMessageId).length === 1));
}

export function buildMailReminderSource(thread: GmailThread, account: MailAccount): MailReminderSource | undefined {
  if (thread.provider && thread.provider !== account.provider) return;
  if (thread.mailAccountId && thread.mailAccountId !== account.mailAccountId) return;
  const messages = thread.messages.filter(message => !message.labels.includes('DRAFT'));
  if (!messages.length) return;
  if (messages.some(message => (message.mailAccountId && message.mailAccountId !== account.mailAccountId)
    || (message.provider && message.provider !== account.provider))) return;
  const anchor = messages.reduce((latest, message) => Date.parse(message.date) > Date.parse(latest.date) ? message : latest);
  const source: MailReminderSource = {
    provider: account.provider, mailAccountId: account.mailAccountId, mailAddress: account.email,
    threadRef: thread.id,
    messageRef: account.provider === 'gmail' ? anchor.id : anchor.providerMessageRef || '',
    ...(account.provider === 'tencent_exmail' ? {
      folderRef: anchor.folderRef || thread.folderRef,
      rfcMessageId: anchor.rfcMessageId,
      relatedMessageIds: [...new Set(messages.flatMap(message => [
        ...rfcIds(message.rfcMessageId), ...rfcIds(message.inReplyTo), ...rfcIds(message.references),
      ]))],
    } : {}),
  };
  return isUsableMailReminderSource(source) ? source : undefined;
}

export function isSameMailReminderConversation(left: MailReminderSource, right: MailReminderSource) {
  if (!isUsableMailReminderSource(left) || !isUsableMailReminderSource(right)
    || left.provider !== right.provider || left.mailAccountId !== right.mailAccountId
    || left.mailAddress.trim().toLowerCase() !== right.mailAddress.trim().toLowerCase()) return false;
  if (left.provider === 'gmail') return left.threadRef === right.threadRef;
  if (left.threadRef && left.threadRef === right.threadRef) return true;
  const leftIds = new Set([...rfcIds(left.rfcMessageId), ...(left.relatedMessageIds || [])]);
  const rightIds = [...rfcIds(right.rfcMessageId), ...(right.relatedMessageIds || [])];
  // IMAP UIDs may change after a move. Only standard relation headers may link them.
  if (leftIds.size && rightIds.length) return rightIds.some(id => leftIds.has(id));
  return left.folderRef === right.folderRef && left.messageRef === right.messageRef;
}

export function findPendingMailReminder(todos: TodoItem[], source: MailReminderSource) {
  return todos.find(todo => todo.status === 'pending' && todo.mailReminder
    && isSameMailReminderConversation(todo.mailReminder, source));
}

export function resolveMailReminderOpenSource(todos: TodoItem[], id: string, accounts: MailAccount[]) {
  const source = todos.find(todo => todo.id === id)?.mailReminder;
  if (!isUsableMailReminderSource(source)) throw new Error('这条提醒已变化或缺少完整的邮件定位信息，请重新打开待办。');
  const account = accounts.find(item => item.mailAccountId === source.mailAccountId
    && item.provider === source.provider && item.email.trim().toLowerCase() === source.mailAddress.trim().toLowerCase());
  if (!account || account.connectionStatus !== 'connected') {
    throw new Error(`提醒关联的邮箱（${source.mailAddress}）已断开，请先重新连接原邮箱。`);
  }
  return source;
}

export function mailReminderDateAfter(days: number, now = new Date()) {
  const date = new Date(now);
  date.setDate(date.getDate() + days);
  return formatLocalDateKey(date);
}

export function assertMailReminderThreadIdentity(thread: GmailThread, expectedRfcMessageId: string) {
  const expected = rfcIds(expectedRfcMessageId)[0];
  if (!expected || !thread.messages.some(message => rfcIds(message.rfcMessageId).includes(expected))) {
    throw new Error('原邮件定位已变化，未打开其他邮件，请到原邮箱检查。');
  }
}

export function saveMailReminderInTodos(
  todos: TodoItem[], draft: MailReminderDraft, newId: string, now: string, editingId?: string,
): TodoItem[] {
  if (!isUsableMailReminderSource(draft.source)) throw new Error('缺少完整的原邮箱或邮件定位信息，请重新打开邮件。');
  const title = draft.title.trim();
  const date = parseLocalDateKey(draft.dueDate);
  if (!title || title.length > 100 || draft.description.length > 500) throw new Error('请填写100字以内的提醒事项，补充说明不超过500字。');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.dueDate) || !Number.isFinite(date.getTime())
    || formatLocalDateKey(date) !== draft.dueDate || !/^([01]\d|2[0-3]):[0-5]\d$/.test(draft.dueTime)) {
    throw new Error('请选择有效的提醒日期和时间。');
  }
  const editing = editingId ? todos.find(todo => todo.id === editingId) : undefined;
  if (editingId && (!editing?.mailReminder || editing.status !== 'pending'
    || !isSameMailReminderConversation(editing.mailReminder, draft.source))) {
    throw new Error('这条提醒已变化，请关闭后重新打开。');
  }
  const existing = editing || findPendingMailReminder(todos, draft.source);
  const todo: TodoItem = {
    ...(existing || { id: newId, createdAt: now, priority: 'medium', status: 'pending', tags: ['邮件跟进'] }),
    title, description: draft.description.trim() || undefined, dueDate: draft.dueDate, dueTime: draft.dueTime,
    mailReminder: { ...(existing?.mailReminder || draft.source),
      relatedMessageIds: [...new Set([...(existing?.mailReminder?.relatedMessageIds || []), ...(draft.source.relatedMessageIds || [])])],
    },
  };
  return existing ? todos.map(item => item.id === existing.id ? todo : item) : [...todos, todo];
}

export function assertMailReminderCanRestore(todos: TodoItem[], todo: TodoItem) {
  if (todo.status === 'completed' && todo.mailReminder && findPendingMailReminder(todos, todo.mailReminder)) {
    throw new Error('这个邮件会话已有未完成提醒，请修改现有提醒，避免重复。');
  }
}
