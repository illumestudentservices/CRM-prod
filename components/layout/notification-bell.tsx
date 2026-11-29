"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import {
  Bell, Check, ArrowRight, Loader2, CheckSquare, UserPlus, AlertTriangle, Activity,
  Target, CalendarDays, PartyPopper, Megaphone, ClipboardCheck, Clock, ArrowRightLeft,
  FileText, UserCog, Globe, GitBranch, type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useToast } from "@/hooks/use-toast";

// ─── Per-type icon + colour, so each notification reads at a glance ──────────
const TONE = {
  blue: "bg-blue-100 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300",
  indigo: "bg-indigo-100 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300",
  emerald: "bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300",
  amber: "bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300",
  rose: "bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300",
  violet: "bg-violet-100 text-violet-700 dark:bg-violet-500/15 dark:text-violet-300",
  cyan: "bg-cyan-100 text-cyan-700 dark:bg-cyan-500/15 dark:text-cyan-300",
  slate: "bg-slate-100 text-slate-600 dark:bg-slate-700/50 dark:text-slate-300",
} as const;

function typeMeta(type: string | null): { Icon: LucideIcon; tone: string } {
  const t = (type ?? "").toUpperCase();
  // Urgency first — an overdue/escalated item reads as a warning whatever it's about.
  if (/OVERDUE|ESCALAT|AT_RISK|DEADLINE|WARNING|INACTIVITY/.test(t)) return { Icon: AlertTriangle, tone: TONE.amber };
  if (t.startsWith("TASK")) return { Icon: CheckSquare, tone: TONE.indigo };
  if (t.startsWith("LEAD")) return { Icon: UserPlus, tone: TONE.emerald };
  if (t.startsWith("ISSUE")) return { Icon: AlertTriangle, tone: TONE.rose };
  if (t === "ACCOUNT_HEALTH") return { Icon: Activity, tone: TONE.rose };
  if (t === "ENROLLMENT_TARGET_AT_RISK") return { Icon: Target, tone: TONE.amber };
  if (t === "LEAVE" || t === "HOLIDAY_REMINDER") return { Icon: CalendarDays, tone: TONE.violet };
  if (t === "NEW_HIRE") return { Icon: PartyPopper, tone: TONE.emerald };
  if (t === "ANNOUNCEMENT") return { Icon: Megaphone, tone: TONE.blue };
  if (t === "PERFORMANCE_REVIEW") return { Icon: ClipboardCheck, tone: TONE.indigo };
  if (t === "WORKLOAD_REASSIGNED") return { Icon: ArrowRightLeft, tone: TONE.slate };
  if (t === "TIMESHEET") return { Icon: Clock, tone: TONE.slate };
  if (t === "REPORT") return { Icon: FileText, tone: TONE.slate };
  if (t.includes("REQUEST")) return { Icon: UserCog, tone: TONE.slate };
  if (t === "MARKET_UPDATE_SUBMITTED") return { Icon: Globe, tone: TONE.cyan };
  if (t === "STAGE_CHANGE") return { Icon: GitBranch, tone: TONE.blue };
  return { Icon: Bell, tone: TONE.slate };
}

const POLL_MS = 45_000; // keep the badge live without a click
const POPUP_SESSION_KEY = "illume-notif-popup-shown";

/**
 * The notification bell.
 *
 * This was previously a bare `<button aria-label="Notifications">` in the
 * topbar with no onClick, no link and no menu — it did nothing at all, while
 * still drawing a red unread badge. So the one control that told a user they
 * had unread items was also the one control that refused to show them.
 *
 * The API had been finished all along: GET /api/notifications returns the rows
 * plus meta.unreadCount, and PATCH takes { id } or { all: true } to mark read.
 * Only the trigger was missing.
 *
 * Fetching happens on open rather than on mount: the bell renders on every
 * page, and a request per navigation would be a lot of traffic to show a
 * number the server already passed down as `initialCount`.
 */

interface NotificationRow {
  id: string;
  title: string;
  message: string | null;
  type: string | null;
  link: string | null;
  isRead: boolean;
  createdAt: string;
}

function relativeTime(iso: string): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "";
  const mins = Math.round((Date.now() - then) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.round(hrs / 24)}d ago`;
}

export function NotificationBell({ initialCount = 0 }: { initialCount?: number }) {
  const router = useRouter();
  const { toast } = useToast();
  const [open, setOpen] = React.useState(false);
  const [rows, setRows] = React.useState<NotificationRow[]>([]);
  const [unread, setUnread] = React.useState(initialCount);
  const [loading, setLoading] = React.useState(false);
  const [failed, setFailed] = React.useState(false);

  // The count comes from the server on each render of the shell; keep the badge
  // in step with it until the user opens the panel and we learn better.
  React.useEffect(() => setUnread(initialCount), [initialCount]);

  // Keep only the unread count fresh — cheap (one row) — so the badge stays
  // accurate on its own, not only when the panel is opened. Previously the
  // number was frozen at page-render time and only moved on a click.
  const refreshCount = React.useCallback(async () => {
    try {
      const res = await fetch("/api/notifications?limit=1");
      if (!res.ok) return;
      const json = await res.json();
      setUnread(json.meta?.unreadCount ?? 0);
    } catch {
      /* transient — keep the last known count */
    }
  }, []);

  // Poll on an interval and whenever the tab regains focus, so a notification
  // that arrives while the page is open shows up without a reload or a click.
  React.useEffect(() => {
    const id = window.setInterval(refreshCount, POLL_MS);
    const onFocus = () => { if (!document.hidden) void refreshCount(); };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      window.clearInterval(id);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [refreshCount]);

  // On the first page of a session (i.e. just after login), pop the unread
  // notifications as toasts so the user sees them without opening the bell.
  // Guarded by sessionStorage so navigating around does not repeat them.
  React.useEffect(() => {
    let alreadyShown = false;
    try { alreadyShown = sessionStorage.getItem(POPUP_SESSION_KEY) === "1"; } catch { /* private mode */ }
    if (alreadyShown) return;
    (async () => {
      try {
        const res = await fetch("/api/notifications?unreadOnly=true&limit=5");
        if (!res.ok) return;
        const json = await res.json();
        const unreadRows: NotificationRow[] = (json.data ?? []).filter((r: NotificationRow) => !r.isRead);
        const total: number = json.meta?.unreadCount ?? unreadRows.length;
        setUnread(total);
        unreadRows.slice(0, 4).forEach((r) =>
          toast({ title: r.title, description: r.message ?? undefined })
        );
        if (total > 4) {
          toast({ title: `+${total - 4} more notifications`, description: "Open the bell to see them all." });
        }
      } catch {
        /* a failed popup must not block the page */
      } finally {
        try { sessionStorage.setItem(POPUP_SESSION_KEY, "1"); } catch { /* ignore */ }
      }
    })();
    // Run once per mount; the sessionStorage guard makes it once per session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const load = React.useCallback(async () => {
    setLoading(true);
    setFailed(false);
    try {
      const res = await fetch("/api/notifications?limit=10");
      if (!res.ok) throw new Error(String(res.status));
      const json = await res.json();
      setRows(json.data ?? []);
      setUnread(json.meta?.unreadCount ?? 0);
    } catch {
      // A failed fetch must say so rather than render an empty list, which
      // would read as "you have no notifications".
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  function onOpenChange(next: boolean) {
    setOpen(next);
    if (next) void load();
  }

  async function markAll() {
    // The bell shows unread only, so marking all read empties it. Rows are kept
    // in the database — just cleared from this list (and the badge).
    setRows([]);
    setUnread(0);
    await fetch("/api/notifications", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ all: true }),
    }).catch(() => {});
  }

  async function openRow(row: NotificationRow) {
    if (!row.isRead) {
      setRows((r) => r.map((n) => (n.id === row.id ? { ...n, isRead: true } : n)));
      setUnread((u) => Math.max(0, u - 1));
      await fetch("/api/notifications", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: row.id }),
      }).catch(() => {});
    }
    if (row.link) {
      setOpen(false);
      router.push(row.link);
    }
  }

  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <button
          className="relative flex items-center justify-center h-9 w-9 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-slate-100 dark:hover:bg-slate-800 transition-colors outline-none"
          aria-label="Notifications"
        >
          <Bell className="h-5 w-5" />
          {unread > 0 && (
            <span className="absolute top-1 right-1 flex h-4 w-4 items-center justify-center rounded-full bg-[#EF4444] text-[9px] font-bold text-white leading-none">
              {unread > 99 ? "99+" : unread}
            </span>
          )}
        </button>
      </DropdownMenuTrigger>

      <DropdownMenuContent align="end" sideOffset={8} className="w-96 overflow-hidden rounded-xl p-0 shadow-lg">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3 dark:border-slate-800">
          <div className="flex items-center gap-2">
            <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">Notifications</span>
            {unread > 0 && (
              <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-[#EF4444] px-1.5 text-[10px] font-semibold leading-none text-white">
                {unread > 99 ? "99+" : unread}
              </span>
            )}
          </div>
          {unread > 0 && (
            <button
              onClick={(e) => { e.preventDefault(); void markAll(); }}
              className="flex items-center gap-1 text-xs font-medium text-slate-500 transition-colors hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
            >
              <Check className="h-3.5 w-3.5" /> Mark all read
            </button>
          )}
        </div>

        {/* List */}
        <div className="max-h-[22rem] overflow-y-auto">
          {loading && (
            <div className="flex items-center justify-center gap-2 py-12 text-sm text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading…
            </div>
          )}
          {!loading && failed && (
            <div className="px-4 py-12 text-center text-sm text-slate-500">
              Couldn&apos;t load notifications.{" "}
              <button onClick={(e) => { e.preventDefault(); void load(); }} className="font-medium text-[#1E3A5F] underline dark:text-slate-200">
                Try again
              </button>
            </div>
          )}
          {!loading && !failed && rows.length === 0 && (
            <div className="flex flex-col items-center px-4 py-12 text-center">
              <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-slate-100 dark:bg-slate-800">
                <Bell className="h-5 w-5 text-slate-400" />
              </div>
              <p className="text-sm font-medium text-slate-700 dark:text-slate-200">You&apos;re all caught up</p>
              <p className="mt-0.5 text-xs text-slate-400">New notifications will show up here.</p>
            </div>
          )}
          {!loading && !failed && rows.map((row) => {
            const { Icon, tone } = typeMeta(row.type);
            return (
              <button
                key={row.id}
                onClick={(e) => { e.preventDefault(); void openRow(row); }}
                className={cn(
                  "flex w-full items-start gap-3 border-b border-slate-50 px-4 py-3 text-left transition-colors last:border-0 dark:border-slate-800/60",
                  "hover:bg-slate-50 dark:hover:bg-slate-800/50",
                  !row.isRead && "bg-blue-50/40 dark:bg-slate-800/30"
                )}
              >
                <span className={cn("mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full", tone)}>
                  <Icon className="h-4 w-4" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className={cn("truncate text-sm text-slate-900 dark:text-slate-100", row.isRead ? "font-medium" : "font-semibold")}>
                    {row.title}
                  </p>
                  {row.message && (
                    <p className="mt-0.5 line-clamp-2 text-xs text-slate-500 dark:text-slate-400">
                      {row.message}
                    </p>
                  )}
                  <p className="mt-1 text-[11px] text-slate-400">{relativeTime(row.createdAt)}</p>
                </div>
                {!row.isRead && <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-[#EF4444]" aria-label="Unread" />}
              </button>
            );
          })}
        </div>

        {/* Footer */}
        <button
          onClick={(e) => { e.preventDefault(); setOpen(false); router.push("/notifications"); }}
          className="flex w-full items-center justify-center gap-1.5 border-t border-slate-100 px-4 py-3 text-sm font-medium text-[#1E3A5F] transition-colors hover:bg-slate-50 dark:border-slate-800 dark:text-slate-200 dark:hover:bg-slate-800/60"
        >
          View all notifications <ArrowRight className="h-3.5 w-3.5" />
        </button>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
