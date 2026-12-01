"use client";

import { useState, useEffect, useRef } from "react";
import { useRouter, useSearchParams, usePathname } from "next/navigation";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { getInitials, formatDate } from "@/lib/utils";
import {
  ClipboardList, CalendarDays, School, Handshake, Users, Flag,
  Plus, Trash2, Loader2, Paperclip, FileText,
} from "lucide-react";
import { ExportButton } from "@/components/shared/export-button";
import type { ActivityType } from "@prisma/client";
import { AttachmentsPanel } from "@/components/attachments/attachments-panel";
import { useToast } from "@/hooks/use-toast";
import { ACTIVITY_TYPE_OPTIONS } from "@/lib/activity-types";

// ─── Type configuration ──────────────────────────────────────────────────────

// Spec §4 (Field Operations) — 14 activity types. STUDENT_EVENT + FAIR remain
// in the enum for legacy rows created before migration 019 but are hidden from
// the create form: event attendance is captured through Event Participation.
const TYPE_CONFIG: Record<string, { label: string; color: string; icon: React.ElementType }> = {
  SCHOOL_VISIT: { label: "School Visit", color: "bg-blue-100 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300", icon: School },
  AGENT_MEETING: { label: "Agent Meeting", color: "bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300", icon: Handshake },
  AGENT_TRAINING: { label: "Agent Training", color: "bg-orange-100 text-orange-700 dark:bg-orange-500/15 dark:text-orange-300", icon: Handshake },
  SCHOOL_PRESENTATION: { label: "School Presentation", color: "bg-sky-100 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300", icon: School },
  CLIENT_MEETING: { label: "Client Meeting", color: "bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300", icon: Handshake },
  PARTNER_MEETING: { label: "Partner Meeting", color: "bg-green-100 text-green-700 dark:bg-green-500/15 dark:text-green-300", icon: Handshake },
  MARKET_RESEARCH: { label: "Market Research", color: "bg-indigo-100 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300", icon: ClipboardList },
  STUDENT_FOLLOW_UP_SESSION: { label: "Student Follow-up", color: "bg-cyan-100 text-cyan-700 dark:bg-cyan-500/15 dark:text-cyan-300", icon: Users },
  EVENT_PREPARATION: { label: "Event Preparation", color: "bg-violet-100 text-violet-700 dark:bg-violet-500/15 dark:text-violet-300", icon: Flag },
  EVENT_FOLLOW_UP: { label: "Event Follow-up", color: "bg-fuchsia-100 text-fuchsia-700 dark:bg-fuchsia-500/15 dark:text-fuchsia-300", icon: Flag },
  REPORT_SUBMISSION: { label: "Report Submission", color: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300", icon: ClipboardList },
  DELEGATION_SUPPORT: { label: "Delegation Support", color: "bg-purple-100 text-purple-700 dark:bg-purple-500/15 dark:text-purple-300", icon: Users },
  INTERNAL_REVIEW: { label: "Internal Review", color: "bg-zinc-100 text-zinc-700 dark:bg-slate-800 dark:text-slate-300", icon: ClipboardList },
  OTHER: { label: "Other", color: "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300", icon: ClipboardList },
  // Legacy — kept so old rows render but not offered in the create form.
  STUDENT_EVENT: { label: "Student Event (legacy)", color: "bg-cyan-100 text-cyan-700 dark:bg-cyan-500/15 dark:text-cyan-300", icon: Users },
  FAIR: { label: "Fair (legacy)", color: "bg-violet-100 text-violet-700 dark:bg-violet-500/15 dark:text-violet-300", icon: Flag },
};

// Imported from lib/activity-types rather than re-typed here. This list and
// the API's validation drifted apart, and eleven of the fourteen types could
// not be saved at all.
const ACTIVITY_TYPES = ACTIVITY_TYPE_OPTIONS;

const STATUS_BADGE: Record<string, string> = {
  PLANNED: "bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700",
  IN_PROGRESS: "bg-violet-100 text-violet-700 border-violet-200 dark:bg-violet-500/15 dark:text-violet-300 dark:border-violet-500/30",
  COMPLETED: "bg-green-100 text-green-700 border-green-200 dark:bg-green-500/15 dark:text-green-300 dark:border-green-500/30",
  CLOSED: "bg-emerald-100 text-emerald-800 border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30",
  CANCELLED: "bg-red-100 text-red-700 border-red-200 dark:bg-red-500/15 dark:text-red-300 dark:border-red-500/30",
};

// ─── Types ───────────────────────────────────────────────────────────────────

interface ActivityItem {
  id: string;
  type: ActivityType;
  status?: string | null;
  title: string;
  date: Date | string;
  city: string | null;
  country: string | null;
  studentsEngaged: number | null;
  leadsGenerated: number | null;
  cost: number | null;
  outcomes: string | null;
  // Extra scalars returned by the list query (Prisma `include` returns all) —
  // used to prefill the edit dialog without a second fetch.
  description?: string | null;
  location?: string | null;
  counsellorsEngaged?: number | null;
  applicationsGenerated?: number | null;
  followUp?: string | null;
  user: { id: string; name: string | null; image: string | null };
  institution: { id: string; name: string } | null;
  market: { id: string; name: string } | null;
  school: { id: string; name: string } | null;
  _count: { attendees: number };
}

interface LookupOption {
  id: string;
  name: string;
  country?: string | null;
  type?: string;
}
interface Lookups {
  institutions: LookupOption[];
  schools: LookupOption[];
  sources: LookupOption[];
  // Spec §1 lists six linkable entities; only three were ever loaded.
  markets: LookupOption[];
  campaigns: LookupOption[];
  students: LookupOption[];
  events: LookupOption[];
}

interface Stats {
  total: number;
  thisMonth: number;
  byType: Array<{ type: string; count: number }>;
}

interface ActionItem {
  title: string;
  assignee: string;
  dueDate: string;
  completed: boolean;
}

// ─── Component ───────────────────────────────────────────────────────────────

export function ActivitiesClient({
  activities,
  stats,
  lookups,
  sourceFilter = null,
  institutionFilter = null,
}: {
  activities: ActivityItem[];
  stats: Stats;
  lookups: Lookups;
  /** When set, the list is already scoped server-side to this recruitment
   *  partner (e.g. arriving from a partner's "Field Ops" tile). Drives the
   *  chip + clear control below; null on the general Activities page. */
  sourceFilter?: { id: string; name: string } | null;
  /** When set, the list is already scoped server-side to this client, e.g.
   *  arriving from a client's "Activities" tile. */
  institutionFilter?: { id: string; name: string } | null;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const tableRef = useRef<HTMLDivElement>(null);
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [attachmentsActivity, setAttachmentsActivity] = useState<ActivityItem | null>(null);
  const [editing, setEditing] = useState<ActivityItem | null>(null);
  const [exportOpen, setExportOpen] = useState(false);

  // Full-detail PDF export (server-rendered, every field + watermark). Optionally
  // bundles the attachment files into a .zip. Honours the active partner/client
  // filter so a filtered view exports the same rows.
  function downloadFullExport(withAttachments: boolean) {
    const params = new URLSearchParams();
    if (sourceFilter?.id) params.set("source", sourceFilter.id);
    if (institutionFilter?.id) params.set("institution", institutionFilter.id);
    if (withAttachments) params.set("attachments", "1");
    const qs = params.toString();
    window.location.href = `/api/field-operations/export${qs ? `?${qs}` : ""}`;
    setExportOpen(false);
  }
  const [statusFilter, setStatusFilter] = useState<string>("all");
  // Extra filters the stat cards + the role dashboard above drive:
  //  - viewFilter: date/status bucket (?view=), from the role-dashboard tiles
  //  - typeFilter: activity type (?type= or a "by type" stat card)
  const [viewFilter, setViewFilter] = useState<string>(searchParams.get("view") ?? "");
  const [typeFilter, setTypeFilter] = useState<string>(searchParams.get("type") ?? "");

  // When the URL carries ?view= / ?type= (a role-dashboard tile was clicked),
  // apply it and drop the status chip so the two don't fight.
  useEffect(() => {
    const v = searchParams.get("view") ?? "";
    const t = searchParams.get("type") ?? "";
    if (v || t) {
      setViewFilter(v);
      setTypeFilter(t);
      setStatusFilter("all");
      tableRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);

  // Apply an in-component filter (stat card) and clear any ?view=/?type= in the
  // URL so a later re-render's effect doesn't re-apply the old bucket.
  function applyLocal(fn: () => void) {
    fn();
    if (searchParams.get("view") || searchParams.get("type")) router.replace(pathname);
    tableRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  // Boundaries for the date buckets (mirror getStats / role-dashboard windows).
  // NOTE: the list rows carry `date`, not `actualDate`, so the "this week"
  // buckets approximate with `date` — close enough to filter the list to the
  // right category when a tile is clicked.
  const nowTs = new Date();
  const startOfMonthTs = new Date(nowTs.getFullYear(), nowTs.getMonth(), 1);
  const weekAgoTs = new Date(nowTs.getTime() - 7 * 86_400_000);
  const weekAheadTs = new Date(nowTs.getTime() + 7 * 86_400_000);
  function matchesView(a: ActivityItem): boolean {
    if (!viewFilter) return true;
    const d = new Date(a.date);
    switch (viewFilter) {
      case "thisMonth": return d >= startOfMonthTs;
      case "overdue": return (a.status === "PLANNED" || a.status === "IN_PROGRESS") && d < nowTs;
      case "plannedWeek": return a.status === "PLANNED" && d >= weekAgoTs && d <= weekAheadTs;
      case "upcoming": return a.status === "PLANNED" && d > nowTs;
      case "completedWeek": return a.status === "COMPLETED" && d >= weekAgoTs;
      case "completed": return a.status === "COMPLETED";
      default: return true;
    }
  }
  const VIEW_LABELS: Record<string, string> = {
    thisMonth: "This month", overdue: "Overdue", plannedWeek: "Planned this week",
    upcoming: "Upcoming", completedWeek: "Completed this week", completed: "Completed",
  };

  // Form state
  const [type, setType] = useState<string>("SCHOOL_VISIT");
  const [title, setTitle] = useState("");
  const [date, setDate] = useState("");
  // Spec §3 — the user sets the lifecycle status directly (default Planned).
  // Previously it was guessed from the date, so an activity logged for today
  // became "Completed" and never appeared under the Planned tab.
  const [activityStatus, setActivityStatus] = useState("PLANNED");
  const [city, setCity] = useState("");
  const [country, setCountry] = useState("");
  const [description, setDescription] = useState("");
  const [institutionId, setInstitutionId] = useState("");
  const [location, setLocation] = useState("");

  // Type-specific fields
  const [schoolId, setSchoolId] = useState("");
  const [studentsEngaged, setStudentsEngaged] = useState("");
  const [counsellorsEngaged, setCounsellorsEngaged] = useState("");
  const [outcomes, setOutcomes] = useState("");
  const [sourceId, setSourceId] = useState("");
  const [marketId, setMarketId] = useState("");
  const [campaignId, setCampaignId] = useState("");
  const [leadId, setLeadId] = useState("");
  const [eventId, setEventId] = useState("");

  // The API refuses an activity linked to nothing (spec §1). Mirrored here so
  // the user is told while filling the form rather than on submit.
  const hasAnyLink = !!(institutionId || schoolId || sourceId || marketId || campaignId || leadId || eventId);
  const [topics, setTopics] = useState("");
  const [actionItems, setActionItems] = useState<ActionItem[]>([]);
  const [leadsGenerated, setLeadsGenerated] = useState("");
  const [applicationsGenerated, setApplicationsGenerated] = useState("");
  const [cost, setCost] = useState("");
  const [followUp, setFollowUp] = useState("");
  const [stakeholderName, setStakeholderName] = useState("");

  function resetForm() {
    setType("SCHOOL_VISIT");
    setTitle("");
    setDate("");
    setActivityStatus("PLANNED");
    setCity("");
    setCountry("");
    setDescription("");
    setInstitutionId("");
    setLocation("");
    setSchoolId("");
    setStudentsEngaged("");
    setCounsellorsEngaged("");
    setOutcomes("");
    setSourceId("");
    setMarketId("");
    setCampaignId("");
    setLeadId("");
    setEventId("");
    setTopics("");
    setActionItems([]);
    setLeadsGenerated("");
    setApplicationsGenerated("");
    setCost("");
    setFollowUp("");
    setStakeholderName("");
  }

  function addActionItem() {
    setActionItems((prev) => [...prev, { title: "", assignee: "", dueDate: "", completed: false }]);
  }

  function removeActionItem(index: number) {
    setActionItems((prev) => prev.filter((_, i) => i !== index));
  }

  function updateActionItem(index: number, field: keyof ActionItem, value: string | boolean) {
    setActionItems((prev) =>
      prev.map((item, i) => (i === index ? { ...item, [field]: value } : item))
    );
  }

  // Compute ROI for fairs
  const computedRoi = (() => {
    if (type !== "FAIR") return null;
    const c = parseFloat(cost);
    const l = parseInt(leadsGenerated, 10);
    if (!c || c <= 0 || !l || l <= 0) return null;
    return (l / c).toFixed(4);
  })();

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);

    // Build description for PARTNER_MEETING (prepend stakeholder + objective)
    let finalDescription = description;
    if (type === "PARTNER_MEETING" && stakeholderName) {
      finalDescription = `Stakeholder: ${stakeholderName}\n${description}`;
    }

    const payload: Record<string, unknown> = {
      type,
      title,
      date,
      status: activityStatus,
      city: city || null,
      country: country || null,
      description: finalDescription || null,
      institutionId: institutionId || null,
      location: location || null,
      // Sent for every type. The school and partner links below are gated on
      // the activity type, which left most types with no link available at all
      // — and the API now requires at least one.
      marketId: marketId || null,
      campaignId: campaignId || null,
      leadId: leadId || null,
      eventId: eventId || null,
    };

    // Type-specific payload
    if (type === "SCHOOL_VISIT") {
      payload.schoolId = schoolId || null;
      payload.studentsEngaged = studentsEngaged ? parseInt(studentsEngaged, 10) : null;
      payload.counsellorsEngaged = counsellorsEngaged ? parseInt(counsellorsEngaged, 10) : null;
      payload.outcomes = outcomes || null;
    }

    if (type === "AGENT_MEETING") {
      payload.sourceId = sourceId || null;
      payload.topics = topics || null;
      payload.outcomes = outcomes || null;
      if (actionItems.length > 0) {
        payload.actionItems = actionItems.filter((ai) => ai.title.trim() !== "");
      }
    }

    if (type === "STUDENT_EVENT") {
      payload.leadsGenerated = leadsGenerated ? parseInt(leadsGenerated, 10) : null;
      payload.applicationsGenerated = applicationsGenerated ? parseInt(applicationsGenerated, 10) : null;
    }

    if (type === "FAIR") {
      payload.cost = cost ? parseFloat(cost) : null;
      payload.leadsGenerated = leadsGenerated ? parseInt(leadsGenerated, 10) : null;
      payload.applicationsGenerated = applicationsGenerated ? parseInt(applicationsGenerated, 10) : null;
    }

    if (type === "PARTNER_MEETING") {
      payload.outcomes = outcomes || null;
      payload.followUp = followUp || null;
    }

    try {
      const res = await fetch("/api/activities", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        // Previously this only wrote to the console, so a rejected activity
        // looked to the user exactly like a saved one: the spinner stopped and
        // nothing else happened. Anything the server refuses must be said out
        // loud, or the work is silently lost.
        toast({
          title: err?.error ?? "Could not save this activity",
          description: err?.details
            ? Object.values(err.details.fieldErrors ?? {}).flat().join(" ") || undefined
            : undefined,
          variant: "destructive",
        });
        return;
      }

      resetForm();
      setOpen(false);
      router.refresh();
    } catch (err) {
      console.error("Failed to create activity:", err);
      toast({ title: "Could not save this activity", variant: "destructive" });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Stat cards — each filters the activity list below */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        {(() => {
          const totalActive = !viewFilter && !typeFilter && statusFilter === "all";
          const ring = "ring-2 ring-[#1E3A5F] dark:ring-[#0EA5E9]";
          const base = "cursor-pointer transition-shadow hover:shadow-md active:scale-[0.99]";
          return (
            <>
              <Card
                role="button" tabIndex={0} aria-pressed={totalActive} title="Show all activities"
                onClick={() => applyLocal(() => { setViewFilter(""); setTypeFilter(""); setStatusFilter("all"); })}
                onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); applyLocal(() => { setViewFilter(""); setTypeFilter(""); setStatusFilter("all"); }); } }}
                className={`${base} ${totalActive ? ring : ""}`}
              >
                <CardContent className="p-4 flex items-center gap-3">
                  <div className="h-10 w-10 rounded-lg bg-slate-100 dark:bg-slate-800 flex items-center justify-center">
                    <ClipboardList className="h-5 w-5 text-slate-600 dark:text-slate-300" />
                  </div>
                  <div>
                    <p className="text-2xl font-bold text-slate-900 dark:text-slate-100">{stats.total}</p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">Total Activities</p>
                  </div>
                </CardContent>
              </Card>
              <Card
                role="button" tabIndex={0} aria-pressed={viewFilter === "thisMonth"} title="Show this month's activities"
                onClick={() => applyLocal(() => { setViewFilter("thisMonth"); setTypeFilter(""); setStatusFilter("all"); })}
                onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); applyLocal(() => { setViewFilter("thisMonth"); setTypeFilter(""); setStatusFilter("all"); }); } }}
                className={`${base} ${viewFilter === "thisMonth" ? ring : ""}`}
              >
                <CardContent className="p-4 flex items-center gap-3">
                  <div className="h-10 w-10 rounded-lg bg-cyan-50 dark:bg-cyan-500/15 flex items-center justify-center">
                    <CalendarDays className="h-5 w-5 text-cyan-600 dark:text-cyan-300" />
                  </div>
                  <div>
                    <p className="text-2xl font-bold text-slate-900 dark:text-slate-100">{stats.thisMonth}</p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">This Month</p>
                  </div>
                </CardContent>
              </Card>
              {stats.byType.slice(0, 2).map((bt) => {
                const cfg = TYPE_CONFIG[bt.type];
                const active = typeFilter === bt.type;
                return (
                  <Card
                    key={bt.type}
                    role="button" tabIndex={0} aria-pressed={active} title={`Show ${cfg?.label ?? bt.type} activities`}
                    onClick={() => applyLocal(() => { setTypeFilter(bt.type); setViewFilter(""); setStatusFilter("all"); })}
                    onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); applyLocal(() => { setTypeFilter(bt.type); setViewFilter(""); setStatusFilter("all"); }); } }}
                    className={`${base} ${active ? ring : ""}`}
                  >
                    <CardContent className="p-4 flex items-center gap-3">
                      <div className="h-10 w-10 rounded-lg bg-slate-50 dark:bg-slate-800 flex items-center justify-center">
                        {cfg && <cfg.icon className="h-5 w-5 text-slate-500 dark:text-slate-400" />}
                      </div>
                      <div>
                        <p className="text-2xl font-bold text-slate-900 dark:text-slate-100">{bt.count}</p>
                        <p className="text-xs text-slate-500 dark:text-slate-400">{cfg?.label ?? bt.type}</p>
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </>
          );
        })()}
      </div>

      {/* Active view/type banner (set from a stat card or the role dashboard) */}
      {(viewFilter || typeFilter) && (
        <div className="flex items-center justify-between rounded-md border border-sky-200 dark:border-sky-500/30 bg-sky-50/60 dark:bg-sky-500/10 px-3 py-2 text-sm">
          <span className="text-sky-800 dark:text-sky-200">
            Showing{" "}
            <strong>
              {viewFilter ? (VIEW_LABELS[viewFilter] ?? viewFilter) : (TYPE_CONFIG[typeFilter]?.label ?? typeFilter)}
            </strong>
          </span>
          <Button
            variant="ghost" size="sm"
            onClick={() => applyLocal(() => { setViewFilter(""); setTypeFilter(""); setStatusFilter("all"); })}
          >
            Clear
          </Button>
        </div>
      )}

      {/* Log Activity button + table */}
      <Card ref={tableRef} className="scroll-mt-4">
        <CardContent className="p-0">
          <div className="flex items-center justify-between px-4 py-3 border-b border-slate-100 dark:border-slate-800">
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Recent Activities</h3>
              <ExportButton
                data={activities.map((a) => ({
                  type: TYPE_CONFIG[a.type]?.label ?? a.type,
                  title: a.title,
                  date: formatDate(a.date),
                  user: a.user.name ?? "—",
                  city: a.city ?? "—",
                  country: a.country ?? "—",
                  institution: a.institution?.name ?? "—",
                  market: a.market?.name ?? "—",
                  school: a.school?.name ?? "—",
                  studentsEngaged: a.studentsEngaged ?? "—",
                  leadsGenerated: a.leadsGenerated ?? "—",
                  cost: a.cost ?? "—",
                  attendees: a._count.attendees,
                }))}
                columns={[
                  { key: "type", header: "Type" },
                  { key: "title", header: "Title" },
                  { key: "date", header: "Date" },
                  { key: "user", header: "User" },
                  { key: "city", header: "City" },
                  { key: "country", header: "Country" },
                  { key: "institution", header: "Institution" },
                  { key: "market", header: "Market" },
                  { key: "school", header: "School" },
                  { key: "studentsEngaged", header: "Students Engaged" },
                  { key: "leadsGenerated", header: "Leads Generated" },
                  { key: "cost", header: "Cost" },
                  { key: "attendees", header: "Attendees" },
                ]}
                filename="activities"
                title="Activities"
              />
              <Button
                variant="outline"
                size="sm"
                className="h-8 gap-1.5"
                onClick={() => setExportOpen(true)}
              >
                <FileText className="h-3.5 w-3.5" />
                Export (PDF)
              </Button>
            </div>
            <Dialog open={open} onOpenChange={(v) => { setOpen(v); if (!v) resetForm(); }}>
              <DialogTrigger asChild>
                <Button size="sm" className="gap-1.5">
                  <Plus className="h-4 w-4" />
                  Log Activity
                </Button>
              </DialogTrigger>
              <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
                <DialogHeader>
                  <DialogTitle className="text-slate-900 dark:text-slate-100">Log New Activity</DialogTitle>
                </DialogHeader>
                <form onSubmit={handleSubmit} className="space-y-5 pt-2">
                  {/* Activity Type Selector */}
                  <div className="space-y-1.5">
                    <Label className="text-slate-700 dark:text-slate-300">Activity Type</Label>
                    <Select value={type} onValueChange={setType}>
                      <SelectTrigger>
                        <SelectValue placeholder="Select type" />
                      </SelectTrigger>
                      <SelectContent>
                        {ACTIVITY_TYPES.map((t) => (
                          <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  {/* Common fields */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="space-y-1.5">
                      <Label className="text-slate-700 dark:text-slate-300">Title *</Label>
                      <Input
                        value={title}
                        onChange={(e) => setTitle(e.target.value)}
                        placeholder="Activity title"
                        required
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label className="text-slate-700 dark:text-slate-300">Date *</Label>
                      <Input
                        type="date"
                        value={date}
                        onChange={(e) => setDate(e.target.value)}
                        required
                      />
                    </div>
                  </div>

                  {/* Spec §3 — lifecycle status, chosen by the user. Default
                      Planned so forward-looking field work lands under the
                      Planned tab instead of being guessed Completed. */}
                  <div className="space-y-1.5">
                    <Label className="text-slate-700 dark:text-slate-300">Status *</Label>
                    <Select value={activityStatus} onValueChange={setActivityStatus}>
                      <SelectTrigger>
                        <SelectValue placeholder="Select status" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="PLANNED">Planned</SelectItem>
                        <SelectItem value="IN_PROGRESS">In Progress</SelectItem>
                        <SelectItem value="COMPLETED">Completed</SelectItem>
                        <SelectItem value="CANCELLED">Cancelled</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="space-y-1.5">
                      <Label className="text-slate-700 dark:text-slate-300">City</Label>
                      <Input
                        value={city}
                        onChange={(e) => setCity(e.target.value)}
                        placeholder="City"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label className="text-slate-700 dark:text-slate-300">Country</Label>
                      <Input
                        value={country}
                        onChange={(e) => setCountry(e.target.value)}
                        placeholder="Country"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="space-y-1.5">
                      <Label className="text-slate-700 dark:text-slate-300">Location / Venue</Label>
                      <Input
                        value={location}
                        onChange={(e) => setLocation(e.target.value)}
                        placeholder="Venue or address"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label className="text-slate-700 dark:text-slate-300">Institution</Label>
                      {/* Spec §6 (Field Operations) — "Lookup Before Create".
                          Radix Select can't use "" as an item value, so
                          "__none" round-trips to null on submit. */}
                      <Select
                        value={institutionId || "__none"}
                        onValueChange={(v) => setInstitutionId(v === "__none" ? "" : v)}
                      >
                        <SelectTrigger>
                          <SelectValue placeholder="Select institution…" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="__none">— None —</SelectItem>
                          {lookups.institutions.map((i) => (
                            <SelectItem key={i.id} value={i.id}>
                              {i.name}
                              {i.country && (
                                <span className="text-muted-foreground"> · {i.country}</span>
                              )}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>

                  {/* ── Related records ───────────────────────────────────
                      Spec §1: "Every Field Operation must relate to one or
                      more CRM entities" and "No activity should exist in
                      isolation." Shown for EVERY activity type — the school
                      and partner pickers further down are gated on the type,
                      which left most types with nothing to link to. */}
                  <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3 space-y-3">
                    <div>
                      <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wide">
                        Related records
                      </p>
                      <p className={
                        "text-xs mt-0.5 " +
                        (hasAnyLink
                          ? "text-slate-400 dark:text-slate-500"
                          : "text-amber-600 dark:text-amber-400 font-medium")
                      }>
                        {hasAnyLink
                          ? "This activity is linked and can be reported against."
                          : "Link at least one record — an unlinked activity appears in no report."}
                      </p>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {([
                        ["Market", marketId, setMarketId, lookups.markets],
                        ["Campaign", campaignId, setCampaignId, lookups.campaigns],
                        ["Student", leadId, setLeadId, lookups.students],
                        ["Event", eventId, setEventId, lookups.events],
                      ] as const).map(([label, value, setter, options]) => (
                        <div key={label} className="space-y-1.5">
                          <Label className="text-slate-700 dark:text-slate-300">{label}</Label>
                          <Select
                            value={value || "__none"}
                            onValueChange={(v) => setter(v === "__none" ? "" : v)}
                          >
                            <SelectTrigger>
                              <SelectValue placeholder={`Select ${label.toLowerCase()}…`} />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="__none">— None —</SelectItem>
                              {options.map((o) => (
                                <SelectItem key={o.id} value={o.id}>
                                  {o.name}
                                  {o.country && (
                                    <span className="text-muted-foreground"> · {o.country}</span>
                                  )}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <Label className="text-slate-700 dark:text-slate-300">Description</Label>
                    <Textarea
                      value={description}
                      onChange={(e) => setDescription(e.target.value)}
                      placeholder={type === "PARTNER_MEETING" ? "Objective / meeting agenda" : "Activity description"}
                      rows={3}
                    />
                  </div>

                  {/* ──── SCHOOL_VISIT fields ──── */}
                  {type === "SCHOOL_VISIT" && (
                    <div className="space-y-4 rounded-lg border border-blue-100 bg-blue-50/30 dark:border-blue-500/30 dark:bg-blue-500/10 p-4">
                      <p className="text-sm font-medium text-blue-700 dark:text-blue-300">School Visit Details</p>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                        <div className="space-y-1.5">
                          <Label className="text-slate-700 dark:text-slate-300">School</Label>
                          <Select
                            value={schoolId || "__none"}
                            onValueChange={(v) => setSchoolId(v === "__none" ? "" : v)}
                          >
                            <SelectTrigger>
                              <SelectValue placeholder="Select school…" />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="__none">— None —</SelectItem>
                              {lookups.schools.map((s) => (
                                <SelectItem key={s.id} value={s.id}>
                                  {s.name}
                                  {s.country && (
                                    <span className="text-muted-foreground"> · {s.country}</span>
                                  )}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                        <div className="space-y-1.5">
                          <Label className="text-slate-700 dark:text-slate-300">Students Engaged</Label>
                          <Input
                            type="number"
                            min={0}
                            value={studentsEngaged}
                            onChange={(e) => setStudentsEngaged(e.target.value)}
                            placeholder="0"
                          />
                        </div>
                        <div className="space-y-1.5">
                          <Label className="text-slate-700 dark:text-slate-300">Counsellors Engaged</Label>
                          <Input
                            type="number"
                            min={0}
                            value={counsellorsEngaged}
                            onChange={(e) => setCounsellorsEngaged(e.target.value)}
                            placeholder="0"
                          />
                        </div>
                      </div>
                      <div className="space-y-1.5">
                        <Label className="text-slate-700 dark:text-slate-300">Outcomes</Label>
                        <Textarea
                          value={outcomes}
                          onChange={(e) => setOutcomes(e.target.value)}
                          placeholder="Key outcomes from the visit"
                          rows={2}
                        />
                      </div>
                    </div>
                  )}

                  {/* ──── AGENT_MEETING fields ──── */}
                  {type === "AGENT_MEETING" && (
                    <div className="space-y-4 rounded-lg border border-amber-100 bg-amber-50/30 dark:border-amber-500/30 dark:bg-amber-500/10 p-4">
                      <p className="text-sm font-medium text-amber-700 dark:text-amber-300">Agent Meeting Details</p>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div className="space-y-1.5">
                          <Label className="text-slate-700 dark:text-slate-300">Agent / Partner</Label>
                          <Select
                            value={sourceId || "__none"}
                            onValueChange={(v) => setSourceId(v === "__none" ? "" : v)}
                          >
                            <SelectTrigger>
                              <SelectValue placeholder="Select agent or partner…" />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="__none">— None —</SelectItem>
                              {lookups.sources.map((s) => (
                                <SelectItem key={s.id} value={s.id}>
                                  {s.name}
                                  <span className="text-muted-foreground">
                                    {" · "}
                                    {s.type?.replace(/_/g, " ")}
                                  </span>
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                        <div className="space-y-1.5">
                          <Label className="text-slate-700 dark:text-slate-300">Topics Discussed</Label>
                          <Input
                            value={topics}
                            onChange={(e) => setTopics(e.target.value)}
                            placeholder="Commission, marketing, etc."
                          />
                        </div>
                      </div>
                      <div className="space-y-1.5">
                        <Label className="text-slate-700 dark:text-slate-300">Outcomes</Label>
                        <Textarea
                          value={outcomes}
                          onChange={(e) => setOutcomes(e.target.value)}
                          placeholder="Meeting outcomes"
                          rows={2}
                        />
                      </div>
                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <Label className="text-slate-700 dark:text-slate-300">Action Items</Label>
                          <Button type="button" variant="outline" size="sm" onClick={addActionItem} className="gap-1">
                            <Plus className="h-3 w-3" /> Add
                          </Button>
                        </div>
                        {actionItems.map((item, idx) => (
                          <div key={idx} className="grid grid-cols-[1fr_1fr_auto_auto] gap-2 items-end">
                            <div className="space-y-1">
                              <Label className="text-xs text-slate-500 dark:text-slate-400">Task</Label>
                              <Input
                                value={item.title}
                                onChange={(e) => updateActionItem(idx, "title", e.target.value)}
                                placeholder="Action item"
                              />
                            </div>
                            <div className="space-y-1">
                              <Label className="text-xs text-slate-500 dark:text-slate-400">Assignee</Label>
                              <Input
                                value={item.assignee}
                                onChange={(e) => updateActionItem(idx, "assignee", e.target.value)}
                                placeholder="Who"
                              />
                            </div>
                            <div className="space-y-1">
                              <Label className="text-xs text-slate-500 dark:text-slate-400">Due</Label>
                              <Input
                                type="date"
                                value={item.dueDate}
                                onChange={(e) => updateActionItem(idx, "dueDate", e.target.value)}
                              />
                            </div>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => removeActionItem(idx)}
                              className="text-red-500 hover:text-red-700 dark:text-red-400 dark:hover:text-red-300 mb-0.5"
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* ──── STUDENT_EVENT fields ──── */}
                  {type === "STUDENT_EVENT" && (
                    <div className="space-y-4 rounded-lg border border-cyan-100 bg-cyan-50/30 dark:border-cyan-500/30 dark:bg-cyan-500/10 p-4">
                      <p className="text-sm font-medium text-cyan-700 dark:text-cyan-300">Student Event Details</p>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div className="space-y-1.5">
                          <Label className="text-slate-700 dark:text-slate-300">Leads Generated</Label>
                          <Input
                            type="number"
                            min={0}
                            value={leadsGenerated}
                            onChange={(e) => setLeadsGenerated(e.target.value)}
                            placeholder="0"
                          />
                        </div>
                        <div className="space-y-1.5">
                          <Label className="text-slate-700 dark:text-slate-300">Applications Generated</Label>
                          <Input
                            type="number"
                            min={0}
                            value={applicationsGenerated}
                            onChange={(e) => setApplicationsGenerated(e.target.value)}
                            placeholder="0"
                          />
                        </div>
                      </div>
                    </div>
                  )}

                  {/* ──── FAIR fields ──── */}
                  {type === "FAIR" && (
                    <div className="space-y-4 rounded-lg border border-violet-100 bg-violet-50/30 dark:border-violet-500/30 dark:bg-violet-500/10 p-4">
                      <p className="text-sm font-medium text-violet-700 dark:text-violet-300">Fair Details</p>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                        <div className="space-y-1.5">
                          <Label className="text-slate-700 dark:text-slate-300">Cost ($)</Label>
                          <Input
                            type="number"
                            min={0}
                            step="0.01"
                            value={cost}
                            onChange={(e) => setCost(e.target.value)}
                            placeholder="0.00"
                          />
                        </div>
                        <div className="space-y-1.5">
                          <Label className="text-slate-700 dark:text-slate-300">Leads Generated</Label>
                          <Input
                            type="number"
                            min={0}
                            value={leadsGenerated}
                            onChange={(e) => setLeadsGenerated(e.target.value)}
                            placeholder="0"
                          />
                        </div>
                        <div className="space-y-1.5">
                          <Label className="text-slate-700 dark:text-slate-300">Applications Generated</Label>
                          <Input
                            type="number"
                            min={0}
                            value={applicationsGenerated}
                            onChange={(e) => setApplicationsGenerated(e.target.value)}
                            placeholder="0"
                          />
                        </div>
                      </div>
                      {computedRoi && (
                        <div className="rounded-md bg-violet-100 dark:bg-violet-500/15 px-3 py-2">
                          <p className="text-sm text-violet-800 dark:text-violet-300">
                            Estimated ROI: <span className="font-semibold">{computedRoi}</span> leads per dollar
                          </p>
                        </div>
                      )}
                    </div>
                  )}

                  {/* ──── PARTNER_MEETING fields ──── */}
                  {type === "PARTNER_MEETING" && (
                    <div className="space-y-4 rounded-lg border border-green-100 bg-green-50/30 dark:border-green-500/30 dark:bg-green-500/10 p-4">
                      <p className="text-sm font-medium text-green-700 dark:text-green-300">Partner Meeting Details</p>
                      <div className="space-y-1.5">
                        <Label className="text-slate-700 dark:text-slate-300">Stakeholder Name</Label>
                        <Input
                          value={stakeholderName}
                          onChange={(e) => setStakeholderName(e.target.value)}
                          placeholder="Partner / stakeholder name"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label className="text-slate-700 dark:text-slate-300">Outcomes</Label>
                        <Textarea
                          value={outcomes}
                          onChange={(e) => setOutcomes(e.target.value)}
                          placeholder="Meeting outcomes and agreements"
                          rows={2}
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label className="text-slate-700 dark:text-slate-300">Follow-up</Label>
                        <Textarea
                          value={followUp}
                          onChange={(e) => setFollowUp(e.target.value)}
                          placeholder="Next steps and follow-up actions"
                          rows={2}
                        />
                      </div>
                    </div>
                  )}

                  {/* Submit */}
                  <div className="flex justify-end gap-2 pt-2">
                    <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={saving}>
                      Cancel
                    </Button>
                    <Button type="submit" disabled={saving || !title || !date}>
                      {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                      {saving ? "Saving..." : "Log Activity"}
                    </Button>
                  </div>
                </form>
              </DialogContent>
            </Dialog>
          </div>

          {/* Active source (recruitment partner) filter — the list is already
              scoped server-side; this only shows which partner and offers a
              one-click clear back to the full list. */}
          {sourceFilter && (
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-blue-200 bg-blue-50 px-2.5 py-0.5 text-xs text-blue-700 dark:border-blue-500/30 dark:bg-blue-500/10 dark:text-blue-300">
                Partner: {sourceFilter.name}
                <button
                  type="button"
                  onClick={() => router.push("/field-operations")}
                  className="font-semibold hover:underline"
                  aria-label="Clear partner filter"
                >
                  ✕
                </button>
              </span>
            </div>
          )}

          {/* Active client filter — the list is already scoped server-side to
              this client (arriving from its "Activities" tile). */}
          {institutionFilter && (
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-cyan-200 bg-cyan-50 px-2.5 py-0.5 text-xs text-cyan-700 dark:border-cyan-500/30 dark:bg-cyan-500/10 dark:text-cyan-300">
                Client: {institutionFilter.name}
                <button
                  type="button"
                  onClick={() => router.push("/field-operations")}
                  className="font-semibold hover:underline"
                  aria-label="Clear client filter"
                >
                  ✕
                </button>
              </span>
            </div>
          )}

          {/* Spec §3 (Field Operations) — status filter. Rows with a NULL
              status (pre-migration-019 data) group under "Unclassified". */}
          {(() => {
            const statusCounts: Record<string, number> = { all: activities.length };
            for (const a of activities) {
              const k = a.status ?? "UNSET";
              statusCounts[k] = (statusCounts[k] ?? 0) + 1;
            }
            const tabs: Array<{ key: string; label: string }> = [
              { key: "all", label: "All" },
              { key: "PLANNED", label: "Planned" },
              { key: "IN_PROGRESS", label: "In Progress" },
              { key: "COMPLETED", label: "Completed" },
              { key: "CLOSED", label: "Closed" },
              { key: "CANCELLED", label: "Cancelled" },
            ];
            if ((statusCounts.UNSET ?? 0) > 0) {
              tabs.push({ key: "UNSET", label: "Unclassified" });
            }
            return (
              <div className="flex flex-wrap items-center gap-2 mb-4">
                {tabs.map((t) => {
                  const active = statusFilter === t.key;
                  return (
                    <button
                      key={t.key}
                      type="button"
                      onClick={() => applyLocal(() => { setStatusFilter(t.key); setViewFilter(""); setTypeFilter(""); })}
                      className={
                        "text-sm font-medium px-4 py-2 rounded-full border transition-colors " +
                        (active
                          ? "bg-slate-900 text-white border-slate-900 dark:bg-slate-100 dark:text-slate-900 dark:border-slate-100"
                          : "bg-white text-slate-600 hover:bg-slate-50 border-slate-200 dark:bg-slate-900 dark:text-slate-300 dark:border-slate-700 dark:hover:bg-slate-800/60")
                      }
                    >
                      {t.label}{" "}
                      <span className={
                        "ml-1 inline-flex min-w-[1.25rem] justify-center rounded-full px-1.5 py-0.5 text-xs font-semibold " +
                        (active ? "bg-white/20 dark:bg-slate-900/15" : "bg-slate-100 dark:bg-slate-800")
                      }>
                        {statusCounts[t.key] ?? 0}
                      </span>
                    </button>
                  );
                })}
              </div>
            );
          })()}

          <Table>
            <TableHeader>
              <TableRow className="bg-slate-50/80 dark:bg-slate-900/40">
                <TableHead>Activity</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Date</TableHead>
                <TableHead>By</TableHead>
                <TableHead>Client</TableHead>
                <TableHead>Location</TableHead>
                <TableHead className="text-center">Leads</TableHead>
                <TableHead className="w-[40px]"></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(() => {
                const filtered = activities.filter((a) => {
                  if (statusFilter === "UNSET") { if (a.status != null) return false; }
                  else if (statusFilter !== "all" && a.status !== statusFilter) return false;
                  if (typeFilter && a.type !== typeFilter) return false;
                  if (!matchesView(a)) return false;
                  return true;
                });
                if (filtered.length === 0) {
                  return (
                    <TableRow>
                      <TableCell colSpan={9} className="text-center text-slate-400 dark:text-slate-500 py-8">
                        No activities match the current filter.
                      </TableCell>
                    </TableRow>
                  );
                }
                return filtered.map((a) => {
                  const cfg = TYPE_CONFIG[a.type];
                  const statusCls = a.status ? STATUS_BADGE[a.status] ?? "" : "bg-slate-50 text-slate-500 border-slate-200 dark:bg-slate-800 dark:text-slate-400 dark:border-slate-700";
                  return (
                    <TableRow
                      key={a.id}
                      onClick={() => setEditing(a)}
                      className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/40"
                      title="Click to view / edit"
                    >
                      <TableCell>
                        <p className="font-medium text-slate-900 dark:text-slate-100 text-sm">{a.title}</p>
                        {a.school && (
                          <p className="text-xs text-slate-400 dark:text-slate-500">{a.school.name}</p>
                        )}
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline" className={cfg?.color ?? ""}>
                          {cfg?.label ?? a.type}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        <span className={`inline-block rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide border ${statusCls}`}>
                          {a.status ? a.status.replace(/_/g, " ") : "Unset"}
                        </span>
                      </TableCell>
                      <TableCell className="text-sm text-slate-600 dark:text-slate-400">{formatDate(a.date)}</TableCell>
                      <TableCell>
                        <div className="flex items-center gap-2">
                          <Avatar className="h-6 w-6">
                            <AvatarFallback className="bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-300 text-[10px]">
                              {getInitials(a.user.name)}
                            </AvatarFallback>
                          </Avatar>
                          <span className="text-sm text-slate-600 dark:text-slate-400">{a.user.name ?? "—"}</span>
                        </div>
                      </TableCell>
                      <TableCell className="text-sm text-slate-600 dark:text-slate-400">
                        {a.institution?.name ?? "—"}
                      </TableCell>
                      <TableCell className="text-sm text-slate-500 dark:text-slate-400">
                        {[a.city, a.country].filter(Boolean).join(", ") || "—"}
                      </TableCell>
                      <TableCell className="text-center text-sm">{a.leadsGenerated ?? "—"}</TableCell>
                      <TableCell className="text-right">
                        <button
                          type="button"
                          onClick={(e) => { e.stopPropagation(); setAttachmentsActivity(a); }}
                          className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 p-1 rounded"
                          title="Attachments"
                          aria-label="Attachments"
                        >
                          <Paperclip className="h-4 w-4" />
                        </button>
                      </TableCell>
                    </TableRow>
                  );
                });
              })()}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {/* Click a row to view / edit the activity */}
      {editing && (
        <EditActivityDialog
          activity={editing}
          typeOptions={ACTIVITY_TYPES}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); router.refresh(); }}
        />
      )}

      {/* Per-activity attachments modal — opened from the row's paperclip icon */}
      <Dialog open={!!attachmentsActivity} onOpenChange={(o) => !o && setAttachmentsActivity(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Attachments — {attachmentsActivity?.title}</DialogTitle>
          </DialogHeader>
          {attachmentsActivity && (
            <AttachmentsPanel parentType="ACTIVITY" parentId={attachmentsActivity.id} />
          )}
        </DialogContent>
      </Dialog>

      {/* Full-detail PDF export — asks whether to bundle the attachment files. */}
      <Dialog open={exportOpen} onOpenChange={setExportOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Export field operations (PDF)</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            This exports the full details of every field operation you can see. Do you
            need the attached files included too?
          </p>
          <div className="rounded-md bg-slate-50 p-3 text-xs text-slate-500 dark:bg-slate-800/50 dark:text-slate-400">
            Including attachments gives you a ZIP file: the PDF plus every activity&rsquo;s
            attached files. Without them you get just the PDF.
          </div>
          <DialogFooter className="gap-2 sm:gap-2">
            <Button variant="outline" onClick={() => downloadFullExport(false)}>
              PDF only
            </Button>
            <Button onClick={() => downloadFullExport(true)}>
              <Paperclip className="mr-2 h-4 w-4" />
              PDF + attachments (ZIP)
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ─── Edit activity ─────────────────────────────────────────────────────────────

/**
 * View / edit an activity in place. Opened by clicking a row. Prefilled from the
 * row data (the list query returns every scalar), saved with PATCH
 * /api/activities/[id]. Status is editable here — that is how a planned activity
 * is marked In Progress / Completed / Cancelled after the fact.
 */
function EditActivityDialog({
  activity, typeOptions, onClose, onSaved,
}: {
  activity: ActivityItem;
  typeOptions: ReadonlyArray<{ value: string; label: string }>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { toast } = useToast();
  const [saving, setSaving] = useState(false);
  const toDateInput = (d: Date | string) => {
    try { return new Date(d).toISOString().slice(0, 10); } catch { return ""; }
  };

  const [type, setType] = useState<string>(activity.type);
  const [status, setStatus] = useState<string>(activity.status ?? "PLANNED");
  const [title, setTitle] = useState(activity.title);
  const [date, setDate] = useState(toDateInput(activity.date));
  const [city, setCity] = useState(activity.city ?? "");
  const [country, setCountry] = useState(activity.country ?? "");
  const [location, setLocation] = useState(activity.location ?? "");
  const [description, setDescription] = useState(activity.description ?? "");
  const [outcomes, setOutcomes] = useState(activity.outcomes ?? "");
  const [studentsEngaged, setStudentsEngaged] = useState(activity.studentsEngaged?.toString() ?? "");
  const [leadsGenerated, setLeadsGenerated] = useState(activity.leadsGenerated?.toString() ?? "");
  const [cost, setCost] = useState(activity.cost?.toString() ?? "");

  async function save() {
    setSaving(true);
    try {
      const numOrNull = (s: string, parser: (v: string) => number) => (s.trim() === "" ? null : parser(s));
      const payload: Record<string, unknown> = {
        type, status, title, date,
        city: city || null, country: country || null, location: location || null,
        description: description || null, outcomes: outcomes || null,
        studentsEngaged: numOrNull(studentsEngaged, (v) => parseInt(v, 10)),
        leadsGenerated: numOrNull(leadsGenerated, (v) => parseInt(v, 10)),
        cost: numOrNull(cost, parseFloat),
      };
      const res = await fetch(`/api/activities/${activity.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        toast({
          title: err?.error ?? "Could not save changes",
          description: err?.details ? Object.values(err.details.fieldErrors ?? {}).flat().join(" ") || undefined : undefined,
          variant: "destructive",
        });
        return;
      }
      toast({ title: "Activity updated" });
      onSaved();
    } catch {
      toast({ title: "Could not save changes", variant: "destructive" });
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="text-slate-900 dark:text-slate-100">Edit Activity</DialogTitle>
        </DialogHeader>
        <div className="space-y-5 pt-2">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label className="text-slate-700 dark:text-slate-300">Activity Type</Label>
              <Select value={type} onValueChange={setType}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {typeOptions.map((t) => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label className="text-slate-700 dark:text-slate-300">Status</Label>
              <Select value={status} onValueChange={setStatus}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="PLANNED">Planned</SelectItem>
                  <SelectItem value="IN_PROGRESS">In Progress</SelectItem>
                  <SelectItem value="COMPLETED">Completed</SelectItem>
                  <SelectItem value="CLOSED">Closed</SelectItem>
                  <SelectItem value="CANCELLED">Cancelled</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label className="text-slate-700 dark:text-slate-300">Title *</Label>
              <Input value={title} onChange={(e) => setTitle(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label className="text-slate-700 dark:text-slate-300">Date *</Label>
              <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label className="text-slate-700 dark:text-slate-300">City</Label>
              <Input value={city} onChange={(e) => setCity(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label className="text-slate-700 dark:text-slate-300">Country</Label>
              <Input value={country} onChange={(e) => setCountry(e.target.value)} />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label className="text-slate-700 dark:text-slate-300">Location / Venue</Label>
            <Input value={location} onChange={(e) => setLocation(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label className="text-slate-700 dark:text-slate-300">Description</Label>
            <Textarea rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label className="text-slate-700 dark:text-slate-300">Outcomes</Label>
            <Textarea rows={2} value={outcomes} onChange={(e) => setOutcomes(e.target.value)} />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="space-y-1.5">
              <Label className="text-slate-700 dark:text-slate-300">Students Engaged</Label>
              <Input type="number" min={0} value={studentsEngaged} onChange={(e) => setStudentsEngaged(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label className="text-slate-700 dark:text-slate-300">Leads Generated</Label>
              <Input type="number" min={0} value={leadsGenerated} onChange={(e) => setLeadsGenerated(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label className="text-slate-700 dark:text-slate-300">Cost ($)</Label>
              <Input type="number" min={0} step="0.01" value={cost} onChange={(e) => setCost(e.target.value)} />
            </div>
          </div>

          {/* Attachments shown inline in the detail view (not only behind the
              row's paperclip icon), so opening a field op reveals its files. */}
          <div className="border-t border-slate-200 pt-3 dark:border-slate-800">
            <AttachmentsPanel parentType="ACTIVITY" parentId={activity.id} />
          </div>
        </div>
        <DialogFooter className="pt-2">
          <Button variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button onClick={save} disabled={saving || !title || !date}>
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {saving ? "Saving..." : "Save changes"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
