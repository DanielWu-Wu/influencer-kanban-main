'use client';

import { sharedMailFetch as fetch } from '@/lib/shared-mail-read';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Clock3, Loader2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';

type SendTaskStatus = 'countdown' | 'sending' | 'error' | 'sent' | 'editing';

type SendTask = {
  id: string;
  replyKey?: string;
  recipient: string;
  delaySeconds: number;
  targetAt: number;
  remainingSeconds: number;
  status: SendTaskStatus;
  hidden: boolean;
  providerLabel: string;
  sourceEmail?: string;
  error?: string;
};

type SendRequest = {
  replyKey?: string;
  accessToken?: string;
  raw?: string;
  threadId?: string;
  recipient: string;
  delaySeconds: number;
  providerLabel?: string;
  sourceEmail?: string;
  execute?: (signal: AbortSignal) => Promise<void>;
  onSent?: () => void;
  onCancel?: () => void;
  onError?: (message: string) => void;
};

type PendingRequest = SendRequest & {
  status: 'countdown' | 'sending' | 'error';
  timeoutId: number;
  controller?: AbortController;
};

type DelayedEmailContextValue = {
  scheduleEmail: (request: SendRequest) => string;
  tasks: SendTask[];
  cancelEmail: (id: string) => void;
  startNewReply: (replyKey: string) => void;
};

const DelayedEmailContext = createContext<DelayedEmailContextValue | null>(null);

export function useDelayedEmailSender() {
  const context = useContext(DelayedEmailContext);
  if (!context) {
    throw new Error('useDelayedEmailSender must be used inside DelayedEmailProvider.');
  }
  return context;
}

export function DelayedEmailProvider({ children }: { children: ReactNode }) {
  const [tasks, setTasks] = useState<SendTask[]>([]);
  const pendingRef = useRef(new Map<string, PendingRequest>());
  const sentRepliesRef = useRef(new Set<string>());

  const removeTask = useCallback((id: string) => {
    setTasks((current) => current.filter((task) => task.id !== id));
    pendingRef.current.delete(id);
  }, []);

  const executeSend = useCallback(async (id: string) => {
    const pending = pendingRef.current.get(id);
    if (!pending || pending.status !== 'countdown') return;

    const controller = new AbortController();
    pending.controller = controller;
    pending.status = 'sending';
    setTasks((current) => current.map((task) =>
      task.id === id
        ? { ...task, status: 'sending', remainingSeconds: 0 }
        : task));

    try {
      if (pending.execute) {
        await pending.execute(controller.signal);
      } else {
        if (!pending.accessToken || !pending.raw) throw new Error('Gmail 发送信息不完整。');
        const response = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${pending.accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            raw: pending.raw,
            ...(pending.threadId ? { threadId: pending.threadId } : {}),
          }),
          signal: controller.signal,
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) {
          throw new Error(result.error?.message || '邮件发送失败。');
        }
      }
      if (controller.signal.aborted) return;
      if (pending.replyKey) sentRepliesRef.current.add(pending.replyKey);
      pendingRef.current.delete(id);
      // Keep the result for reopened editors in this signed-in workspace.
      setTasks((current) => pending.replyKey
        ? current.map((task) => task.id === id ? { ...task, status: 'sent', hidden: true } : task)
        : current.filter((task) => task.id !== id));
      pending.onSent?.();
    } catch (error) {
      if (controller.signal.aborted) return;
      // A UI callback failure must never turn a completed send into a retry.
      if (!pendingRef.current.has(id)) return;
      pending.status = 'error';
      const message = error instanceof Error ? error.message : '邮件发送失败。';
      setTasks((current) => current.map((task) =>
        task.id === id ? { ...task, status: 'error', error: message } : task));
      pending.onError?.(message);
    }
  }, []);

  const scheduleEmail = useCallback((request: SendRequest) => {
    if (request.replyKey) {
      if (sentRepliesRef.current.has(request.replyKey)) throw new Error('本次回复已发送，请勿重复发送。');
      for (const [existingId, existing] of pendingRef.current) {
        if (existing.replyKey !== request.replyKey) continue;
        if (existing.status !== 'error') {
          setTasks((current) => current.map((task) =>
            task.id === existingId ? { ...task, hidden: false } : task));
          return existingId;
        }
        removeTask(existingId);
      }
    }
    const delaySeconds = Math.min(60, Math.max(0, Math.round(request.delaySeconds)));
    const id = crypto.randomUUID();
    const targetAt = Date.now() + delaySeconds * 1000;
    const timeoutId = window.setTimeout(() => executeSend(id), delaySeconds * 1000);

    pendingRef.current.set(id, { ...request, delaySeconds, timeoutId, status: 'countdown' });
    setTasks((current) => [
      ...current.filter((task) => !request.replyKey || task.replyKey !== request.replyKey || task.status !== 'editing'),
      {
        id,
        replyKey: request.replyKey,
        recipient: request.recipient,
        delaySeconds,
        targetAt,
        remainingSeconds: delaySeconds,
        status: 'countdown',
        hidden: false,
        providerLabel: request.providerLabel || 'Gmail',
        sourceEmail: request.sourceEmail,
      },
    ]);
    return id;
  }, [executeSend, removeTask]);

  const cancelTask = useCallback((id: string) => {
    const pending = pendingRef.current.get(id);
    // Cancelling after submission cannot reliably retract a sent message.
    if (!pending || pending.status !== 'countdown') return;
    window.clearTimeout(pending.timeoutId);
    pending.controller?.abort();
    removeTask(id);
    pending.onCancel?.();
  }, [removeTask]);

  const startNewReply = useCallback((replyKey: string) => {
    if (!sentRepliesRef.current.has(replyKey)) return;
    sentRepliesRef.current.delete(replyKey);
    setTasks((current) => current.map((task) => task.replyKey === replyKey && task.status === 'sent'
      ? { ...task, status: 'editing', targetAt: Date.now(), hidden: true } : task));
  }, []);

  const countingDown = tasks.some(task => task.status === 'countdown');
  const hasPendingTask = countingDown || tasks.some(task => task.status === 'sending');
  useEffect(() => {
    if (!countingDown) return;
    const intervalId = window.setInterval(() => {
      const now = Date.now();
      setTasks(current => {
        let next: typeof current | undefined;
        current.forEach((task, index) => {
          if (task.status !== 'countdown') return;
          const remainingSeconds = Math.max(0, Math.ceil((task.targetAt - now) / 1000));
          if (remainingSeconds === task.remainingSeconds) return;
          next ??= current.slice();
          next[index] = { ...task, remainingSeconds };
        });
        return next ?? current;
      });
    }, 200);
    return () => window.clearInterval(intervalId);
  }, [countingDown]);

  useEffect(() => {
    if (!hasPendingTask) return;

    const protectPendingSend = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', protectPendingSend);
    return () => window.removeEventListener('beforeunload', protectPendingSend);
  }, [hasPendingTask]);

  useEffect(() => () => {
    pendingRef.current.forEach((pending) => {
      window.clearTimeout(pending.timeoutId);
      pending.controller?.abort();
    });
  }, []);

  return (
    <DelayedEmailContext.Provider value={{ scheduleEmail, tasks, cancelEmail: cancelTask, startNewReply }}>
      {children}
      <div className="mobile-send-status pointer-events-none fixed bottom-5 right-5 z-[100] flex w-[min(360px,calc(100vw-2rem))] flex-col gap-2">
        {tasks.filter((task) => !task.hidden).map((task) => {
          const progress = task.delaySeconds === 0
            ? 100
            : ((task.delaySeconds - task.remainingSeconds) / task.delaySeconds) * 100;
          return (
            <div
              key={task.id}
              className="pointer-events-auto rounded-lg border border-white/65 bg-white/82 p-4 shadow-apple backdrop-blur-xl"
            >
              <div className="flex items-start gap-3">
                <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/10">
                  {task.status === 'sending'
                    ? <Loader2 className="h-4 w-4 animate-spin text-primary" />
                    : task.status === 'error'
                      ? <X className="h-4 w-4 text-destructive" />
                      : <Clock3 className="h-4 w-4 text-primary" />}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium">
                    {task.status === 'error'
                      ? '邮件发送失败'
                      : task.status === 'sending'
                        ? `正在提交给${task.providerLabel}`
                        : '邮件正在等待发送'}
                  </p>
                  <p className="mt-1 truncate text-xs text-muted-foreground">
                    {task.status === 'error'
                      ? task.error
                      : task.status === 'sending'
                        ? `${task.sourceEmail ? `由 ${task.sourceEmail} ` : ''}发送给 ${task.recipient}`
                        : `${task.remainingSeconds} 秒后由 ${task.sourceEmail || task.providerLabel} 发送给 ${task.recipient}`}
                  </p>
                </div>
              </div>

              {task.status === 'countdown' && (
                <Progress value={progress} className="mt-3 h-1.5" />
              )}

              <div className="mt-3 flex justify-end gap-2">
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-8 rounded-lg"
                  onClick={() => setTasks((current) => current.map((item) =>
                    item.id === task.id ? { ...item, hidden: true } : item))}
                >
                  关闭
                </Button>
                {task.status === 'countdown' && (
                  <Button variant="outline" size="sm" className="h-8 rounded-lg border-white/70 bg-white/70" onClick={() => cancelTask(task.id)}>
                    取消发送
                  </Button>
                )}
                {task.status === 'error' && (
                  <Button variant="outline" size="sm" className="h-8 rounded-lg border-white/70 bg-white/70" onClick={() => removeTask(task.id)}>
                    知道了
                  </Button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </DelayedEmailContext.Provider>
  );
}
