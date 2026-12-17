'use client';

import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';
import {
  addMonths,
  eachDayOfInterval,
  endOfMonth,
  endOfWeek,
  format,
  isSameDay,
  isSameMonth,
  startOfMonth,
  startOfWeek,
  subMonths,
} from 'date-fns';
import { zhCN } from 'date-fns/locale';
import { toast, Toaster } from 'sonner';
import {
  AlertCircle,
  AlertTriangle,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  FileSpreadsheet,
  LayoutGrid,
  Link2,
  List,
  LoaderCircle,
  MailCheck,
  RefreshCw,
  Search,
  Settings,
  Users,
  X,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Calendar } from '@/components/ui/calendar';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { ProjectReminderButton, type ProjectReminderOptions } from '@/components/project-reminder-button';
import {
  CooperationEmailActions,
  type NoticeDraft,
} from '@/components/cooperation-email-actions';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Separator } from '@/components/ui/separator';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useSettings } from '@/lib/data';
import { useMobileLayout } from '@/lib/use-mobile-layout';
import { VideoMonitorPanel } from '@/components/video-monitor-panel';
import {
  fetchFeishuRecordSnapshot,
  invalidateFeishuRecordsCache,
  type CachedFeishuRecord,
} from '@/lib/feishu-record-cache';
import {
  COOPERATION_STAGE_META,
  COOPERATION_STAGES,
  buildCooperationCalendarEvents,
  formatCooperationDate,
  formatCooperationFullDate,
  formatStageDuration,
  mapFeishuCooperationRecord,
  matchesCooperationStageFilter,
  normalizeCooperationDateSelection,
  shouldShowStageDuration,
  type CooperationCalendarEvent,
  type CooperationProject,
  type CooperationStage,
} from '@/lib/cooperation-projects';
import {
  buildChannelAvatarLookup,
  resolveChannelAvatars,
} from '@/lib/youtube-channel-avatar';

type ProjectsView = 'list' | 'board' | 'calendar';
type RiskFilter = 'all' | 'risk' | 'overdue' | 'normal';

const WEEKDAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
const EMPTY_FEISHU_MAPPING = {};

function StageMultiSelect({
  value,
  onChange,
}: {
  value: CooperationStage[];
  onChange: (value: CooperationStage[]) => void;
}) {
  const selectedStages = new Set(value);
  const summary = value.length === 0
    ? '全部阶段'
    : value.length === 1
      ? COOPERATION_STAGE_META[value[0]].label
      : `已选 ${value.length} 个阶段`;

  const toggleStage = (stage: CooperationStage) => {
    onChange(
      selectedStages.has(stage)
        ? value.filter((item) => item !== stage)
        : [...value, stage],
    );
  };

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          className="h-9 w-[150px] justify-between bg-background px-3 text-xs font-normal"
          aria-label={`筛选合作阶段：${summary}`}
        >
          <span className="truncate">{summary}</span>
          <ChevronDown data-icon="inline-end" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-56 p-2">
        <div className="flex flex-col gap-1">
          <label className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-2 text-xs hover:bg-muted">
            <Checkbox
              checked={value.length === 0}
              onCheckedChange={() => onChange([])}
            />
            <span className="font-medium">全部阶段</span>
          </label>
          <Separator className="my-1" />
          {COOPERATION_STAGES.map((stage) => (
            <label
              key={stage}
              className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-2 text-xs hover:bg-muted"
            >
              <Checkbox
                checked={selectedStages.has(stage)}
                onCheckedChange={() => toggleStage(stage)}
              />
              <span>{COOPERATION_STAGE_META[stage].label}</span>
            </label>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function uniqueValues(values: string[], ignoredValue?: string) {
  return Array.from(new Set(values.filter((value) => value && value !== ignoredValue)))
    .sort((a, b) => a.localeCompare(b, 'zh-CN'));
}

function openExternal(url: string) {
  if (url) window.open(url, '_blank', 'noopener,noreferrer');
}

function StageBadge({ stage }: { stage: CooperationStage }) {
  const meta = COOPERATION_STAGE_META[stage];
  return (
    <Badge
      variant="outline"
      className={`h-6 whitespace-nowrap rounded-md px-2 text-[11px] font-medium ${meta.colorClass}`}
    >
      {meta.label}
    </Badge>
  );
}

function RiskSummary({ project }: { project: CooperationProject }) {
  if (project.risks.length === 0) {
    return <span className="text-xs text-emerald-700">正常</span>;
  }
  const primary = project.risks[0];
  const color = primary.level === 'overdue'
    ? 'text-red-600'
    : primary.level === 'error'
      ? 'text-rose-600'
      : 'text-amber-700';
  return (
    <span className={`inline-flex max-w-40 items-center gap-1 text-xs font-medium ${color}`}>
      <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
      <span className="truncate">{primary.label}</span>
      {project.risks.length > 1 ? `+${project.risks.length - 1}` : ''}
    </span>
  );
}

function ProjectAvatar({ project, compact = false, tiny = false }: {
  project: CooperationProject;
  compact?: boolean;
  tiny?: boolean;
}) {
  const initials = project.channelName.trim().slice(0, 2).toUpperCase() || '红';
  return (
    <Avatar className={`${tiny ? 'size-4 text-[0]' : compact ? 'size-8 text-[11px]' : 'size-9 text-xs'} ring-1 ring-blue-100`}>
      {project.avatarUrl ? (
        <AvatarImage src={project.avatarUrl} alt={`${project.channelName} 频道头像`} className="object-cover" />
      ) : null}
      <AvatarFallback className="bg-blue-50 font-semibold text-blue-700">{initials}</AvatarFallback>
    </Avatar>
  );
}

function ProjectIdentity({ project, compact = false }: {
  project: CooperationProject;
  compact?: boolean;
}) {
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <ProjectAvatar project={project} compact={compact} />
      <div className="min-w-0">
        <button
          type="button"
          disabled={!project.channelUrl}
          onClick={(event) => {
            event.stopPropagation();
            openExternal(project.channelUrl);
          }}
          className="block max-w-full truncate text-left text-sm font-semibold text-slate-900 hover:text-blue-600 disabled:cursor-default disabled:hover:text-slate-900"
          title={project.channelName}
        >
          {project.channelName}
        </button>
        <p className="truncate text-[11px] text-slate-500">
          {project.platform} · {project.region}
        </p>
      </div>
    </div>
  );
}

function StatStrip({ projects }: { projects: CooperationProject[] }) {
  const counts = Object.fromEntries(COOPERATION_STAGES.map((stage) => [stage, 0])) as Record<CooperationStage, number>;
  projects.forEach((project) => { counts[project.stage] += 1; });
  const riskCount = projects.filter((project) => project.risks.length > 0).length;
  return (
    <div className="overflow-x-auto border-y border-slate-200 bg-slate-50/60">
      <div className="grid min-w-[920px] grid-cols-9">
        <div className="border-r border-slate-200 px-4 py-3 text-center">
          <p className="text-[11px] text-blue-600">全部</p>
          <p className="mt-0.5 text-xl font-semibold text-blue-700">{projects.length}</p>
        </div>
        {COOPERATION_STAGES.map((stage) => (
          <div key={stage} className="border-r border-slate-200 px-3 py-3 text-center last:border-r-0">
            <p className="whitespace-nowrap text-[11px] text-slate-500">{COOPERATION_STAGE_META[stage].label}</p>
            <p className={`mt-0.5 text-lg font-semibold ${stage === 'published' ? 'text-emerald-700' : 'text-slate-900'}`}>
              {counts[stage]}
            </p>
          </div>
        ))}
        <div className="px-3 py-3 text-center">
          <p className="text-[11px] text-slate-500">异常/逾期</p>
          <p className={`mt-0.5 text-lg font-semibold ${riskCount ? 'text-amber-700' : 'text-slate-900'}`}>
            {riskCount}
          </p>
        </div>
      </div>
    </div>
  );
}

function ViewSwitcher({ value, onChange }: {
  value: ProjectsView;
  onChange: (value: ProjectsView) => void;
}) {
  const items: Array<{ value: ProjectsView; label: string; icon: typeof List }> = [
    { value: 'list', label: '列表', icon: List },
    { value: 'board', label: '看板', icon: LayoutGrid },
    { value: 'calendar', label: '日历', icon: CalendarDays },
  ];
  return (
    <div className="inline-flex h-9 shrink-0 items-center rounded-md border border-slate-200 bg-white p-0.5">
      {items.map((item) => {
        const Icon = item.icon;
        return (
          <button
            key={item.value}
            type="button"
            aria-pressed={value === item.value}
            onClick={() => onChange(item.value)}
            className={`${value === item.value ? '': 'light-control'} inline-flex h-8 items-center gap-1.5 rounded px-3 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
              value === item.value ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            <Icon className="h-3.5 w-3.5" />
            {item.label}
          </button>
        );
      })}
    </div>
  );
}

function ProjectsTable({ projects, selectedId, onSelect, reminders }: {
  projects: CooperationProject[];
  selectedId?: string;
  onSelect: (project: CooperationProject) => void;
  reminders?: ProjectReminderOptions;
}) {
  return (
    <div className="h-full overflow-auto bg-white">
      <Table className="min-w-[1130px]">
        <TableHeader className="sticky top-0 z-10 bg-slate-50">
          <TableRow className="border-slate-200 hover:bg-slate-50">
            <TableHead className="w-[210px] text-xs font-medium text-slate-600">红人</TableHead>
            <TableHead className="w-[110px] text-xs font-medium text-slate-600">合作日期</TableHead>
            <TableHead className="w-[190px] text-xs font-medium text-slate-600">合作项目</TableHead>
            <TableHead className="w-[135px] text-xs font-medium text-slate-600">当前进度</TableHead>
            <TableHead className="w-[145px] text-xs font-medium text-slate-600">阶段时间</TableHead>
            <TableHead className="w-[180px] text-xs font-medium text-slate-600">下一步</TableHead>
            <TableHead className="w-[105px] text-xs font-medium text-slate-600">预计上线</TableHead>
            <TableHead className="w-[150px] text-xs font-medium text-slate-600">风险</TableHead>
            <TableHead className="w-[80px] text-right text-xs font-medium text-slate-600">链接</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {projects.map((project) => (
            <TableRow
              key={project.id}
              tabIndex={0}
              aria-selected={selectedId === project.id}
              onClick={() => onSelect(project)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') onSelect(project);
              }}
              className={`cursor-pointer border-slate-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500 ${
                selectedId === project.id ? 'bg-blue-50/70 hover:bg-blue-50' : 'hover:bg-slate-50'
              }`}
            >
              <TableCell><ProjectIdentity project={project} compact /></TableCell>
              <TableCell className="text-xs text-slate-700">
                {formatCooperationDate(project.cooperationDate, true)}
              </TableCell>
              <TableCell>
                <p className="max-w-[180px] truncate text-sm font-medium text-slate-800" title={project.product}>{project.product}</p>
                <p className="mt-0.5 text-[11px] text-slate-500">{project.site}</p>
              </TableCell>
              <TableCell>
                <StageBadge stage={project.stage} />
                <p className="mt-1 text-[10px] text-slate-400">自动判断</p>
              </TableCell>
              <TableCell>
                <p className="whitespace-nowrap text-xs text-slate-700">{formatCooperationFullDate(project.stageDate)}</p>
                {shouldShowStageDuration(project.stage) ? (
                  <p className="mt-1 text-[10px] text-slate-400">{formatStageDuration(project.stageDate)}</p>
                ) : null}
              </TableCell>
              <TableCell className="text-xs text-slate-700">{project.nextAction}{reminders && <ProjectReminderButton project={project} options={reminders} />}</TableCell>
              <TableCell>
                <p className="text-xs text-slate-700">{formatCooperationDate(project.expectedPublishDate)}</p>
              </TableCell>
              <TableCell><RiskSummary project={project} /></TableCell>
              <TableCell>
                <div className="flex justify-end gap-1">
                  {project.channelUrl ? (
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      title="打开频道"
                      className="h-8 w-8 text-blue-600"
                      onClick={(event) => {
                        event.stopPropagation();
                        openExternal(project.channelUrl);
                      }}
                    >
                      <ExternalLink className="h-4 w-4" />
                    </Button>
                  ) : null}
                  {project.publishedVideoUrl ? (
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      title="打开视频"
                      className="h-8 w-8 text-blue-600"
                      onClick={(event) => {
                        event.stopPropagation();
                        openExternal(project.publishedVideoUrl);
                      }}
                    >
                      <Link2 className="h-4 w-4" />
                    </Button>
                  ) : null}
                </div>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function MobileProjectsList({ projects, onSelect }: {
  projects: CooperationProject[];
  onSelect: (project: CooperationProject) => void;
}) {
  return (
    <div className="h-full overflow-y-auto bg-white p-3" data-testid="mobile-project-list">
      <div className="space-y-3">
        {projects.map((project) => (
          <button key={project.id} type="button" onClick={() => onSelect(project)} className="light-control w-full rounded-xl border border-border/60 bg-white p-4 text-left" aria-label={`查看合作：${project.channelName} · ${project.product}`}>
            <div className="flex items-center gap-3">
              <ProjectAvatar project={project} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-base font-semibold">{project.channelName}</p>
                <p className="mt-1 break-words text-sm text-muted-foreground">{project.product || '未填写产品'} · {project.site}</p>
              </div>
              <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground" />
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2"><StageBadge stage={project.stage} /><RiskSummary project={project} /></div>
            <p className="mt-3 text-sm leading-6 text-slate-700">下一步：{project.nextAction}</p>
            <p className="mt-2 text-xs text-muted-foreground">合作：{formatCooperationDate(project.cooperationDate)} · 预计上线：{formatCooperationDate(project.expectedPublishDate)}</p>
          </button>
        ))}
      </div>
    </div>
  );
}

function ProjectsBoard({ projects, onSelect }: {
  projects: CooperationProject[];
  onSelect: (project: CooperationProject) => void;
}) {
  return (
    <div className="h-full overflow-x-auto overflow-y-hidden bg-slate-50 p-3">
      <div className="flex h-full min-w-max gap-3">
        {COOPERATION_STAGES.map((stage) => {
          const stageProjects = projects.filter((project) => project.stage === stage);
          const meta = COOPERATION_STAGE_META[stage];
          return (
            <section key={stage} className="flex h-full w-[255px] flex-col overflow-hidden rounded-md border border-slate-200 bg-white">
              <header className="flex h-11 shrink-0 items-center justify-between border-b border-slate-200 px-3">
                <div className="flex items-center gap-2">
                  <span className={`h-2 w-2 rounded-full ${meta.dotClass}`} />
                  <h3 className="text-xs font-semibold text-slate-800">{meta.label}</h3>
                </div>
                <span className="text-xs font-medium text-slate-500">{stageProjects.length}</span>
              </header>
              <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-2">
                {stageProjects.length ? stageProjects.map((project) => (
                  <button
                    key={project.id}
                    type="button"
                    onClick={() => onSelect(project)}
                    className="block w-full rounded-md border border-slate-200 bg-white p-3 text-left shadow-sm transition-colors hover:border-blue-300 hover:bg-blue-50/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                  >
                    <ProjectIdentity project={project} compact />
                    <div className="mt-3 border-t border-slate-100 pt-2">
                      <p className="truncate text-xs font-medium text-slate-800">{project.product}</p>
                      {shouldShowStageDuration(project.stage) ? (
                        <p className="mt-2 text-right text-[11px] text-slate-500">{formatStageDuration(project.stageDate)}</p>
                      ) : null}
                      <div className="mt-2 flex items-center justify-between gap-2">
                        <span className="text-[11px] text-slate-500">预计 {formatCooperationDate(project.expectedPublishDate)}</span>
                        {project.risks.length ? <AlertTriangle className="h-3.5 w-3.5 text-amber-600" /> : null}
                      </div>
                    </div>
                  </button>
                )) : (
                  <div className="flex h-28 items-center justify-center text-xs text-slate-400">暂无项目</div>
                )}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}

function ProjectsCalendar({ projects, month, onMonthChange, onSelect }: {
  projects: CooperationProject[];
  month: Date;
  onMonthChange: (month: Date) => void;
  onSelect: (project: CooperationProject) => void;
}) {
  const events = useMemo<CooperationCalendarEvent[]>(
    () => buildCooperationCalendarEvents(projects),
    [projects],
  );
  const monthStart = startOfMonth(month);
  const days = eachDayOfInterval({
    start: startOfWeek(monthStart, { weekStartsOn: 1 }),
    end: endOfWeek(endOfMonth(month), { weekStartsOn: 1 }),
  });
  return (
    <div className="flex h-full min-w-[780px] flex-col overflow-hidden bg-white">
      <div className="flex h-12 shrink-0 items-center justify-between border-b border-slate-200 px-4">
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" className="h-8" onClick={() => onMonthChange(new Date())}>今天</Button>
          <Button variant="ghost" size="icon" className="h-8 w-8" title="上个月" onClick={() => onMonthChange(subMonths(month, 1))}>
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <Button variant="ghost" size="icon" className="h-8 w-8" title="下个月" onClick={() => onMonthChange(addMonths(month, 1))}>
            <ChevronRight className="h-4 w-4" />
          </Button>
          <h3 className="ml-1 text-sm font-semibold text-slate-900">{format(month, 'yyyy 年 M 月', { locale: zhCN })}</h3>
        </div>
        <p className="text-xs text-slate-500">共 {events.filter((event) => isSameMonth(new Date(event.date), month)).length} 个里程碑</p>
      </div>
      <div className="grid grid-cols-7 border-b border-slate-200 bg-slate-50">
        {WEEKDAYS.map((weekday) => <div key={weekday} className="px-2 py-2 text-center text-[11px] font-medium text-slate-500">{weekday}</div>)}
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-7 auto-rows-fr overflow-auto">
        {days.map((day) => {
          const dayEvents = events.filter((event) => isSameDay(new Date(event.date), day));
          return (
            <div key={day.toISOString()} className={`min-h-[96px] border-b border-r border-slate-200 p-1.5 ${isSameMonth(day, month) ? 'bg-white' : 'bg-slate-50/70'}`}>
              <div className={`mb-1 flex h-6 w-6 items-center justify-center rounded-full text-[11px] ${isSameDay(day, new Date()) ? 'bg-blue-600 font-semibold text-white' : isSameMonth(day, month) ? 'text-slate-700' : 'text-slate-400'}`}>
                {format(day, 'd')}
              </div>
              <div className="space-y-1">
                {dayEvents.slice(0, 2).map((event) => (
                  <button
                    key={event.id}
                    type="button"
                    onClick={() => onSelect(event.project)}
                    className={`block w-full truncate rounded px-1.5 py-1 text-left text-[10px] font-medium hover:ring-1 hover:ring-blue-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${event.colorClass}`}
                    title={`${event.label} · ${event.project.channelName}`}
                  >
                    <span className="flex min-w-0 items-center gap-1">
                      <ProjectAvatar project={event.project} tiny />
                      <span className="truncate">{event.label} · {event.project.channelName}</span>
                    </span>
                  </button>
                ))}
                {dayEvents.length > 2 ? <p className="px-1 text-[10px] text-slate-500">还有 {dayEvents.length - 2} 项</p> : null}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function DetailValue({ label, value }: { label: string; value: string }) {
  return (
    <div className="grid grid-cols-[88px_minmax(0,1fr)] gap-2 py-1.5 text-xs">
      <dt className="text-slate-500">{label}</dt>
      <dd className="break-words text-slate-800">{value || '未记录'}</dd>
    </div>
  );
}

type NotificationFieldKey = 'logisticsNotified' | 'discountNotified';
type EditableDateFieldKey = 'shippingDate' | 'arrivalDate' | 'filmingCompleteDate' | 'actualPublishDate';

const EDITABLE_DATE_LABELS: Record<EditableDateFieldKey, string> = {
  shippingDate: '发货时间',
  arrivalDate: '到货时间',
  filmingCompleteDate: '拍摄完成',
  actualPublishDate: '实际上线',
};

async function writeProjectFieldToFeishu({
  url,
  recordId,
  fieldName,
  value,
}: {
  url: string;
  recordId: string;
  fieldName: string;
  value: boolean | number;
}) {
  const response = await fetch('/api/feishu/records', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'update',
      url,
      recordId,
      fields: { [fieldName]: value },
    }),
  });
  const result = await response.json();
  if (!response.ok || !result.success) {
    throw new Error(String(result.error || '写回飞书失败。'));
  }
}

function NotificationCheck({
  checked,
  disabled,
  label,
  onCheckedChange,
}: {
  checked: boolean;
  disabled: boolean;
  label: string;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <label className={`flex items-center gap-2 py-1.5 text-xs text-slate-700 ${disabled ? 'cursor-wait' : 'cursor-pointer'}`}>
      <Checkbox
        checked={checked}
        disabled={disabled}
        onCheckedChange={(nextChecked) => onCheckedChange(nextChecked === true)}
      />
      <span>{label}</span>
      {disabled ? <LoaderCircle className="h-3.5 w-3.5 animate-spin text-slate-400" /> : null}
    </label>
  );
}

function EditableDateValue({
  disabled,
  label,
  value,
  onSelect,
}: {
  disabled: boolean;
  label: string;
  value?: number;
  onSelect: (value: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const selectedDate = value ? new Date(value) : undefined;

  return (
    <div className="grid grid-cols-[88px_minmax(0,1fr)] items-center gap-2 py-0.5 text-xs">
      <dt className="text-slate-500">{label}</dt>
      <dd className="min-w-0">
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              disabled={disabled}
              className="h-7 max-w-full justify-start px-2 text-xs font-normal text-slate-800"
              aria-label={`修改${label}，当前为${formatCooperationFullDate(value)}`}
            >
              <span className="truncate">{formatCooperationFullDate(value)}</span>
              {disabled
                ? <LoaderCircle data-icon="inline-end" className="animate-spin" />
                : <CalendarDays data-icon="inline-end" />}
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-auto p-0">
            <Calendar
              mode="single"
              locale={zhCN}
              selected={selectedDate}
              defaultMonth={selectedDate || new Date()}
              onSelect={(date) => {
                if (!date) return;
                setOpen(false);
                onSelect(normalizeCooperationDateSelection(date));
              }}
            />
          </PopoverContent>
        </Popover>
      </dd>
    </div>
  );
}

function ProjectDetail({
  project,
  settings,
  feishuUrl,
  noticeDraft,
  setNoticeDraft,
  onFieldUpdated,
  onProjectUpdated,
  onClose,
  readOnly = false,
}: {
  project: CooperationProject;
  settings: ReturnType<typeof useSettings>['settings'];
  feishuUrl: string;
  noticeDraft: NoticeDraft | null;
  setNoticeDraft: Dispatch<SetStateAction<NoticeDraft | null>>;
  onFieldUpdated: (recordId: string, fieldName: string, value: boolean | number) => void;
  onProjectUpdated: () => Promise<void>;
  onClose: () => void;
  readOnly?: boolean;
}) {
  const [pendingValues, setPendingValues] = useState<Partial<Record<NotificationFieldKey, boolean>>>({});
  const [updatingFields, setUpdatingFields] = useState<Set<NotificationFieldKey>>(() => new Set());
  const [pendingDateValues, setPendingDateValues] = useState<Partial<Record<EditableDateFieldKey, number>>>({});
  const [updatingDateFields, setUpdatingDateFields] = useState<Set<EditableDateFieldKey>>(() => new Set());

  useEffect(() => {
    setPendingValues((current) => {
      const next = { ...current };
      if (
        !updatingFields.has('logisticsNotified')
        && current.logisticsNotified === project.logisticsNotified
      ) delete next.logisticsNotified;
      if (
        !updatingFields.has('discountNotified')
        && current.discountNotified === project.discountNotified
      ) delete next.discountNotified;
      return next;
    });
  }, [project.discountNotified, project.logisticsNotified, updatingFields]);

  useEffect(() => {
    setPendingDateValues((current) => {
      const next = { ...current };
      if (!updatingDateFields.has('shippingDate') && current.shippingDate === project.shippingDate) {
        delete next.shippingDate;
      }
      if (!updatingDateFields.has('arrivalDate') && current.arrivalDate === project.arrivalDate) {
        delete next.arrivalDate;
      }
      if (
        !updatingDateFields.has('filmingCompleteDate')
        && current.filmingCompleteDate === project.filmingCompleteDate
      ) delete next.filmingCompleteDate;
      if (
        !updatingDateFields.has('actualPublishDate')
        && current.actualPublishDate === project.actualPublishDate
      ) delete next.actualPublishDate;
      return next;
    });
  }, [
    project.actualPublishDate,
    project.arrivalDate,
    project.filmingCompleteDate,
    project.shippingDate,
    updatingDateFields,
  ]);

  const updateNotification = async (key: NotificationFieldKey, checked: boolean) => {
    const label = key === 'logisticsNotified' ? '物流信息已告知' : '折扣信息已告知';
    const fieldName = settings.feishuCooperationFieldMapping?.[key];
    if (!feishuUrl || !fieldName) {
      toast.error(`请先在“设置 > 飞书”映射“${label}”字段。`);
      return;
    }

    setPendingValues((current) => ({ ...current, [key]: checked }));
    setUpdatingFields((current) => new Set(current).add(key));
    try {
      await writeProjectFieldToFeishu({
        url: feishuUrl,
        recordId: project.id,
        fieldName,
        value: checked,
      });
      onFieldUpdated(project.id, fieldName, checked);
      toast.success(`“${label}”已${checked ? '勾选' : '取消勾选'}并写回飞书。`);
    } catch (error) {
      setPendingValues((current) => {
        const next = { ...current };
        delete next[key];
        return next;
      });
      toast.error(error instanceof Error ? error.message : '写回飞书失败。');
    } finally {
      setUpdatingFields((current) => {
        const next = new Set(current);
        next.delete(key);
        return next;
      });
    }
  };

  const updateDate = async (key: EditableDateFieldKey, value: number) => {
    const label = EDITABLE_DATE_LABELS[key];
    const fieldName = settings.feishuCooperationFieldMapping?.[key];
    if (!feishuUrl || !fieldName) {
      toast.error(`请先在“设置 > 飞书”映射“${label}”字段。`);
      return;
    }

    setPendingDateValues((current) => ({ ...current, [key]: value }));
    setUpdatingDateFields((current) => new Set(current).add(key));
    try {
      await writeProjectFieldToFeishu({
        url: feishuUrl,
        recordId: project.id,
        fieldName,
        value,
      });
      onFieldUpdated(project.id, fieldName, value);
      toast.success(`“${label}”已更新为${formatCooperationFullDate(value)}并写回飞书。`);
    } catch (error) {
      setPendingDateValues((current) => {
        const next = { ...current };
        delete next[key];
        return next;
      });
      const message = error instanceof Error ? error.message : '写回飞书失败。';
      toast.error(`“${label}”写回失败：${message}`);
    } finally {
      setUpdatingDateFields((current) => {
        const next = new Set(current);
        next.delete(key);
        return next;
      });
    }
  };

  const logisticsNotified = pendingValues.logisticsNotified ?? project.logisticsNotified;
  const discountNotified = pendingValues.discountNotified ?? project.discountNotified;
  const shippingDate = pendingDateValues.shippingDate ?? project.shippingDate;
  const arrivalDate = pendingDateValues.arrivalDate ?? project.arrivalDate;
  const filmingCompleteDate = pendingDateValues.filmingCompleteDate ?? project.filmingCompleteDate;
  const actualPublishDate = pendingDateValues.actualPublishDate ?? project.actualPublishDate;

  return (
    <div className="mobile-project-detail flex h-full min-h-0 flex-col bg-white" data-readonly={readOnly}>
      <header className="flex shrink-0 items-start justify-between border-b border-slate-200 px-4 py-4">
        <ProjectIdentity project={project} />
        <div className="ml-3 flex items-center gap-2">
          <StageBadge stage={project.stage} />
          <Button variant="ghost" size="icon" className="h-8 w-8" aria-label="返回合作列表" title="关闭详情" onClick={onClose}>
            <X className="h-4 w-4" />
          </Button>
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-4">
        <section className="border-b border-slate-200 py-4">
          <h3 className="mb-2 text-sm font-semibold text-slate-900">合作概况</h3>
          <dl>
            <DetailValue label="合作产品" value={project.product} />
            <DetailValue label="联系邮箱" value={project.email} />
            <DetailValue label="合作站点" value={project.site} />
            <DetailValue label="合作类型" value={project.cooperationType} />
            <DetailValue label="合作费用" value={project.originalCurrencyCost} />
            <DetailValue label="人民币费用" value={project.cnyCost} />
          </dl>
        </section>

        <section className="border-b border-slate-200 py-4">
          <h3 className="mb-3 text-sm font-semibold text-slate-900">合作进度</h3>
          <div className="relative">
            {project.milestones.map((milestone, index) => {
              const isDone = milestone.state === 'complete';
              const isCurrent = milestone.state === 'current';
              const isSkipped = milestone.state === 'skipped';
              return (
                <div key={milestone.stage} className="relative flex min-h-11 gap-3">
                  {index < project.milestones.length - 1 ? (
                    <span className={`absolute left-[7px] top-4 h-[calc(100%-4px)] w-px ${isDone ? 'bg-emerald-300' : 'bg-slate-200'}`} />
                  ) : null}
                  <span className={`relative z-10 mt-1 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border-2 ${
                    isDone ? 'border-emerald-600 bg-emerald-600 text-white'
                      : isCurrent ? 'border-blue-600 bg-white'
                        : isSkipped ? 'border-slate-200 bg-slate-100'
                          : 'border-slate-300 bg-white'
                  }`}>
                    {isDone ? <Check className="h-2.5 w-2.5" /> : isCurrent ? <span className="h-1.5 w-1.5 rounded-full bg-blue-600" /> : null}
                  </span>
                  <div className="flex min-w-0 flex-1 justify-between gap-3 pb-3">
                    <div>
                      <p className={`text-xs font-medium ${isCurrent ? 'text-blue-700' : isSkipped ? 'text-slate-400' : 'text-slate-700'}`}>{milestone.label}</p>
                      {milestone.note ? <p className="mt-0.5 text-[10px] text-slate-400">{milestone.note}</p> : null}
                    </div>
                    <p className="shrink-0 text-[11px] text-slate-500">
                      {milestone.date ? formatCooperationDate(milestone.date) : isSkipped ? '不适用' : '—'}
                    </p>
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        <section className="border-b border-slate-200 py-4">
          <h3 className="mb-2 text-sm font-semibold text-slate-900">关键事项</h3>
          {readOnly ? <dl>
            <DetailValue label="物流已告知" value={logisticsNotified ? '是' : '否'} />
            <DetailValue label="折扣已告知" value={discountNotified ? '是' : '否'} />
            <DetailValue label={EDITABLE_DATE_LABELS.shippingDate} value={formatCooperationFullDate(shippingDate)} />
            <DetailValue label={EDITABLE_DATE_LABELS.arrivalDate} value={formatCooperationFullDate(arrivalDate)} />
            <DetailValue label={EDITABLE_DATE_LABELS.filmingCompleteDate} value={formatCooperationFullDate(filmingCompleteDate)} />
            <DetailValue label={EDITABLE_DATE_LABELS.actualPublishDate} value={formatCooperationFullDate(actualPublishDate)} />
          </dl> : <>
          <NotificationCheck
            checked={logisticsNotified}
            disabled={updatingFields.has('logisticsNotified')}
            label="物流信息已告知"
            onCheckedChange={(checked) => void updateNotification('logisticsNotified', checked)}
          />
          <NotificationCheck
            checked={discountNotified}
            disabled={updatingFields.has('discountNotified')}
            label="折扣信息已告知"
            onCheckedChange={(checked) => void updateNotification('discountNotified', checked)}
          />
          <dl className="mt-1">
            <EditableDateValue
              disabled={updatingDateFields.has('shippingDate')}
              label={EDITABLE_DATE_LABELS.shippingDate}
              value={shippingDate}
              onSelect={(value) => void updateDate('shippingDate', value)}
            />
            <EditableDateValue
              disabled={updatingDateFields.has('arrivalDate')}
              label={EDITABLE_DATE_LABELS.arrivalDate}
              value={arrivalDate}
              onSelect={(value) => void updateDate('arrivalDate', value)}
            />
            <EditableDateValue
              disabled={updatingDateFields.has('filmingCompleteDate')}
              label={EDITABLE_DATE_LABELS.filmingCompleteDate}
              value={filmingCompleteDate}
              onSelect={(value) => void updateDate('filmingCompleteDate', value)}
            />
            <EditableDateValue
              disabled={updatingDateFields.has('actualPublishDate')}
              label={EDITABLE_DATE_LABELS.actualPublishDate}
              value={actualPublishDate}
              onSelect={(value) => void updateDate('actualPublishDate', value)}
            />
          </dl>
          </>}
        </section>

        <section className="border-b border-slate-200 py-4">
          <h3 className="mb-2 text-sm font-semibold text-slate-900">物流与发布</h3>
          <dl>
            <DetailValue label="物流信息" value={project.shippingTracking} />
            <DetailValue label="折扣信息" value={project.discountCode} />
            <DetailValue label="发货地址" value={project.shippingAddress} />
            <DetailValue label="预计上线" value={formatCooperationDate(project.expectedPublishDate)} />
            <DetailValue label="视频链接" value={project.publishedVideoUrl} />
          </dl>
        </section>

        {!readOnly && <CooperationEmailActions
          project={project}
          settings={settings}
          onProjectUpdated={onProjectUpdated}
          draft={noticeDraft}
          setDraft={setNoticeDraft}
        />}

        <section className="py-4">
          <h3 className="mb-2 text-sm font-semibold text-slate-900">下一步与风险</h3>
          <div className="rounded-md bg-blue-50 px-3 py-2 text-xs font-medium text-blue-800">{project.nextAction}</div>
          {project.risks.length ? (
            <div className="mt-2 space-y-1.5">
              {project.risks.map((risk) => (
                <div key={risk.code} className={`flex items-start gap-2 rounded-md px-3 py-2 text-xs ${
                  risk.level === 'overdue' ? 'bg-red-50 text-red-700' : risk.level === 'error' ? 'bg-rose-50 text-rose-700' : 'bg-amber-50 text-amber-800'
                }`}>
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  {risk.label}
                </div>
              ))}
            </div>
          ) : <p className="mt-2 text-xs text-emerald-700">当前没有发现异常。</p>}
        </section>
      </div>
      <footer className="grid shrink-0 grid-cols-2 gap-2 border-t border-slate-200 p-3">
        <Button variant="outline" size="sm" disabled={!project.channelUrl} onClick={() => openExternal(project.channelUrl)}>
          <ExternalLink className="mr-1.5 h-3.5 w-3.5" />打开频道
        </Button>
        <Button variant="outline" size="sm" onClick={() => openExternal(feishuUrl)}>
          <FileSpreadsheet className="mr-1.5 h-3.5 w-3.5" />打开飞书记录
        </Button>
      </footer>
    </div>
  );
}

function EmptyState({ onOpenSettings }: { onOpenSettings: () => void }) {
  return (
    <div className="flex h-full items-center justify-center bg-white p-6 text-center">
      <div className="max-w-sm">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-lg bg-blue-50 text-blue-600">
          <FileSpreadsheet className="h-6 w-6" />
        </div>
        <h2 className="mt-4 text-base font-semibold text-slate-900">连接详细合作记录表</h2>
        <p className="mt-2 text-sm leading-6 text-slate-500">请先在设置中保存“详细合作记录表”的飞书网址和字段映射。</p>
        <Button className="mt-4" onClick={onOpenSettings}>
          <Settings className="mr-2 h-4 w-4" />前往设置
        </Button>
      </div>
    </div>
  );
}

const COOPERATION_BACKGROUND_REFRESH_MS = 5 * 60 * 1000;

export function CooperationProjectsPage({
  active,
  onOpenSettings,
  openProjectId,
  onOpenProjectHandled,
  reminders,
}: {
  active: boolean;
  onOpenSettings: () => void;
  openProjectId?: string;
  onOpenProjectHandled?: () => void;
  reminders?: ProjectReminderOptions;
}) {
  const { settings, loading: settingsLoading } = useSettings();
  const mobile = useMobileLayout();
  const url = settings.feishuCooperationUrl?.trim() || '';
  const mapping = settings.feishuCooperationFieldMapping || EMPTY_FEISHU_MAPPING;
  const [records, setRecords] = useState<CachedFeishuRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [updatedAt, setUpdatedAt] = useState<number>();
  const [view, setView] = useState<ProjectsView>('list');
  const [selectedProject, setSelectedProject] = useState<CooperationProject>();
  const [search, setSearch] = useState('');
  const [mobileFiltersExpanded, setMobileFiltersExpanded] = useState(false);
  const deferredSearch = useDeferredValue(search);
  const [stageFilters, setStageFilters] = useState<CooperationStage[]>([]);
  const [productFilter, setProductFilter] = useState('all');
  const [siteFilter, setSiteFilter] = useState('all');
  const [riskFilter, setRiskFilter] = useState<RiskFilter>('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [calendarMonth, setCalendarMonth] = useState(new Date());
  const [avatarByProjectId, setAvatarByProjectId] = useState<Record<string, string>>({});
  const [noticeDrafts, setNoticeDrafts] = useState<Record<string, NoticeDraft | null>>({});
  const hasLoadedRef = useRef(false);
  const lastLoadedAtRef = useRef(0);

  const loadRecords = useCallback(async (force = false) => {
    if (!url) {
      setRecords([]);
      setLoading(false);
      return;
    }
    if (force) setRefreshing(true);
    else if (!hasLoadedRef.current) setLoading(true);
    setError('');
    try {
      const snapshot = await fetchFeishuRecordSnapshot(url, { force });
      const loadedAt = snapshot.fetchedAt;
      setRecords(snapshot.records);
      setUpdatedAt(loadedAt);
      hasLoadedRef.current = true;
      lastLoadedAtRef.current = loadedAt;
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : '读取详细合作记录表失败。');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [url]);
  const refreshProjects = useCallback(() => loadRecords(true), [loadRecords]);

  const updateNoticeDraft = useCallback((
    projectId: string,
    update: SetStateAction<NoticeDraft | null>,
  ) => {
    setNoticeDrafts((current) => {
      const previous = current[projectId] || null;
      const next = typeof update === 'function' ? update(previous) : update;
      if (next === previous) return current;
      return { ...current, [projectId]: next };
    });
  }, []);

  const updateProjectRecordField = useCallback((
    recordId: string,
    fieldName: string,
    value: boolean | number,
  ) => {
    invalidateFeishuRecordsCache(url);
    setRecords((current) => current.map((record) => (
      record.record_id === recordId
        ? { ...record, fields: { ...record.fields, [fieldName]: value } }
        : record
    )));
    const updated = Date.now();
    setUpdatedAt(updated);
    lastLoadedAtRef.current = updated;
  }, [url]);

  useEffect(() => {
    hasLoadedRef.current = false;
    lastLoadedAtRef.current = 0;
    setRecords([]);
    setUpdatedAt(undefined);
    setLoading(true);
  }, [url]);

  useEffect(() => {
    if (settingsLoading || !active) return;
    const needsRefresh = !hasLoadedRef.current
      || Date.now() - lastLoadedAtRef.current >= COOPERATION_BACKGROUND_REFRESH_MS;
    if (needsRefresh) void loadRecords(false);
  }, [active, loadRecords, settingsLoading]);

  const baseProjects = useMemo(
    () => records
      .filter((record) => Object.keys(record.fields).length > 0)
      .map((record) => mapFeishuCooperationRecord(record, mapping)),
    [mapping, records],
  );

  useEffect(() => {
    if (!active) return;
    if (!baseProjects.length) {
      setAvatarByProjectId({});
      return;
    }
    let cancelled = false;

    const enrichAvatars = async () => {
      const nextAvatars: Record<string, string> = {};
      const lookupByProjectId = new Map<string, ReturnType<typeof buildChannelAvatarLookup>>();
      const lookups = [] as NonNullable<ReturnType<typeof buildChannelAvatarLookup>>[];

      for (const project of baseProjects) {
        const lookup = buildChannelAvatarLookup({
          channelUrl: project.channelUrl,
        });
        if (!lookup) continue;
        lookupByProjectId.set(project.id, lookup);
        lookups.push(lookup);
      }

      const resolved = await resolveChannelAvatars(lookups);
      if (cancelled) return;
      for (const [projectId, lookup] of lookupByProjectId) {
        const avatar = lookup ? resolved.get(lookup.key) : undefined;
        if (avatar?.status === 'ready' && avatar.avatarUrl) nextAvatars[projectId] = avatar.avatarUrl;
      }
      setAvatarByProjectId(nextAvatars);
    };

    void enrichAvatars();
    return () => { cancelled = true; };
  }, [active, baseProjects]);

  const projects = useMemo(
    () => baseProjects.map((project) => ({
      ...project,
      avatarUrl: avatarByProjectId[project.id],
    })),
    [avatarByProjectId, baseProjects],
  );

  useEffect(() => {
    if (!openProjectId || loading || !hasLoadedRef.current) return;
    const project = projects.find((item) => item.id === openProjectId);
    if (project) setSelectedProject(project);
    else toast.error('没有找到对应的合作项目，记录可能已被删除或发生变化。');
    onOpenProjectHandled?.();
  }, [loading, onOpenProjectHandled, openProjectId, projects]);

  useEffect(() => {
    if (!selectedProject) return;
    const updated = projects.find((project) => project.id === selectedProject.id);
    if (updated) setSelectedProject(updated);
    else setSelectedProject(undefined);
  }, [projects, selectedProject]);

  const products = useMemo(() => uniqueValues(projects.map((project) => project.product), '未填写合作产品'), [projects]);
  const sites = useMemo(() => uniqueValues(projects.map((project) => project.site), '未填写'), [projects]);

  const filteredProjects = useMemo(() => {
    const query = deferredSearch.trim().toLowerCase();
    const from = dateFrom ? new Date(`${dateFrom}T00:00:00`).getTime() : 0;
    const to = dateTo ? new Date(`${dateTo}T23:59:59`).getTime() : Number.POSITIVE_INFINITY;
    return projects
      .filter((project) => {
        const haystack = [project.channelName, project.product, project.site, project.region, project.channelUrl].join(' ').toLowerCase();
        if (query && !haystack.includes(query)) return false;
        if (!matchesCooperationStageFilter(project.stage, stageFilters)) return false;
        if (productFilter !== 'all' && project.product !== productFilter) return false;
        if (siteFilter !== 'all' && project.site !== siteFilter) return false;
        if (riskFilter === 'risk' && project.risks.length === 0) return false;
        if (riskFilter === 'normal' && project.risks.length > 0) return false;
        if (riskFilter === 'overdue' && !project.risks.some((risk) => risk.level === 'overdue')) return false;
        if ((dateFrom || dateTo) && (!project.cooperationDate || project.cooperationDate < from || project.cooperationDate > to)) return false;
        return true;
      })
      .sort((left, right) => {
        if (
          left.cooperationDate
          && right.cooperationDate
          && left.cooperationDate !== right.cooperationDate
        ) {
          return left.cooperationDate - right.cooperationDate;
        }
        if (left.cooperationDate) return -1;
        if (right.cooperationDate) return 1;
        return left.channelName.localeCompare(right.channelName, 'zh-CN');
      });
  }, [dateFrom, dateTo, deferredSearch, productFilter, projects, riskFilter, siteFilter, stageFilters]);

  const noticeTaskEntries = Object.entries(noticeDrafts).filter(([, draft]) => Boolean(draft));
  const runningNoticeTasks = noticeTaskEntries.filter(([, draft]) => (
    draft?.status === 'generating' || draft?.status === 'refining'
  ));
  const failedNoticeTasks = noticeTaskEntries.filter(([, draft]) => draft?.status === 'error');
  const readyNoticeTasks = noticeTaskEntries.filter(([, draft]) => draft?.status === 'ready');
  const highlightedNoticeTask = runningNoticeTasks[0] || failedNoticeTasks[0] || readyNoticeTasks[0];
  const highlightedNoticeProject = highlightedNoticeTask
    ? projects.find((project) => project.id === highlightedNoticeTask[0])
    : undefined;

  if (settingsLoading || (loading && url)) {
    return (
      <div className="flex h-full items-center justify-center bg-white">
        <div className="text-center text-sm text-slate-500">
          <LoaderCircle className="mx-auto mb-2 h-5 w-5 animate-spin text-blue-600" />
          正在读取合作项目...
        </div>
      </div>
    );
  }
  if (!url) return <EmptyState onOpenSettings={onOpenSettings} />;

  const missingNewMappings = ['filmingCompleteDate', 'logisticsNotified', 'discountNotified']
    .filter((key) => !mapping[key as keyof typeof mapping]).length;

  return (
    <div className="mobile-projects app-workbench flex h-full min-h-0 overflow-hidden rounded-xl">
      <Toaster richColors position="top-center" />
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <header className="material-toolbar flex shrink-0 flex-col items-stretch gap-3 border-b border-border/45 px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:px-5">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="text-xl font-semibold text-slate-950">合作项目</h1>
              <Badge variant="outline" className="rounded-md border-slate-200 bg-slate-50 text-[10px] font-normal text-slate-500">只读</Badge>
            </div>
            <p className="mt-1 text-xs text-slate-500">
              详细合作记录表 · 已同步 {projects.length} 个项目
              {updatedAt ? ` · ${new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit' }).format(updatedAt)} 更新` : ''}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {!mobile && highlightedNoticeProject ? (
              <Button
                variant="outline"
                size="sm"
                className={`h-9 ${failedNoticeTasks.length ? 'border-red-200 bg-red-50 text-red-700' : 'border-blue-200 bg-blue-50 text-blue-700'}`}
                onClick={() => setSelectedProject(highlightedNoticeProject)}
              >
                {runningNoticeTasks.length
                  ? <LoaderCircle className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                  : <MailCheck className="mr-1.5 h-3.5 w-3.5" />}
                {runningNoticeTasks.length
                  ? `后台生成 ${runningNoticeTasks.length}`
                  : failedNoticeTasks.length
                    ? `生成失败 ${failedNoticeTasks.length}`
                    : `邮件待检查 ${readyNoticeTasks.length}`}
              </Button>
            ) : null}
            {!mobile && <VideoMonitorPanel key={url} url={url} mapping={mapping} onProjectUpdated={refreshProjects} />}
            <Button variant="outline" size="sm" className="h-9" disabled={refreshing} onClick={() => void loadRecords(true)}>
              <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />刷新数据
            </Button>
            <Button variant="outline" size="sm" className="hidden h-9 md:inline-flex" onClick={() => openExternal(url)}>
              <FileSpreadsheet className="mr-1.5 h-3.5 w-3.5" />打开飞书
            </Button>
          </div>
        </header>

        {mobile ? <p className="shrink-0 border-b bg-slate-50 px-4 py-2 text-sm text-slate-600">全部 {projects.length} · 异常/逾期 {projects.filter((project) => project.risks.length > 0).length}</p> : <StatStrip projects={projects} />}

        {(error || missingNewMappings > 0) ? (
          <div className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-200 bg-amber-50 px-4 py-2 text-xs text-amber-800">
            <div className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{error || `新增的 ${missingNewMappings} 个合作字段尚未保存映射；同名字段会先自动识别，建议在设置中重新检查并保存。`}</span>
            </div>
            <Button variant="ghost" size="sm" className="h-7 text-amber-800" onClick={onOpenSettings}>检查映射</Button>
          </div>
        ) : null}

        <div className="mobile-project-filters material-toolbar shrink-0 border-b border-border/55 px-4 py-3" data-expanded={mobileFiltersExpanded}>
          <div className="flex flex-wrap items-center gap-2">
            <div className="mobile-project-search relative min-w-[220px] flex-1 xl:max-w-[310px]">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="搜索红人或产品" className="h-9 border-slate-200 pl-9 text-xs" />
            </div>
            <StageMultiSelect value={stageFilters} onChange={setStageFilters} />
            <div className="mobile-extended-filter contents">
            <Select value={productFilter} onValueChange={setProductFilter}>
              <SelectTrigger className="h-9 w-[140px] border-slate-200 text-xs"><SelectValue placeholder="合作产品" /></SelectTrigger>
              <SelectContent><SelectItem value="all">全部产品</SelectItem>{products.map((product) => <SelectItem key={product} value={product}>{product}</SelectItem>)}</SelectContent>
            </Select>
            <Select value={siteFilter} onValueChange={setSiteFilter}>
              <SelectTrigger className="h-9 w-[120px] border-slate-200 text-xs"><SelectValue placeholder="合作站点" /></SelectTrigger>
              <SelectContent><SelectItem value="all">全部站点</SelectItem>{sites.map((site) => <SelectItem key={site} value={site}>{site}</SelectItem>)}</SelectContent>
            </Select>
            </div>
            <Select value={riskFilter} onValueChange={(value) => setRiskFilter(value as RiskFilter)}>
              <SelectTrigger className="h-9 w-[120px] border-slate-200 text-xs"><SelectValue placeholder="风险" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">全部风险</SelectItem>
                <SelectItem value="risk">仅异常</SelectItem>
                <SelectItem value="overdue">仅逾期</SelectItem>
                <SelectItem value="normal">仅正常</SelectItem>
              </SelectContent>
            </Select>
            {!mobile && <ViewSwitcher value={view} onChange={setView} />}
            {mobile && <Button variant="ghost" aria-expanded={mobileFiltersExpanded} onClick={() => setMobileFiltersExpanded((value) => !value)}>{mobileFiltersExpanded ? '收起筛选' : '更多筛选'}{[productFilter !== 'all', siteFilter !== 'all', Boolean(dateFrom), Boolean(dateTo)].filter(Boolean).length > 0 ? ' · 已设置' : ''}</Button>}
          </div>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            <div className="mobile-extended-filter flex items-center gap-2 text-[11px] text-slate-500">
              <span>合作日期</span>
              <Input type="date" value={dateFrom} onChange={(event) => setDateFrom(event.target.value)} className="h-8 w-[135px] border-slate-200 text-[11px]" aria-label="合作日期开始" />
              <span>至</span>
              <Input type="date" value={dateTo} onChange={(event) => setDateTo(event.target.value)} className="h-8 w-[135px] border-slate-200 text-[11px]" aria-label="合作日期结束" />
            </div>
            <p className="text-[11px] text-slate-500">当前显示 {filteredProjects.length} / {projects.length} 个项目</p>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-hidden">
          {filteredProjects.length === 0 ? (
            <div className="flex h-full items-center justify-center bg-white text-center">
              <div>
                <Users className="mx-auto h-8 w-8 text-slate-300" />
                <p className="mt-2 text-sm font-medium text-slate-700">
                  {projects.length === 0 ? '详细合作记录表还没有合作数据' : '没有符合条件的合作项目'}
                </p>
                <p className="mt-1 text-xs text-slate-400">
                  {projects.length === 0 ? '飞书中的空白行不会计入合作项目。' : '请调整筛选条件。'}
                </p>
                {projects.length === 0 ? (
                  <Button variant="outline" size="sm" className="mt-4" onClick={() => openExternal(url)}>
                    <FileSpreadsheet className="mr-1.5 h-3.5 w-3.5" />打开飞书录入
                  </Button>
                ) : null}
              </div>
            </div>
          ) : mobile ? (
            <MobileProjectsList projects={filteredProjects} onSelect={setSelectedProject} />
          ) : view === 'list' ? (
            <ProjectsTable projects={filteredProjects} selectedId={selectedProject?.id} onSelect={setSelectedProject} reminders={reminders} />
          ) : view === 'board' ? (
            <ProjectsBoard projects={filteredProjects} onSelect={setSelectedProject} />
          ) : (
            <div className="h-full overflow-x-auto">
              <ProjectsCalendar projects={filteredProjects} month={calendarMonth} onMonthChange={setCalendarMonth} onSelect={setSelectedProject} />
            </div>
          )}
        </div>
      </div>

      {selectedProject && !mobile ? (
        <aside className="hidden h-full w-[390px] shrink-0 border-l border-slate-200 xl:block">
          <ProjectDetail
            key={selectedProject.id}
            project={selectedProject}
            settings={settings}
            feishuUrl={url}
            noticeDraft={noticeDrafts[selectedProject.id] || null}
            setNoticeDraft={(update) => updateNoticeDraft(selectedProject.id, update)}
            onFieldUpdated={updateProjectRecordField}
            onProjectUpdated={refreshProjects}
            onClose={() => setSelectedProject(undefined)}
          />
        </aside>
      ) : null}

      {selectedProject && !mobile ? (
        <div className="fixed inset-0 z-[70] bg-slate-950/20 xl:hidden" onMouseDown={() => setSelectedProject(undefined)}>
          <aside className="ml-auto h-full w-full max-w-[420px] shadow-xl" onMouseDown={(event) => event.stopPropagation()}>
            <ProjectDetail
              key={selectedProject.id}
              project={selectedProject}
              settings={settings}
              feishuUrl={url}
              noticeDraft={noticeDrafts[selectedProject.id] || null}
              setNoticeDraft={(update) => updateNoticeDraft(selectedProject.id, update)}
              onFieldUpdated={updateProjectRecordField}
              onProjectUpdated={refreshProjects}
              onClose={() => setSelectedProject(undefined)}
            />
          </aside>
        </div>
      ) : null}
      <Dialog open={mobile && Boolean(selectedProject)} onOpenChange={(open) => { if (!open) setSelectedProject(undefined); }}>
        {mobile && selectedProject && <DialogContent className="mobile-project-dialog" showCloseButton={false} aria-describedby={undefined}>
          <DialogTitle className="sr-only">合作详情：{selectedProject.channelName}</DialogTitle>
          <ProjectDetail
            key={selectedProject.id}
            project={selectedProject}
            settings={settings}
            feishuUrl={url}
            noticeDraft={null}
            setNoticeDraft={(update) => updateNoticeDraft(selectedProject.id, update)}
            onFieldUpdated={updateProjectRecordField}
            onProjectUpdated={refreshProjects}
            onClose={() => setSelectedProject(undefined)}
            readOnly
          />
        </DialogContent>}
      </Dialog>
    </div>
  );
}
