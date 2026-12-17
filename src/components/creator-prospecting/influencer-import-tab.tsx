'use client';

import { Fragment, useMemo, useState } from 'react';
import { useProspectWindow } from './use-prospect-window';
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  Database,
  ExternalLink,
  Loader2,
  RefreshCw,
  Search,
  Trash2,
  UserCheck,
  UserPlus,
  Youtube,
} from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectGroup,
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
import { Textarea } from '@/components/ui/textarea';
import {
  canConfirmInvitation,
  canCreateFeishuRecord,
  countryLabel,
  DEVELOPMENT_STATUS_META,
  formatCompactNumber,
  RESOURCE_STATUS_META,
  type Prospect,
  WORKFLOW_META,
} from '@/lib/creator-prospecting';
import { canStartProspectRound, hasConfirmedProspectEmail } from '@/lib/prospect-onboarding';
import { outreachLanguageLabel } from '@/lib/outreach-languages';
import {
  hasProspectEmailAlternatives,
  normalizeProspectEmailCandidates,
  prospectEmailCandidateLabel,
  prospectEmailSelectionMessage,
  prospectEmailSourceLabel,
} from '@/lib/prospect-email-selection';

import { ProspectWriteStatusLine } from './prospect-write-status';

type Props = {
  historyProspects: Prospect[];
  onRetryWrite: (prospect: Prospect) => void;
  onContentTypesChange: (id: string, value: string) => void;
  prospects: Prospect[];
  selectedIds: string[];
  input: string;
  preference: string;
  resolving: boolean;
  checkingDedupe: boolean;
  writingFeishu: boolean;
  preparingResourcePreview: boolean;
  preparingDevelopmentPreview: boolean;
  preparingQuickPreview: boolean;
  deletingProspects: boolean;
  onInputChange: (value: string) => void;
  onPreferenceChange: (value: string) => void;
  onResolve: () => void;
  onCheckDedupe: (items: Prospect[]) => void;
  onAddResources: (items: Prospect[]) => void;
  onCreateRecords: (items: Prospect[]) => void;
  onQuickOnboard: (items: Prospect[]) => void;
  onConfirmInvitation: (items: Prospect[]) => void;
  onEmailChange: (id: string, value: string) => void;
  onEmailSelect: (id: string, email: string) => void;
  onToggleSelected: (id: string, checked: boolean) => void;
  onToggleAll: (ids: string[], checked: boolean) => void;
  onConfirmSuspected: (id: string) => void;
  onUseExistingResource: (id: string) => void;
  onUseExisting: (id: string) => void;
  onRemove: (id: string) => void;
  onRemoveMany: (ids: string[]) => Promise<void>;
  onClearInput: () => void;
};

function normalizeExternalUrl(value: string): string | null {
  const trimmed = value.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^www\./i.test(trimmed)) return `https://${trimmed}`;
  return null;
}

function formatNaturalNumber(value?: number | null) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '-';
  return String(Math.max(0, Math.trunc(value)));
}

async function copyChannelUrl(url: string) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(url);
    } else {
      const textarea = document.createElement('textarea');
      textarea.value = url;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      const copied = document.execCommand('copy');
      textarea.remove();
      if (!copied) throw new Error('copy failed');
    }
    toast.success('频道链接已复制');
  } catch {
    toast.error('复制失败，请稍后重试');
  }
}

function FieldLine({
  label,
  value,
  link = false,
}: {
  label: string;
  value?: string | number | null;
  link?: boolean;
}) {
  const text = value === null || value === undefined || value === '' ? '未填写' : String(value);
  const href = link ? normalizeExternalUrl(text) : null;
  return (
    <div className="min-w-0">
      <p className="text-[11px] text-muted-foreground">{label}</p>
      {href ? (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className="flex min-w-0 items-center gap-1 text-sm text-primary underline-offset-2 hover:underline focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
          title={`${text}（在新标签页打开）`}
          aria-label={`${label}：${text}，在新标签页打开`}
          onClick={(event) => event.stopPropagation()}
        >
          <span className="truncate">{text}</span>
          <ExternalLink className="h-3 w-3 shrink-0" />
        </a>
      ) : (
        <p className="truncate text-sm text-slate-800" title={text}>{text}</p>
      )}
    </div>
  );
}

function ResourceStatusText({
  prospect,
  className,
  label,
}: {
  prospect: Prospect;
  className: string;
  label: string;
}) {
  if (prospect.resourceStatus !== 'suspected') {
    return <p className={className}>{label}</p>;
  }

  const preview = prospect.resourceMatchPreview;
  return (
    <HoverCard openDelay={120} closeDelay={120}>
      <HoverCardTrigger asChild>
        <button
          type="button"
          className={`${className} cursor-help text-left underline decoration-dotted underline-offset-2`}
        >
          {label}
        </button>
      </HoverCardTrigger>
      <HoverCardContent align="start" side="top" className="w-[460px] p-0">
        <div className="border-b bg-amber-50/80 px-4 py-3">
          <p className="font-medium text-amber-900">疑似资源库记录</p>
          <p className="mt-1 text-xs text-amber-800">
            {preview?.matchReason || '暂无资源库预览，请重新飞书查重'}
          </p>
        </div>
        {preview ? (
          <div className="grid gap-3 p-4 sm:grid-cols-2">
            <div className="space-y-2 rounded-md border bg-white/80 p-3">
              <p className="text-xs font-medium text-slate-900">当前识别频道</p>
              <FieldLine label="频道名" value={prospect.title} />
              <FieldLine label="频道链接" value={prospect.url || prospect.sourceUrl || prospect.inputUrl} link />
              <FieldLine label="邮箱" value={prospect.publicEmail} />
              <FieldLine label="地区" value={prospect.country ? countryLabel(prospect.country) : ''} />
            </div>
            <div className="space-y-2 rounded-md border bg-white/80 p-3">
              <p className="text-xs font-medium text-slate-900">飞书资源库记录</p>
              <FieldLine label="频道名" value={preview.channelName} />
              <FieldLine label="频道链接" value={preview.channelUrl} link />
              <FieldLine label="邮箱" value={preview.email} />
              <FieldLine label="地区 / 平台" value={[preview.region, preview.platform].filter(Boolean).join(' / ')} />
              <FieldLine label="备注" value={preview.notes} />
            </div>
          </div>
        ) : (
          <div className="p-4 text-sm text-muted-foreground">
            暂无资源库预览，请重新点击“飞书查重”。
          </div>
        )}
      </HoverCardContent>
    </HoverCard>
  );
}

function DevelopmentStatusText({
  prospect,
  className,
  label,
}: {
  prospect: Prospect;
  className: string;
  label: string;
}) {
  if (prospect.developmentStatus !== 'suspected') {
    return <p className={`mt-0.5 text-xs ${className}`}>{label}</p>;
  }

  const preview = prospect.developmentMatchPreview;
  return (
    <HoverCard openDelay={120} closeDelay={120}>
      <HoverCardTrigger asChild>
        <button
          type="button"
          className={`mt-0.5 cursor-help text-left text-xs underline decoration-dotted underline-offset-2 ${className}`}
        >
          {label}
        </button>
      </HoverCardTrigger>
      <HoverCardContent align="start" side="top" className="w-80">
        <p className="font-medium text-amber-900">疑似历史开发记录</p>
        <p className="mt-1 text-xs text-amber-800">
          {preview?.matchReason || '暂无历史记录预览，请重新飞书查重'}
        </p>
        {preview?.email ? (
          <div className="mt-3 rounded-md border bg-white/80 p-3">
            <FieldLine label="表格邮箱" value={preview.email} />
          </div>
        ) : (
          <p className="mt-3 text-xs text-muted-foreground">该记录没有可读取的邮箱</p>
        )}
        <p className="mt-3 text-xs text-muted-foreground">
          确认为历史记录后，邮箱才会加入候选列表。
        </p>
      </HoverCardContent>
    </HoverCard>
  );
}

export function InfluencerImportTab({
  prospects: pendingProspects,
  historyProspects,
  selectedIds,
  input,
  preference,
  resolving,
  checkingDedupe,
  writingFeishu,
  preparingResourcePreview,
  preparingDevelopmentPreview,
  preparingQuickPreview,
  deletingProspects,
  onInputChange,
  onPreferenceChange,
  onResolve,
  onCheckDedupe,
  onAddResources,
  onCreateRecords,
  onQuickOnboard,
  onConfirmInvitation,
  onEmailChange,
  onEmailSelect,
  onToggleSelected,
  onToggleAll,
  onConfirmSuspected,
  onUseExistingResource,
  onUseExisting,
  onRemove,
  onRemoveMany,
  onClearInput,
  onRetryWrite,
  onContentTypesChange,
}: Props) {
  const [showHistory, setShowHistory] = useState(false);
  const prospects = useMemo(() => showHistory ? [...pendingProspects, ...historyProspects] : pendingProspects,
    [showHistory, pendingProspects, historyProspects]);
  const [query, setQuery] = useState('');
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selected = useMemo(
    () => prospects.filter((item) => selectedSet.has(item.id) && !['checking', 'writing'].includes(item.feishuWriteTask?.status || '')),
    [prospects, selectedSet],
  );
  const visibleProspects = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    if (!normalized) return prospects;
    return prospects.filter((item) => [
      item.title,
      item.channelId,
      item.publicEmail,
      item.url,
      item.inputUrl,
    ].some((value) => String(value || '').toLowerCase().includes(normalized)));
  }, [prospects, query]);
  const { viewport, items, tail, setFocusedId, enabled } = useProspectWindow(visibleProspects, query);
  const allVisibleSelected = visibleProspects.length > 0
    && visibleProspects.every((item) => selectedSet.has(item.id));
  const allProspectsSelected = prospects.length > 0
    && prospects.every((item) => selectedSet.has(item.id));
  const canCheck = selected.some((item) => item.workflowStatus === 'resolved');
  const canCreate = selected.some(canCreateFeishuRecord);
  const canAddResource = selected.some((item) => (
    !item.emailSelectionRequired
    && item.resourceStatus === 'missing'
    && !item.resourceRecordId
  ));
  const canConfirm = selected.some(canConfirmInvitation);
  const canQuickOnboard = selected.some(canStartProspectRound);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <section className="grid gap-3 border-b border-border/70 pb-4 lg:grid-cols-[minmax(320px,0.9fr)_minmax(0,1.1fr)]">
        <div>
          <label htmlFor="creator-links" className="mb-1.5 block text-sm font-semibold">
            批量导入频道链接
          </label>
          <Textarea
            id="creator-links"
            value={input}
            onChange={(event) => onInputChange(event.target.value)}
            placeholder={'每行一个 YouTube 频道链接\n支持 @handle、channel/UC、c/、user/ 和视频链接'}
            className="min-h-28 resize-y bg-white/75"
          />
        </div>
        <div>
          <label htmlFor="creator-preference" className="mb-1.5 block text-sm font-semibold">
            本次开发备注
          </label>
          <Textarea
            id="creator-preference"
            value={preference}
            onChange={(event) => onPreferenceChange(event.target.value)}
            placeholder="填写开发目的、主推产品、预算范围、语气要求等；后续生成开发信时会作为补充背景。"
            className="min-h-28 resize-y bg-white/75"
          />
        </div>
      </section>

      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={onResolve} disabled={resolving}>
          {resolving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-2 h-4 w-4" />}
          识别频道
        </Button>
        <Button variant="outline" onClick={() => onCheckDedupe(selected)} disabled={!canCheck || checkingDedupe}>
          {checkingDedupe ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Database className="mr-2 h-4 w-4" />}
          飞书查重
        </Button>
        <Button
          onClick={() => onQuickOnboard(selected)}
          disabled={!canQuickOnboard || preparingQuickPreview || checkingDedupe || writingFeishu}
          title="未建档的红人：新建红人档案和本轮开发记录；已建档的红人：复用档案，只新建本轮开发记录。"
        >
          {writingFeishu ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <UserCheck className="mr-2 h-4 w-4" />}
          {writingFeishu ? '正在建档…' : `建档并进入邀约（${selected.filter(canStartProspectRound).length}）`}
        </Button>
        <Button
          variant="outline"
          onClick={() => onAddResources(selected)}
          disabled={!canAddResource || preparingResourcePreview || writingFeishu}
        >
          {preparingResourcePreview ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <UserPlus className="mr-2 h-4 w-4" />}
          {preparingResourcePreview ? '准备预览中…' : `加入资源库（${selected.length}）`}
        </Button>
        <Button
          variant="outline"
          onClick={() => onCreateRecords(selected)}
          disabled={!canCreate || preparingDevelopmentPreview || writingFeishu}
        >
          {preparingDevelopmentPreview ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <UserPlus className="mr-2 h-4 w-4" />}
          {preparingDevelopmentPreview ? '准备预览中…' : `仅新建开发记录（${selected.filter(canCreateFeishuRecord).length}）`}
        </Button>
        <Button variant="outline" onClick={() => onConfirmInvitation(selected)} disabled={!canConfirm || writingFeishu}>
          <UserCheck className="mr-2 h-4 w-4" />
          继续本轮邀约（{selected.filter(canConfirmInvitation).length}）
        </Button>
        <Button variant="ghost" onClick={onClearInput} disabled={!input}>
          清空输入
        </Button>
        {selected.length > 0 && (
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button
                variant="outline"
                disabled={deletingProspects}
                className="border-destructive/35 text-destructive hover:border-destructive/55 hover:bg-destructive/5 hover:text-destructive"
              >
                {deletingProspects
                  ? <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  : <Trash2 className="mr-2 h-4 w-4" />}
                {allProspectsSelected ? `删除全部（${selected.length}）` : `删除所选（${selected.length}）`}
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>
                  {allProspectsSelected ? `确认删除全部 ${selected.length} 条线索？` : `确认删除所选 ${selected.length} 条线索？`}
                </AlertDialogTitle>
                <AlertDialogDescription className="space-y-2">
                  <span className="block">将从开发台和云端移除这些线索，24 小时内可在本机撤销。</span>
                  <span className="block font-medium text-foreground">已经创建的飞书红人资源库或开发记录不会被删除。</span>
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel disabled={deletingProspects}>取消</AlertDialogCancel>
                <AlertDialogAction
                  disabled={deletingProspects}
                  className="bg-destructive text-white hover:bg-destructive/90"
                  onClick={(event) => {
                    event.preventDefault();
                    void onRemoveMany(selected.map((item) => item.id));
                  }}
                >
                  {deletingProspects && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  确认删除
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        )}
        <div className="relative ml-auto min-w-56">
          <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="筛选频道、邮箱或链接"
            className="h-9 bg-white/75 pl-8"
          />
        </div>
      </div>

      <label className="flex items-center gap-2 text-xs text-muted-foreground">
        <Checkbox checked={showHistory} onCheckedChange={(checked) => setShowHistory(checked === true)} />
        历史开发记录（{historyProspects.length}）
      </label>

      <div ref={viewport} className="min-h-0 flex-1 overflow-auto rounded-lg border border-border/70 bg-white/70 [overflow-anchor:none] [&>[data-slot=table-container]]:overflow-visible">
        <Table className="min-w-[1180px]" aria-rowcount={visibleProspects.length + 1}>
          <TableHeader className="sticky top-0 z-10 bg-slate-50/95 backdrop-blur">
            <TableRow>
              <TableHead className="w-10">
                <Checkbox
                  checked={allVisibleSelected}
                  onCheckedChange={(checked) => onToggleAll(visibleProspects.map((item) => item.id), Boolean(checked))}
                  aria-label="选择全部可见线索"
                />
              </TableHead>
              <TableHead className="w-12">头像</TableHead>
              <TableHead className="min-w-44">频道</TableHead>
              <TableHead>国家/语言</TableHead>
              <TableHead className="text-right">粉丝数</TableHead>
              <TableHead className="text-right">近期均播</TableHead>
              <TableHead>邮箱</TableHead>
              <TableHead>飞书双表状态</TableHead>
              <TableHead>当前状态</TableHead>
              <TableHead className="w-28 text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map(({ prospect, index, gap }) => {
              const workflow = WORKFLOW_META[prospect.workflowStatus];
              const resourceStatus = RESOURCE_STATUS_META[prospect.resourceStatus];
              const developmentStatus = DEVELOPMENT_STATUS_META[prospect.developmentStatus];
              const channelUrl = prospect.url || prospect.sourceUrl || prospect.inputUrl;
              const clickableChannelUrl = normalizeExternalUrl(channelUrl);
              const emailCandidates = normalizeProspectEmailCandidates(prospect.emailCandidates);
              const emailSourceLabel = prospectEmailSourceLabel(prospect);
              const emailSelectionMessage = prospectEmailSelectionMessage(prospect);
              const selectedCandidate = emailCandidates.find((candidate) => (
                candidate.email.toLowerCase() === prospect.publicEmail?.trim().toLowerCase()
              ));
              const showEmailSelector = prospect.emailSelectionRequired
                || hasProspectEmailAlternatives(prospect);
              return (
                <Fragment key={prospect.id}>
                {gap > 0 && <tr aria-hidden="true"><td colSpan={10} style={{ height: gap, padding: 0 }} /></tr>}
                <TableRow data-row-index={index} aria-rowindex={index + 2} className="align-middle"
                  onFocusCapture={enabled ? () => setFocusedId(prospect.id) : undefined}
                  onBlurCapture={enabled ? () => setFocusedId(undefined) : undefined}>
                  <TableCell>
                    <Checkbox
                      checked={selectedSet.has(prospect.id)}
                      onCheckedChange={(checked) => onToggleSelected(prospect.id, Boolean(checked))}
                      aria-label={`选择 ${prospect.title || prospect.inputUrl}`}
                    />
                  </TableCell>
                  <TableCell>
                    <div className="flex h-9 w-9 items-center justify-center overflow-hidden rounded-md bg-slate-100">
                      {prospect.avatarUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={prospect.avatarUrl} alt="" className="h-full w-full object-cover" />
                      ) : (
                        <Youtube className="h-4 w-4 text-muted-foreground" />
                      )}
                    </div>
                  </TableCell>
                  <TableCell>
                    <div className="max-w-64">
                      <div className="flex min-w-0 items-center gap-1">
                        {clickableChannelUrl ? (
                          <a
                            href={clickableChannelUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="min-w-0 truncate font-medium text-foreground underline-offset-2 hover:text-primary hover:underline focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                            title={`${prospect.title || prospect.inputUrl}（在新标签页打开）`}
                          >
                            {prospect.title || prospect.inputUrl}
                          </a>
                        ) : (
                          <p className="min-w-0 truncate font-medium">{prospect.title || prospect.inputUrl}</p>
                        )}
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-6 w-6 shrink-0 text-muted-foreground hover:text-primary"
                          title="复制频道链接"
                          aria-label={`复制 ${prospect.title || prospect.inputUrl} 的频道链接`}
                          onClick={() => void copyChannelUrl(clickableChannelUrl || channelUrl)}
                        >
                          <Copy className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                      <p className="mt-0.5 truncate text-xs text-primary">
                        {prospect.customUrl || prospect.channelId || '频道链接'}
                      </p>
                    </div>
                  </TableCell>
                  <TableCell>
                    <p>{countryLabel(prospect.country)}</p>
                    <p className="text-xs text-muted-foreground">
                      {prospect.language ? `${outreachLanguageLabel(prospect.language)}${prospect.languageSource === 'inferred' ? '（推断）' : ''}` : '语言未知'}
                    </p>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{formatNaturalNumber(prospect.subscriberCount)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatCompactNumber(prospect.recentAverageViews)}</TableCell>
                  <TableCell className="min-w-72">
                    <Input
                      type="email"
                      value={prospect.publicEmail || ''}
                      onChange={(event) => onEmailChange(prospect.id, event.target.value)}
                      placeholder="填写邮箱"
                      className="h-8 bg-white"
                      aria-invalid={prospect.emailSelectionRequired || undefined}
                    />
                    {emailSelectionMessage ? (
                      <p className="mt-1 flex items-center gap-1 text-xs text-amber-700">
                        <AlertTriangle className="size-3.5" />
                        {emailSelectionMessage}
                      </p>
                    ) : emailSourceLabel ? (
                      <p className="mt-1 text-xs text-emerald-700">{emailSourceLabel}</p>
                    ) : (
                      <p className="mt-1 flex items-center gap-1 text-xs text-amber-700">
                        <AlertTriangle className="size-3.5" />
                        未填邮箱时双表邮箱为空
                      </p>
                    )}
                    {showEmailSelector && (
                      <Select
                        value={selectedCandidate?.email}
                        onValueChange={(value) => onEmailSelect(prospect.id, value)}
                      >
                        <SelectTrigger className="mt-2 h-8 w-full" aria-label="选择候选邮箱">
                          <SelectValue placeholder="选择邮箱" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectGroup>
                            {emailCandidates.map((candidate) => (
                              <SelectItem key={candidate.email.toLowerCase()} value={candidate.email}>
                                <span className="flex min-w-0 items-center gap-2">
                                  <span className="truncate">{candidate.email}</span>
                                  <span className="shrink-0 text-xs text-muted-foreground">
                                    {prospectEmailCandidateLabel(candidate)}
                                  </span>
                                </span>
                              </SelectItem>
                            ))}
                          </SelectGroup>
                        </SelectContent>
                      </Select>
                    )}
                    <p className="mt-1 text-xs text-muted-foreground">
                      {prospect.emailSelectionRequired ? '选择后会写入资源库和开发记录表' : '会写入资源库和开发记录表'}
                    </p>
                    {!prospect.emailSelectionRequired && !hasConfirmedProspectEmail(prospect) ? <p className="mt-1 text-xs text-amber-700">发起邀约前，请填写一个有效邮箱。</p> : null}
                  </TableCell>
                  <TableCell>
                    <ResourceStatusText
                      prospect={prospect}
                      className={resourceStatus.className}
                      label={resourceStatus.label}
                    />
                    <DevelopmentStatusText
                      prospect={prospect}
                      className={developmentStatus.className}
                      label={developmentStatus.label}
                    />
                    {prospect.duplicateReason && (
                      <p className="mt-0.5 max-w-40 truncate text-xs text-muted-foreground" title={prospect.duplicateReason}>
                        {prospect.duplicateReason}
                      </p>
                    )}
                  </TableCell>
                  <TableCell>
                    <Badge variant="outline" className={workflow.className}>{workflow.label}</Badge>
                    {prospect.outreachRoundId ? <p className="mt-1 text-xs text-muted-foreground">本轮建立于 {new Date(prospect.outreachRoundStartedAt || prospect.createdAt).toLocaleString('zh-CN')}</p> : null}
                    <ProspectWriteStatusLine prospect={prospect} onRetry={onRetryWrite} />
                    {prospect.resourceStatus === 'missing' ? <Input
                      aria-label={`${prospect.title || prospect.inputUrl} 内容类型`}
                      placeholder="内容类型（可选，逗号分隔）"
                      className="mt-2 min-w-40"
                      defaultValue={(prospect.resourceContentTypes || []).join('，')}
                      onBlur={(event) => {
                        if (event.target.value.trim() !== (prospect.resourceContentTypes || []).join('，')) onContentTypesChange(prospect.id, event.target.value);
                      }}
                    /> : null}
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-1">
                      {(prospect.resourceStatus === 'suspected' || prospect.developmentStatus === 'suspected')
                        && !prospect.duplicateConfirmedUnique && (
                        <Button
                          variant="ghost"
                          size="sm"
                          title="不关联疑似记录，允许新建红人信息"
                          onClick={() => onConfirmSuspected(prospect.id)}
                        >
                          <CheckCircle2 className="mr-1 h-4 w-4" />
                          确认为新红人
                        </Button>
                      )}
                      {prospect.resourceStatus === 'suspected' && prospect.resourceRecordId && (
                        <Button variant="ghost" size="sm" onClick={() => onUseExistingResource(prospect.id)}>
                          关联资源记录
                        </Button>
                      )}
                      {prospect.developmentStatus === 'suspected' && prospect.duplicateRecordId && (
                        <Button variant="ghost" size="sm" onClick={() => onUseExisting(prospect.id)}>
                          确认为历史记录
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        size="icon"
                        title="移除线索"
                        disabled={deletingProspects || ['checking', 'writing'].includes(prospect.feishuWriteTask?.status || '')}
                        aria-label={`移除 ${prospect.title || prospect.inputUrl}`}
                        onClick={() => onRemove(prospect.id)}
                        className="text-muted-foreground hover:text-destructive"
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
                </Fragment>
              );
            })}
            {tail > 0 && <tr aria-hidden="true"><td colSpan={10} style={{ height: tail, padding: 0 }} /></tr>}
            {visibleProspects.length === 0 && (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={10} className="h-44 text-center">
                  <Youtube className="mx-auto mb-2 h-8 w-8 text-muted-foreground" />
                  <p className="font-medium">{prospects.length ? '没有符合筛选条件的线索' : '还没有录入红人'}</p>
                  <p className="mt-1 text-sm text-muted-foreground">粘贴 YouTube 频道链接并点击“识别频道”。</p>
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
