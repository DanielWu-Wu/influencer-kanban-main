'use client';

import { useId, useMemo, useRef, useState, type RefObject } from 'react';
import { BellPlus, Clock, ArrowRight } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useTodos } from '@/lib/data';
import { getAccountCacheScope } from '@/lib/account-cache-scope';
import { buildMailReminderSource, findPendingMailReminder, mailReminderDateAfter, type MailReminderSource } from '@/lib/mail-reminders';
import { getGmailThreadContact } from '@/lib/gmail-thread-contact';
import { useMailAccounts } from './mail-account-provider';
import type { GmailThread, TodoItem } from '@/lib/types';
import type { MailAccount } from '@/lib/mail-accounts';

type EditorProps = {
  source: MailReminderSource;
  todo?: TodoItem;
  defaultTitle?: string;
  onClose: () => void;
};

function MailReminderForm({ source, todo, defaultTitle, onClose }: EditorProps) {
  const { saveMailReminder, loading } = useTodos();
  const [owner] = useState(getAccountCacheScope);
  const [title, setTitle] = useState(todo?.title || defaultTitle || '跟进邮件');
  const [description, setDescription] = useState(todo?.description || '');
  const [dueDate, setDueDate] = useState(() => todo?.dueDate || mailReminderDateAfter(3));
  const [dueTime, setDueTime] = useState(todo?.dueTime || '09:00');
  const [error, setError] = useState('');
  const submitting = useRef(false);
  const dateInput = useRef<HTMLInputElement>(null);
  const id = useId();
  return <form className="flex min-h-0 flex-col gap-4" onSubmit={event => {
    event.preventDefault();
    if (submitting.current || loading) return;
    if (owner === 'signed-out' || owner !== getAccountCacheScope()) {
      setError('登录账号已变化，请关闭后重新打开提醒。');
      return;
    }
    try {
      submitting.current = true;
      saveMailReminder({ title, description, dueDate, dueTime, source }, todo?.id);
      if (typeof navigator !== 'undefined' && !navigator.onLine) toast.info('提醒已暂存，网络恢复后自动同步。');
      else toast.success(todo ? '提醒已更新，待办和日历同步显示。' : '提醒已添加至每日待办和工作日历。');
      onClose();
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : '保存失败，请重试。');
    } finally { submitting.current = false; }
  }}>
    <FieldGroup className="gap-4">
      <Field>
        <FieldLabel htmlFor={`${id}-title`}>提醒事项</FieldLabel>
        <Input id={`${id}-title`} value={title} onChange={event => setTitle(event.target.value)} required maxLength={100} autoFocus />
      </Field>
      <div className="flex flex-wrap gap-1.5" aria-label="快捷提醒日期">
        {[{ days: 1, label: '明天' }, { days: 3, label: '三天后' }, { days: 7, label: '一周后' }].map(option =>
          <Button type="button" variant="outline" size="sm" key={option.days} onClick={() => setDueDate(mailReminderDateAfter(option.days))}>{option.label}</Button>)}
        <Button type="button" variant="ghost" size="sm" onClick={() => dateInput.current?.focus()}>自选日期</Button>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field>
          <FieldLabel htmlFor={`${id}-date`}>日期</FieldLabel>
          <Input ref={dateInput} id={`${id}-date`} type="date" required value={dueDate} onChange={event => setDueDate(event.target.value)} />
        </Field>
        <Field>
          <FieldLabel htmlFor={`${id}-time`}>时间</FieldLabel>
          <Input id={`${id}-time`} type="time" required value={dueTime} onChange={event => setDueTime(event.target.value)} />
        </Field>
      </div>
      <Field>
        <FieldLabel htmlFor={`${id}-note`}>补充说明（选填）</FieldLabel>
        <Textarea id={`${id}-note`} value={description} onChange={event => setDescription(event.target.value)} maxLength={500} rows={3} placeholder="例如：问视频发布时间" />
      </Field>
    </FieldGroup>
    <p className="text-xs text-muted-foreground">按当前设备本地日期和时间提醒。到期后在待办和日历查看，不会自动发信或推送通知。</p>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    <DialogFooter>
      <Button type="button" variant="outline" onClick={onClose}>取消</Button>
      <Button type="submit" disabled={loading || !title.trim()}>保存提醒</Button>
    </DialogFooter>
  </form>;
}

export function MailReminderDialog({ open, onOpenChange, returnFocusRef, ...props }: Omit<EditorProps, 'onClose'> & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  returnFocusRef?: RefObject<HTMLButtonElement | null>;
}) {
  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent className="mail-reminder-dialog max-h-[85dvh] overflow-y-auto sm:max-w-md" onCloseAutoFocus={event => {
      if (returnFocusRef?.current?.isConnected) { event.preventDefault(); returnFocusRef.current.focus(); }
    }}>
      <DialogHeader>
        <DialogTitle>{props.todo ? '修改跟进提醒' : '添加跟进提醒'}</DialogTitle>
        <DialogDescription>保存后同步显示在每日待办和工作日历。</DialogDescription>
      </DialogHeader>
      <MailReminderForm {...props} onClose={() => onOpenChange(false)} />
    </DialogContent>
  </Dialog>;
}

export function MailReminderButton({ thread, mailAccount, ownEmail, contactName, menu = false, disabled = false }: {
  thread: GmailThread;
  mailAccount?: MailAccount;
  ownEmail: string;
  contactName?: string;
  menu?: boolean;
  disabled?: boolean;
}) {
  const { accounts } = useMailAccounts();
  const { todos, loading } = useTodos();
  const [editor, setEditor] = useState<EditorProps | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const account = mailAccount || accounts.find(item => item.provider === (thread.provider || 'gmail')
    && (thread.mailAccountId ? item.mailAccountId === thread.mailAccountId : item.email.toLowerCase() === ownEmail.toLowerCase()));
  const source = useMemo(() => account ? buildMailReminderSource(thread, account) : undefined, [thread, account]);
  const existing = source ? findPendingMailReminder(todos, source) : undefined;
  const contact = contactName?.trim() || getGmailThreadContact(thread, ownEmail).emails[0] || thread.subject || '邮件';
  return <div className={menu ? 'flex flex-col gap-1' : 'flex flex-col items-end gap-0.5'}>
    <Button ref={triggerRef} type="button" size="sm" variant={menu ? 'ghost' : 'outline'} className={menu ? 'w-full justify-start' : 'h-8 text-xs'}
      title={!source ? '当前邮件缺少可靠的定位信息，暂不能设置提醒。' : existing ? `下次跟进：${existing.dueDate} ${existing.dueTime}` : '设置当前邮件会话的跟进提醒'}
      disabled={disabled || loading || !source || account?.connectionStatus !== 'connected'}
      onClick={() => { if (source) setEditor({ source, todo: existing, defaultTitle: `跟进${contact}`.slice(0, 100), onClose: () => setEditor(null) }); }}>
      <BellPlus data-icon="inline-start" />{existing ? '修改提醒' : '提醒跟进'}
    </Button>
    {existing && <span className="text-xs text-muted-foreground">{existing.dueDate} {existing.dueTime}</span>}
    {editor && <MailReminderDialog {...editor} returnFocusRef={triggerRef} open onOpenChange={open => { if (!open) setEditor(null); }} />}
  </div>;
}

export function MailReminderActions({ todo, onOpen, onToggle }: {
  todo: TodoItem;
  onOpen?: (todo: TodoItem) => void;
  onToggle?: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  if (!todo.mailReminder) return null;
  return <div className="mail-reminder-actions flex flex-wrap items-center justify-end gap-1">
    {onOpen && <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs text-primary" onClick={() => onOpen(todo)}>打开邮件<ArrowRight data-icon="inline-end" /></Button>}
    {todo.status === 'pending' && <Button ref={triggerRef} type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setOpen(true)}><Clock data-icon="inline-start" />改期</Button>}
    {onToggle && <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => onToggle(todo.id)}>{todo.status === 'completed' ? '恢复' : '完成'}</Button>}
    <MailReminderDialog source={todo.mailReminder} todo={todo} open={open} onOpenChange={setOpen} returnFocusRef={triggerRef} />
  </div>;
}
