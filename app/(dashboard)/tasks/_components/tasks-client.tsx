"use client";

import { useState, useEffect, useRef } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { cn, formatDate, formatTaskNumber } from "@/lib/utils";
import {
  Plus,
  Loader2,
  MoreHorizontal,
  Trash2,
  ArrowUpDown,
  ExternalLink,
  Paperclip,
  Search,
} from "lucide-react";
import { ExportButton } from "@/components/shared/export-button";
import { AttachmentsPanel } from "@/components/attachments/attachments-panel";
import { TaskTicketDialog } from "./task-ticket-dialog";
import { MessageSquare } from "lucide-react";

// ─── Types ──────────────────────────────────────────────────────────────────

interface TaskItem {
  id: string;
  taskNumber: number;
  title: string;
  description: string | null;
  priority: string;
  status: string;
  category?: string | null;
  dueDate: Date | string | null;
  completedAt: Date | string | null;
  createdAt: Date | string;
  assignee: {
    id: string;
    user: { id: string; name: string | null; image: string | null };
  } | null;
  createdBy: {
    id: string;
    user: { id: string; name: string | null };
  } | null;
  sourceActivity: {
    id: string;
    title: string;
    type: string;
  } | null;
  /** Files on this task. Drawn on the row so the paperwork is visible without
   *  opening a menu on every task to find out there is none. */
  attachmentCount?: number;
}

interface EmployeeItem {
  id: string;
  user: { id: string; name: string | null; image: string | null };
}

// ─── Config ─────────────────────────────────────────────────────────────────

const PRIORITY_BADGE: Record<string, string> = {
  LOW: "bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700",
  MEDIUM: "bg-blue-100 dark:bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-500/30",
  HIGH: "bg-amber-100 dark:bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-500/30",
  URGENT: "bg-red-100 dark:bg-red-500/15 text-red-700 dark:text-red-300 border-red-200 dark:border-red-500/30",
};

const STATUS_BADGE: Record<string, string> = {
  TODO: "bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700",
  IN_PROGRESS: "bg-blue-100 dark:bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-500/30",
  DONE: "bg-green-100 dark:bg-green-500/15 text-green-700 dark:text-green-300 border-green-200 dark:border-green-500/30",
  CANCELLED: "bg-red-100 dark:bg-red-500/15 text-red-700 dark:text-red-300 border-red-200 dark:border-red-500/30",
};

const STATUS_LABELS: Record<string, string> = {
  TODO: "To Do",
  IN_PROGRESS: "In Progress",
  DONE: "Done",
  CANCELLED: "Cancelled",
};

const PRIORITY_LABELS: Record<string, string> = {
  LOW: "Low",
  MEDIUM: "Medium",
  HIGH: "High",
  URGENT: "Urgent",
};

const ACTIVITY_TYPE_LABELS: Record<string, string> = {
  SCHOOL_VISIT: "School Visit",
  AGENT_MEETING: "Agent Meeting",
  STUDENT_EVENT: "Student Event",
  FAIR: "Fair",
  PARTNER_MEETING: "Partner Meeting",
};

// ─── Component ──────────────────────────────────────────────────────────────

/**
 * Mirrors the API's zod enums exactly. Duplicated because the route file is
 * server-only; if these drift, the form offers a value the API rejects — the
 * bug that made eleven of fourteen activity types and most event types
 * unsaveable. Any change to one must be made to the other.
 */
const TASK_CATEGORIES = [
  { value: "PERSONAL", label: "Personal" },
  { value: "INTERNAL", label: "Internal" },
  { value: "STUDENT_FOLLOW_UP", label: "Student follow-up" },
  { value: "CLIENT_FOLLOW_UP", label: "Client follow-up" },
  { value: "RECRUITMENT_PARTNER", label: "Recruitment partner" },
  { value: "SCHOOL_ENGAGEMENT", label: "School engagement" },
  { value: "EVENT_PREPARATION", label: "Event preparation" },
  { value: "EVENT_FOLLOW_UP", label: "Event follow-up" },
  { value: "MARKETING", label: "Marketing" },
  { value: "ADMINISTRATION", label: "Administration" },
  { value: "REPORTING", label: "Reporting" },
  { value: "COMPLIANCE", label: "Compliance" },
  { value: "OTHER", label: "Other" },
] as const;

/** Only the parent types /api/tasks/parent-options can list. */
const TASK_PARENT_TYPES = [
  { value: "STUDENT", label: "Student" },
  { value: "INSTITUTION", label: "Client" },
  { value: "RECRUITMENT_EVENT", label: "Event" },
  { value: "RECRUITMENT_PARTNER", label: "Recruitment partner" },
  { value: "MARKET", label: "Market" },
  { value: "FIELD_OPERATION", label: "Field operation" },
  { value: "CLIENT_ISSUE", label: "Client issue" },
] as const;

export function TasksClient({
  tasks,
  employees,
  currentUserId,
  canBulk = false,
  bulkRoster = [],
}: {
  tasks: TaskItem[];
  employees: EmployeeItem[];
  currentUserId: string;
  /** HQ Executive / CEO / Super Admin: may assign one task to several people. */
  canBulk?: boolean;
  /** Every active employee — the pool for the multi-assignee picker. */
  bulkRoster?: EmployeeItem[];
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const tableRef = useRef<HTMLDivElement>(null);
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [attachmentsTask, setAttachmentsTask] = useState<TaskItem | null>(null);
  // The task opened as a ticket (details + notes thread).
  const [ticketTask, setTicketTask] = useState<TaskItem | null>(null);

  // Filters
  const [statusFilter, setStatusFilter] = useState<string>("ALL");
  const [priorityFilter, setPriorityFilter] = useState<string>("ALL");
  const [activityLinkedOnly, setActivityLinkedOnly] = useState(false);
  // Date-bucket view, driven by `?view=` (set from the "My Task Dashboard"
  // tiles above): dueToday | overdue | dueThisWeek | waiting | completedThisWeek.
  // These buckets are personal — scoped to the signed-in user's own tasks —
  // mirroring /api/tasks/dashboard exactly so the list matches the tile count.
  const [viewFilter, setViewFilter] = useState<string>(searchParams.get("view") ?? "");

  // When a dashboard tile changes `?view=`, apply it and clear the status chip
  // (each bucket carries its own status set). A click on a summary card clears
  // the param instead, so this stays a no-op in that direction.
  useEffect(() => {
    const view = searchParams.get("view");
    if (view) {
      setViewFilter(view);
      setStatusFilter("ALL");
      tableRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);

  // Form state
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [assigneeId, setAssigneeId] = useState("");
  // Bulk-capable users pick many people; the single `assigneeId` is ignored then.
  const [assigneeIds, setAssigneeIds] = useState<Set<string>>(new Set());
  const [assigneeSearch, setAssigneeSearch] = useState("");
  const [priority, setPriority] = useState("MEDIUM");
  const [dueDate, setDueDate] = useState("");
  // Spec §1: every task except PERSONAL/INTERNAL must be linked to a parent
  // record, and the API enforces it. The form had none of these fields, so it
  // sent no category (defaulting to OTHER, which requires a parent) and no
  // parent — meaning EVERY task created here was rejected 422.
  const [category, setCategory] = useState("PERSONAL");
  const [parentType, setParentType] = useState("none");
  const [parentId, setParentId] = useState("none");
  const [parentOptions, setParentOptions] = useState<{ id: string; name: string; hint?: string | null }[] | null>(null);
  const [reminderDate, setReminderDate] = useState("");
  const [estimatedMinutes, setEstimatedMinutes] = useState("");

  // Mirrors lib/task-workflow.ts requiresParent(). Kept in step deliberately:
  // if these disagree the form either blocks a valid task or lets through one
  // the API will reject.
  const needsParent = category !== "PERSONAL" && category !== "INTERNAL";
  const parentChosen = parentType !== "none" && parentId !== "none";

  // Loaded when a parent TYPE is picked, not on mount — the lists are large and
  // irrelevant until a type narrows them.
  useEffect(() => {
    if (parentType === "none") { setParentOptions(null); return; }
    setParentOptions(null);
    setParentId("none");
    fetch(`/api/tasks/parent-options?type=${encodeURIComponent(parentType)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setParentOptions(d?.data ?? []))
      .catch(() => setParentOptions([]));
  }, [parentType]);

  function resetForm() {
    setTitle("");
    setDescription("");
    setAssigneeId("");
    setAssigneeIds(new Set());
    setAssigneeSearch("");
    setPriority("MEDIUM");
    setCategory("PERSONAL");
    setParentType("none");
    setParentId("none");
    setParentOptions(null);
    setReminderDate("");
    setEstimatedMinutes("");
    setDueDate("");
  }

  function toggleAssignee(id: string) {
    setAssigneeIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  // ── Filtering ─────────────────────────────────────────────────────────────

  // Boundaries for the date buckets, computed once per render (mirrors
  // /api/tasks/dashboard: start/end of today, +7 days, and -7 days).
  const now = new Date();
  const startOfDay = new Date(now); startOfDay.setHours(0, 0, 0, 0);
  const endOfDay = new Date(now); endOfDay.setHours(23, 59, 59, 999);
  const endOfWeek = new Date(now); endOfWeek.setDate(endOfWeek.getDate() + 7); endOfWeek.setHours(23, 59, 59, 999);
  const startOfWeek = new Date(now); startOfWeek.setDate(startOfWeek.getDate() - 7); startOfWeek.setHours(0, 0, 0, 0);
  const OPEN_STATUSES = ["NOT_STARTED", "TODO", "IN_PROGRESS"];
  const DONE_STATUSES = ["COMPLETED", "DONE"];

  function matchesView(t: TaskItem): boolean {
    if (!viewFilter) return true;
    // Personal buckets: only the signed-in user's own assigned tasks.
    if (t.assignee?.user?.id !== currentUserId) return false;
    const due = t.dueDate ? new Date(t.dueDate) : null;
    const completed = t.completedAt ? new Date(t.completedAt) : null;
    switch (viewFilter) {
      case "dueToday":
        return OPEN_STATUSES.includes(t.status) && !!due && due >= startOfDay && due <= endOfDay;
      case "overdue":
        return OPEN_STATUSES.includes(t.status) && !!due && due < startOfDay;
      case "dueThisWeek":
        return OPEN_STATUSES.includes(t.status) && !!due && due >= startOfDay && due <= endOfWeek;
      case "waiting":
        return t.status === "WAITING_ON_EXTERNAL_PARTY";
      case "completedThisWeek":
        return DONE_STATUSES.includes(t.status) && !!completed && completed >= startOfWeek;
      default:
        return true;
    }
  }

  const filtered = tasks.filter((t) => {
    if (statusFilter !== "ALL" && t.status !== statusFilter) return false;
    if (priorityFilter !== "ALL" && t.priority !== priorityFilter) return false;
    if (activityLinkedOnly && !t.sourceActivity) return false;
    if (!matchesView(t)) return false;
    return true;
  });

  const VIEW_LABELS: Record<string, string> = {
    dueToday: "Due today",
    overdue: "Overdue",
    dueThisWeek: "Due this week",
    waiting: "Waiting on external party",
    completedThisWeek: "Completed this week",
  };

  // Click a summary card → filter the list by status, drop any dashboard view.
  function selectStatus(status: string) {
    setStatusFilter(status);
    setViewFilter("");
    if (searchParams.get("view")) router.replace("/tasks");
    tableRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  // ── Counts ────────────────────────────────────────────────────────────────

  const counts = {
    total: tasks.length,
    todo: tasks.filter((t) => t.status === "TODO").length,
    inProgress: tasks.filter((t) => t.status === "IN_PROGRESS").length,
    done: tasks.filter((t) => t.status === "DONE").length,
  };

  // ── Create Task ───────────────────────────────────────────────────────────

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();

    // Guard the Spec §1 rule here too (not just the disabled button), so an
    // Enter-to-submit can't reach the server and bounce back with the raw
    // "parentType and parentId are both required" message.
    if (needsParent && !parentChosen) {
      toast({ title: "Pick a related record", description: "Choose what the task is about, or set the Category to Personal or Internal.", variant: "destructive" });
      return;
    }

    setSaving(true);

    // When a bulk-capable user has picked people, send one request that creates
    // a task per person. Otherwise fall back to the ordinary single-task create.
    const bulkMode = canBulk && assigneeIds.size >= 1;
    const common = {
      title,
      description: description || undefined,
      priority,
      category,
      ...(parentType !== "none" && parentId !== "none" ? { parentType, parentId } : {}),
      reminderDate: reminderDate ? new Date(reminderDate).toISOString() : undefined,
      estimatedMinutes: estimatedMinutes ? Number(estimatedMinutes) : undefined,
    };

    try {
      const res = bulkMode
        ? await fetch("/api/tasks/bulk", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              ...common,
              assigneeIds: [...assigneeIds],
              // The bulk route requires full ISO; the date input is day-only.
              dueDate: dueDate ? new Date(dueDate).toISOString() : undefined,
            }),
          })
        : await fetch("/api/hr/tasks", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              ...common,
              assigneeId: assigneeId || null,
              dueDate: dueDate || undefined,
            }),
          });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        toast({ title: "Couldn't create the task", description: err.error || undefined, variant: "destructive" });
        return;
      }

      resetForm();
      setOpen(false);
      router.refresh();
    } catch {
      toast({ title: "Network problem", description: "Please check your connection and try again.", variant: "destructive" });
    } finally {
      setSaving(false);
    }
  }

  // ── Update Status ─────────────────────────────────────────────────────────

  async function handleStatusChange(taskId: string, newStatus: string) {
    try {
      const res = await fetch(`/api/hr/tasks/${taskId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: newStatus }),
      });

      if (!res.ok) {
        const err = await res.json();
        toast({ title: "Couldn't update the task", description: err.error || undefined, variant: "destructive" });
        return;
      }

      router.refresh();
    } catch {
      toast({ title: "Network problem", description: "Please check your connection and try again.", variant: "destructive" });
    }
  }

  // ── Delete Task ───────────────────────────────────────────────────────────

  async function handleDelete(taskId: string) {
    if (!confirm("Are you sure you want to delete this task?")) return;
    setDeletingId(taskId);

    try {
      const res = await fetch(`/api/hr/tasks/${taskId}`, {
        method: "DELETE",
      });

      if (!res.ok) {
        const err = await res.json();
        toast({ title: "Couldn't delete the task", description: err.error || undefined, variant: "destructive" });
        return;
      }

      router.refresh();
    } catch {
      toast({ title: "Network problem", description: "Please check your connection and try again.", variant: "destructive" });
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <div className="space-y-6">
      {/* Summary Cards — each filters the list below by status */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {([
          { key: "ALL", label: "Total Tasks", value: counts.total, valueCls: "" },
          { key: "TODO", label: "To Do", value: counts.todo, valueCls: "text-slate-600 dark:text-slate-300" },
          { key: "IN_PROGRESS", label: "In Progress", value: counts.inProgress, valueCls: "text-blue-600 dark:text-blue-400" },
          { key: "DONE", label: "Done", value: counts.done, valueCls: "text-green-600 dark:text-green-400" },
        ] as const).map((c) => {
          const active = !viewFilter && statusFilter === c.key;
          return (
            <Card
              key={c.key}
              role="button"
              tabIndex={0}
              aria-pressed={active}
              onClick={() => selectStatus(c.key)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") { e.preventDefault(); selectStatus(c.key); }
              }}
              className={cn(
                "cursor-pointer transition-shadow hover:shadow-md active:scale-[0.98]",
                active && "ring-2 ring-[#1E3A5F] dark:ring-[#0EA5E9]"
              )}
              title={c.key === "ALL" ? "Show all tasks" : `Show ${STATUS_LABELS[c.key] ?? c.key} tasks`}
            >
              <CardContent className="pt-4 pb-4">
                <p className="text-sm text-muted-foreground">{c.label}</p>
                <p className={cn("text-2xl font-bold", c.valueCls)}>{c.value}</p>
              </CardContent>
            </Card>
          );
        })}
      </div>

      {/* Active dashboard-view banner (set from the "My Task Dashboard" tiles) */}
      {viewFilter && (
        <div className="flex items-center justify-between rounded-md border border-blue-200 dark:border-blue-500/30 bg-blue-50/60 dark:bg-blue-500/10 px-3 py-2 text-sm">
          <span className="text-blue-800 dark:text-blue-200">
            Showing <strong>{VIEW_LABELS[viewFilter] ?? viewFilter}</strong> ({filtered.length})
          </span>
          <Button variant="ghost" size="sm" onClick={() => selectStatus("ALL")}>
            Clear
          </Button>
        </div>
      )}

      {/* Filter Row + Create Button */}
      <Card>
        <CardContent className="pt-4 pb-4">
          <div className="flex flex-wrap items-center gap-3">
            {/* Status Filter */}
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger className="w-[160px]">
                <SelectValue placeholder="Status" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">All Statuses</SelectItem>
                <SelectItem value="TODO">To Do</SelectItem>
                <SelectItem value="IN_PROGRESS">In Progress</SelectItem>
                <SelectItem value="DONE">Done</SelectItem>
                <SelectItem value="CANCELLED">Cancelled</SelectItem>
              </SelectContent>
            </Select>

            {/* Priority Filter */}
            <Select value={priorityFilter} onValueChange={setPriorityFilter}>
              <SelectTrigger className="w-[160px]">
                <SelectValue placeholder="Priority" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">All Priorities</SelectItem>
                <SelectItem value="LOW">Low</SelectItem>
                <SelectItem value="MEDIUM">Medium</SelectItem>
                <SelectItem value="HIGH">High</SelectItem>
                <SelectItem value="URGENT">Urgent</SelectItem>
              </SelectContent>
            </Select>

            {/* Activity-linked toggle */}
            <Button
              variant={activityLinkedOnly ? "default" : "outline"}
              size="sm"
              onClick={() => setActivityLinkedOnly(!activityLinkedOnly)}
              className={
                activityLinkedOnly
                  ? "bg-[#1E3A5F] hover:bg-[#1E3A5F]/90 text-white"
                  : ""
              }
            >
              <ExternalLink className="h-4 w-4 mr-1" />
              Activity-linked
            </Button>

            <ExportButton
              data={filtered.map((t) => ({
                ticket: formatTaskNumber(t.taskNumber),
                title: t.title,
                status: STATUS_LABELS[t.status] ?? t.status,
                priority: PRIORITY_LABELS[t.priority] ?? t.priority,
                assignee: t.assignee?.user.name ?? "Unassigned",
                dueDate: t.dueDate ? formatDate(t.dueDate) : "—",
                createdBy: t.createdBy?.user.name ?? "—",
                activity: t.sourceActivity ? `${ACTIVITY_TYPE_LABELS[t.sourceActivity.type] ?? t.sourceActivity.type}: ${t.sourceActivity.title}` : "—",
                createdAt: formatDate(t.createdAt),
              }))}
              columns={[
                { key: "ticket", header: "Ticket" },
                { key: "title", header: "Title" },
                { key: "status", header: "Status" },
                { key: "priority", header: "Priority" },
                { key: "assignee", header: "Assignee" },
                { key: "dueDate", header: "Due Date" },
                { key: "createdBy", header: "Created By" },
                { key: "activity", header: "Linked Activity" },
                { key: "createdAt", header: "Created" },
              ]}
              filename="tasks"
              title="Tasks"
            />

            {/* Spacer */}
            <div className="flex-1" />

            {/* Create Task */}
            <Dialog open={open} onOpenChange={setOpen}>
              <DialogTrigger asChild>
                <Button className="bg-[#1E3A5F] hover:bg-[#1E3A5F]/90 text-white">
                  <Plus className="h-4 w-4 mr-2" />
                  Create Task
                </Button>
              </DialogTrigger>
              <DialogContent className="max-w-lg">
                <DialogHeader>
                  <DialogTitle>Create Task</DialogTitle>
                </DialogHeader>
                <form onSubmit={handleCreate} className="space-y-4">
                  <div>
                    <Label htmlFor="task-title">Title *</Label>
                    <Input
                      id="task-title"
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      required
                      placeholder="Enter task title"
                    />
                  </div>
                  <div>
                    <Label htmlFor="task-desc">Description</Label>
                    <Textarea
                      id="task-desc"
                      value={description}
                      onChange={(e) => setDescription(e.target.value)}
                      placeholder="Optional description"
                      rows={3}
                    />
                  </div>

                  {/* ── Category and parent link ─────────────────────────
                      Spec §1: a task that is not personal or internal must be
                      attached to a record. Neither field existed on this form,
                      so it sent no category (defaulting to OTHER, which
                      requires a parent) and no parent — every task created here
                      was rejected with a message naming fields that were not on
                      screen. */}
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <Label htmlFor="task-category">Category</Label>
                      <Select value={category} onValueChange={setCategory}>
                        <SelectTrigger id="task-category">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {TASK_CATEGORIES.map((c) => (
                            <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div>
                      <Label htmlFor="task-est">Estimated minutes</Label>
                      <Input
                        id="task-est" type="number" min="1" step="5"
                        value={estimatedMinutes}
                        onChange={(e) => setEstimatedMinutes(e.target.value)}
                        placeholder="e.g. 30"
                      />
                    </div>
                  </div>

                  <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3 space-y-3">
                    <div>
                      <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wide">
                        Related record {needsParent && <span className="text-red-500">*</span>}
                      </p>
                      <p className={
                        "text-xs mt-0.5 " +
                        (!needsParent || parentChosen
                          ? "text-slate-400 dark:text-slate-500"
                          : "text-amber-600 dark:text-amber-400 font-medium")
                      }>
                        {!needsParent
                          ? "Personal and internal tasks do not need a linked record."
                          : parentChosen
                            ? "Linked."
                            : "This category needs a record — choose what the task is about."}
                      </p>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <Label htmlFor="task-parent-type">Type</Label>
                        <Select value={parentType} onValueChange={setParentType}>
                          <SelectTrigger id="task-parent-type">
                            <SelectValue placeholder="None" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="none">None</SelectItem>
                            {TASK_PARENT_TYPES.map((t) => (
                              <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      <div>
                        <Label htmlFor="task-parent-id">Record</Label>
                        <Select
                          value={parentId}
                          onValueChange={setParentId}
                          disabled={parentType === "none" || parentOptions === null}
                        >
                          <SelectTrigger id="task-parent-id">
                            <SelectValue placeholder={
                              parentType === "none" ? "Choose a type first"
                                : parentOptions === null ? "Loading…" : "Select a record"
                            } />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="none">None</SelectItem>
                            {(parentOptions ?? []).map((o) => (
                              <SelectItem key={o.id} value={o.id}>
                                {o.name}
                                {o.hint && <span className="text-muted-foreground"> · {o.hint}</span>}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    </div>
                  </div>

                  <div>
                    <Label htmlFor="task-reminder">Reminder date</Label>
                    <Input
                      id="task-reminder" type="date"
                      value={reminderDate}
                      onChange={(e) => setReminderDate(e.target.value)}
                    />
                  </div>
                  {canBulk ? (
                    <div>
                      <Label>
                        Assignees{" "}
                        <span className="text-xs font-normal text-muted-foreground">
                          ({assigneeIds.size} selected)
                        </span>
                      </Label>
                      <div className="relative mt-1">
                        <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                        <Input
                          value={assigneeSearch}
                          onChange={(e) => setAssigneeSearch(e.target.value)}
                          placeholder="Search people..."
                          className="pl-7"
                        />
                      </div>
                      <ScrollArea className="mt-1 h-40 rounded-md border border-slate-200 dark:border-slate-700">
                        <div className="divide-y divide-slate-100 dark:divide-slate-800">
                          {bulkRoster
                            .filter((emp) =>
                              (emp.user.name ?? "").toLowerCase().includes(assigneeSearch.trim().toLowerCase())
                            )
                            .map((emp) => (
                              <label
                                key={emp.id}
                                className="flex cursor-pointer items-center gap-2 px-3 py-1.5 hover:bg-slate-50 dark:hover:bg-slate-800/50"
                              >
                                <Checkbox
                                  checked={assigneeIds.has(emp.id)}
                                  onCheckedChange={() => toggleAssignee(emp.id)}
                                />
                                <span className="text-sm">{emp.user.name || "Unnamed"}</span>
                              </label>
                            ))}
                        </div>
                      </ScrollArea>
                      <p className="mt-1 text-xs text-muted-foreground">
                        Pick several people to create one task each. Leave empty to keep it for yourself.
                      </p>
                    </div>
                  ) : (
                    <div>
                      <Label htmlFor="task-assignee">Assignee</Label>
                      <Select value={assigneeId} onValueChange={setAssigneeId}>
                        <SelectTrigger>
                          <SelectValue placeholder="Select assignee" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="unassigned">Unassigned</SelectItem>
                          {employees.map((emp) => (
                            <SelectItem key={emp.id} value={emp.id}>
                              {emp.user.name || "Unnamed"}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  )}

                  <div>
                    <Label htmlFor="task-priority">Priority</Label>
                    <Select value={priority} onValueChange={setPriority}>
                      <SelectTrigger>
                        <SelectValue placeholder="Priority" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="LOW">Low</SelectItem>
                        <SelectItem value="MEDIUM">Medium</SelectItem>
                        <SelectItem value="HIGH">High</SelectItem>
                        <SelectItem value="URGENT">Urgent</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label htmlFor="task-due">Due Date</Label>
                    <Input
                      id="task-due"
                      type="date"
                      value={dueDate}
                      onChange={(e) => setDueDate(e.target.value)}
                    />
                  </div>
                  <div className="flex justify-end gap-2 pt-2">
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => {
                        resetForm();
                        setOpen(false);
                      }}
                    >
                      Cancel
                    </Button>
                    <Button
                      type="submit"
                      disabled={saving || !title.trim() || (needsParent && !parentChosen)}
                      className="bg-[#1E3A5F] hover:bg-[#1E3A5F]/90 text-white"
                    >
                      {saving && (
                        <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                      )}
                      Create
                    </Button>
                  </div>
                </form>
              </DialogContent>
            </Dialog>
          </div>
        </CardContent>
      </Card>

      {/* Per-task attachments modal — opened from the row actions menu */}
      <Dialog open={!!attachmentsTask} onOpenChange={(o) => !o && setAttachmentsTask(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Attachments — {attachmentsTask?.title}</DialogTitle>
          </DialogHeader>
          {attachmentsTask && (
            <AttachmentsPanel parentType="TASK" parentId={attachmentsTask.id} />
          )}
        </DialogContent>
      </Dialog>

      {/* Ticket view — opened by clicking a task row */}
      <TaskTicketDialog task={ticketTask} currentUserId={currentUserId} onOpenChange={(o) => !o && setTicketTask(null)} />

      {/* Tasks Table */}
      <Card ref={tableRef}>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-[300px]">
                  <div className="flex items-center gap-1">
                    Title
                    <ArrowUpDown className="h-3 w-3 text-muted-foreground" />
                  </div>
                </TableHead>
                <TableHead>Priority</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Assignee</TableHead>
                <TableHead>Due Date</TableHead>
                <TableHead>Source Activity</TableHead>
                <TableHead className="w-[60px]">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.length === 0 ? (
                <TableRow>
                  <TableCell
                    colSpan={7}
                    className="text-center py-12 text-muted-foreground"
                  >
                    No tasks found. Adjust your filters or create a new task.
                  </TableCell>
                </TableRow>
              ) : (
                filtered.map((task) => (
                  <TableRow
                    key={task.id}
                    className="cursor-pointer hover:bg-muted/50"
                    onClick={() => setTicketTask(task)}
                  >
                    {/* Title */}
                    <TableCell>
                      <div className="flex items-start gap-1.5">
                        <MessageSquare className="h-3.5 w-3.5 mt-0.5 text-muted-foreground shrink-0" />
                        <div>
                          <p className="text-[11px] font-mono text-muted-foreground leading-tight">{formatTaskNumber(task.taskNumber)}</p>
                          <p className="font-medium text-sm">{task.title}</p>
                          {task.description && (
                            <p className="text-xs text-muted-foreground line-clamp-1 mt-0.5">
                              {task.description}
                            </p>
                          )}
                        </div>
                      </div>
                    </TableCell>

                    {/* Priority Badge */}
                    <TableCell>
                      <Badge
                        variant="outline"
                        className={PRIORITY_BADGE[task.priority] || ""}
                      >
                        {PRIORITY_LABELS[task.priority] || task.priority}
                      </Badge>
                    </TableCell>

                    {/* Status Badge + Quick Toggle */}
                    <TableCell>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <button className="cursor-pointer" onClick={(e) => e.stopPropagation()}>
                            <Badge
                              variant="outline"
                              className={`${STATUS_BADGE[task.status] || ""} cursor-pointer hover:opacity-80`}
                            >
                              {STATUS_LABELS[task.status] || task.status}
                            </Badge>
                          </button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="start">
                          {Object.entries(STATUS_LABELS).map(([val, label]) => (
                            <DropdownMenuItem
                              key={val}
                              disabled={val === task.status}
                              onClick={() => handleStatusChange(task.id, val)}
                            >
                              <Badge
                                variant="outline"
                                className={`${STATUS_BADGE[val]} mr-2`}
                              >
                                {label}
                              </Badge>
                            </DropdownMenuItem>
                          ))}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </TableCell>

                    {/* Assignee */}
                    <TableCell>
                      <span className="text-sm">
                        {task.assignee?.user?.name || (
                          <span className="text-muted-foreground italic">
                            Unassigned
                          </span>
                        )}
                      </span>
                    </TableCell>

                    {/* Due Date */}
                    <TableCell>
                      {task.dueDate ? (
                        <span
                          className={`text-sm ${
                            new Date(task.dueDate) < new Date() &&
                            task.status !== "DONE" &&
                            task.status !== "CANCELLED"
                              ? "text-red-600 dark:text-red-400 font-medium"
                              : ""
                          }`}
                        >
                          {formatDate(task.dueDate)}
                        </span>
                      ) : (
                        <span className="text-muted-foreground text-sm">
                          --
                        </span>
                      )}
                    </TableCell>

                    {/* Source Activity */}
                    <TableCell>
                      {task.sourceActivity ? (
                        <Link
                          href={`/activities`}
                          onClick={(e) => e.stopPropagation()}
                          className="text-sm text-[#0EA5E9] dark:text-cyan-400 hover:underline flex items-center gap-1"
                        >
                          <ExternalLink className="h-3 w-3" />
                          <span className="line-clamp-1">
                            {ACTIVITY_TYPE_LABELS[task.sourceActivity.type] ||
                              task.sourceActivity.type}
                            :{" "}
                            {task.sourceActivity.title}
                          </span>
                        </Link>
                      ) : (
                        <span className="text-muted-foreground text-sm">
                          --
                        </span>
                      )}
                    </TableCell>

                    {/* Actions */}
                    <TableCell>
                      <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-8 px-2 gap-1"
                        onClick={() => setAttachmentsTask(task)}
                        title={
                          task.attachmentCount
                            ? `${task.attachmentCount} attachment${task.attachmentCount === 1 ? "" : "s"}`
                            : "Add an attachment"
                        }
                      >
                        <Paperclip
                          className={`h-4 w-4 ${task.attachmentCount ? "" : "text-muted-foreground"}`}
                        />
                        {!!task.attachmentCount && (
                          <span className="text-xs font-medium">{task.attachmentCount}</span>
                        )}
                      </Button>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="ghost" size="sm" className="h-8 w-8 p-0">
                            <MoreHorizontal className="h-4 w-4" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          {Object.entries(STATUS_LABELS).map(([val, label]) => (
                            <DropdownMenuItem
                              key={val}
                              disabled={val === task.status}
                              onClick={() => handleStatusChange(task.id, val)}
                            >
                              Set {label}
                            </DropdownMenuItem>
                          ))}
                          <DropdownMenuItem
                            onClick={() => setAttachmentsTask(task)}
                          >
                            <Paperclip className="h-4 w-4 mr-2" />
                            Attachments
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            className="text-red-600 dark:text-red-400"
                            disabled={deletingId === task.id}
                            onClick={() => handleDelete(task.id)}
                          >
                            <Trash2 className="h-4 w-4 mr-2" />
                            {deletingId === task.id ? "Deleting..." : "Delete"}
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                      </div>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
