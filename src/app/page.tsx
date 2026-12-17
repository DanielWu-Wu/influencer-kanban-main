'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import dynamic from 'next/dynamic';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';
import { useSettings } from '@/lib/data';
import {
  LayoutDashboard,
  Users,
  Bell,
  Settings,
  CalendarDays,
  CheckSquare,
  ExternalLink,
  FileSpreadsheet,
  Menu,
  Sparkles,
  Inbox,
  MessageSquareText,
  FilePenLine,
  LogOut,
  LoaderCircle,
  UserPlus,
  PanelLeftClose,
  PanelLeftOpen,
  ShieldCheck,
  TriangleAlert,
} from 'lucide-react';
import {
  useInfluencers,
  useEmailTemplates,
  useReminders,
  useTodos,
  useCalendarEvents,
} from '@/lib/data';
import { TodoBoard } from '@/components/todo-board';
import type { GmailThreadOpenRequest } from '@/components/gmail-page';
import { MailAccountSwitcher } from '@/components/mail-account-switcher';
import { useMailAccounts } from '@/components/mail-account-provider';
import type { TencentExmailOpenRequest } from '@/components/tencent-exmail-page';
import { buildDailyMailPreview } from '@/lib/daily-mail-preview';
import type { DailyGmailTodo } from '@/lib/use-daily-gmail-todos';
import type { CreatorProspectingOpenRequest } from '@/components/creator-prospecting-page';
import { useAuth } from '@/components/auth-provider';
import { useDailyGmailTodos } from '@/lib/use-daily-gmail-todos';
import { useCooperationCalendarEvents } from '@/lib/use-cooperation-calendar-events';
import { scopedLocalStorageKey } from '@/lib/account-cache-scope';
import {
  clearDashboardNavigationIntent,
  getDashboardNavigationIntent,
} from '@/lib/dashboard-navigation';
import { EmailGenerationProgress } from '@/components/email-generation-progress';
import {
  EMAIL_GENERATION_TASK_OPEN_EVENT,
  type EmailGenerationTaskNavigation,
} from '@/lib/email-generation-tasks';
import { AppUpdateNotice } from '@/components/app-update-notice';
import { useMailTranslationPrefetch } from '@/lib/use-gmail-translation-prefetch';
import { useInboxNewMail } from '@/lib/use-inbox-new-mail';
import { toast } from 'sonner';
import { AccountSection, useUserDataStore } from '@/components/user-data-provider';
import { USER_DATA_KEYS } from '@/lib/account-data-keys';
import { parseMailAccountBindings } from '@/lib/mail-account-bindings';
import { isUsableReminderConversation } from '@/lib/project-reminders';
import { resolveMailReminderOpenSource } from '@/lib/mail-reminders';
import type { TodoItem } from '@/lib/types';

function loading() {
  return <div role="status" className="flex h-full items-center justify-center gap-2 text-sm text-muted-foreground">
    <LoaderCircle className="size-4 animate-spin" />正在加载…
  </div>;
}

const CreatorProspectingPage = dynamic(() => import('@/components/creator-prospecting-page').then(m => m.CreatorProspectingPage), { loading });
const CooperationProjectsPage = dynamic(() => import('@/components/cooperation-projects-page').then(m => m.CooperationProjectsPage), { loading });
const SettingsPanel = dynamic(() => import('@/components/settings-panel').then(m => m.SettingsPanel), { loading });
const AdminAccountsPanel = dynamic(() => import('@/components/admin-accounts-panel').then(m => m.AdminAccountsPanel), { loading });
const WorkCalendar = dynamic(() => import('@/components/work-calendar').then(m => m.WorkCalendar), { loading });
const EmailTemplateManager = dynamic(() => import('@/components/email-template-manager').then(m => m.EmailTemplateManager), { loading });
const ReminderPanel = dynamic(() => import('@/components/reminder-panel').then(m => m.ReminderPanel), { loading });
const PromptManager = dynamic(() => import('@/components/prompt-manager'), { loading });
const GmailPage = dynamic(() => import('@/components/gmail-page').then(m => m.GmailPage), { loading });
const TencentExmailPage = dynamic(() => import('@/components/tencent-exmail-page').then(m => m.TencentExmailPage), { loading });

type View = 'kanban' | 'list' | 'email' | 'reminders' | 'settings' | 'accounts' | 'todo' | 'calendar' | 'prospecting' | 'gmail' | 'prompts' | 'draft-prompts';

const label = {
  appShort: '\u7ea2\u4eba\u63a8\u5e7f',
  appFull: 'YouTube \u7ea2\u4eba\u63a8\u5e7f\u770b\u677f',
  dailyWork: '\u6bcf\u65e5\u5de5\u4f5c',
  influencerManage: '\u7ea2\u4eba\u7ba1\u7406',
  tools: '\u5de5\u5177',
  todo: '\u6bcf\u65e5\u5f85\u529e',
  calendar: '\u5de5\u4f5c\u65e5\u5386',
  prospecting: '\u7ea2\u4eba\u5f00\u53d1\u53f0',
  gmail: '\u90ae\u7bb1',
  kanban: '\u5408\u4f5c\u9879\u76ee',
  list: '\u7ea2\u4eba\u5217\u8868',
  emailTemplates: '\u90ae\u4ef6\u6a21\u677f',
  reminders: '\u8ddf\u8fdb\u63d0\u9192',
  settings: '\u8bbe\u7f6e',
  prompts: 'AI \u7cfb\u7edf\u529f\u80fd\u63d0\u793a\u8bcd',
  draftPrompts: 'AI \u8d77\u8349\u90ae\u4ef6\u63d0\u793a\u8bcd',
  accounts: '\u8d26\u53f7\u7ba1\u7406',
  search: '\u641c\u7d22\u9891\u9053\u540d\u79f0\u6216\u90ae\u7bb1...',
  allCountries: '\u5168\u90e8\u56fd\u5bb6',
  followUps: '\u8ddf\u8fdb',
  feishuTitle: '\u98de\u4e66\u591a\u7ef4\u8868\u683c',
  feishuDesc: '\u76f4\u63a5\u5728\u591a\u7ef4\u8868\u683c\u4e2d\u6dfb\u52a0\u548c\u7ba1\u7406\u7ea2\u4eba\u6570\u636e',
  openNewWindow: '\u65b0\u7a97\u53e3',
  feishuEmptyTitle: '\u8fde\u63a5\u98de\u4e66\u591a\u7ef4\u8868\u683c',
  feishuEmptyDesc: '\u5728\u8bbe\u7f6e\u4e2d\u586b\u5165\u98de\u4e66\u8868\u683c\u94fe\u63a5\uff0c\u5c31\u53ef\u4ee5\u5728\u8fd9\u91cc\u67e5\u770b\u5916\u90e8\u6570\u636e\u3002',
  goSettings: '\u53bb\u8bbe\u7f6e',
};

const NAV_ITEMS: Array<{
  id: View;
  label: string;
  icon: typeof LayoutDashboard;
  group: string;
  adminOnly?: boolean;
}> = [
  { id: 'todo', label: label.todo, icon: CheckSquare, group: label.dailyWork },
  { id: 'calendar', label: label.calendar, icon: CalendarDays, group: label.dailyWork },
  { id: 'prospecting', label: label.prospecting, icon: UserPlus, group: label.dailyWork },
  { id: 'gmail', label: label.gmail, icon: Inbox, group: label.dailyWork },
  { id: 'kanban', label: label.kanban, icon: LayoutDashboard, group: label.influencerManage },
  { id: 'list', label: label.list, icon: Users, group: label.influencerManage },
  { id: 'reminders', label: label.reminders, icon: Bell, group: label.influencerManage },
  { id: 'settings', label: label.settings, icon: Settings, group: label.tools },
  { id: 'prompts', label: label.prompts, icon: MessageSquareText, group: label.tools },
  { id: 'draft-prompts', label: label.draftPrompts, icon: FilePenLine, group: label.tools },
  { id: 'accounts', label: label.accounts, icon: ShieldCheck, group: label.tools, adminOnly: true },
];

const SIDEBAR_COLLAPSED_STORAGE_KEY = 'influencer-board-sidebar-collapsed';
const EMPTY_FEISHU_MAPPING = {};

export default function DashboardPage() {
  const router = useRouter();
  const {
    user,
    account,
    accountIssue,
    loading: authLoading,
    configured,
    refreshAccount,
    signOut,
  } = useAuth();
  const [currentView, setCurrentView] = useState<View>('todo');
  const [gmailHasMounted, setGmailHasMounted] = useState(false);
  const [gmailThreadOpenRequest, setGmailThreadOpenRequest] = useState<GmailThreadOpenRequest>();
  const [tencentMessageOpenRequest, setTencentMessageOpenRequest] = useState<TencentExmailOpenRequest>();
  const [prospectingHasMounted, setProspectingHasMounted] = useState(false);
  const [prospectingOpenRequest, setProspectingOpenRequest] = useState<CreatorProspectingOpenRequest>();
  const [cooperationHasMounted, setCooperationHasMounted] = useState(false);
  const [influencerListHasMounted, setInfluencerListHasMounted] = useState(false);
  const [openCooperationProjectId, setOpenCooperationProjectId] = useState<string>();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [accountRetrying, setAccountRetrying] = useState(false);
  const navigationIntentHandledRef = useRef(false);

  useEffect(() => {
    if (!authLoading && configured && !user) {
      router.replace('/login');
      return;
    }
    if (
      !authLoading
      && configured
      && user
      && !account
      && accountIssue?.kind === 'unavailable'
    ) {
      return;
    }
    if (!authLoading && configured && user && (!account || account.status === 'disabled')) {
      const reason = account?.status === 'disabled' || accountIssue?.code === 'ACCOUNT_DISABLED'
        ? 'disabled'
        : accountIssue?.code === 'ACCOUNT_NOT_PROVISIONED'
          ? 'not_provisioned'
          : 'session_invalid';
      void signOut().finally(() => router.replace(`/login?account_error=${reason}`));
      return;
    }
    if (!authLoading && account?.mustChangePassword) {
      router.replace('/change-password');
    }
  }, [account, accountIssue, authLoading, configured, router, signOut, user]);

  useEffect(() => {
    if (navigationIntentHandledRef.current || authLoading) return;
    if (configured && (!user || !account || account.status !== 'active' || account.mustChangePassword)) return;
    navigationIntentHandledRef.current = true;
    const intent = getDashboardNavigationIntent(window.location.search);
    if (intent) setCurrentView(intent);
  }, [account, authLoading, configured, user]);

  const changeView = useCallback((nextView: View) => {
    const cleanUrl = clearDashboardNavigationIntent(window.location.href);
    if (cleanUrl !== `${window.location.pathname}${window.location.search}${window.location.hash}`) {
      window.history.replaceState(window.history.state, '', cleanUrl);
    }
    setCurrentView(nextView);
  }, []);

  useEffect(() => {
    if (currentView === 'gmail') setGmailHasMounted(true);
    if (currentView === 'prospecting') setProspectingHasMounted(true);
    if (currentView === 'kanban') setCooperationHasMounted(true);
    if (currentView === 'list') setInfluencerListHasMounted(true);
  }, [currentView]);

  useEffect(() => {
    setSidebarCollapsed(window.localStorage.getItem(scopedLocalStorageKey(SIDEBAR_COLLAPSED_STORAGE_KEY)) === 'true');
  }, []);

  const { influencers } = useInfluencers();
  const { templates } = useEmailTemplates();
  const { reminders, pendingReminders, addReminder, completeReminder, skipReminder } = useReminders();
  const { todos, addTodo, updateTodo, toggleTodo, deleteTodo } = useTodos();
  const { data: userData } = useUserDataStore();
  const bindingData = userData[USER_DATA_KEYS.MAIL_ACCOUNT_BINDINGS];
  const mailBindings = useMemo(() => parseMailAccountBindings(bindingData), [bindingData]);
  const { events, addEvent, deleteEvent } = useCalendarEvents();
  const { settings, loading: settingsLoading } = useSettings();
  const {
    accounts: mailAccounts,
    activeAccount,
    loading: mailAccountsLoading,
    selectAccount,
  } = useMailAccounts();
  // Fetch the chunk in parallel with the account section, only after navigation.
  useEffect(() => {
    if (currentView === 'gmail') {
      const chunk = activeAccount?.provider === 'tencent_exmail'
        ? import('@/components/tencent-exmail-page') : import('@/components/gmail-page');
      void chunk.catch(() => undefined);
    }
    if (currentView === 'reminders') void import('@/components/reminder-panel').catch(() => undefined);
  }, [currentView, activeAccount?.provider]);
  const dailyGmail = useDailyGmailTodos(
    settings,
    Boolean(
      user
      && account?.status === 'active'
      && !account.mustChangePassword
      && !settingsLoading
      && !mailAccountsLoading
    ),
  );
  const translationCandidates = useInboxNewMail(
    Boolean(user && account?.status === 'active' && !account.mustChangePassword && !settingsLoading && !mailAccountsLoading),
    settings,
    dailyGmail.translationCandidates,
  );
  const mailTranslationPrefetch = useMailTranslationPrefetch(
    Boolean(user && account?.status === 'active' && !account.mustChangePassword),
    translationCandidates,
  );
  const cooperationCalendar = useCooperationCalendarEvents({
    active: currentView === 'calendar',
    ready: !settingsLoading,
    url: settings.feishuCooperationUrl || '',
    mapping: settings.feishuCooperationFieldMapping || EMPTY_FEISHU_MAPPING,
    regionCode: settings.youtubeDefaultRegion || '',
    relevanceLanguage: settings.youtubeDefaultLanguage || '',
  });
  const handleOpenCooperationProject = useCallback((projectId: string) => {
    setOpenCooperationProjectId(projectId);
    changeView('kanban');
  }, [changeView]);
  const handleOpenGmailThread = useCallback((
    threadId: string,
    options: Pick<GmailThreadOpenRequest, 'messageId' | 'autoShowTranslation' | 'previewThread'> = {},
  ) => {
    setGmailThreadOpenRequest((current) => ({
      threadId,
      ...options,
      requestId: (current?.requestId || 0) + 1,
    }));
    changeView('gmail');
  }, [changeView]);
  const handleOpenDailyMail = useCallback((item: DailyGmailTodo) => {
    const targetAccount = mailAccounts.find((mailAccount) => mailAccount.mailAccountId === item.mailAccountId);
    if (!targetAccount || targetAccount.connectionStatus !== 'connected') {
      toast.error(`来源邮箱（${item.mailAddress || '地址未记录'}）已断开，请先重新连接。`);
      return;
    }
    const previewThread = buildDailyMailPreview(item, dailyGmail.messageSnapshots);
    if (item.provider === 'tencent_exmail') {
      if (!item.folderRef || !item.providerMessageRef) {
        toast.error('这条腾讯邮箱待办缺少邮件定位信息，无法安全打开相似邮件。');
        return;
      }
      selectAccount(targetAccount.mailAccountId);
      setTencentMessageOpenRequest((current) => ({
        mailAccountId: targetAccount.mailAccountId,
        requestId: (current?.requestId || 0) + 1,
        folderRef: item.folderRef || '',
        providerMessageRef: item.providerMessageRef || '',
        rfcMessageId: item.rfcMessageId,
        autoShowTranslation: true,
        previewThread,
      }));
      changeView('gmail');
      return;
    }
    selectAccount(targetAccount.mailAccountId);
    handleOpenGmailThread(item.threadId, {
      messageId: item.messageId,
      autoShowTranslation: true,
      previewThread,
    });
  }, [changeView, dailyGmail.messageSnapshots, handleOpenGmailThread, mailAccounts, selectAccount]);

  const handleOpenMailReminder = useCallback((todo: TodoItem) => {
    try {
      const source = resolveMailReminderOpenSource(todos, todo.id, mailAccounts);
      selectAccount(source.mailAccountId);
      if (source.provider === 'gmail') {
        handleOpenGmailThread(source.threadRef!, { messageId: source.messageRef });
      } else {
        setTencentMessageOpenRequest(current => ({ mailAccountId: source.mailAccountId,
          requestId: (current?.requestId || 0) + 1, folderRef: source.folderRef!,
          providerMessageRef: source.messageRef, rfcMessageId: source.rfcMessageId, expectedRfcMessageId: source.rfcMessageId }));
        changeView('gmail');
      }
    } catch (error) { toast.error(error instanceof Error ? error.message : '提醒关联的邮件无法打开。'); }
  }, [changeView, handleOpenGmailThread, mailAccounts, selectAccount, todos]);

  const handleOpenProjectReminder = useCallback((todo: TodoItem) => {
    const reminder = todo.projectReminder;
    if (!reminder) return;
    if (reminder.target === 'project') {
      if (reminder.sourceUrl !== settings.feishuCooperationUrl?.trim()) {
        toast.error('当前合作表与提醒来源不同，请先在设置中切换回原合作表。');
        return;
      }
      handleOpenCooperationProject(reminder.projectId);
      return;
    }
    const locator = reminder.conversation;
    if (!isUsableReminderConversation(locator)) {
      toast.error('这条提醒缺少完整的邮件定位信息，请从合作项目确认邮件。');
      return;
    }
    const account = mailAccounts.find(item => item.mailAccountId === locator.mailAccountId && item.provider === locator.provider);
    if (!account || account.connectionStatus !== 'connected') {
      toast.error('提醒关联的邮箱已断开，请先重新连接原邮箱。');
      return;
    }
    selectAccount(account.mailAccountId);
    if (locator.provider === 'gmail') {
      handleOpenGmailThread(locator.threadRef!, { messageId: locator.messageRef });
    } else {
      setTencentMessageOpenRequest(current => ({ mailAccountId: locator.mailAccountId,
        requestId: (current?.requestId || 0) + 1, folderRef: locator.folderRef!,
        providerMessageRef: locator.messageRef, rfcMessageId: locator.rfcMessageId }));
      changeView('gmail');
    }
  }, [settings.feishuCooperationUrl, handleOpenCooperationProject, mailAccounts, selectAccount, handleOpenGmailThread, changeView]);

  useEffect(() => {
    const handleOpenGenerationTask = (event: Event) => {
      const detail = (event as CustomEvent<{
        taskId: string;
        mailAccountId?: string;
        mailAddress?: string;
        navigation: EmailGenerationTaskNavigation;
        retryRequested?: boolean;
        retryInput?: unknown;
      }>).detail;
      if (!detail?.navigation) return;
      if (detail.mailAccountId) {
        const targetAccount = mailAccounts.find((item) => item.mailAccountId === detail.mailAccountId);
        if (!targetAccount || targetAccount.connectionStatus !== 'connected') {
          toast.error(`原任务邮箱${detail.mailAddress ? `（${detail.mailAddress}）` : ''}已断开，请先重新连接。`);
          return;
        }
        selectAccount(targetAccount.mailAccountId);
      }
      if (detail.navigation.view === 'gmail') {
        const { threadId, messageId, composerMode } = detail.navigation;
        setGmailThreadOpenRequest((current) => ({
          threadId,
          messageId,
          composerMode,
          taskId: detail.taskId,
          retryRequested: detail.retryRequested,
          retryInput: detail.retryInput,
          requestId: (current?.requestId || 0) + 1,
        }));
        changeView('gmail');
        return;
      }
      if (detail.navigation.view === 'tencent') {
        const { mailAccountId, folderRef, providerMessageRef, composerMode } = detail.navigation;
        selectAccount(mailAccountId);
        setTencentMessageOpenRequest((current) => ({
          mailAccountId,
          requestId: (current?.requestId || 0) + 1,
          folderRef,
          providerMessageRef,
          composerMode,
          taskId: detail.taskId,
          retryRequested: detail.retryRequested,
          retryInput: detail.retryInput,
        }));
        changeView('gmail');
        return;
      }
      if (detail.navigation.view === 'cooperation') {
        handleOpenCooperationProject(detail.navigation.projectId);
        return;
      }
      const { prospectId } = detail.navigation;
      setProspectingOpenRequest((current) => ({
        prospectId,
        retryRequested: detail.retryRequested,
        retryInput: detail.retryInput,
        requestId: (current?.requestId || 0) + 1,
      }));
      changeView('prospecting');
    };
    window.addEventListener(EMAIL_GENERATION_TASK_OPEN_EVENT, handleOpenGenerationTask);
    return () => window.removeEventListener(EMAIL_GENERATION_TASK_OPEN_EVENT, handleOpenGenerationTask);
  }, [changeView, handleOpenCooperationProject, mailAccounts, selectAccount]);
  const handleOpenCooperationProjectHandled = useCallback(() => {
    setOpenCooperationProjectId(undefined);
  }, []);

  const pendingMailCount = dailyGmail.items.filter((item) => !item.completed).length;
  const stats = {
    upcoming: pendingReminders.length,
    todayTodos: todos.filter((todo) => todo.status !== 'completed').length
      + pendingMailCount,
  };

  if (
    !authLoading
    && configured
    && user
    && !account
    && accountIssue?.kind === 'unavailable'
  ) {
    return (
      <div className="workspace-shell flex min-h-screen items-center justify-center p-6">
        <div className="glass-panel-strong w-full max-w-md rounded-lg p-6 text-center">
          <TriangleAlert className="mx-auto h-7 w-7 text-amber-600" />
          <h1 className="mt-3 text-lg font-semibold">暂时无法检查账号状态</h1>
          <p className="mt-2 text-sm leading-6 text-muted-foreground">
            {accountIssue.message} 系统不会把这次连接失败当成账号停用。
          </p>
          <Button
            className="mt-5"
            variant="outline"
            disabled={accountRetrying}
            onClick={() => {
              setAccountRetrying(true);
              void refreshAccount().finally(() => setAccountRetrying(false));
            }}
          >
            {accountRetrying && <LoaderCircle className="h-4 w-4 animate-spin" />}
            重新检查
          </Button>
        </div>
      </div>
    );
  }

  if (authLoading || (configured && (!user || !account || account.status !== 'active'))) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <LoaderCircle className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (!configured) {
    return (
      <div className="workspace-shell flex min-h-screen items-center justify-center p-6">
        <div className="glass-panel-strong max-w-md rounded-lg p-6 text-center">
          <h1 className="text-lg font-semibold">Supabase 尚未连接</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            请确认 Vercel 中已经添加 Supabase URL 和 Publishable Key，并完成重新部署。
          </p>
        </div>
      </div>
    );
  }

  const toggleSidebar = () => {
    setSidebarCollapsed((collapsed) => {
      const nextCollapsed = !collapsed;
      window.localStorage.setItem(scopedLocalStorageKey(SIDEBAR_COLLAPSED_STORAGE_KEY), String(nextCollapsed));
      return nextCollapsed;
    });
  };

  const renderNav = (compact = false) => (
    <nav className={`flex flex-col ${compact ? 'gap-2' : 'gap-3'}`} aria-label="工作台导航">
      {[label.dailyWork, label.influencerManage, label.tools].map((group, index) => (
        <div key={group} className="flex flex-col gap-1">
          {index > 0 && <div className={`${compact ? 'mx-1 mb-1' : 'mx-2 mb-2'} h-px bg-border/60`} />}
          {!compact && <p className="px-2 text-[11px] font-semibold tracking-[0.025em] text-muted-foreground">{group}</p>}
          {NAV_ITEMS.filter((item) => item.group === group && (!item.adminOnly || account?.isAdmin)).map((item) => {
            const Icon = item.icon;
            const isActive = currentView === item.id;
            const badge =
              item.id === 'todo'
                ? stats.todayTodos
                : item.id === 'reminders'
                  ? stats.upcoming
                  : item.id === 'gmail'
                    ? pendingMailCount
                    : 0;

            return (
              <button
                key={item.id}
                type="button"
                title={compact ? item.label : undefined}
                aria-label={compact ? item.label : undefined}
                data-active={isActive}
                onClick={() => {
                  changeView(item.id as View);
                  setMobileMenuOpen(false);
                }}
                className={`app-nav-item flex h-10 w-full cursor-pointer items-center rounded-lg text-sm font-medium focus-visible:ring-2 focus-visible:ring-ring/40 motion-reduce:transition-none ${compact ? 'justify-center px-0' : 'gap-3 px-3'}`}
              >
                <Icon className="h-4 w-4 flex-shrink-0" />
                {!compact && <span className="flex-1 truncate text-left">{item.label}</span>}
                {!compact && badge > 0 && (
                  <span
                    className={`inline-flex h-5 min-w-5 items-center justify-center rounded-md px-1.5 text-[10px] font-semibold ${isActive ? 'bg-primary/12 text-primary' : 'bg-white/72 text-muted-foreground'}`}
                  >
                    {badge}
                  </span>
                )}
                {compact && badge > 0 && (
                  <span className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-primary ring-2 ring-white/80" />
                )}
              </button>
            );
          })}
        </div>
      ))}
    </nav>
  );

  return (
    <div className="workspace-shell mobile-workspace h-dvh overflow-hidden">
      {account?.status === 'active' && !account.mustChangePassword && !accountIssue && (
        <AppUpdateNotice accountUserId={account.userId} />
      )}
      {account && accountIssue?.kind === 'unavailable' && (
        <div className="fixed left-1/2 top-17 z-[70] flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-3 rounded-lg border border-amber-200 bg-amber-50/95 px-4 py-2 text-sm text-amber-900 shadow-lg backdrop-blur-sm">
          <TriangleAlert className="h-4 w-4 shrink-0" />
          <span className="truncate">连接暂时失败，当前内容已保留，请重试。</span>
          <Button
            size="sm"
            variant="outline"
            className="h-7 shrink-0 border-amber-300 bg-white/80"
            disabled={accountRetrying}
            onClick={() => {
              setAccountRetrying(true);
              void refreshAccount().finally(() => setAccountRetrying(false));
            }}
          >
            {accountRetrying ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : null}
            重试
          </Button>
        </div>
      )}
      <header className="app-topbar sticky top-0 z-50">
        <div className="flex h-15 items-center justify-between px-4 md:px-5">
          <div className="app-topbar-brand flex items-center gap-3">
            <Button variant="ghost" size="icon" className="md:hidden" aria-label="打开手机菜单" onClick={() => setMobileMenuOpen(true)}>
              <Menu className="w-5 h-5" />
            </Button>

            <div className="flex items-center gap-2">
              <div className="flex h-9 w-9 items-center justify-center rounded-[10px] border border-primary/15 bg-primary shadow-[0_6px_16px_rgba(24,119,242,0.2),inset_0_1px_0_rgba(255,255,255,0.24)]">
                <Sparkles className="h-4 w-4 text-primary-foreground" />
              </div>
              <div className="hidden sm:block">
                <span className="text-base font-semibold leading-none">{label.appShort}</span>
                <p className="section-kicker mt-0.5">KOL Workflow</p>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 md:gap-3">
            <div className="md:hidden">
              <MailAccountSwitcher onManage={() => changeView('settings')} />
            </div>
            <EmailGenerationProgress />
            {stats.todayTodos > 0 && (
              <button
                onClick={() => changeView('todo')}
                className="light-control glass-control hidden h-9 cursor-pointer items-center gap-2 rounded-lg px-3 text-sm font-medium text-primary motion-reduce:transition-none md:flex"
              >
                <CheckSquare className="w-4 h-4" />
                {stats.todayTodos} {label.todo}
              </button>
            )}
            {stats.upcoming > 0 && (
              <button
                onClick={() => changeView('reminders')}
                className="light-control glass-control hidden h-9 cursor-pointer items-center gap-2 rounded-lg px-3 text-sm font-medium text-amber-700 motion-reduce:transition-none md:flex"
              >
                <Bell className="w-4 h-4" />
                {stats.upcoming} {label.followUps}
              </button>
            )}
            <div className="hidden h-9 items-center gap-2 border-l border-border/70 pl-3 md:flex">
              <span className="max-w-40 truncate text-xs text-muted-foreground">
                {user?.email}
              </span>
              <Button
                variant="ghost"
                size="icon"
                title="退出登录"
                onClick={async () => {
                  await signOut();
                  router.replace('/login');
                }}
              >
                <LogOut className="h-4 w-4" />
              </Button>
            </div>
          </div>
        </div>
      </header>

      <div className="mobile-workspace-body flex h-[calc(100dvh-3.75rem)] p-2.5 pt-3 md:p-3">
        <aside
          id="desktop-sidebar"
          className={`app-sidebar hidden h-full shrink-0 flex-col overflow-hidden rounded-xl transition-[width,padding] duration-200 ease-out motion-reduce:transition-none md:flex ${
            sidebarCollapsed
              ? 'relative w-13 p-1.5'
              : 'relative w-56 p-3'
          }`}
        >
          {sidebarCollapsed ? (
            <>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                onClick={toggleSidebar}
                aria-label="展开菜单"
                aria-controls="desktop-sidebar"
                aria-expanded={false}
                title="展开菜单"
                className="mx-auto mb-2 rounded-lg text-muted-foreground"
              >
                <PanelLeftOpen className="h-4 w-4" />
              </Button>
              <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
                {renderNav(true)}
              </div>
            </>
          ) : (
            <>
              <Button
                type="button"
                variant="outline"
                size="icon"
                onClick={toggleSidebar}
                aria-label="收起菜单"
                aria-controls="desktop-sidebar"
                aria-expanded
                title="收起菜单"
                className="absolute right-2 top-2 z-10 hidden h-7 w-7 rounded-md bg-white/82 shadow-sm md:inline-flex"
              >
                <PanelLeftClose className="h-4 w-4" />
              </Button>

              <div className="mb-3 rounded-lg border border-white/70 bg-white/52 p-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.72)]">
                <p className="text-xs font-medium text-muted-foreground">今日作战台</p>
                <div className="mt-2 grid grid-cols-2 gap-2 text-xs">
                  <div className="rounded-md bg-white/68 px-2 py-1.5">
                    <p className="text-muted-foreground">待办</p>
                    <p className="text-base font-semibold">{stats.todayTodos}</p>
                  </div>
                  <div className="rounded-md bg-white/68 px-2 py-1.5">
                    <p className="text-muted-foreground">邮件</p>
                    <p className="text-base font-semibold">{pendingMailCount}</p>
                  </div>
                </div>
              </div>
              <div className="min-h-0 overflow-y-auto pr-1">
                {renderNav()}
              </div>
            </>
          )}
        </aside>

        <Sheet open={mobileMenuOpen} onOpenChange={setMobileMenuOpen}>
          <SheetContent side="left" className="w-72 overflow-y-auto p-4" aria-describedby={undefined}>
            <div className="flex items-center gap-2 mb-6">
              <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary">
                <Sparkles className="h-4 w-4 text-primary-foreground" />
              </div>
              <SheetTitle className="text-lg font-semibold">{label.appFull}</SheetTitle>
            </div>
            <nav aria-label="手机菜单" className="space-y-2">
              {NAV_ITEMS.filter((item) => ['todo', 'gmail', 'kanban'].includes(item.id)).map((item) => (
                <button key={item.id} type="button" className="app-nav-item flex h-12 w-full items-center gap-3 rounded-lg px-3 text-sm" data-active={currentView === item.id} onClick={() => { changeView(item.id); setMobileMenuOpen(false); }}>
                  <item.icon className="h-5 w-5" />{item.label}
                </button>
              ))}
            </nav>
            <p className="mt-5 text-xs leading-6 text-muted-foreground">其他工作模块请在电脑端使用。</p>
            <div className="mt-auto border-t pt-4">
              <p className="mb-2 break-all text-xs text-muted-foreground">{user?.email}</p>
              <Button variant="outline" className="w-full" onClick={async () => { await signOut(); router.replace('/login'); }}><LogOut />退出登录</Button>
            </div>
          </SheetContent>
        </Sheet>

        <main
          className={`ml-0 flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden transition-[margin] duration-200 ease-out motion-reduce:transition-none ${
            sidebarCollapsed ? 'md:ml-2.5' : 'md:ml-3'
          }`}
        >
          {(currentView === 'kanban' || cooperationHasMounted) && (
            <div className={currentView === 'kanban' ? 'min-h-0 flex-1' : 'hidden'}>
              <CooperationProjectsPage
                active={currentView === 'kanban'}
                onOpenSettings={() => changeView('settings')}
                openProjectId={openCooperationProjectId}
                onOpenProjectHandled={handleOpenCooperationProjectHandled}
                reminders={{ sourceUrl: settings.feishuCooperationUrl || '', todos, bindings: mailBindings, onAdd: addTodo }}
              />
            </div>
          )}

          {(currentView === 'list' || influencerListHasMounted) && (
            <div className={currentView === 'list'
              ? 'app-workbench min-h-0 flex-1 rounded-xl p-4'
              : 'hidden'}>
              {settings.feishuUrl ? (
                <div className="h-full flex flex-col">
                  <div className="flex items-center justify-between mb-4">
                    <div className="flex items-center gap-2">
                      <div className="w-10 h-10 rounded-xl bg-blue-50 flex items-center justify-center">
                        <FileSpreadsheet className="w-5 h-5 text-blue-500" />
                      </div>
                      <div>
                        <h2 className="text-lg font-semibold">{label.feishuTitle}</h2>
                        <p className="text-sm text-muted-foreground">{label.feishuDesc}</p>
                      </div>
                    </div>
                    <Button variant="outline" size="sm" onClick={() => window.open(settings.feishuUrl, '_blank')}>
                      <ExternalLink className="w-4 h-4 mr-1" />
                      {label.openNewWindow}
                    </Button>
                  </div>
                  <div className="relative flex-1 overflow-hidden rounded-lg border border-white/60 bg-white/60 shadow-apple">
                    <iframe
                      src={settings.feishuUrl}
                      className="w-full h-full"
                      frameBorder="0"
                      allowFullScreen
                      allow="clipboard-read; clipboard-write"
                      title={label.feishuTitle}
                    />
                  </div>
                </div>
              ) : (
                <div className="h-full flex flex-col items-center justify-center text-center">
                  <div className="w-20 h-20 rounded-2xl bg-accent flex items-center justify-center mb-4">
                    <FileSpreadsheet className="w-10 h-10 text-muted-foreground" />
                  </div>
                  <h2 className="text-xl font-semibold mb-2">{label.feishuEmptyTitle}</h2>
                  <p className="text-muted-foreground mb-6 max-w-sm">{label.feishuEmptyDesc}</p>
                  <Button onClick={() => changeView('settings')}>
                    <Settings className="w-4 h-4 mr-2" />
                    {label.goSettings}
                  </Button>
                </div>
              )}
            </div>
          )}

          {currentView === 'email' && (
            <div className="app-workbench min-h-0 flex-1 rounded-xl p-4">
              <EmailTemplateManager templates={templates} onCopy={(textToCopy) => navigator.clipboard.writeText(textToCopy)} />
            </div>
          )}

          {currentView === 'reminders' && (
            <div className="app-workbench min-h-0 flex-1 rounded-xl p-4">
              <AccountSection section="reminders">
              <ReminderPanel
                reminders={reminders}
                influencers={influencers}
                onComplete={completeReminder}
                onSkip={skipReminder}
                onAddReminder={addReminder}
              />
              </AccountSection>
            </div>
          )}

          {currentView === 'settings' && (
            <div className="app-workbench flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl p-4">
              <SettingsPanel />
            </div>
          )}

          {currentView === 'accounts' && account?.isAdmin && (
            <div className="app-workbench flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl p-4">
              <AdminAccountsPanel />
            </div>
          )}

          {currentView === 'prompts' && (
            <div className="app-workbench flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl p-4">
              <PromptManager mode="general" />
            </div>
          )}

          {currentView === 'draft-prompts' && (
            <div className="app-workbench flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl p-4">
              <PromptManager mode="drafting" />
            </div>
          )}

          {currentView === 'todo' && (
            <div className="app-workbench min-h-0 flex-1 rounded-xl p-4">
              <TodoBoard
                todos={todos}
                onAdd={addTodo}
                onUpdate={updateTodo}
                onToggle={toggleTodo}
                onDelete={deleteTodo}
                onOpenProjectReminder={handleOpenProjectReminder}
                onOpenMailReminder={handleOpenMailReminder}
                gmailItems={dailyGmail.items}
                gmailLoading={dailyGmail.loading}
                gmailRefreshing={dailyGmail.refreshing}
                gmailError={dailyGmail.error}
                sourceStatus={dailyGmail.sourceStatus}
                translationStatuses={mailTranslationPrefetch.translationStatuses}
                onRefreshGmail={dailyGmail.refresh}
                onOpenGmail={handleOpenDailyMail}
                onToggleGmail={dailyGmail.toggleCompleted}
                onRetryTranslation={(item) => {
                  mailTranslationPrefetch.retryTranslation(item.messageId, item.mailAccountId);
                }}
              />
            </div>
          )}

          {currentView === 'calendar' && (
            <div className="app-workbench min-h-0 flex-1 rounded-xl p-4">
              <WorkCalendar
                events={events}
                todos={todos}
                cooperationEvents={cooperationCalendar.events}
                cooperationConfigured={cooperationCalendar.configured}
                cooperationLoading={cooperationCalendar.loading}
                cooperationRefreshing={cooperationCalendar.refreshing}
                cooperationError={cooperationCalendar.error}
                onAddEvent={addEvent}
                onDeleteEvent={deleteEvent}
                onRefreshCooperation={() => { void cooperationCalendar.refresh(); }}
                onOpenCooperationProject={handleOpenCooperationProject}
                onOpenProjectReminder={handleOpenProjectReminder}
                onOpenMailReminder={handleOpenMailReminder}
                onToggleTodo={toggleTodo}
              />
            </div>
          )}

          {(currentView === 'prospecting' || prospectingHasMounted) && (
            <div className={currentView === 'prospecting'
              ? 'app-workbench min-h-0 flex-1 overflow-hidden rounded-xl p-4'
              : 'hidden'}>
              <CreatorProspectingPage active={currentView === 'prospecting'} openProspectRequest={prospectingOpenRequest} />
            </div>
          )}

          {(gmailHasMounted || currentView === 'gmail') && (
            <div
              className={currentView === 'gmail'
                ? 'min-h-0 flex-1 overflow-hidden rounded-xl'
                : 'hidden'}
            >
              <AccountSection section="mail">
              {activeAccount?.provider === 'tencent_exmail' ? (
                <TencentExmailPage
                  key={activeAccount.mailAccountId}
                  account={activeAccount}
                  active={currentView === 'gmail'}
                  openMessageRequest={tencentMessageOpenRequest}
                  onManageMailAccounts={() => changeView('settings')}
                />
              ) : (
                <GmailPage
                  active={currentView === 'gmail'}
                  openThreadRequest={gmailThreadOpenRequest}
                  onManageMailAccounts={() => changeView('settings')}
                />
              )}
              </AccountSection>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
