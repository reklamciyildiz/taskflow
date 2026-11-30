'use client';
import {T as AppT,useAppLocale} from '@/components/i18n/AppLocaleProvider';


import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import {
  ArrowDownAZ,
  ArrowUpAZ,
  CalendarDays,
  CheckCircle2,
  Columns3,
  Filter,
  Layers,
  LayoutGrid,
  List,
  MoreHorizontal,
  RotateCcw,
  Search,
  Settings2,
} from 'lucide-react';
import { useTaskContext, type Task, type TaskPriority } from '@/components/TaskContext';
import { DependencyStatusBadge } from '@/components/action/DependencyStatusBadge';
import { useTeamDependencySummary } from '@/hooks/useTeamDependencySummary';
import { matchesDependencyFilter, type DependencyStatusFilter } from '@/lib/task-dependency-ui';
import { CreateProjectModal } from '@/components/CreateProjectModal';
import { WorkSchedulePicker } from '@/components/schedule/WorkSchedulePicker';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useProcessProperties } from '@/hooks/useProcessProperties';
import { PROPERTY_COLOR_CLASSES, type ProcessProperty } from '@/lib/process-properties';
import {
  filterAndSortOperationalTasks,
  hasOperationalFilters,
  propertyValuesByTask,
  UNASSIGNED_FILTER,
  type OperationalSort,
  type OperationalSortField,
  type OperationalTableFilters,
} from '@/lib/operational-table';
import { isTerminalBoardColumn } from '@/lib/types';
import { resolveStageLifecycle } from '@/lib/stage-lifecycle';
import type { ProjectColumnConfig } from '@/lib/types';
import { scheduleChipLabel } from '@/lib/schedule-presentation';
import { cn } from '@/lib/utils';

const ALL = '__all__';
const NATIVE_COLUMNS = ['stage', 'priority', 'assignee', 'schedule', 'client'] as const;
type NativeColumn = typeof NATIVE_COLUMNS[number];
type ColumnId = NativeColumn | `property:${string}`;

const priorityConfig: Record<TaskPriority, { label: string }> = {
  low: { label: 'Low' },
  medium: { label: 'Medium' },
  high: { label: 'High' },
  urgent: { label: 'Urgent' },
};

const emptyFilters = (): OperationalTableFilters => ({
  stage: null,
  priority: null,
  assignee: null,
  properties: {},
});

function tablePreferenceKey(organizationId: string | null, userId: string | undefined, teamId: string | undefined, processId: string | null) {
  if (!organizationId || !userId || !teamId) return '';
  return `axiom:operational-table:${organizationId}:${userId}:${teamId}:${processId ?? 'general'}`;
}

function InlineSelect({
  value,
  disabled,
  label,
  onValueChange,
  children,
  compact = false,
}: {
  value: string;
  disabled?: boolean;
  label: string;
  onValueChange: (value: string) => void;
  children: ReactNode;
  compact?: boolean;
}) {
  return (
    <Select value={value} disabled={disabled} onValueChange={onValueChange}>
      <SelectTrigger aria-label={label} className={cn("h-11 min-w-0 md:h-8 border-transparent bg-transparent px-2 text-xs hover:border-border/70 hover:bg-muted/40 disabled:opacity-100 disabled:text-muted-foreground [&>span]:truncate", compact ? "w-full" : "md:min-w-[128px]")}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>{children}</SelectContent>
    </Select>
  );
}

function CompletionControl({ task, columns, disabled, blocked = false, onChange }: {
  task: Task; columns: ProjectColumnConfig[]; disabled: boolean; blocked?: boolean; onChange: (status: string) => void;
}) {
  const {t}=useAppLocale();
  const [open, setOpen] = useState(false);
  const lifecycle = resolveStageLifecycle(task.status, columns);
  const targets = columns.filter(column => isTerminalBoardColumn(column.id, columns) !== lifecycle.isTerminal);
  const recurring = task.schedule?.scheduleType === 'recurring';
  const unavailable = disabled || (blocked && !lifecycle.isTerminal) || !lifecycle.resolved || !targets.length || recurring;
  const label = blocked && !lifecycle.isTerminal ? t('Complete prerequisites before finishing {title}',{title:task.title}) : recurring ? t('Complete occurrences of {title} in Planner',{title:task.title})
    : !targets.length ? (lifecycle.isTerminal
      ? t('No open stage configured for {title}',{title:task.title})
      : t('No terminal stage configured for {title}',{title:task.title}))
    : lifecycle.isTerminal
      ? t('Mark {title} open',{title:task.title})
      : t('Mark {title} complete',{title:task.title});
  return <Popover open={open} onOpenChange={next => setOpen(next && !unavailable && targets.length > 1)}>
    <label className="flex h-11 w-11 items-center justify-center md:h-8 md:w-6" title={label}>
      <PopoverTrigger asChild>
        <Checkbox className="h-6 w-6 md:h-4 md:w-4" checked={lifecycle.isTerminal} disabled={unavailable}
          aria-label={label} title={label} onCheckedChange={() => {
            if (targets.length === 1) onChange(targets[0].id); else setOpen(true);
          }} />
      </PopoverTrigger>
    </label>
    <PopoverContent align="start" className="w-64 p-2">
      <p className="px-2 py-1 text-xs text-muted-foreground">{t(lifecycle.isTerminal ? 'Choose an open stage' : 'Choose a terminal stage')}</p>
      {targets.map(stage => <button key={stage.id} type="button" className="block min-h-[44px] w-full rounded px-2 text-left text-sm hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring" onClick={() => { onChange(stage.id); setOpen(false); }}>{stage.title}</button>)}
    </PopoverContent>
  </Popover>;
}

function ScheduleCell({ task, disabled }: { task: Task; disabled: boolean }) {
  const {t}=useAppLocale();
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          aria-label={t("Schedule for {title}",{title:task.title})}
          className="inline-flex h-11 md:h-8 max-w-full md:max-w-[170px] items-center gap-1.5 rounded-md px-2 text-left text-xs text-muted-foreground hover:bg-muted/50 hover:text-foreground disabled:cursor-default"
        >
          <CalendarDays className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{task.schedule ? t(scheduleChipLabel(task.schedule)) : t('Unscheduled')}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(92vw,380px)] border-0 bg-transparent p-0 shadow-none">
        <WorkSchedulePicker
          source={{ sourceType: 'action', taskId: task.id }}
          initialSchedule={task.schedule ?? null}
          disabled={disabled}
          onRequestClose={() => setOpen(false)}
        />
      </PopoverContent>
    </Popover>
  );
}

export function TaskList({ allowProcessAdministration = true, mobileCompact = false }: { allowProcessAdministration?: boolean; mobileCompact?: boolean } = {}) {
  const {t}=useAppLocale();
  const {
    tasks,
    currentTeam,
    currentUser,
    organizationId,
    boardScope,
    setBoardScope,
    boardProject,
    projects,
    currentUserRole,
    updateTask,
    deleteTask,
    canCompleteTask,
    canEditTask,
    canDeleteTask,
    openTaskEditor,
    boardColumns,
    loading,
  } = useTaskContext();
  const dependencySummary = useTeamDependencySummary(currentTeam?.id, tasks);
  const [dependencyFilter, setDependencyFilter] = useState<DependencyStatusFilter>('all');
  const activeDependencyFilter = dependencySummary.loading || dependencySummary.error ? 'all' : dependencyFilter;
  const processId = boardScope.type === 'project' ? boardScope.projectId : null;
  const properties = useProcessProperties(processId, currentTeam?.id);
  const [searchQuery, setSearchQuery] = useState('');
  const [filters, setFilters] = useState<OperationalTableFilters>(emptyFilters);
  const [sort, setSort] = useState<OperationalSort>({ field: 'schedule', direction: 'asc' });
  const [visibleColumns, setVisibleColumns] = useState<ColumnId[]>(mobileCompact ? ['stage', 'priority', 'schedule'] : [...NATIVE_COLUMNS]);
  const [layoutPreference, setLayoutPreference] = useState<{ key: string; layout: 'table' | 'grid' }>({ key: '', layout: 'table' });
  const [pendingFields, setPendingFields] = useState<Set<string>>(() => new Set());
  const pendingRef = useRef(new Set<string>());
  const [expandedRows, setExpandedRows] = useState<Set<string>>(() => new Set());
  const [showFilters, setShowFilters] = useState(false);
  const [isCreateProjectOpen, setIsCreateProjectOpen] = useState(false);
  const [editingProjectId, setEditingProjectId] = useState<string | null>(null);

  const projectsForTeam = useMemo(() => {
    if (!currentTeam) return projects;
    return projects.filter((project) => !project.teamId || project.teamId === currentTeam.id);
  }, [projects, currentTeam]);
  const activeProperties = useMemo(
    () => properties.data?.properties.filter((property) => !property.archived_at) ?? [],
    [properties.data?.properties],
  );
  const propertySignature = activeProperties.map((property) => property.id).join(',');
  const preferenceKey = tablePreferenceKey(organizationId, currentUser?.id, currentTeam?.id, processId);
  const layoutKey = preferenceKey ? `${preferenceKey}:layout` : '';
  const layout = layoutPreference.key === layoutKey ? layoutPreference.layout : 'table';
  useEffect(() => {
    let saved: 'table' | 'grid' = 'table';
    try { if (layoutKey && window.localStorage.getItem(layoutKey) === 'grid') saved = 'grid'; } catch { /* optional storage */ }
    setLayoutPreference({ key: layoutKey, layout: saved });
  }, [layoutKey]);
  const changeLayout = (next: 'table' | 'grid') => {
    setLayoutPreference({ key: layoutKey, layout: next });
    if (layoutKey) {
      try { window.localStorage.setItem(layoutKey, next); } catch { /* optional storage */ }
    }
  };

  useEffect(() => {
    setSearchQuery('');
    setFilters(emptyFilters());
    setSort({ field: 'schedule', direction: 'asc' });
    setDependencyFilter('all');
    setExpandedRows(new Set());
  }, [processId, currentTeam?.id]);

  useEffect(() => {
    const available = new Set<ColumnId>([
      ...NATIVE_COLUMNS,
      ...activeProperties.map((property) => `property:${property.id}` as const),
    ]);
    let next: ColumnId[] = mobileCompact ? ['stage', 'priority', 'schedule'] : [...available];
    if (preferenceKey) {
      try {
        const stored = window.localStorage.getItem(preferenceKey);
        if (stored) {
          const parsed = JSON.parse(stored) as unknown;
          if (Array.isArray(parsed)) next = parsed.filter((value): value is ColumnId => typeof value === 'string' && available.has(value as ColumnId));
        }
      } catch {
        // A corrupt local preference must not block the table.
      }
    }
    setVisibleColumns(next);
  }, [preferenceKey, propertySignature, activeProperties, mobileCompact]);

  useEffect(() => {
    setFilters((current) => {
      if (!current.stage || boardColumns.some((column) => column.id === current.stage)) return current;
      return { ...current, stage: null };
    });
  }, [boardColumns]);

  const scopedTasks = useMemo(() => tasks.filter((task) => {
    if (task.teamId !== currentTeam?.id) return false;
    return boardScope.type === 'general' ? task.projectId == null : task.projectId === boardScope.projectId;
  }), [tasks, currentTeam?.id, boardScope]);
  const selections = useMemo(
    () => propertyValuesByTask(properties.data?.values ?? []),
    [properties.data?.values],
  );
  const stageLabels = useMemo(() => new Map(boardColumns.map((column) => [column.id, column.title])), [boardColumns]);
  const assigneeLabels = useMemo(
    () => new Map((currentTeam?.members ?? []).map((member) => [member.id, member.name])),
    [currentTeam?.members],
  );
  const filteredTasks = useMemo(() => {
    const sorted = filterAndSortOperationalTasks({
      tasks: scopedTasks,
      search: searchQuery,
      filters,
      sort,
      values: properties.data?.values ?? [],
      options: properties.data?.options ?? [],
      stageLabels,
      assigneeLabels,
    });
    return activeDependencyFilter === 'all' ? sorted : sorted.filter(task =>
      matchesDependencyFilter(dependencySummary.items[task.id], activeDependencyFilter));
  }, [scopedTasks, searchQuery, filters, sort, properties.data?.values, properties.data?.options,
    stageLabels, assigneeLabels, activeDependencyFilter, dependencySummary.items]);

  const persistVisibleColumns = (next: ColumnId[]) => {
    setVisibleColumns(next);
    if (!preferenceKey) return;
    try { window.localStorage.setItem(preferenceKey, JSON.stringify(next)); } catch { /* local preferences are best effort */ }
  };
  const toggleColumn = (id: ColumnId, checked: boolean) => {
    persistVisibleColumns(checked
      ? [...visibleColumns, id].filter((value, index, all) => all.indexOf(value) === index)
      : visibleColumns.filter((column) => column !== id));
  };

  const mutateTaskField = async (task: Task, field: string, changes: Parameters<typeof updateTask>[1]) => {
    const key = `${task.id}:${field}`;
    if (pendingRef.current.has(key)) return;
    pendingRef.current.add(key);
    setPendingFields((current) => new Set(current).add(key));
    try {
      const ok = await updateTask(task.id, changes);
      if (!ok) toast.error(t('Action could not be updated. Your previous value was restored.'));
    } finally {
      pendingRef.current.delete(key);
      setPendingFields((current) => {
        const next = new Set(current);
        next.delete(key);
        return next;
      });
    }
  };
  const isPending = (taskId: string, field: string) => pendingFields.has(`${taskId}:${field}`);

  const setPropertyFilter = (propertyId: string, value: string) => {
    setFilters((current) => {
      const next = { ...current.properties };
      if (value === ALL) delete next[propertyId]; else next[propertyId] = value;
      return { ...current, properties: next };
    });
  };
  const propertyForColumn = (column: ColumnId): ProcessProperty | undefined =>
    column.startsWith('property:')
      ? activeProperties.find((property) => property.id === column.slice('property:'.length))
      : undefined;
  const setSortField = (field: string) => setSort((current) => ({ ...current, field: field as OperationalSortField }));

  const headerLabel = (column: ColumnId) => {
    if (column === 'stage') return t('Stage');
    if (column === 'priority') return t('Priority');
    if (column === 'assignee') return t('Assignee');
    if (column === 'schedule') return t('Schedule');
    if (column === 'client') return t('Client');
    return propertyForColumn(column)?.name ?? t('Property');
  };

  // Both layouts render the same authorized controls and the same filtered dataset.
  const renderField = (task: Task, column: ColumnId, compact = false) => {
    const canEdit = canEditTask(task.createdBy, task.assigneeId);
    const terminal = isTerminalBoardColumn(task.status, boardColumns);
    const taskSelections = selections.get(task.id);
    if (column === 'stage') return <InlineSelect compact={compact} label={t('Stage for {title}',{title:task.title})} value={task.status} disabled={!canEdit || isPending(task.id, 'status')} onValueChange={(status) => void mutateTaskField(task, 'status', { status })}>{!boardColumns.some((stage) => stage.id === task.status) && <SelectItem value={task.status}>{t('Unresolved ({stage})',{stage:task.status})}</SelectItem>}{boardColumns.map((stage) => <SelectItem key={stage.id} value={stage.id} disabled={isTerminalBoardColumn(stage.id, boardColumns) && (!canCompleteTask(task.assigneeId) || Boolean(dependencySummary.items[task.id]?.blocked && !terminal))}>{stage.title}</SelectItem>)}</InlineSelect>;
    if (column === 'priority') return <InlineSelect compact={compact} label={t("Priority for {title}",{title:task.title})} value={task.priority} disabled={!canEdit || isPending(task.id, 'priority')} onValueChange={(priority) => void mutateTaskField(task, 'priority', { priority: priority as TaskPriority })}>{Object.entries(priorityConfig).map(([value, config]) => <SelectItem key={value} value={value}>{t(config.label)}</SelectItem>)}</InlineSelect>;
    if (column === 'assignee') return <InlineSelect compact={compact} label={t('Assignee for {title}',{title:task.title})} value={task.assigneeId ?? UNASSIGNED_FILTER} disabled={!canEdit || isPending(task.id, 'assignee')} onValueChange={(assigneeId) => void mutateTaskField(task, 'assignee', { assigneeId: assigneeId === UNASSIGNED_FILTER ? null : assigneeId })}><SelectItem value={UNASSIGNED_FILTER}><AppT text="Unassigned"/></SelectItem>{currentTeam?.members.map((member) => <SelectItem key={member.id} value={member.id}>{member.name}</SelectItem>)}</InlineSelect>;
    if (column === 'schedule') return <ScheduleCell task={task} disabled={!canEdit} />;
    if (column === 'client') return <span className="block truncate px-2 py-2 text-xs text-muted-foreground" title={task.customerName ?? undefined}>{task.customerName ?? '—'}</span>;
    const property = propertyForColumn(column);
    if (!property) return null;
    const selected = taskSelections?.get(property.id) ?? UNASSIGNED_FILTER;
    const options = properties.data?.options.filter((option) => option.property_id === property.id && (!option.archived_at || option.id === selected)) ?? [];
    return <InlineSelect compact={compact} label={t('{name} for {title}',{name:property.name,title:task.title})} value={selected} disabled={!canEdit || properties.isValuePending(task.id, property.id)} onValueChange={(optionId) => { void properties.setValue(task.id, property.id, optionId === UNASSIGNED_FILTER ? null : optionId).catch((error) => toast.error(error instanceof Error ? error.message : t('Property could not be updated'))); }}><SelectItem value={UNASSIGNED_FILTER}><AppT text="Unassigned"/></SelectItem>{options.map((option) => <SelectItem key={option.id} value={option.id} disabled={!!option.archived_at}><span className="inline-flex items-center gap-2"><span className={`h-2 w-2 rounded-full ${PROPERTY_COLOR_CLASSES[option.color]}`} />{option.label}{option.archived_at ? ' '+t('(archived)') : ''}</span></SelectItem>)}</InlineSelect>;
  };

  const renderCompletion = (task: Task) => (
    <CompletionControl task={task} columns={boardColumns}
      blocked={dependencySummary.items[task.id]?.blocked}
      disabled={!canCompleteTask(task.assigneeId) || isPending(task.id, 'status')}
      onChange={status => void mutateTaskField(task, 'status', { status })} />
  );
  const renderMenu = (task: Task, compact = false) => (
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button variant="ghost" size="icon" className={cn("h-11 w-11 md:h-8 md:w-8", !compact && "opacity-100 md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100")} aria-label={t("Actions for {title}",{title:task.title})}><MoreHorizontal className="h-4 w-4" /></Button></DropdownMenuTrigger>
      <DropdownMenuContent align="end"><DropdownMenuItem onSelect={() => openTaskEditor(task.id)}><AppT text="Open Action"/></DropdownMenuItem>{canDeleteTask(task.createdBy) && <DropdownMenuItem className="text-destructive" onSelect={() => void deleteTask(task.id)}><AppT text="Delete"/></DropdownMenuItem>}</DropdownMenuContent>
    </DropdownMenu>
  );
  const primaryColumns = visibleColumns.filter(column => ['stage', 'priority', 'assignee', 'schedule'].includes(column));
  const secondaryColumns = visibleColumns.filter(column => !['stage', 'priority', 'assignee', 'schedule'].includes(column));
  const toggleDetails = (taskId: string) => setExpandedRows(current => {
    const next = new Set(current);
    if (next.has(taskId)) next.delete(taskId); else next.add(taskId);
    return next;
  });

  return (
    <div className="h-full min-w-0 max-w-full space-y-3 md:space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-xl md:text-2xl font-bold text-foreground">{t('List View')}</h1>
          <p className="mt-1 hidden md:block text-sm text-muted-foreground">
            {t('Edit operational metadata inline in {name}',{name:boardProject?.name ?? t('Inbox')})}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {projectsForTeam.length > 0 && (
            <Select value={processId ?? '__inbox__'} onValueChange={(value) => setBoardScope(value === '__inbox__' ? { type: 'general' } : { type: 'project', projectId: value })}>
              <SelectTrigger aria-label={t("Table process")} className="h-11 w-full min-w-0 sm:w-auto sm:min-w-[210px]"><SelectValue placeholder={t("Choose process")} /></SelectTrigger>
              <SelectContent><SelectItem value="__inbox__"><AppT text="Inbox"/></SelectItem>{projectsForTeam.map((project) => <SelectItem key={project.id} value={project.id}>{project.name}</SelectItem>)}</SelectContent>
            </Select>
          )}
          {allowProcessAdministration && currentUserRole === 'admin' && (
            <>
              <Button variant="outline" size="sm" className="h-9 gap-2" onClick={() => setIsCreateProjectOpen(true)}><Layers className="h-4 w-4" /><AppT text="New process"/></Button>
              <Button variant="outline" size="icon" className="h-9 w-9" disabled={!boardProject} onClick={() => setEditingProjectId(boardProject?.id ?? null)} aria-label={t("Edit selected process")}><Settings2 className="h-4 w-4" /></Button>
            </>
          )}
        </div>
      </div>

      <div className="rounded-xl border border-border/60 bg-card/40 p-3 shadow-sm">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
          <div className="relative min-w-0 flex-1">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input aria-label={t("Search actions and property values")} value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} placeholder={t("Search actions and property values…")} className="h-11 md:h-9 pl-9" />
          </div>
          <Button variant="ghost" className="h-11 md:hidden" aria-expanded={showFilters} aria-controls="table-filters" onClick={() => setShowFilters(value => !value)}><Filter className="mr-2 h-4 w-4" />{t('Filters')}{hasOperationalFilters(filters) ? t(' (active)') : ''}</Button>
          <div id="table-filters" className={cn('flex-wrap items-center gap-2 md:flex max-md:[&_button]:min-h-[44px]', showFilters ? 'flex' : 'hidden')}>
            <span className="inline-flex h-8 items-center gap-1.5 text-xs font-medium text-muted-foreground"><Filter className="h-3.5 w-3.5" /><AppT text="Filters"/></span>
            <Select value={filters.stage ?? ALL} onValueChange={(value) => setFilters((current) => ({ ...current, stage: value === ALL ? null : value }))}>
              <SelectTrigger aria-label={t("Filter by stage")} className="h-8 w-[150px] text-xs"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value={ALL}><AppT text="All stages"/></SelectItem>{boardColumns.map((column) => <SelectItem key={column.id} value={column.id}>{column.title}</SelectItem>)}</SelectContent>
            </Select>
            <Select value={filters.priority ?? ALL} onValueChange={(value) => setFilters((current) => ({ ...current, priority: value === ALL ? null : value as TaskPriority }))}>
              <SelectTrigger aria-label={t("Filter by priority")} className="h-8 w-[138px] text-xs"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value={ALL}><AppT text="All priorities"/></SelectItem>{Object.entries(priorityConfig).map(([value, config]) => <SelectItem key={value} value={value}>{t(config.label)}</SelectItem>)}</SelectContent>
            </Select>
            <Select value={filters.assignee ?? ALL} onValueChange={(value) => setFilters((current) => ({ ...current, assignee: value === ALL ? null : value }))}>
              <SelectTrigger aria-label={t("Filter by assignee")} className="h-8 w-[150px] text-xs"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value={ALL}><AppT text="All assignees"/></SelectItem><SelectItem value={UNASSIGNED_FILTER}><AppT text="Unassigned"/></SelectItem>{currentTeam?.members.map((member) => <SelectItem key={member.id} value={member.id}>{member.name}</SelectItem>)}</SelectContent>
            </Select>
            <Select value={activeDependencyFilter}
              disabled={dependencySummary.loading || dependencySummary.error}
              onValueChange={value => setDependencyFilter(value as DependencyStatusFilter)}>
              <SelectTrigger aria-label={t('Filter by dependency status')} className="h-9 w-[165px] text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t('All dependencies')}</SelectItem>
                <SelectItem value="blocked">{t('Blocked')}</SelectItem>
                <SelectItem value="ready">{t('Ready to proceed')}</SelectItem>
                <SelectItem value="blocking">{t('Blocking')}</SelectItem>
              </SelectContent>
            </Select>
            {activeProperties.map((property) => (
              <Select key={property.id} value={filters.properties[property.id] ?? ALL} onValueChange={(value) => setPropertyFilter(property.id, value)}>
                <SelectTrigger aria-label={t('Filter by {name}',{name:property.name})} className="h-8 w-[150px] text-xs"><SelectValue placeholder={property.name} /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>{t('All {name}',{name:property.name})}</SelectItem>
                  <SelectItem value={UNASSIGNED_FILTER}><AppT text="Unassigned"/></SelectItem>
                  {properties.data?.options.filter((option) => option.property_id === property.id && !option.archived_at).map((option) => <SelectItem key={option.id} value={option.id}>{option.label}</SelectItem>)}
                </SelectContent>
              </Select>
            ))}
            {(hasOperationalFilters(filters) || searchQuery || dependencyFilter !== 'all') && <Button variant="ghost" size="sm" className="h-8 gap-1.5 text-xs" onClick={() => { setFilters(emptyFilters()); setSearchQuery(''); setDependencyFilter('all'); }}><RotateCcw className="h-3.5 w-3.5" /><AppT text="Clear"/></Button>}
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border/50 pt-3">
          <p className="text-xs text-muted-foreground">{t('{visible} of {total} Actions',{visible:filteredTasks.length,total:scopedTasks.length})}</p>
          <div className="flex min-w-0 flex-wrap items-center gap-2 max-md:[&_button]:min-h-[44px]">
            <Select value={sort.field} onValueChange={setSortField}>
              <SelectTrigger aria-label={t("Sort table")} className="h-8 w-[150px] text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="title"><AppT text="Sort by title"/></SelectItem><SelectItem value="stage"><AppT text="Sort by stage"/></SelectItem><SelectItem value="priority"><AppT text="Sort by priority"/></SelectItem><SelectItem value="assignee"><AppT text="Sort by assignee"/></SelectItem><SelectItem value="schedule"><AppT text="Sort by schedule"/></SelectItem><SelectItem value="client"><AppT text="Sort by client"/></SelectItem><SelectItem value="created"><AppT text="Sort by created"/></SelectItem>
                {activeProperties.map((property) => <SelectItem key={property.id} value={`property:${property.id}`}>{t('Sort by {name}',{name:property.name})}</SelectItem>)}
              </SelectContent>
            </Select>
            <Button variant="outline" size="icon" className="h-8 w-8" onClick={() => setSort((current) => ({ ...current, direction: current.direction === 'asc' ? 'desc' : 'asc' }))} aria-label={t(sort.direction === 'asc' ? 'Sort descending' : 'Sort ascending')}>
              {sort.direction === 'asc' ? <ArrowDownAZ className="h-4 w-4" /> : <ArrowUpAZ className="h-4 w-4" />}
            </Button>
            <div role="group" aria-label={t("View layout")} className="inline-flex shrink-0 items-center gap-0.5 rounded-lg border border-border/65 bg-muted/30 p-0.5" data-list-layout-switch>
              <Button type="button" size="sm" variant={layout === "table" ? "secondary" : "ghost"} aria-pressed={layout === "table"} aria-label={t("Table view")} onClick={() => changeLayout("table")} className="h-8 gap-1.5 rounded-md px-2.5 text-xs"><List className="h-3.5 w-3.5" aria-hidden />{t("Table")}</Button>
              <Button type="button" size="sm" variant={layout === "grid" ? "secondary" : "ghost"} aria-pressed={layout === "grid"} aria-label={t("Card view")} onClick={() => changeLayout("grid")} className="h-8 gap-1.5 rounded-md px-2.5 text-xs"><LayoutGrid className="h-3.5 w-3.5" aria-hidden />{t("Grid")}</Button>
            </div>
            <DropdownMenu>
              <DropdownMenuTrigger asChild><Button variant="outline" size="sm" className="h-8 gap-1.5 text-xs"><Columns3 className="h-3.5 w-3.5" /><AppT text="Columns"/></Button></DropdownMenuTrigger>
              <DropdownMenuContent align="end" sideOffset={8} className="max-h-[min(52dvh,20rem)] w-56 max-w-[calc(100vw-2rem)] overflow-y-auto">
                <DropdownMenuLabel><AppT text="Visible columns"/></DropdownMenuLabel>
                <DropdownMenuCheckboxItem checked disabled><AppT text="Action"/></DropdownMenuCheckboxItem>
                {NATIVE_COLUMNS.map((column) => <DropdownMenuCheckboxItem key={column} checked={visibleColumns.includes(column)} onCheckedChange={(checked) => toggleColumn(column, checked === true)}>{headerLabel(column)}</DropdownMenuCheckboxItem>)}
                {activeProperties.length > 0 && <DropdownMenuSeparator />}
                {activeProperties.map((property) => {
                  const column = `property:${property.id}` as const;
                  return <DropdownMenuCheckboxItem key={property.id} checked={visibleColumns.includes(column)} onCheckedChange={(checked) => toggleColumn(column, checked === true)}>{property.name}</DropdownMenuCheckboxItem>;
                })}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
        {dependencySummary.error && <p className="mt-2 text-xs text-destructive" role="status">{t('Dependency filters unavailable. Showing all Actions.')}</p>}
        {properties.error && <p className="mt-2 text-xs text-destructive"><AppT text="Properties could not be loaded."/><button className="underline" onClick={() => void properties.reload()}><AppT text="Retry"/></button></p>}
      </div>

      <div className={cn("min-w-0 max-w-full", (layout === 'table' || filteredTasks.length === 0) && "overflow-hidden rounded-xl border border-border/60 bg-card/30 shadow-sm")}>
        {layout === 'grid' && filteredTasks.length > 0 ? (
          <div data-list-grid className="grid min-w-0 grid-cols-[repeat(auto-fill,minmax(min(100%,248px),1fr))] items-start gap-2.5 md:gap-3">
            {filteredTasks.map(task => {
              const terminal = isTerminalBoardColumn(task.status, boardColumns);
              const expanded = expandedRows.has(task.id);
              return (
                <article key={task.id} data-list-card={task.id} className="group min-w-0 overflow-hidden rounded-xl border border-border/65 bg-card/90 shadow-sm transition-colors hover:border-primary/30 focus-within:border-primary/40">
                  <div className="flex min-w-0 items-start gap-1 px-2 pt-2 md:gap-2 md:px-3">
                    <div className="shrink-0">{renderCompletion(task)}</div>
                    <button type="button" onClick={() => openTaskEditor(task.id)} title={task.title} className={cn("min-h-11 min-w-0 flex-1 break-words [overflow-wrap:anywhere] py-1 text-left text-sm font-semibold leading-snug hover:text-primary focus-visible:rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:min-h-10", terminal && "line-through text-muted-foreground")}>
                      <span className="line-clamp-2">{task.title}</span>
                    </button>
                    <div className="shrink-0">{renderMenu(task, true)}</div>
                  </div>
                  {(dependencySummary.items[task.id]?.blocked || dependencySummary.items[task.id]?.ready || dependencySummary.items[task.id]?.blocking) && <div className="px-3 pb-2"><DependencyStatusBadge flags={dependencySummary.items[task.id]} compact /></div>}
                  {primaryColumns.length > 0 && <div className="grid min-w-0 grid-cols-2 gap-x-1 gap-y-0.5 border-t border-border/40 px-2 py-1.5 md:px-3">
                    {primaryColumns.map(column => <div key={column} className="min-w-0">
                      <div className="truncate px-2 pt-0.5 text-[10px] font-medium text-muted-foreground">{headerLabel(column)}</div>
                      {renderField(task, column, true)}
                    </div>)}
                  </div>}
                  {secondaryColumns.length > 0 && <>
                    {expanded && <div className="grid min-w-0 grid-cols-2 gap-x-1 gap-y-1 border-t border-border/40 px-2 py-1.5 md:px-3">
                      {secondaryColumns.map(column => <div key={column} className="min-w-0">
                        <div className="truncate px-2 text-[10px] font-medium text-muted-foreground" title={headerLabel(column)}>{headerLabel(column)}</div>
                        {renderField(task, column, true)}
                      </div>)}
                    </div>}
                    <button type="button" className="flex min-h-11 w-full items-center justify-between border-t border-border/40 px-3 text-left text-xs text-muted-foreground hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring md:min-h-8" aria-expanded={expanded} aria-label={t("More details for {title}",{title:task.title})} onClick={() => toggleDetails(task.id)}>
                      <span>{t(expanded ? 'Less details' : 'More details')}</span><span className="tabular-nums">{expanded ? '−' : '+' + secondaryColumns.length}</span>
                    </button>
                  </>}
                </article>
              );
            })}
          </div>
        ) : layout === 'table' ? <Table className="block md:table md:min-w-[760px]">
          <TableHeader className="hidden md:table-header-group bg-muted/30">
            <TableRow className="hover:bg-muted/30">
              <TableHead className="w-10 px-3" />
              <TableHead className="min-w-[240px] px-3"><AppT text="Action"/></TableHead>
              {visibleColumns.map((column) => <TableHead key={column} className="min-w-[150px] px-3 text-xs uppercase tracking-wide">{headerLabel(column)}</TableHead>)}
              <TableHead className="w-10 px-2" />
            </TableRow>
          </TableHeader>
          <TableBody className="block md:table-row-group">
            {filteredTasks.map((task) => {
              const terminal = isTerminalBoardColumn(task.status, boardColumns);
              return (
                <TableRow key={task.id} className="group relative grid grid-cols-2 gap-x-1 p-2 md:table-row md:p-0">
                  <TableCell className="absolute left-2 top-2 flex h-11 w-9 items-center justify-center p-0 md:static md:table-cell md:h-auto md:w-auto md:px-3 md:py-2">
                    {renderCompletion(task)}
                  </TableCell>
                  <TableCell className="col-span-2 min-w-0 py-2 pl-10 pr-11 md:px-3">
                    <button type="button" className={cn('min-h-[28px] w-full break-words text-left text-sm font-medium line-clamp-3 hover:text-primary hover:underline md:line-clamp-none md:max-w-[360px] md:truncate', terminal && 'line-through text-muted-foreground')} onClick={() => openTaskEditor(task.id)} title={task.title}>{task.title}</button>
                    <div className="mt-1.5"><DependencyStatusBadge flags={dependencySummary.items[task.id]} compact /></div>
                  </TableCell>
                  {visibleColumns.map((column) => {
                    const cellClass = cn('min-w-0 px-2 py-1 md:table-cell md:py-1.5 before:block before:text-[10px] before:text-muted-foreground before:content-[attr(data-label)] md:before:hidden',
                      ['stage', 'priority', 'schedule'].includes(column) ? 'block' : 'col-span-2',
                      !['stage', 'priority', 'schedule'].includes(column) && !expandedRows.has(task.id) ? 'hidden' : 'block');
                    return <TableCell key={column} data-label={headerLabel(column)} className={cellClass}>{renderField(task, column)}</TableCell>;
                  })}
                  <TableCell className="absolute right-2 top-2 p-0 md:static md:px-2 md:py-1.5">
                    {renderMenu(task)}
                  </TableCell>
                  {visibleColumns.some(column => !['stage', 'priority', 'schedule'].includes(column)) && <TableCell className="self-end p-0 md:hidden">
                    <button type="button" className="min-h-[44px] w-full rounded px-2 text-left text-xs text-muted-foreground hover:bg-muted" aria-expanded={expandedRows.has(task.id)} aria-label={t("More details for {title}",{title:task.title})} onClick={() => setExpandedRows(current => { const next = new Set(current); if (next.has(task.id)) next.delete(task.id); else next.add(task.id); return next; })}>{t(expandedRows.has(task.id) ? 'Less details' : 'More details')}</button>
                  </TableCell>}
                </TableRow>
              );
            })}
          </TableBody>
        </Table> : null}
        {filteredTasks.length === 0 && (
          <div className="px-6 py-14 text-center">
            {loading ? <p className="animate-pulse text-sm text-muted-foreground"><AppT text="Loading actions…"/></p> : <><CheckCircle2 className="mx-auto mb-3 h-9 w-9 text-muted-foreground/60" /><h3 className="text-sm font-medium"><AppT text="No actions found"/></h3><p className="mt-1 text-xs text-muted-foreground">{t(searchQuery || hasOperationalFilters(filters) || dependencyFilter !== 'all' ? 'Try adjusting your search or filters.' : 'This process has no Actions yet.')}</p></>}
          </div>
        )}
      </div>

      <CreateProjectModal open={isCreateProjectOpen} onClose={() => setIsCreateProjectOpen(false)} />
      {editingProjectId && <CreateProjectModal open onClose={() => setEditingProjectId(null)} mode="edit" projectId={editingProjectId} />}
    </div>
  );
}
