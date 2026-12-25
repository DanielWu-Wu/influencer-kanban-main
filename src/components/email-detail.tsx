'use client';

import { sharedMailFetch as fetch } from '@/lib/shared-mail-read';

import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useMobileLayout } from '@/lib/use-mobile-layout';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { GmailAttachment, GmailThread, GmailMessage, type EmailTranslation } from '@/lib/types';
import { useEmailTranslations, useGmailAuth, useSettings } from '@/lib/data';
import { 
  ArrowLeft, Reply, MoreHorizontal, Globe, Languages,
  Copy, Sparkles, ChevronDown, Loader2,
  Paperclip, Forward, Mail, MailOpen, ImageOff,
  Database, Save, CheckCircle2, XCircle,
  ExternalLink, X,
  FileText,
  CornerUpLeft, Bot,
  Users,
} from 'lucide-react';
import { EmailComposer } from './email-composer';
import { IsolatedEmailBody } from './isolated-email-body';
import { MailAttachmentGallery } from './mail-attachment-gallery';
import { AITemplateReplyComposer } from './ai-template-reply-composer';
import { NewEmailComposer } from './new-email-composer';
import { YouTubeChannelAvatar } from './youtube-channel-avatar';
import { textToEmailHtml } from '@/lib/email-content';
import { detectReplyLanguage } from '@/lib/email-language';
import { readMailLanguage, useMailLanguageRevision } from '@/lib/mail-language-result';
import { repairTextEncoding, splitEmailForTranslation } from '@/lib/email-text';
import { normalizeMailTranslationText } from '@/lib/mail-translation-body';
import { findUsableEmailTranslation } from '@/lib/email-translations';
import { Alert, AlertDescription } from '@/components/ui/alert';
import {
  sanitizeEmailHtmlForDisplay,
  shouldBlockRemoteEmailContent,
  type EmailHtmlDisplaySanitizationResult,
} from '@/lib/email-remote-content';
import { extractMappedFeishuChannelUrl } from '@/lib/feishu-field-value';
import type { FeishuFieldKey, FeishuFieldMapping } from '@/lib/feishu-mapping';
import { getGmailThreadContact } from '@/lib/gmail-thread-contact';
import {
  collectGmailThreadParticipants,
  formatGmailRecipientSummary,
  getDefaultGmailReplyMessage,
  resolveGmailReplyAnchorState,
  resolveGmailReplyTarget,
} from '@/lib/gmail-reply-target';
import { outreachLanguageLabel } from '@/lib/outreach-languages';
import {
  fetchFeishuRecordsCached,
  mailCreatorFields,
  invalidateFeishuRecordsCache,
  type CachedFeishuRecord as FeishuRecord,
} from '@/lib/feishu-record-cache';
import { getAccountCacheScope } from '@/lib/account-cache-scope';
import {
  buildMailCreatorProfileLookupKey,
  parseMailCreatorProfileLookupKey,
  readMailCreatorProfileCache,
  writeMailCreatorProfileCache,
  type MailCreatorProfile as FeishuCreatorProfile,
} from '@/lib/mail-creator-profile-cache';
import { normalizeEmail, type RecordAssistantLog } from '@/lib/record-assistant';
import {
  buildChannelAvatarLookup,
  channelAvatarLookupPriority,
  getDirectYouTubeChannelUrl,
  readChannelAvatarCache,
  resolveChannelAvatar,
  type ChannelAvatarState,
} from '@/lib/youtube-channel-avatar';
import { useRecordAssistant } from './record-assistant-provider';
import { useEmailGenerationTasks } from './email-generation-task-provider';
import { GmailReplyTargetBar } from './gmail-reply-target-bar';
import { MailReminderButton } from './mail-reminder';
import {
  getGmailTranslationScopeKey,
  getLegacyGmailTranslationScopeKey,
  getMailTranslationStorageMessageId,
  publishMailTranslationPrefetchStatus,
  requestGmailTranslation,
} from '@/lib/gmail-translation-prefetch';
import {
  beginGmailReadStateOperation,
  getGmailReadScopeKey,
  hasManualGmailUnreadPreference,
  setManualGmailUnreadPreference,
  waitForAutomaticGmailRead,
} from '@/lib/gmail-read-state';
import type { MailAccount } from '@/lib/mail-accounts';

interface EmailDetailProps {
  thread: GmailThread;
  loading?: boolean;
  loadError?: string;
  onRetryLoad?: () => void;
  onBack: () => void;
  onThreadUpdated?: (thread: GmailThread) => void;
  openComposerRequest?: {
    requestId: number;
    taskId?: string;
    retryRequested?: boolean;
    retryInput?: unknown;
    messageId?: string;
    composerMode?: 'ai' | 'template';
    autoShowTranslation?: boolean;
  };
  mailAccount?: MailAccount;
}

type FeishuQuickAction = {
  id: string;
  label: string;
  description: string;
  fields: Partial<Record<FeishuFieldKey, string>>;
};

type ReplyMode = 'compose' | 'template' | 'ai';

const REPLY_MODE_META: Record<ReplyMode, {
  label: string;
  description: string;
  icon: typeof Reply;
}> = {
  compose: {
    label: '手动回复',
    description: '直接编辑回复内容',
    icon: Reply,
  },
  template: {
    label: 'AI 模板起草',
    description: '根据业务模板生成可修改的邮件草稿',
    icon: FileText,
  },
  ai: {
    label: 'AI 辅助回复',
    description: '结合当前会话和你的想法生成草稿',
    icon: Sparkles,
  },
};

const QUICK_FIELD_LABELS: Partial<Record<FeishuFieldKey, string>> = {
  hasReply: '红人是否有回复',
  collaborationStatus: '合作状态',
  collaborationProgress: '合作进度',
  notes: '备注',
};

function stringifyFeishuValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  if (Array.isArray(value)) {
    return value.map(stringifyFeishuValue).filter(Boolean).join(' ');
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const preferred = ['text', 'name', 'email', 'link', 'url', 'value']
      .map((key) => stringifyFeishuValue(record[key]))
      .filter(Boolean);
    if (preferred.length) return preferred.join(' ');
    return Object.values(record).map(stringifyFeishuValue).filter(Boolean).join(' ');
  }
  return '';
}

function getMappedFeishuValue(
  record: FeishuRecord,
  mapping: FeishuFieldMapping,
  key: keyof FeishuFieldMapping,
) {
  const fieldName = mapping[key];
  if (!fieldName) return '';
  return stringifyFeishuValue(record.fields[fieldName]).trim();
}

function createClientId(prefix: string) {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function getQuickFieldLabel(fieldKey: FeishuFieldKey) {
  return QUICK_FIELD_LABELS[fieldKey] || fieldKey;
}

function buildFeishuPayload(
  mapping: FeishuFieldMapping,
  fields: Partial<Record<FeishuFieldKey, string>>,
) {
  const payload: Record<string, string> = {};
  const missing: FeishuFieldKey[] = [];

  (Object.entries(fields) as Array<[FeishuFieldKey, string]>).forEach(([fieldKey, value]) => {
    const fieldName = mapping[fieldKey];
    if (!fieldName) {
      missing.push(fieldKey);
      return;
    }
    payload[fieldName] = value;
  });

  return { payload, missing };
}

function buildProfileWriteLog(
  profile: FeishuCreatorProfile,
  action: FeishuQuickAction,
  mapping: FeishuFieldMapping,
  status: 'synced' | 'failed',
  error?: string,
): RecordAssistantLog {
  const now = new Date().toISOString();

  return {
    id: createClientId('feishu-profile-write'),
    event: {
      type: 'status_changed',
      source: 'manual',
      title: `飞书快捷写回：${profile.channelName}`,
      summary: action.description,
      occurredAt: now,
      influencer: {
        channelName: profile.channelName,
        email: profile.email,
      },
    },
    updates: (Object.entries(action.fields) as Array<[FeishuFieldKey, string]>).map(([fieldKey, value]) => ({
      fieldKey,
      fieldLabel: getQuickFieldLabel(fieldKey),
      fieldName: mapping[fieldKey],
      value,
      valueTemplate: value,
      enabled: true,
    })),
    createdAt: now,
    finishedAt: now,
    status,
    error,
    recordId: profile.recordId,
    matchedBy: profile.matchedBy,
  };
}

function extractEmails(value?: string) {
  const raw = value || '';
  const emailMatches = raw.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi);
  if (emailMatches?.length) {
    return emailMatches.map((item) => normalizeEmail(item)).filter(Boolean);
  }
  return raw
    .split(',')
    .map((item) => normalizeEmail(item))
    .filter(Boolean);
}

function getMessageTimestamp(message: GmailMessage): number {
  const timestamp = Date.parse(message.date || '');
  return Number.isFinite(timestamp) ? timestamp : 0;
}

function sortMessagesNewestFirst(messages: GmailMessage[]) {
  return [...messages].sort((left, right) => getMessageTimestamp(right) - getMessageTimestamp(left));
}

export function EmailDetail({
  thread,
  loading = false,
  loadError,
  onRetryLoad,
  onBack,
  onThreadUpdated,
  openComposerRequest,
  mailAccount,
}: EmailDetailProps) {
  const mobile = useMobileLayout();
  const [mobileProfileExpanded, setMobileProfileExpanded] = useState(false);
  const [expandedMessages, setExpandedMessages] = useState<Set<string>>(() => {
    const newestMessage = sortMessagesNewestFirst(thread.messages)[0];
    return new Set(newestMessage ? [newestMessage.id] : []);
  });
  const [composerState, setComposerState] = useState<'closed' | 'expanded'>('closed');
  const [replyMode, setReplyMode] = useState<ReplyMode>('compose');
  const [visitedReplyModes, setVisitedReplyModes] = useState<Set<ReplyMode>>(() => new Set());
  const [selectedReplyMessageId, setSelectedReplyMessageId] = useState(
    () => getDefaultGmailReplyMessage(thread)?.id || '',
  );
  const replyAnchorManuallySelectedRef = useRef(false);
  const handledOpenComposerRequestRef = useRef(0);
  const handledAutoTranslationRequestRef = useRef('');
  const ensureTranslationRef = useRef<(message: GmailMessage) => Promise<void>>(async () => undefined);
  const getScopedTranslationRef = useRef<(message: GmailMessage) => EmailTranslation | undefined>(
    () => undefined,
  );
  const [recipientOverrides, setRecipientOverrides] = useState<Record<string, string>>({});
  const [savedReplyDraft, setSavedReplyDraft] = useState('');
  const [changingReadStateId, setChangingReadStateId] = useState<string | null>(null);
  const [downloadingAttachmentIds, setDownloadingAttachmentIds] = useState<Set<string>>(new Set());
  const [messageActionError, setMessageActionError] = useState<string | null>(null);
  const [forwardDraft, setForwardDraft] = useState<{
    subject: string;
    content: string;
    attachments: File[];
  } | null>(null);
  const { translations, addTranslation } = useEmailTranslations();
  const { auth, connect } = useGmailAuth();
  const isTencent = mailAccount?.provider === 'tencent_exmail' || thread.provider === 'tencent_exmail';
  const ownEmail = mailAccount?.email || auth?.email || '';
  const mailScope = mailAccount?.mailAccountId || `gmail:${ownEmail.toLowerCase()}`;
  const translationAccountScope = getAccountCacheScope();
  const translationContextRef = useRef({ thread, scope: translationAccountScope });
  translationContextRef.current = { thread, scope: translationAccountScope };
  const translationMountedRef = useRef(true);
  useEffect(() => {
    translationMountedRef.current = true;
    return () => { translationMountedRef.current = false; };
  }, []);
  const isTranslationCurrent = (message: GmailMessage) => translationMountedRef.current
    && getAccountCacheScope() === translationAccountScope
    && translationContextRef.current.scope === translationAccountScope
    && translationContextRef.current.thread.messages.some((current) => current.id === message.id
      && normalizeMailTranslationText(current.body) === normalizeMailTranslationText(message.body));
  const providerLabel = isTencent ? '腾讯企业邮箱' : 'Gmail';
  const remoteContentPermissionScope = `${mailScope}:${thread.id}`;
  const [remoteContentPermission, setRemoteContentPermission] = useState<{
    scope: string;
    messageIds: Set<string>;
  }>(() => ({ scope: remoteContentPermissionScope, messageIds: new Set() }));
  const replyAnchorScopeRef = useRef(`${mailScope}:${thread.id}`);
  const defaultReplyMessageId = useMemo(
    () => getDefaultGmailReplyMessage(thread)?.id || '',
    [thread],
  );
  const replyAnchorScope = `${mailScope}:${thread.id}`;

  useEffect(() => {
    const scopeChanged = replyAnchorScopeRef.current !== replyAnchorScope;
    replyAnchorScopeRef.current = replyAnchorScope;
    const nextAnchor = resolveGmailReplyAnchorState({
      thread,
      currentMessageId: selectedReplyMessageId,
      defaultMessageId: defaultReplyMessageId,
      manuallySelected: replyAnchorManuallySelectedRef.current,
      scopeChanged,
    });
    replyAnchorManuallySelectedRef.current = nextAnchor.manuallySelected;
    setSelectedReplyMessageId((current) => (
      current === nextAnchor.messageId ? current : nextAnchor.messageId
    ));
    if (scopeChanged) {
      setRecipientOverrides({});
      setSavedReplyDraft('');
      setComposerState('closed');
      setVisitedReplyModes(new Set());
    }
  }, [defaultReplyMessageId, replyAnchorScope, selectedReplyMessageId, thread]);

  const toggleMessage = (messageId: string) => {
    const newExpanded = new Set(expandedMessages);
    if (newExpanded.has(messageId)) {
      newExpanded.delete(messageId);
    } else {
      newExpanded.add(messageId);
    }
    setExpandedMessages(newExpanded);
  };

  const getAccessToken = async () => {
    if (!auth?.accessToken) throw new Error('\u8bf7\u91cd\u65b0\u8fde\u63a5 Gmail\u3002');
    if (auth.expiresAt && auth.expiresAt > Date.now() + 60_000) {
      return auth.accessToken;
    }

    const response = await fetch('/api/auth/refresh', {
      method: 'POST',
    });
    const result = await response.json();
    if (!response.ok || !result.data?.accessToken) {
      throw new Error(result.error || 'Gmail \u6388\u6743\u5df2\u8fc7\u671f\u3002');
    }

    connect({
      ...auth,
      accessToken: result.data.accessToken,
      expiresAt: result.data.expiresAt,
    });
    return result.data.accessToken as string;
  };

  const toggleMessageReadState = async (message: GmailMessage) => {
    if (changingReadStateId) return;
    const markAsUnread = message.isRead;
    const readScopeKey = getGmailReadScopeKey(mailScope);
    const hadManualUnreadPreference = hasManualGmailUnreadPreference(readScopeKey, thread.id);
    beginGmailReadStateOperation(readScopeKey, thread.id);
    setManualGmailUnreadPreference(readScopeKey, thread.id, markAsUnread);
    setChangingReadStateId(message.id);
    setMessageActionError(null);

    try {
      await waitForAutomaticGmailRead(readScopeKey, thread.id);
      let response: Response;
      if (isTencent) {
        if (!mailAccount || !message.folderRef || !message.providerMessageRef) {
          throw new Error('腾讯邮件定位信息不完整，请刷新邮箱后重试。');
        }
        response = await fetch('/api/mail/tencent', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'flags',
            mailAccountId: mailAccount.mailAccountId,
            folder: message.folderRef,
            uid: message.providerMessageRef,
            read: !markAsUnread,
          }),
        });
      } else {
        const accessToken = await getAccessToken();
        response = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${message.id}/modify`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            addLabelIds: markAsUnread ? ['UNREAD'] : [],
            removeLabelIds: markAsUnread ? [] : ['UNREAD'],
          }),
        });
      }
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(
          result.error?.message || result.error || (markAsUnread ? '\u6807\u8bb0\u672a\u8bfb\u5931\u8d25' : '\u6807\u8bb0\u5df2\u8bfb\u5931\u8d25'),
        );
      }

      const updatedMessages = thread.messages.map((item) => item.id === message.id
        ? {
            ...item,
            isRead: !markAsUnread,
            labels: markAsUnread
              ? Array.from(new Set([...item.labels, 'UNREAD']))
              : item.labels.filter((label) => label !== 'UNREAD'),
          }
        : item);
      const hasUnread = updatedMessages.some((item) => !item.isRead);
      const updatedThread: GmailThread = {
        ...thread,
        hasUnread,
        labels: hasUnread
          ? Array.from(new Set([...thread.labels, 'UNREAD']))
          : thread.labels.filter((label) => label !== 'UNREAD'),
        messages: updatedMessages,
      };
      onThreadUpdated?.(updatedThread);
    } catch (error) {
      setManualGmailUnreadPreference(readScopeKey, thread.id, hadManualUnreadPreference);
      setMessageActionError(
        error instanceof Error
          ? error.message
          : markAsUnread
            ? '\u6807\u8bb0\u672a\u8bfb\u5931\u8d25'
            : '\u6807\u8bb0\u5df2\u8bfb\u5931\u8d25',
      );
    } finally {
      setChangingReadStateId(null);
    }
  };

  const formatDate = (dateStr: string) => {
    const date = new Date(dateStr);
    return date.toLocaleString('zh-CN', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  const getDisplayEmail = (from: string) => {
    const match = from.match(/^(.+?)\s*<(.+?)>$/);
    if (match) {
      return { name: match[1], email: match[2] };
    }
    return { name: from, email: from };
  };

  const [translatingIds, setTranslatingIds] = useState<Set<string>>(new Set());
  const [translatingQuotedIds, setTranslatingQuotedIds] = useState<Set<string>>(new Set());
  // 保存显示意图；只有缓存有效时，界面才显示“中文翻译”。
  const [showingTranslationIds, setShowingTranslationIds] = useState<Set<string>>(() => new Set(
    openComposerRequest?.autoShowTranslation && openComposerRequest.messageId ? [openComposerRequest.messageId] : [],
  ));
  const [translateErrors, setTranslateErrors] = useState<Record<string, string>>({});
  const [translationProgress, setTranslationProgress] = useState<Record<string, string>>({});
  const [streamingTranslations, setStreamingTranslations] = useState<Record<string, string>>({});
  const [creatorProfileState, setCreatorProfileState] = useState<{
    lookupKey: string;
    profile: FeishuCreatorProfile | null;
  }>({ lookupKey: '', profile: null });
  const [creatorProfileLoading, setCreatorProfileLoading] = useState(false);
  const [creatorProfileError, setCreatorProfileError] = useState('');
  const [channelAvatar, setChannelAvatar] = useState<ChannelAvatarState>({ status: 'idle' });
  const [pendingProfileAction, setPendingProfileAction] = useState<FeishuQuickAction | null>(null);
  const [profileActionLoading, setProfileActionLoading] = useState(false);
  const [profileActionMessage, setProfileActionMessage] = useState('');
  const [profileActionLogs, setProfileActionLogs] = useState<RecordAssistantLog[]>([]);
  const { settings } = useSettings();
  const profileContactEmails = useMemo(() => {
    return getGmailThreadContact(thread, ownEmail).emails;
  }, [ownEmail, thread]);
  const creatorProfileLookupKey = settings.feishuUrl
    && settings.feishuFieldMapping?.email
    && profileContactEmails.length
    ? buildMailCreatorProfileLookupKey({
        accountScope: getAccountCacheScope(),
        provider: isTencent ? 'tencent_exmail' : 'gmail',
        mailAccountId: thread.mailAccountId || mailAccount?.mailAccountId || mailScope,
        threadId: thread.id,
        contactEmails: profileContactEmails,
        feishuUrl: settings.feishuUrl,
        mapping: settings.feishuFieldMapping,
      })
    : '';
  const creatorProfile = creatorProfileState.lookupKey === creatorProfileLookupKey
    ? creatorProfileState.profile
    : null;
  const { appendLog, openAssistant } = useRecordAssistant();
  const {
    tasks: emailGenerationTasks,
    updateTaskAvatarByKey,
  } = useEmailGenerationTasks();
  const displayMessages = useMemo(() => sortMessagesNewestFirst(thread.messages), [thread.messages]);
  const sanitizedDisplayHtmlByMessageId = useMemo(() => {
    const sanitized = new Map<string, EmailHtmlDisplaySanitizationResult>();
    displayMessages.forEach((message) => {
      const html = message.htmlBody ? repairTextEncoding(message.htmlBody) : '';
      sanitized.set(
        message.id,
        html
          ? sanitizeEmailHtmlForDisplay(html, {
              blockRemoteContent: shouldBlockRemoteEmailContent(
                message.labels,
                remoteContentPermission.scope === remoteContentPermissionScope
                  && remoteContentPermission.messageIds.has(message.id),
              ),
            })
          : { html: '', blockedRemoteResourceCount: 0 },
      );
    });
    return sanitized;
  }, [displayMessages, remoteContentPermission, remoteContentPermissionScope]);
  const replyTarget = useMemo(() => resolveGmailReplyTarget({
    thread,
    messageId: selectedReplyMessageId,
    ownEmail,
    selectedRecipient: recipientOverrides[selectedReplyMessageId],
    suggestedCreatorEmail: creatorProfile?.email,
  }), [creatorProfile?.email, ownEmail, recipientOverrides, selectedReplyMessageId, thread]);
  const replyActionsUnavailable = loading || Boolean(loadError) || Boolean(thread.isPartial);
  const threadParticipants = useMemo(
    () => collectGmailThreadParticipants(thread, ownEmail, creatorProfile?.email),
    [creatorProfile?.email, ownEmail, thread],
  );
  useMailLanguageRevision();
  const messageLanguageLabels = new Map(
    displayMessages.map((message) => {
      const displayBody = repairTextEncoding(message.body);
      const currentMessageText = splitEmailForTranslation(displayBody).currentText || displayBody;
      const languageCode = readMailLanguage(`${translationAccountScope}::${mailScope}`, message.id, message.body)
        || detectReplyLanguage(currentMessageText);
      return [
        message.id,
        languageCode ? outreachLanguageLabel(languageCode) : '',
      ];
    }),
  );
  const newestDisplayMessageId = displayMessages[0]?.id || '';
  const creatorYouTubeChannelUrl = getDirectYouTubeChannelUrl(creatorProfile);
  const creatorChannelAvatarUrl = channelAvatar.status === 'ready'
    ? channelAvatar.avatarUrl
    : undefined;
  const ActiveReplyModeIcon = REPLY_MODE_META[replyMode].icon;

  useEffect(() => {
    if (!creatorChannelAvatarUrl) return;
    emailGenerationTasks.forEach((task) => {
      if (task.navigation.view !== 'gmail' || task.navigation.threadId !== thread.id) return;
      updateTaskAvatarByKey(task.key, creatorChannelAvatarUrl);
    });
  }, [creatorChannelAvatarUrl, emailGenerationTasks, thread.id, updateTaskAvatarByKey]);

  const selectReplyAnchor = (message: GmailMessage) => {
    if (message.id === selectedReplyMessageId) return;
    if (composerState !== 'closed') {
      const confirmed = window.confirm(
        '切换回复依据会关闭当前起草面板，其中尚未保存的内容可能丢失。确定继续吗？',
      );
      if (!confirmed) return;
    }
    replyAnchorManuallySelectedRef.current = true;
    setSelectedReplyMessageId(message.id);
    setExpandedMessages((current) => new Set(current).add(message.id));
    setSavedReplyDraft('');
    setComposerState('closed');
    setVisitedReplyModes(new Set());
  };

  const chooseAnotherReplyAnchor = () => {
    const confirmed = window.confirm(
      '返回选择回复依据会关闭当前起草面板，其中尚未保存的内容可能丢失。确定继续吗？',
    );
    if (confirmed) {
      setSavedReplyDraft('');
      setComposerState('closed');
      setVisitedReplyModes(new Set());
    }
  };

  const openReplyComposer = (mode: ReplyMode) => {
    if (!replyTarget || replyActionsUnavailable) return;
    replyAnchorManuallySelectedRef.current = true;
    setReplyMode(mode);
    setVisitedReplyModes((current) => {
      if (current.has(mode)) return current;
      const next = new Set(current);
      next.add(mode);
      return next;
    });
    setComposerState('expanded');
  };

  useEffect(() => {
    if (
      replyActionsUnavailable
      || !replyTarget
      || !openComposerRequest?.composerMode
      || handledOpenComposerRequestRef.current === openComposerRequest.requestId
    ) return;
    handledOpenComposerRequestRef.current = openComposerRequest.requestId;
    const switchesReplyAnchor = Boolean(
      openComposerRequest.messageId
      && openComposerRequest.messageId !== selectedReplyMessageId,
    );
    if (openComposerRequest.messageId) {
      replyAnchorManuallySelectedRef.current = true;
      setSelectedReplyMessageId(openComposerRequest.messageId);
      setExpandedMessages((current) => new Set(current).add(openComposerRequest.messageId!));
    }
    if (switchesReplyAnchor) {
      setSavedReplyDraft('');
    }
    setReplyMode(openComposerRequest.composerMode);
    setVisitedReplyModes((current) => {
      if (switchesReplyAnchor) {
        return new Set([openComposerRequest.composerMode!]);
      }
      if (current.has(openComposerRequest.composerMode!)) return current;
      const next = new Set(current);
      next.add(openComposerRequest.composerMode!);
      return next;
    });
    setComposerState('expanded');
  }, [openComposerRequest, replyActionsUnavailable, replyTarget, selectedReplyMessageId]);

  const updateReplyRecipient = (email: string) => {
    if (!replyTarget) return;
    setSelectedReplyMessageId(replyTarget.messageId);
    setRecipientOverrides((current) => ({ ...current, [replyTarget.messageId]: email }));
  };

  useEffect(() => {
    setExpandedMessages(new Set(newestDisplayMessageId ? [newestDisplayMessageId] : []));
  }, [newestDisplayMessageId, thread.id]);

  useEffect(() => {
    let cancelled = false;
    const activeLookup = parseMailCreatorProfileLookupKey(creatorProfileLookupKey);
    const mapping = activeLookup?.mapping || {};
    const emailField = mapping.email;

    if (!activeLookup || !emailField || !activeLookup.contactEmails.length) {
      setCreatorProfileState({ lookupKey: creatorProfileLookupKey, profile: null });
      setCreatorProfileError('');
      setCreatorProfileLoading(false);
      return;
    }
    const activeFeishuUrl = activeLookup.feishuUrl;
    const activeEmailField = emailField;
    const activeContactEmails = activeLookup.contactEmails;
    const cachedMatch = readMailCreatorProfileCache(creatorProfileLookupKey);

    async function loadCreatorProfile() {
      if (cachedMatch) {
        setCreatorProfileState({
          lookupKey: creatorProfileLookupKey,
          profile: cachedMatch.profile,
        });
        setCreatorProfileLoading(false);
      } else {
        setCreatorProfileState({ lookupKey: creatorProfileLookupKey, profile: null });
        setCreatorProfileLoading(true);
      }
      setCreatorProfileError('');

      try {
        const records = await fetchFeishuRecordsCached(activeFeishuUrl, { fieldNames: mailCreatorFields(mapping) });
        const matches = records
          .map((record) => {
            const emailValue = stringifyFeishuValue(record.fields[activeEmailField]);
            const emails = extractEmails(emailValue);
            const matchedEmail = activeContactEmails.find((email) => emails.includes(email));
            const profile = matchedEmail
              ? {
                  channelName: getMappedFeishuValue(record, mapping, 'channelName') || '未填写频道名',
                  channelUrl: extractMappedFeishuChannelUrl(record.fields, mapping),
                  channelId: getMappedFeishuValue(record, mapping, 'channelId'),
                }
              : null;
            return matchedEmail && profile
              ? { record, matchedEmail, profile }
              : null;
          })
          .filter((item): item is NonNullable<typeof item> => Boolean(item));
        const matched = matches.reduce<(typeof matches)[number] | null>((best, candidate) => (
          !best
          || channelAvatarLookupPriority(candidate.profile) > channelAvatarLookupPriority(best.profile)
            ? candidate
            : best
        ), null);

        if (cancelled) return;

        if (!matched) {
          setCreatorProfileState({ lookupKey: creatorProfileLookupKey, profile: null });
          writeMailCreatorProfileCache(creatorProfileLookupKey, null);
          return;
        }

        const matchedRecord = matched.record;
        const matchedProfile: FeishuCreatorProfile = {
          recordId: matchedRecord.record_id,
          email: matched.matchedEmail,
          matchedBy: `邮箱：${matched.matchedEmail}`,
          channelName: matched.profile.channelName,
          channelUrl: matched.profile.channelUrl,
          channelId: matched.profile.channelId,
          region: getMappedFeishuValue(matchedRecord, mapping, 'region') || '未填写',
          platform: getMappedFeishuValue(matchedRecord, mapping, 'platform') || '未填写',
          followers: getMappedFeishuValue(matchedRecord, mapping, 'followers') || '未填写',
          collaborationStatus: getMappedFeishuValue(matchedRecord, mapping, 'collaborationStatus') || '未填写',
          hasReply: getMappedFeishuValue(matchedRecord, mapping, 'hasReply') || '未填写',
        };
        setCreatorProfileState({ lookupKey: creatorProfileLookupKey, profile: matchedProfile });
        writeMailCreatorProfileCache(creatorProfileLookupKey, matchedProfile);
      } catch (error) {
        if (cancelled) return;
        if (cachedMatch) {
          setCreatorProfileState({
            lookupKey: creatorProfileLookupKey,
            profile: cachedMatch.profile,
          });
          setCreatorProfileError('');
        } else {
          setCreatorProfileState({ lookupKey: creatorProfileLookupKey, profile: null });
          setCreatorProfileError(error instanceof Error ? error.message : '读取飞书红人资料失败。');
        }
      } finally {
        if (!cancelled) setCreatorProfileLoading(false);
      }
    }

    void loadCreatorProfile();

    return () => {
      cancelled = true;
    };
  }, [creatorProfileLookupKey]);

  useEffect(() => {
    let cancelled = false;
    const lookup = buildChannelAvatarLookup(creatorProfile);

    if (!lookup) {
      setChannelAvatar({ status: 'idle' });
      return;
    }
    const activeLookup = lookup;

    const cached = readChannelAvatarCache(activeLookup.key);
    if (cached) {
      setChannelAvatar(cached);
      return;
    }

    async function loadChannelAvatar() {
      setChannelAvatar({ status: 'loading' });
      const avatar = await resolveChannelAvatar(activeLookup, {
        regionCode: settings.youtubeDefaultRegion || '',
        relevanceLanguage: settings.youtubeDefaultLanguage || '',
      });
      if (!cancelled) {
        setChannelAvatar({
          ...avatar,
          title: avatar.title || creatorProfile?.channelName,
        });
      }
    }

    void loadChannelAvatar();

    return () => {
      cancelled = true;
    };
  }, [
    creatorProfile,
    settings.youtubeDefaultLanguage,
    settings.youtubeDefaultRegion,
  ]);

  useEffect(() => {
    setPendingProfileAction(null);
    setProfileActionMessage('');
    setProfileActionLogs([]);
  }, [thread.id]);

  const feishuQuickActions = useMemo<FeishuQuickAction[]>(() => {
    const mapping = settings.feishuFieldMapping || {};
    const actions: FeishuQuickAction[] = [
      {
        id: 'mark-replied',
        label: '标记已回复',
        description: '把飞书中的红人回复状态更新为已回复。',
        fields: { hasReply: '已回复' },
      },
      {
        id: 'mark-interested',
        label: '标记有意向',
        description: '把飞书中的合作状态更新为有意向。',
        fields: { collaborationStatus: '有意向' },
      },
      {
        id: 'mark-collaborating',
        label: '标记合作中',
        description: '把飞书中的合作状态更新为合作中。',
        fields: { collaborationStatus: '合作中' },
      },
      {
        id: 'mark-follow-up',
        label: '记录待跟进',
        description: '在飞书合作进度中记录需要继续跟进。',
        fields: { collaborationProgress: `需要跟进：已从${providerLabel}邮件确认后续需要处理。` },
      },
    ];

    return actions.filter((action) =>
      (Object.keys(action.fields) as FeishuFieldKey[]).some((fieldKey) => Boolean(mapping[fieldKey])),
    );
  }, [providerLabel, settings.feishuFieldMapping]);

  const executeProfileAction = async () => {
    if (!creatorProfile || !pendingProfileAction) return;

    const mapping = settings.feishuFieldMapping || {};
    const { payload } = buildFeishuPayload(mapping, pendingProfileAction.fields);

    if (!settings.feishuUrl) {
      const log = buildProfileWriteLog(
        creatorProfile,
        pendingProfileAction,
        mapping,
        'failed',
        '请先在设置里连接飞书资源库。',
      );
      appendLog(log);
      setProfileActionLogs((current) => [log, ...current].slice(0, 5));
      setProfileActionMessage('写回失败：请先在设置里连接飞书资源库。');
      return;
    }

    if (!Object.keys(payload).length) {
      const log = buildProfileWriteLog(
        creatorProfile,
        pendingProfileAction,
        mapping,
        'failed',
        '没有可写入的字段，请检查飞书字段映射。',
      );
      appendLog(log);
      setProfileActionLogs((current) => [log, ...current].slice(0, 5));
      setProfileActionMessage('写回失败：没有可写入的字段，请检查飞书字段映射。');
      return;
    }

    setProfileActionLoading(true);
    setProfileActionMessage('');

    try {
      const response = await fetch('/api/feishu/records', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'update',
          url: settings.feishuUrl,
          recordId: creatorProfile.recordId,
          fields: payload,
        }),
      });
      const result = await response.json() as { success?: boolean; error?: string };
      if (!response.ok || !result.success) {
        throw new Error(result.error || '写回飞书失败。');
      }

      const log = buildProfileWriteLog(creatorProfile, pendingProfileAction, mapping, 'synced');
      appendLog(log);
      setProfileActionLogs((current) => [log, ...current].slice(0, 5));
      const updatedProfile = {
        ...creatorProfile,
        collaborationStatus: pendingProfileAction.fields.collaborationStatus || creatorProfile.collaborationStatus,
        hasReply: pendingProfileAction.fields.hasReply || creatorProfile.hasReply,
      };
      setCreatorProfileState({ lookupKey: creatorProfileLookupKey, profile: updatedProfile });
      if (creatorProfileLookupKey) {
        writeMailCreatorProfileCache(creatorProfileLookupKey, updatedProfile);
      }
      invalidateFeishuRecordsCache(settings.feishuUrl);
      setProfileActionMessage(`已写回飞书：${pendingProfileAction.label}`);
      setPendingProfileAction(null);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : '写回飞书失败。';
      const log = buildProfileWriteLog(
        creatorProfile,
        pendingProfileAction,
        mapping,
        'failed',
        errorMessage,
      );
      appendLog(log);
      setProfileActionLogs((current) => [log, ...current].slice(0, 5));
      setProfileActionMessage(`写回失败：${errorMessage}`);
    } finally {
      setProfileActionLoading(false);
    }
  };

  const requestTranslation = async (
    messageId: string,
    text: string,
    onProgress?: (translatedText: string) => void,
  ) => {
    return requestGmailTranslation({
      scopeKey: getGmailTranslationScopeKey(mailScope),
      messageId,
      text,
      sourceText: thread.messages.find((message) => message.id === messageId)?.body || text,
      priority: 'foreground',
      settings,
      onProgress,
    });
  };

  const getTranslationStorageMessageId = (messageId: string) =>
    getMailTranslationStorageMessageId(getGmailTranslationScopeKey(mailScope), messageId);

  const getScopedTranslation = (message: GmailMessage) => findUsableEmailTranslation(translations, [
    getTranslationStorageMessageId(message.id),
    ...(!isTencent && ownEmail ? [getMailTranslationStorageMessageId(
      getLegacyGmailTranslationScopeKey(ownEmail), message.id,
    )] : []),
  ], message.body);
  getScopedTranslationRef.current = getScopedTranslation;

  const migrateLegacyTranslation = (message: GmailMessage) => {
    const translation = getScopedTranslation(message);
    if (!translation || translation.messageId === getTranslationStorageMessageId(message.id)) return;
    addTranslation({
      messageId: getTranslationStorageMessageId(message.id),
      originalText: translation.originalText,
      translatedText: translation.translatedText,
      sourceLang: translation.sourceLang,
      targetLang: translation.targetLang,
    });
  };

  const ensureTranslation = async (message: GmailMessage) => {
    const translationScopeKey = getGmailTranslationScopeKey(mailScope);
    setShowingTranslationIds((current) => new Set(current).add(message.id));

    if (getScopedTranslation(message)) {
      migrateLegacyTranslation(message);
      setTranslateErrors((current) => {
        if (!current[message.id]) return current;
        const next = { ...current };
        delete next[message.id];
        return next;
      });
      setShowingTranslationIds((current) => new Set(current).add(message.id));
      publishMailTranslationPrefetchStatus({
        scopeKey: translationScopeKey,
        messageId: message.id,
        originalText: normalizeMailTranslationText(message.body),
        status: 'ready',
      });
      return;
    }

    setTranslatingIds((current) => new Set(current).add(message.id));
    setTranslateErrors((current) => {
      const next = { ...current };
      delete next[message.id];
      return next;
    });
    setTranslationProgress((current) => ({
      ...current,
      [message.id]: '正在优先翻译当前这封邮件...',
    }));

    try {
      const originalText = normalizeMailTranslationText(message.body);
      const { currentText, quotedText } = splitEmailForTranslation(originalText);
      if (!currentText) throw new Error('这封邮件没有可翻译的正文。');

      publishMailTranslationPrefetchStatus({
        scopeKey: translationScopeKey,
        messageId: message.id,
        originalText,
        status: 'translating',
      });

      const hasQuotedHistory = Boolean(quotedText.trim());
      const translationPrefix = hasQuotedHistory ? '【当前邮件翻译】\n' : '';
      setStreamingTranslations((current) => ({
        ...current,
        [message.id]: translationPrefix,
      }));
      const currentResult = await requestTranslation(message.id, currentText, (partial) => {
        setStreamingTranslations((current) => ({
          ...current,
          [message.id]: `${translationPrefix}${partial}`,
        }));
      });
      if (!isTranslationCurrent(message)) return;
      const currentTranslation = hasQuotedHistory
        ? `【当前邮件翻译】\n${currentResult.translatedText}`
        : currentResult.translatedText;

      addTranslation({
        messageId: getTranslationStorageMessageId(message.id),
        originalText,
        translatedText: currentTranslation,
        sourceLang: currentResult.sourceLang,
        targetLang: 'zh',
      });
      publishMailTranslationPrefetchStatus({
        scopeKey: translationScopeKey,
        messageId: message.id,
        originalText,
        status: 'ready',
      });
    } catch (error) {
      if (!isTranslationCurrent(message)) return;
      const errorMessage = error instanceof Error ? error.message : '翻译失败，请稍后重试';
      setTranslateErrors((current) => ({
        ...current,
        [message.id]: errorMessage,
      }));
      publishMailTranslationPrefetchStatus({
        scopeKey: translationScopeKey,
        messageId: message.id,
        originalText: normalizeMailTranslationText(message.body),
        status: 'failed',
        error: errorMessage,
      });
    } finally {
      setTranslatingIds((current) => {
        const next = new Set(current);
        next.delete(message.id);
        return next;
      });
      setTranslationProgress((current) => {
        const next = { ...current };
        delete next[message.id];
        return next;
      });
      setStreamingTranslations((current) => {
        const next = { ...current };
        delete next[message.id];
        return next;
      });
    }
  };
  ensureTranslationRef.current = ensureTranslation;

  const handleTranslate = (message: GmailMessage) => {
    if (showingTranslationIds.has(message.id) && getScopedTranslation(message)) {
      setShowingTranslationIds((current) => {
        const next = new Set(current);
        next.delete(message.id);
        return next;
      });
      return;
    }
    void ensureTranslation(message);
  };

  useEffect(() => {
    if (
      !openComposerRequest?.autoShowTranslation
    ) return;
    const message = openComposerRequest.messageId
      ? thread.messages.find((item) => item.id === openComposerRequest.messageId)
      : undefined;
    if (!message?.body.trim()) return;
    const requestKey = JSON.stringify([openComposerRequest.requestId, message.id, normalizeMailTranslationText(message.body)]);
    if (handledAutoTranslationRequestRef.current === requestKey) return;
    handledAutoTranslationRequestRef.current = requestKey;
    setExpandedMessages((current) => new Set(current).add(message.id));
    void ensureTranslationRef.current(message);
  }, [openComposerRequest, thread.messages]);

  useEffect(() => {
    const translatedMessageIds = thread.messages.flatMap((message) => (
      getScopedTranslationRef.current(message) ? [message.id] : []
    ));
    if (!translatedMessageIds.length) return;
    setTranslateErrors((current) => {
      const next = { ...current };
      translatedMessageIds.forEach((messageId) => delete next[messageId]);
      return next;
    });
  }, [translations, thread.messages]);

  const hasQuotedHistory = (message: GmailMessage) => {
    const originalText = normalizeMailTranslationText(message.body);
    return Boolean(splitEmailForTranslation(originalText).quotedText.trim());
  };

  const hasCompletedQuotedTranslation = (translatedText: string) =>
    translatedText.includes('【引用历史翻译】')
    && !translatedText.includes('正在继续翻译邮件引用历史')
    && !translatedText.includes('引用历史暂时翻译失败');

  const handleTranslateQuotedHistory = async (message: GmailMessage) => {
    const existingTranslation = getScopedTranslation(message);
    if (!existingTranslation || hasCompletedQuotedTranslation(existingTranslation.translatedText)) return;

    const originalText = normalizeMailTranslationText(message.body);
    const { quotedText } = splitEmailForTranslation(originalText);
    if (!quotedText.trim()) return;

    setTranslatingQuotedIds((current) => new Set(current).add(message.id));
    setTranslateErrors((current) => {
      const next = { ...current };
      delete next[message.id];
      return next;
    });
    setTranslationProgress((current) => ({
      ...current,
      [message.id]: '正在翻译引用历史...',
    }));

    try {
      const baseTranslation = existingTranslation.translatedText
        .replace(/\n\n---\n【引用历史翻译】\n正在继续翻译邮件引用历史\.\.\.$/, '')
        .replace(/\n\n---\n【引用历史翻译】\n引用历史暂时翻译失败，可以稍后再试。$/, '');
      const translationPrefix = `${baseTranslation}\n\n---\n【引用历史翻译】\n`;
      setStreamingTranslations((current) => ({
        ...current,
        [message.id]: translationPrefix,
      }));
      const quotedResult = await requestTranslation(message.id, quotedText, (partial) => {
        setStreamingTranslations((current) => ({
          ...current,
          [message.id]: `${translationPrefix}${partial}`,
        }));
      });

      if (!isTranslationCurrent(message)) return;
      addTranslation({
        messageId: getTranslationStorageMessageId(message.id),
        originalText,
        translatedText: `${baseTranslation}\n\n---\n【引用历史翻译】\n${quotedResult.translatedText}`,
        sourceLang: existingTranslation.sourceLang || quotedResult.sourceLang,
        targetLang: 'zh',
      });
    } catch (error) {
      setTranslateErrors((current) => ({
        ...current,
        [message.id]: `引用历史翻译失败：${error instanceof Error ? error.message : '请稍后重试'}`,
      }));
    } finally {
      setTranslatingQuotedIds((current) => {
        const next = new Set(current);
        next.delete(message.id);
        return next;
      });
      setTranslationProgress((current) => {
        const next = { ...current };
        delete next[message.id];
        return next;
      });
      setStreamingTranslations((current) => {
        const next = { ...current };
        delete next[message.id];
        return next;
      });
    }
  };

  const copyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text);
  };

  const copyCreatorEmail = async (email: string) => {
    try {
      await navigator.clipboard.writeText(email.trim());
      toast.success('邮箱已复制', { duration: 1600 });
    } catch {
      toast.error('复制失败，请选中邮箱地址手动复制');
    }
  };

  const escapeForwardHeader = (value: string) => value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

  const loadAttachmentDataUrl = async (messageId: string, attachment: GmailAttachment) => {
    if (attachment.dataUrl) return attachment.dataUrl;
    if (!attachment.id) throw new Error('附件缺少文件标识。');

    if (isTencent) {
      if (!mailAccount) throw new Error('腾讯企业邮箱账号不可用。');
      const sourceMessage = thread.messages.find((message) => message.id === messageId);
      if (!sourceMessage?.folderRef || !sourceMessage.providerMessageRef) {
        throw new Error('腾讯邮件附件定位信息不完整。');
      }
      const params = new URLSearchParams({
        action: 'attachment',
        mailAccountId: mailAccount.mailAccountId,
        folder: sourceMessage.folderRef,
        uid: sourceMessage.providerMessageRef,
        attachmentId: attachment.id,
      });
      const response = await fetch(`/api/mail/tencent?${params.toString()}`, { cache: 'no-store' });
      const result = await response.json().catch(() => ({})) as {
        success?: boolean;
        data?: { url?: string };
        error?: string;
      };
      if (!response.ok || !result.success || !result.data?.url) {
        throw new Error(result.error || `下载附件失败：${attachment.filename}`);
      }
      return result.data.url;
    }

    const accessToken = await getAccessToken();
    const response = await fetch(
      `https://gmail.googleapis.com/gmail/v1/users/me/messages/${messageId}/attachments/${attachment.id}`,
      { cache: 'no-store', headers: { Authorization: `Bearer ${accessToken}` } },
    );
    if (!response.ok) throw new Error(`下载附件失败：${attachment.filename}`);
    const result = await response.json();
    if (!result.data) throw new Error(`附件内容为空：${attachment.filename}`);
    const normalizedSource = String(result.data)
      .replace(/-/g, '+')
      .replace(/_/g, '/');
    const normalized = normalizedSource.padEnd(Math.ceil(normalizedSource.length / 4) * 4, '=');
    return `data:${attachment.mimeType};base64,${normalized}`;
  };

  const dataUrlToFile = async (messageId: string, attachment: GmailAttachment) => {
    const dataUrl = await loadAttachmentDataUrl(messageId, attachment);
    const response = await fetch(dataUrl);
    const blob = await response.blob();
    return new File([blob], attachment.filename, {
      type: attachment.mimeType || blob.type || 'application/octet-stream',
    });
  };

  const handleDownloadAttachment = async (messageId: string, attachment: GmailAttachment) => {
    const attachmentKey = `${messageId}:${attachment.id}`;
    if (downloadingAttachmentIds.has(attachmentKey)) return;
    setMessageActionError(null);
    setDownloadingAttachmentIds((current) => new Set(current).add(attachmentKey));
    try {
      const dataUrl = await loadAttachmentDataUrl(messageId, attachment);
      const link = document.createElement('a');
      link.href = dataUrl;
      link.download = attachment.filename;
      link.click();
    } catch (error) {
      setMessageActionError(error instanceof Error ? error.message : '下载附件失败，请稍后重试。');
    } finally {
      setDownloadingAttachmentIds((current) => {
        const next = new Set(current);
        next.delete(attachmentKey);
        return next;
      });
    }
  };

  const handleForward = async (message: GmailMessage) => {
    setMessageActionError(null);
    try {
      const originalSubject = message.subject || thread.subject || '无主题';
      const forwardSubject = /^(fwd?|转发):/i.test(originalSubject)
        ? originalSubject
        : `Fwd: ${originalSubject}`;
      const originalBody = message.htmlBody
        ? sanitizeForwardedEmailHtml(message.htmlBody)
        : textToEmailHtml(message.body);
      const forwardedHeader = [
        '<br><br>',
        '<div style="border-top:1px solid #dadce0;margin-top:12px;padding-top:12px;color:#5f6368">',
        '<div><strong>---------- Forwarded message ---------</strong></div>',
        `<div><strong>From:</strong> ${escapeForwardHeader(message.from)}</div>`,
        `<div><strong>Date:</strong> ${escapeForwardHeader(formatDate(message.date))}</div>`,
        `<div><strong>Subject:</strong> ${escapeForwardHeader(originalSubject)}</div>`,
        `<div><strong>To:</strong> ${escapeForwardHeader(message.to)}</div>`,
        '</div>',
        '<br>',
        originalBody,
      ].join('');
      const attachmentFiles = (await Promise.all(
        (message.attachments || [])
          .filter((attachment) => !attachment.inline)
          .map((attachment) => dataUrlToFile(message.id, attachment)),
      )).filter((file): file is File => Boolean(file));

      setForwardDraft({
        subject: forwardSubject,
        content: forwardedHeader,
        attachments: attachmentFiles,
      });
    } catch (error) {
      setMessageActionError(
        error instanceof Error ? error.message : '准备转发邮件失败，请稍后重试。',
      );
    }
  };

  const sanitizeForwardedEmailHtml = (html: string) => {
    if (typeof window === 'undefined') return '';

    const documentNode = new DOMParser().parseFromString(html, 'text/html');
    documentNode
      .querySelectorAll('script, iframe, object, embed, form, input, button, meta, base')
      .forEach((element) => element.remove());

    documentNode.querySelectorAll<HTMLElement>('*').forEach((element) => {
      Array.from(element.attributes).forEach((attribute) => {
        if (attribute.name.toLowerCase().startsWith('on')) {
          element.removeAttribute(attribute.name);
        }
      });

      const style = element.getAttribute('style');
      if (style) {
        element.setAttribute(
          'style',
          style
            .replace(/position\s*:\s*(fixed|sticky)/gi, 'position: static')
            .replace(/z-index\s*:[^;]+;?/gi, ''),
        );
      }
    });

    documentNode.querySelectorAll<HTMLAnchorElement>('a[href]').forEach((link) => {
      const href = link.getAttribute('href') || '';
      if (!/^(https?:|mailto:)/i.test(href)) {
        link.removeAttribute('href');
      } else {
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
      }
    });

    documentNode.querySelectorAll<HTMLImageElement>('img').forEach((image) => {
      const source = image.getAttribute('src') || '';
      if (!/^(https?:|data:image\/|blob:)/i.test(source)) {
        image.remove();
        return;
      }
      image.loading = 'lazy';
      image.referrerPolicy = 'no-referrer';
      image.style.maxWidth = '100%';
      image.style.height = 'auto';
    });

    return documentNode.body.innerHTML;
  };

  return (
    <div className="email-detail-container material-reading flex h-full min-h-0 flex-col overflow-hidden" data-composer-open={composerState === 'expanded'}>
      {/* 头部 */}
      <div className="material-toolbar flex items-center justify-between border-b border-border/55 px-4 py-3">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <Button
            variant="ghost"
            size="icon"
            onClick={onBack}
            className="h-9 w-9 rounded-lg hover:bg-white/70"
            aria-label="返回邮件目录"
            title="返回邮件目录"
          >
            <ArrowLeft className="w-4 h-4" />
          </Button>
          <div className="mobile-thread-heading min-w-0">
            <h2 className="truncate text-base font-semibold">{thread.subject || '(无主题)'}</h2>
            <Popover>
              <PopoverTrigger asChild>
                <Button variant="ghost" size="sm" className="h-6 px-1 text-xs text-muted-foreground">
                  <Users data-icon="inline-start" />
                  {mobile ? thread.messages.length : `${thread.messages.length} 封邮件 · 查看参与者（${threadParticipants.length}）`}
                  <span className="sr-only">查看邮件线程参与者</span>
                </Button>
              </PopoverTrigger>
              <PopoverContent align="start" className="flex w-96 max-w-[calc(100vw-1rem)] flex-col gap-3">
                <div>
                  <p className="text-sm font-medium">邮件线程参与者</p>
                  {mobile && <p className="mt-1 break-words text-sm">{thread.subject || '(无主题)'}</p>}
                  <p className="text-xs text-muted-foreground">根据{providerLabel}的发件人、收件人和抄送信息汇总。</p>
                </div>
                <div className="flex max-h-72 flex-col gap-2 overflow-y-auto">
                  {threadParticipants.map((participant) => (
                    <div key={participant.email} className="flex items-start justify-between gap-3 rounded-lg border px-3 py-2">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium">{participant.name || participant.email}</p>
                        <p className="truncate text-xs text-muted-foreground">{participant.email}</p>
                      </div>
                      <Badge variant={participant.role === 'creator' ? 'default' : 'secondary'}>
                        {participant.role === 'account'
                          ? '当前账号'
                          : participant.role === 'creator'
                            ? '飞书已匹配红人'
                            : '其他联系人'}
                      </Badge>
                    </div>
                  ))}
                </div>
              </PopoverContent>
            </Popover>
          </div>
        </div>
        {!mobile && <div className="flex items-center gap-1">
          <MailReminderButton thread={thread} mailAccount={mailAccount} ownEmail={ownEmail} contactName={creatorProfile?.channelName} disabled={replyActionsUnavailable} />
          <Button variant="ghost" size="icon" className="h-9 w-9 rounded-lg hover:bg-white/70">
            <MoreHorizontal className="w-4 h-4" />
          </Button>
        </div>}
      </div>

      {/* 飞书红人资料 */}
      {(creatorProfileLoading || creatorProfile || creatorProfileError) && (
        <div className="material-toolbar shrink-0 border-b border-border/55 px-4 py-3">
          {creatorProfileLoading ? (
            <div className="glass-control flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              正在匹配飞书红人资料...
            </div>
          ) : creatorProfile ? (
            <div className="mobile-mail-profile flex flex-col gap-2 rounded-xl border border-border/60 bg-white/82 px-3 py-2 shadow-[var(--glass-shadow-soft)]" data-expanded={mobileProfileExpanded}>
              {mobile && !mobileProfileExpanded ? <div className="mobile-mail-profile-compact flex min-w-0 items-center gap-2">
                <YouTubeChannelAvatar avatar={channelAvatar} label={channelAvatar.title || creatorProfile.channelName} size="xs" clickable={false} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13px] font-medium">{creatorProfile.channelName}</p>
                  <p className="truncate text-xs text-muted-foreground">{[creatorProfile.collaborationStatus, creatorProfile.hasReply].filter(Boolean).join(' · ')}</p>
                </div>
              </div> : <div className="mobile-mail-profile-summary flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                <div className="mobile-mail-profile-name flex min-w-[180px] items-center gap-2 font-medium">
                  <YouTubeChannelAvatar
                    avatar={channelAvatar}
                    label={channelAvatar.title || creatorProfile.channelName || 'YouTube 频道头像'}
                    size="sm"
                  />
                  <span className="truncate">{creatorProfile.channelName}</span>
                  {creatorYouTubeChannelUrl && (
                    <Button
                      asChild
                      variant="ghost"
                      size="icon"
                      className="size-7 shrink-0 rounded-md text-primary hover:bg-primary/10 hover:text-primary"
                    >
                      <a
                        href={creatorYouTubeChannelUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={`打开 ${creatorProfile.channelName} 的 YouTube 频道`}
                        title="打开 YouTube 频道"
                      >
                        <ExternalLink className="size-3.5" />
                      </a>
                    </Button>
                  )}
                </div>
                <span className="mobile-mail-profile-extra text-xs text-muted-foreground">
                  地区：<span className="text-foreground">{creatorProfile.region}</span>
                </span>
                <span className="mobile-mail-profile-extra text-xs text-muted-foreground">
                  平台：<span className="text-foreground">{creatorProfile.platform}</span>
                </span>
                <span className="mobile-mail-profile-extra text-xs text-muted-foreground">
                  粉丝数：<span className="text-foreground">{creatorProfile.followers}</span>
                </span>
                <span className="mobile-mail-profile-extra text-xs text-muted-foreground">
                  邮箱：<button
                    type="button"
                    title="点击复制邮箱"
                    aria-label={`复制邮箱 ${creatorProfile.email}`}
                    onClick={() => void copyCreatorEmail(creatorProfile.email)}
                    className="cursor-pointer select-text break-all rounded-sm text-blue-600 underline-offset-2 transition-colors duration-100 ease-out hover:text-blue-700 hover:underline active:text-blue-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 motion-reduce:transition-none"
                  >
                    {creatorProfile.email}
                  </button>
                </span>
                <Badge variant="secondary" className="h-5 rounded-md bg-white/80 px-2 text-[11px]">
                  {creatorProfile.collaborationStatus}
                </Badge>
                <Badge variant="outline" className="h-5 rounded-md border-white/65 bg-white/50 px-2 text-[11px]">
                  {creatorProfile.hasReply}
                </Badge>
              </div>}
              {mobile && <Button variant="ghost" size="sm" className="mobile-mail-profile-toggle" aria-expanded={mobileProfileExpanded} onClick={() => setMobileProfileExpanded((current) => !current)}>
                {mobileProfileExpanded ? '收起资料与操作' : '资料与操作'}<ChevronDown className={mobileProfileExpanded ? 'rotate-180' : ''} />
              </Button>}

              {feishuQuickActions.length > 0 && (
                <div className="mobile-mail-profile-extra flex flex-wrap items-center gap-2">
                  {feishuQuickActions.map((action) => (
                    <Button
                      key={action.id}
                      variant={pendingProfileAction?.id === action.id ? 'default' : 'outline'}
                      size="sm"
                      className="h-8 rounded-lg px-2 text-xs"
                      disabled={profileActionLoading}
                      onClick={() => {
                        setPendingProfileAction(action);
                        setProfileActionMessage('');
                      }}
                    >
                      <Database className="mr-1.5 h-3.5 w-3.5" />
                      {action.label}
                    </Button>
                  ))}
                </div>
              )}

              {pendingProfileAction && (
                <div className="mobile-mail-profile-extra rounded-lg border border-primary/20 bg-primary/5 px-3 py-2 text-xs shadow-sm">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="font-medium">准备写回飞书：{pendingProfileAction.label}</p>
                      <p className="mt-1 text-muted-foreground">{pendingProfileAction.description}</p>
                      <div className="mt-2 flex flex-wrap gap-2">
                        {(Object.entries(pendingProfileAction.fields) as Array<[FeishuFieldKey, string]>).map(([fieldKey, value]) => (
                          <span key={fieldKey} className="rounded-md bg-white/80 px-2 py-1">
                            {getQuickFieldLabel(fieldKey)} → {value}
                          </span>
                        ))}
                      </div>
                    </div>
                    <div className="flex shrink-0 gap-2">
                      <Button
                        size="sm"
                        className="h-8 rounded-lg px-2 text-xs"
                        disabled={profileActionLoading}
                        onClick={() => void executeProfileAction()}
                      >
                        {profileActionLoading ? (
                          <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Save className="mr-1.5 h-3.5 w-3.5" />
                        )}
                        确认写回
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-8 rounded-lg px-2 text-xs"
                        disabled={profileActionLoading}
                        onClick={() => setPendingProfileAction(null)}
                      >
                        取消
                      </Button>
                    </div>
                  </div>
                </div>
              )}

              {(profileActionMessage || profileActionLogs.length > 0) && (
                <div className="mobile-mail-profile-extra flex flex-wrap items-center gap-2 text-xs">
                  {profileActionMessage && (
                    <span className="inline-flex items-center gap-1 rounded-md bg-white/75 px-2 py-1">
                      {profileActionMessage.startsWith('写回失败') ? (
                        <XCircle className="h-3.5 w-3.5 text-destructive" />
                      ) : (
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                      )}
                      {profileActionMessage}
                    </span>
                  )}
                  {profileActionLogs.slice(0, 3).map((log) => (
                    <span key={log.id} className="rounded-md border border-white/65 bg-white/55 px-2 py-1 text-muted-foreground">
                      {log.status === 'synced' ? '成功' : '失败'} · {log.event.summary}
                    </span>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50/80 px-3 py-2 text-xs text-amber-700">
              <Database className="h-3.5 w-3.5" />
              {creatorProfileError}
            </div>
          )}
        </div>
      )}

      {messageActionError && (
        <div className="shrink-0 border-b border-destructive/15 bg-destructive/5 px-4 py-2 text-xs text-destructive">
          {messageActionError}
        </div>
      )}
      <div
        className="email-reply-workspace min-h-0 flex-1"
        data-expanded={composerState === 'expanded'}
      >
        <div className="min-h-0 min-w-0 overflow-hidden">
          <ScrollArea disableHorizontalScroll={mobile} className="h-full min-h-0">
        {thread.isPartial ? (
          <div className="mx-4 mt-3"><Alert role="status" variant={loadError ? 'destructive' : 'default'}><AlertDescription>
            {loadError ? `来信已显示，但完整会话读取失败：${loadError}。完整读取后可回复。`
              : '已先显示这封来信；历史邮件和附件仍在读取，完成后可回复。'}
            {loadError && onRetryLoad && <Button variant="outline" size="sm" className="ml-3" disabled={loading} onClick={onRetryLoad}>重新读取</Button>}
          </AlertDescription></Alert></div>
        ) : null}
        {loading && !thread.isPartial ? (
          <div className="flex min-h-[320px] items-center justify-center p-6">
            <div className="w-full max-w-2xl rounded-xl border border-border/55 bg-white/82 p-6 shadow-sm">
              <div className="mb-5 flex items-center gap-2 text-sm font-medium text-primary">
                <Loader2 className="h-4 w-4 animate-spin" />
                正在读取邮件正文…
              </div>
              <div className="space-y-3" aria-hidden="true">
                <div className="h-4 w-2/5 animate-pulse rounded bg-muted/70" />
                <div className="h-3 w-full animate-pulse rounded bg-muted/55" />
                <div className="h-3 w-11/12 animate-pulse rounded bg-muted/55" />
                <div className="h-3 w-4/5 animate-pulse rounded bg-muted/55" />
                <div className="h-24 w-full animate-pulse rounded-lg bg-muted/45" />
              </div>
            </div>
          </div>
        ) : loadError && !thread.isPartial ? (
          <div className="flex min-h-[320px] items-center justify-center p-6">
            <div className="max-w-lg rounded-xl border border-destructive/20 bg-destructive/5 p-5 text-center">
              <XCircle className="mx-auto mb-2 h-5 w-5 text-destructive" />
              <p className="font-medium text-destructive">邮件正文暂时读取失败</p>
              <p className="mt-1 text-sm text-muted-foreground">{loadError}</p>
              {onRetryLoad ? <Button variant="outline" size="sm" className="mt-3" disabled={loading} onClick={onRetryLoad}>重新读取</Button>
                : <p className="mt-3 text-xs text-muted-foreground">返回列表后重新点击这封邮件即可重试。</p>}
            </div>
          </div>
        ) : (
        <div className="mobile-mail-message-list space-y-4 p-4">
          {thread.loadWarning && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
              {thread.loadWarning}
            </div>
          )}
          {displayMessages.map((message, index) => {
            const sender = getDisplayEmail(message.from);
            const translation = getScopedTranslation(message);
            const isShowingTranslation = showingTranslationIds.has(message.id) && Boolean(translation);
            const visibleTranslationText = streamingTranslations[message.id]
              || translation?.translatedText
              || (translatingIds.has(message.id) || translatingQuotedIds.has(message.id)
                ? '正在等待首段译文…'
                : '');
            const isExpanded = expandedMessages.has(message.id);
            const isNewest = index === 0;
            const isReplyTarget = replyTarget?.messageId === message.id;
            const isDraft = message.labels.includes('DRAFT');
            // Keep inline files accessible too, especially in text-only translations.
            const visibleAttachments = message.attachments || [];
            const displayBody = repairTextEncoding(message.body);
            const displayHtmlBody = message.htmlBody ? repairTextEncoding(message.htmlBody) : '';
            const sanitizedDisplayHtml = sanitizedDisplayHtmlByMessageId.get(message.id)
              || { html: '', blockedRemoteResourceCount: 0 };
            const sourceLanguage = messageLanguageLabels.get(message.id) || '';
            const isCreatorSender = creatorProfile
              ? normalizeEmail(sender.email) === normalizeEmail(creatorProfile.email)
              : false;
            const senderAvatar = isCreatorSender ? channelAvatar : { status: 'idle' as const };
            const messageAddresses = <div className="flex flex-col gap-1">
              <p><span className="text-muted-foreground">发件人：</span>{message.from || '未显示'}</p>
              <p><span className="text-muted-foreground">收件人：</span>{message.to || '未显示'}</p>
              {message.cc ? <p><span className="text-muted-foreground">抄送：</span>{message.cc}</p> : null}
              {message.bcc ? <p><span className="text-muted-foreground">密送：</span>{message.bcc}</p> : null}
              {message.replyTo ? <p><span className="text-muted-foreground">Reply-To：</span>{message.replyTo}</p> : null}
            </div>;

            return (
              <div key={message.id} className="space-y-3">
                {/* 邮件卡片：正文使用浏览器原生光标，只有邮件头负责展开/收起。 */}
                <div
                  className={`
                    mobile-mail-message cursor-auto rounded-xl border p-4 shadow-[var(--glass-shadow-soft)] transition-[background-color,border-color,box-shadow] duration-200
                    ${isReplyTarget
                      ? 'border-primary/60 bg-primary/[0.07] ring-2 ring-primary/10'
                      : isNewest
                        ? 'border-primary/22 bg-primary/[0.045]'
                        : 'border-border/55 bg-white/92'}
                  `}
                  data-expanded={isExpanded}
                >
                  <div
                    className="mobile-mail-message-heading flex cursor-pointer items-start justify-between gap-4"
                    onClick={() => toggleMessage(message.id)}
                  >
                    <div className="flex min-w-0 items-start gap-3">
                      {/* 头像 */}
                      <YouTubeChannelAvatar
                        avatar={senderAvatar}
                        fallback={sender.name}
                        label={isCreatorSender
                          ? channelAvatar.title || creatorProfile?.channelName || sender.name
                          : sender.name}
                      />
                      
                      {/* 发件人信息 */}
                      <div className="min-w-0">
                        <div className="mb-0.5 flex flex-wrap items-center gap-2">
                          <span className="mobile-mail-sender-name font-medium" title={sender.name}>{sender.name}</span>
                          {mobile && isReplyTarget && <Badge variant="default" className="mobile-reply-anchor-badge">回复依据</Badge>}
                          <span className="mobile-mail-sender-address text-xs text-muted-foreground">&lt;{sender.email}&gt;</span>
                          {isDraft ? (
                            <Badge
                              variant="outline"
                              className="border-amber-200 bg-amber-50 text-amber-700"
                              aria-label="邮件草稿，尚未发送"
                              title="邮件草稿，尚未发送"
                            >
                              草稿
                            </Badge>
                          ) : null}
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                          <span>{mobile ? new Date(message.date).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) : formatDate(message.date)}</span>
                          {mobile && <span className="mobile-mail-language">{isShowingTranslation ? '中文译文' : `${sourceLanguage || '语言待确认'}原文`}</span>}
                          <span className="mobile-mail-recipient-summary">·</span>
                          <span className="mobile-mail-recipient-summary">{formatGmailRecipientSummary(message)}</span>
                          {/^(fwd?|转发):/i.test(message.subject || '') && <Badge variant="outline">已转发</Badge>}
                          {!mobile && isReplyTarget && <Badge variant="default">当前回复依据</Badge>}
                        </div>
                      </div>
                    </div>

                    <div className="mobile-mail-message-actions flex flex-shrink-0 items-center gap-2">
                      {mobile ? <>
                        <Button variant="ghost" size="icon" aria-label={isShowingTranslation ? '显示原文' : '翻译成中文'} disabled={translatingIds.has(message.id)} onClick={(event) => { event.stopPropagation(); handleTranslate(message); }}>
                          {translatingIds.has(message.id) ? <Loader2 className="h-4 w-4 animate-spin" /> : <Languages className="h-4 w-4 text-primary" />}
                        </Button>
                        <Popover>
                          <PopoverTrigger asChild><Button variant="ghost" size="icon" className="mobile-message-more" aria-label={`邮件详情与操作：${sender.name}`} onClick={(event) => event.stopPropagation()}><MoreHorizontal className="h-4 w-4" /></Button></PopoverTrigger>
                          <PopoverContent align="end" className="mobile-message-menu flex w-80 flex-col gap-2 text-xs [overflow-wrap:anywhere]" onClick={(event) => event.stopPropagation()}>
                            <p className="text-sm font-semibold">邮件详情与操作</p>
                            <MailReminderButton thread={thread} mailAccount={mailAccount} ownEmail={ownEmail} contactName={creatorProfile?.channelName} menu disabled={replyActionsUnavailable} />
                            <p className="text-muted-foreground">{message.subject || thread.subject}</p>
                            <p className="text-muted-foreground">{formatDate(message.date)}</p>
                            <details className="mobile-mail-addresses rounded-lg border bg-muted/25 px-3 py-2">
                              <summary className="mobile-mail-addresses-toggle">完整收发信息</summary>{messageAddresses}
                            </details>
                            <Button variant="ghost" className="justify-start" disabled={replyActionsUnavailable} onClick={() => handleForward(message)}><Forward />转发这封邮件</Button>
                            <Button variant="ghost" className="justify-start" disabled={replyActionsUnavailable || changingReadStateId !== null} onClick={() => toggleMessageReadState(message)}>
                              {changingReadStateId === message.id ? <Loader2 className="animate-spin" /> : <Mail />}{message.isRead ? '标记为未读' : '标记为已读'}
                            </Button>
                            <Button variant="ghost" className="justify-start" onClick={() => copyToClipboard(displayBody)}><Copy />复制正文</Button>
                            <Button variant="ghost" className="justify-start" aria-expanded={isExpanded} onClick={() => toggleMessage(message.id)}><ChevronDown />{isExpanded ? '收起正文' : '展开正文'}</Button>
                            <Button variant="ghost" className="justify-start" disabled={translatingIds.has(message.id)} onClick={() => handleTranslate(message)}><Languages />{isShowingTranslation ? '恢复原文' : '翻译成中文'}</Button>
                            <Button variant="ghost" className="justify-start" disabled={replyActionsUnavailable || isReplyTarget} aria-pressed={isReplyTarget} onClick={() => selectReplyAnchor(message)}><CornerUpLeft />{isReplyTarget ? '已选为回复依据' : '回复此邮件'}</Button>
                            {visibleAttachments.length > 0 && <Button variant="ghost" className="justify-start" onClick={() => {
                              setExpandedMessages((current) => new Set(current).add(message.id));
                              requestAnimationFrame(() => document.getElementById(`attachments-${message.id}`)?.scrollIntoView({ block: 'nearest' }));
                            }}><Paperclip />附件（{visibleAttachments.length}）</Button>}
                          </PopoverContent>
                        </Popover>
                      </> : <>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-9 w-9 rounded-lg hover:bg-white/70"
                        title="转发这封邮件"
                        disabled={replyActionsUnavailable}
                        onClick={(event) => {
                          event.stopPropagation();
                          handleForward(message);
                        }}
                      >
                        <Forward className="h-4 w-4" />
                        <span className="sr-only">转发这封邮件</span>
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-9 w-9 rounded-lg hover:bg-white/70"
                        title={message.isRead ? '\u6807\u8bb0\u4e3a\u672a\u8bfb' : '\u6807\u8bb0\u4e3a\u5df2\u8bfb'}
                        disabled={replyActionsUnavailable || changingReadStateId !== null}
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleMessageReadState(message);
                        }}
                      >
                        {changingReadStateId === message.id ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : message.isRead ? (
                          <Mail className="h-4 w-4" />
                        ) : (
                          <MailOpen className="h-4 w-4 text-primary" />
                        )}
                        <span className="sr-only">
                          {message.isRead ? '\u6807\u8bb0\u4e3a\u672a\u8bfb' : '\u6807\u8bb0\u4e3a\u5df2\u8bfb'}
                        </span>
                      </Button>
                      {visibleAttachments.length > 0 && (
                        <Button variant="outline" size="sm" onClick={(event) => {
                          event.stopPropagation();
                          setExpandedMessages((current) => new Set(current).add(message.id));
                          requestAnimationFrame(() => document.getElementById(`attachments-${message.id}`)?.scrollIntoView({ block: 'nearest' }));
                        }}>
                          <Paperclip data-icon="inline-start" />附件（{visibleAttachments.length}）
                        </Button>
                      )}
                      <Button 
                        variant="ghost" 
                        size="icon" 
                        className="h-9 w-9 rounded-lg hover:bg-white/70"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleTranslate(message);
                        }}
                        disabled={translatingIds.has(message.id)}
                        title={isShowingTranslation ? '显示原文' : '翻译成中文'}
                      >
                        {translatingIds.has(message.id) ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : isShowingTranslation ? (
                          <Languages className="h-4 w-4 text-primary" />
                        ) : (
                          <Globe className="h-4 w-4" />
                        )}
                      </Button>
                      <ChevronDown className={`w-4 h-4 transition-transform ${isExpanded ? 'rotate-180' : ''}`} />
                      </>}
                    </div>
                  </div>

                  {/* 展开的邮件内容 */}
                  {isExpanded && (
                    <div className="mt-4 space-y-4">
                      {!mobile && <div className="flex items-center justify-between">
                        <div className="flex items-center gap-1.5">
                          <Badge variant="outline" className="text-xs">
                            {isShowingTranslation ? '中文翻译' : '原文'}
                          </Badge>
                          <Badge variant="secondary" className="bg-white/80 text-xs font-normal text-slate-600">
                            {sourceLanguage ? `原文：${sourceLanguage}` : '原文语言：待确认'}
                          </Badge>
                        </div>
                      </div>}

                      {!mobile && <details className="mobile-mail-addresses rounded-lg border bg-muted/25 px-3 py-2 text-xs" open>
                        <summary className="mobile-mail-addresses-toggle">完整收发信息</summary>
                        {messageAddresses}
                      </details>}

                      {visibleAttachments.length > 0 && (
                        <MailAttachmentGallery
                          key={JSON.stringify([translationAccountScope, mailScope, thread.id, message.id])}
                          messageId={message.id}
                          attachments={visibleAttachments}
                          loadData={loadAttachmentDataUrl}
                          downloadingIds={downloadingAttachmentIds}
                          onDownload={handleDownloadAttachment}
                        />
                      )}

                      {translatingIds.has(message.id) && !isShowingTranslation ? (
                        <div className="flex items-center gap-2 rounded-lg border border-blue-100 bg-blue-50/80 px-3 py-2 text-xs text-blue-700">
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          正在准备中文，完成后会自动显示，无需再次点击。
                        </div>
                      ) : null}

                      {translateErrors[message.id] && !isShowingTranslation ? (
                        <div className="flex items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50/80 px-3 py-2 text-xs text-red-700">
                          <span>中文翻译失败：{translateErrors[message.id]}</span>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-7 shrink-0 border-red-200 bg-white px-2 text-xs text-red-700"
                            onClick={() => void ensureTranslation(message)}
                          >
                            重试
                          </Button>
                        </div>
                      ) : null}

                      {isShowingTranslation && visibleTranslationText ? (
                        <div className="prose prose-sm max-w-none">
                          <pre className="max-w-full whitespace-pre-wrap break-words rounded-lg border border-blue-100 bg-blue-50/80 p-4 font-sans text-sm">
                            {visibleTranslationText}
                          </pre>
                          {translationProgress[message.id] && (
                            <p className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
                              <Loader2 className="h-3 w-3 animate-spin" />
                              {translationProgress[message.id]}
                            </p>
                          )}
                          {translation && hasQuotedHistory(message) && !hasCompletedQuotedTranslation(translation.translatedText) && (
                            <div className="mt-3 flex items-center justify-between gap-3 rounded-lg border border-blue-100 bg-white/70 px-3 py-2">
                              <p className="text-xs text-muted-foreground">
                                检测到这封邮件包含引用历史，默认先翻译当前邮件。
                              </p>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                className="h-8 shrink-0 rounded-lg bg-white"
                                disabled={translatingQuotedIds.has(message.id)}
                                onClick={() => handleTranslateQuotedHistory(message)}
                              >
                                {translatingQuotedIds.has(message.id) ? (
                                  <>
                                    <Loader2 className="mr-1 h-3 w-3 animate-spin" />
                                    翻译中
                                  </>
                                ) : (
                                  '继续翻译引用历史'
                                )}
                              </Button>
                            </div>
                          )}
                        </div>
                      ) : displayHtmlBody ? (
                        <div className="space-y-2">
                          {sanitizedDisplayHtml.blockedRemoteResourceCount > 0 ? (
                            <div className="flex flex-col gap-3 rounded-lg border border-amber-200 bg-amber-50/90 px-3 py-2.5 text-amber-900 sm:flex-row sm:items-center sm:justify-between">
                              <p className="flex items-start gap-2 text-xs leading-5">
                                <ImageOff className="mt-0.5 h-4 w-4 shrink-0" />
                                <span>为避免把你在看板中的查看计为对方打开，已阻止这封已发送邮件的远程图片。</span>
                              </p>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                className="h-8 shrink-0 border-amber-300 bg-white/85 px-3 text-xs text-amber-900 hover:bg-white"
                                onClick={() => setRemoteContentPermission((current) => {
                                  const nextMessageIds = current.scope === remoteContentPermissionScope
                                    ? new Set(current.messageIds)
                                    : new Set<string>();
                                  nextMessageIds.add(message.id);
                                  return {
                                    scope: remoteContentPermissionScope,
                                    messageIds: nextMessageIds,
                                  };
                                })}
                              >
                                显示远程图片（可能触发邮件追踪）
                              </Button>
                            </div>
                          ) : null}
                          <IsolatedEmailBody
                            mobile={mobile}
                            messageIdentity={JSON.stringify([translationAccountScope, mailScope, thread.id, message.id])}
                            html={sanitizedDisplayHtml.html}
                            plainText={displayBody}
                            title={message.subject || thread.subject}
                            blockRemoteContent={shouldBlockRemoteEmailContent(
                              message.labels,
                              remoteContentPermission.scope === remoteContentPermissionScope
                                && remoteContentPermission.messageIds.has(message.id),
                            )}
                          />
                        </div>
                      ) : (
                        <div className="prose prose-sm max-w-none">
                          <pre className="max-w-full whitespace-pre-wrap break-words rounded-lg border border-border/55 bg-white p-4 font-sans text-sm leading-relaxed">
                            {displayBody}
                          </pre>
                        </div>
                      )}


                      {/* 操作按钮 */}
                      {!mobile && <div className="mobile-mail-message-footer flex items-center gap-2 pt-2">
                        <Button
                          size="sm"
                          variant={isReplyTarget ? 'secondary' : 'outline'}
                          className={isReplyTarget
                            ? 'h-8 rounded-lg border-primary/20 bg-primary/10 text-primary'
                            : 'h-8 rounded-lg bg-white/75'}
                          disabled={replyActionsUnavailable || isReplyTarget}
                          aria-pressed={isReplyTarget}
                          onClick={(event) => {
                            event.stopPropagation();
                            selectReplyAnchor(message);
                          }}
                        >
                          <CornerUpLeft data-icon="inline-start" />
                          {isReplyTarget ? '已选为回复依据' : '回复此邮件'}
                        </Button>
                        <Button 
                          size="sm" 
                          variant="outline" 
                          className="h-8 rounded-lg bg-white/75"
                          onClick={() => copyToClipboard(displayBody)}
                        >
                          <Copy className="w-3 h-3 mr-1" />
                          复制
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-8 rounded-lg bg-white/75"
                          onClick={() => handleTranslate(message)}
                          disabled={translatingIds.has(message.id)}
                        >
                          {translatingIds.has(message.id) ? (
                            <>
                              <Loader2 className="mr-1 h-3 w-3 animate-spin" />
                              翻译中...
                            </>
                          ) : (
                            <>
                              <Languages className="mr-1 h-3 w-3" />
                              {isShowingTranslation ? '恢复原文' : '翻译成中文'}
                            </>
                          )}
                        </Button>
                      </div>}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
        )}
          </ScrollArea>
        </div>

        {/* 回复区域：关闭时为底部入口，展开时为右侧或下方独立工作区。 */}
        <div className="email-reply-composer min-h-0 min-w-0 overflow-hidden bg-white">
          {composerState === 'closed' ? (
            <div className="mobile-reply-entry material-toolbar flex items-center justify-center gap-3 border-t border-border/55 p-4">
              <Button
                variant="outline"
                className="h-10 flex-1 rounded-lg bg-white/80"
                disabled={replyActionsUnavailable || !replyTarget}
                onClick={() => openReplyComposer('compose')}
              >
                <Reply data-icon="inline-start" />
                手动回复
              </Button>
              <Button
                variant="outline"
                className="h-10 flex-1 rounded-lg border-primary/25 bg-primary/5 text-primary hover:bg-primary/10"
                disabled={replyActionsUnavailable || !replyTarget}
                onClick={() => openReplyComposer('template')}
              >
                <FileText data-icon="inline-start" />
                AI 模板起草
              </Button>
              <Button
                className="h-10 flex-1 rounded-lg shadow-apple"
                disabled={replyActionsUnavailable || !replyTarget}
                onClick={() => openReplyComposer('ai')}
              >
                <Sparkles data-icon="inline-start" />
                AI 辅助回复
              </Button>
              {mobile && <Button variant="outline" size="icon" className="mobile-docked-assistant shrink-0" aria-label="打开 AI 记录助手" title="AI 记录助手" onClick={() => openAssistant?.()}><Bot className="h-4 w-4" /></Button>}
            </div>
          ) : null}

          <div
            className={composerState === 'expanded' ? 'flex h-full min-h-0 min-w-0 max-w-full flex-col overflow-x-clip' : 'hidden'}
            aria-hidden={composerState !== 'expanded'}
          >
            <div className="mobile-reply-heading flex h-14 shrink-0 items-center gap-3 border-b border-border/55 px-4">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                <ActiveReplyModeIcon className="size-4" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold">{REPLY_MODE_META[replyMode].label}</p>
                <p className="truncate text-xs text-muted-foreground">{REPLY_MODE_META[replyMode].description}</p>
              </div>
              <Button
                variant="ghost"
                size="icon"
                className="size-8"
                title="收起回复区域，当前输入会保留"
                aria-label="收起回复区域，当前输入会保留"
                onClick={() => setComposerState('closed')}
              >
                <X />
              </Button>
            </div>

            <Tabs
              value={replyMode}
              onValueChange={(value) => openReplyComposer(value as ReplyMode)}
              className="shrink-0 gap-0 border-b border-border/55 bg-muted/20 p-2"
            >
              <TabsList className="mail-reply-mode-tabs grid h-10 w-full grid-cols-3">
                <TabsTrigger value="compose">手动回复</TabsTrigger>
                <TabsTrigger value="template">AI 模板起草</TabsTrigger>
                <TabsTrigger value="ai">AI 辅助回复</TabsTrigger>
              </TabsList>
            </Tabs>

            {replyTarget ? (
              <GmailReplyTargetBar
                target={replyTarget}
                ownEmail={ownEmail}
                onRecipientChange={updateReplyRecipient}
                onChooseMessage={chooseAnotherReplyAnchor}
                compact
              />
            ) : null}

            <div className="relative min-h-0 min-w-0 max-w-full flex-1 overflow-hidden overflow-x-clip">
              {visitedReplyModes.has('compose') ? (
                <div className={replyMode === 'compose' ? 'absolute inset-0 flex min-h-0 min-w-0 max-w-full flex-col overflow-x-clip' : 'hidden'}>
                  <EmailComposer
                    key={`${mailScope}-${thread.id}-compose-${replyTarget?.messageId || 'default'}`}
                    thread={thread}
                    replyTarget={replyTarget}
                    mode="compose"
                    avatarUrl={creatorChannelAvatarUrl}
                    mailAccount={mailAccount}
                    onClose={() => setComposerState('closed')}
                    initialMessage={savedReplyDraft}
                    onDraftSaved={setSavedReplyDraft}
                    embedded
                  />
                </div>
              ) : null}

              {visitedReplyModes.has('template') ? (
                <div className={replyMode === 'template' ? 'absolute inset-0 flex min-h-0 min-w-0 max-w-full flex-col overflow-x-clip' : 'hidden'}>
                  <AITemplateReplyComposer
                    key={`template-${mailScope}-${thread.id}-${replyTarget?.messageId || 'default'}`}
                    thread={thread}
                    replyTarget={replyTarget}
                    avatarUrl={creatorChannelAvatarUrl}
                    mailAccount={mailAccount}
                    onClose={() => setComposerState('closed')}
                    onDraftSaved={setSavedReplyDraft}
                    restoreTaskId={openComposerRequest?.taskId}
                    autoRetryRequest={openComposerRequest?.retryRequested && openComposerRequest.taskId
                      ? { taskId: openComposerRequest.taskId, retryInput: openComposerRequest.retryInput }
                      : undefined}
                    embedded
                  />
                </div>
              ) : null}

              {visitedReplyModes.has('ai') ? (
                <div className={replyMode === 'ai' ? 'absolute inset-0 flex min-h-0 min-w-0 max-w-full flex-col overflow-x-clip' : 'hidden'}>
                  <EmailComposer
                    key={JSON.stringify([mailScope, thread.id, 'ai', replyTarget?.messageId, replyTarget?.recipientEmail, replyTarget?.subject, replyTarget?.message?.body])}
                    thread={thread}
                    replyTarget={replyTarget}
                    mode="ai"
                    avatarUrl={creatorChannelAvatarUrl}
                    mailAccount={mailAccount}
                    onClose={() => setComposerState('closed')}
                    onDraftSaved={setSavedReplyDraft}
                    restoreTaskId={openComposerRequest?.taskId}
                    autoRetryRequest={openComposerRequest?.retryRequested && openComposerRequest.taskId
                      ? { taskId: openComposerRequest.taskId, retryInput: openComposerRequest.retryInput }
                      : undefined}
                    embedded
                  />
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </div>
      <NewEmailComposer
        open={Boolean(forwardDraft)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setForwardDraft(null);
        }}
        title="转发邮件"
        description="填写新的收件人后转发这封邮件"
        initialSubject={forwardDraft?.subject || ''}
        initialContent={forwardDraft?.content || ''}
        initialAttachments={forwardDraft?.attachments || []}
        mailAccount={mailAccount}
      />
    </div>
  );
}
