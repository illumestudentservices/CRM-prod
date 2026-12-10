"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { useToast } from "@/hooks/use-toast";
import { TeamLeaveApprovals } from "@/components/hr/team-leave-approvals";
import { TeamLeaveHistory } from "@/components/hr/team-leave-history";
import { InLieuSection } from "@/components/hr/in-lieu-section";
import { formatDate } from "@/lib/utils";
import { Plus } from "lucide-react";
import {
  LEAVE_TYPE_LABELS,
  leaveTypeLabel,
  DEFAULT_LEAVE_TYPE,
  type LeaveTypeKey,
} from "@/lib/leave-policy";

interface LeaveBalance {
  leaveType: string;
  totalDays: number;
  /** Derived by lib/leave-policy — already net of used and pending. */
  availableDays: number;
  usedDays: number;
  pendingDays: number;
}

interface LeaveRequest {
  id: string;
  leaveType: string;
  startDate: string;
  endDate: string;
  days: number;
  status: string;
  reason: string | null;
}


const STATUS_VARIANTS: Record<string, "default" | "success" | "destructive" | "warning" | "secondary"> = {
  PENDING: "warning", APPROVED: "success", REJECTED: "destructive", CANCELLED: "secondary",
};

export function LeaveSection({
  employeeId,
  balances: initialBalances,
  isOwnProfile,
  isICR = false,
}: {
  employeeId: string;
  balances: LeaveBalance[];
  isOwnProfile: boolean;
  isICR?: boolean;
}) {
  const { toast } = useToast();
  const router = useRouter();
  const [requests, setRequests] = useState<LeaveRequest[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [withdrawingId, setWithdrawingId] = useState<string | null>(null);
  const [form, setForm] = useState({ leaveType: DEFAULT_LEAVE_TYPE, startDate: "", endDate: "", reason: "" });
  const [informedInstitution, setInformedInstitution] = useState(false);

  async function loadRequests() {
    const res = await fetch(`/api/hr/leave?employeeId=${employeeId}`);
    const data = await res.json();
    setRequests(data.requests || []);
  }

  /**
   * Withdraw a pending request. A submitted request can't be edited, so this is
   * how someone corrects wrong dates: withdraw, then apply again. Uses the
   * existing PATCH endpoint, which reverses the pending balance; router.refresh()
   * re-pulls the server-rendered balances so the freed days show immediately.
   */
  async function withdraw(id: string) {
    if (!confirm("Withdraw this leave request? This can't be undone — you'll need to apply again if you still want the time off.")) return;
    setWithdrawingId(id);
    try {
      const res = await fetch(`/api/hr/leave/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "CANCELLED" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast({ title: "Couldn't withdraw", description: data.error ?? "Please try again.", variant: "destructive" });
        return;
      }
      toast({ title: "Leave request withdrawn" });
      await loadRequests();
      router.refresh();
    } catch {
      toast({ title: "Network error", variant: "destructive" });
    } finally {
      setWithdrawingId(null);
    }
  }

  useEffect(() => { loadRequests(); }, [employeeId]);

  /**
   * A preview of what will be charged, counted the way the server counts it:
   * weekdays only, in UTC. This used to return calendar days — weekends
   * included — under the label "working day(s)", so a Monday-to-Monday request
   * previewed 8 and was charged 6.
   *
   * Public holidays are also deducted, but only the server knows which ones
   * apply to this employee's region, so the label says so rather than showing a
   * number that can still come out lower.
   */
  function calcWeekdays(): number {
    if (!form.startDate || !form.endDate) return 0;
    const cur = new Date(`${form.startDate}T00:00:00Z`);
    const last = new Date(`${form.endDate}T00:00:00Z`);
    if (Number.isNaN(cur.getTime()) || Number.isNaN(last.getTime()) || last < cur) return 0;
    let count = 0;
    while (cur <= last) {
      const day = cur.getUTCDay();
      if (day !== 0 && day !== 6) count++;
      cur.setUTCDate(cur.getUTCDate() + 1);
    }
    return count;
  }

  async function submitLeave() {
    const res = await fetch("/api/hr/leave", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...form, employeeId, informedInstitution }),
    });
    const data = await res.json();
    if (!res.ok) {
      toast({ title: "Error", description: data.error, variant: "destructive" });
      return;
    }
    toast({ title: "Leave request submitted" });
    setShowForm(false);
    setInformedInstitution(false);
    loadRequests();
  }

  return (
    <div className="space-y-6">
      {/*
        An EMPLOYEE is redirected off /hr to this page, so for an employee who
        manages people this is the only screen where their team's queue can
        reach them. Shown on their own profile only — on someone else's record
        it would be the wrong person's queue.
      */}
      {isOwnProfile && <TeamLeaveApprovals />}
      {isOwnProfile && <TeamLeaveHistory />}

      {/* Leave in lieu — this profile is where an employee/ICR (redirected off
          /hr) logs extra hours and sees their in-lieu balance. Own profile only;
          on someone else's record it would be the wrong person's data. */}
      {isOwnProfile && (
        <InLieuSection
          myEmployeeId={employeeId}
          isHR={false}
          onChanged={() => { loadRequests(); router.refresh(); }}
        />
      )}

      {/* Balances */}
      <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
        {initialBalances.map((b) => {
          // availableDays comes from the policy, already net of used and pending
          // and floored at zero. Subtracting here from a stored total is what
          // produced "-5d left" for someone with days remaining.
          const remaining = b.availableDays;
          const usedPct = b.totalDays > 0
            ? Math.min(100, ((b.usedDays + b.pendingDays) / b.totalDays) * 100)
            : 0;
          return (
            <Card key={b.leaveType}>
              <CardHeader className="pb-2 pt-4 px-4">
                <CardTitle className="text-sm">{leaveTypeLabel(b.leaveType)}</CardTitle>
              </CardHeader>
              <CardContent className="px-4 pb-4 space-y-2">
                <Progress value={usedPct} className="h-2" />
                <div className="flex justify-between text-xs text-muted-foreground">
                  <span>{b.usedDays}d used</span>
                  <span className="font-semibold text-foreground">
                    {remaining}d left of {b.totalDays}d
                  </span>
                </div>
                {b.pendingDays > 0 && (
                  <p className="text-xs text-amber-600">{b.pendingDays}d pending</p>
                )}
              </CardContent>
            </Card>
          );
        })}
      </div>

      {/* Leave history */}
      <Card>
        <CardHeader className="flex flex-row items-center justify-between py-3 px-4">
          <CardTitle className="text-base">Leave History</CardTitle>
          {isOwnProfile && (
            <Button size="sm" onClick={() => setShowForm(true)}>
              <Plus className="h-4 w-4 mr-1" /> Apply
            </Button>
          )}
        </CardHeader>
        <CardContent className="px-4 pb-4 space-y-2">
          {requests.length === 0
            ? <p className="text-sm text-muted-foreground text-center py-4">No leave requests yet.</p>
            : requests.map((r) => (
              <div key={r.id} className="flex items-center justify-between p-3 rounded-lg bg-muted/30 border text-sm">
                <div>
                  <p className="font-medium">{leaveTypeLabel(r.leaveType)}</p>
                  <p className="text-xs text-muted-foreground">{formatDate(r.startDate)} — {formatDate(r.endDate)} ({r.days}d)</p>
                </div>
                <div className="flex items-center gap-2">
                  <Badge variant={STATUS_VARIANTS[r.status] ?? "secondary"}>{r.status}</Badge>
                  {/* A request can't be edited — the way to fix wrong dates is to
                      withdraw and re-apply. Own profile + pending only. */}
                  {isOwnProfile && r.status === "PENDING" && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={withdrawingId === r.id}
                      onClick={() => withdraw(r.id)}
                    >
                      {withdrawingId === r.id ? "Withdrawing…" : "Withdraw"}
                    </Button>
                  )}
                </div>
              </div>
            ))}
        </CardContent>
      </Card>

      {/* Apply form */}
      <Dialog open={showForm} onOpenChange={setShowForm}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Apply for Leave</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label>Leave Type</Label>
              <Select value={form.leaveType} onValueChange={(v) => setForm({ ...form, leaveType: v as LeaveTypeKey })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {/*
                    Driven by the balances, not by LEAVE_TYPE_LABELS. Listing
                    every label offered Maternity and Paternity to the same
                    person regardless of gender, and POST /api/hr/leave then
                    refused the mismatched one — so the employee was picking a
                    type the server was always going to reject. `balances` is
                    already filtered by gender in lib/leave-policy.ts, so this
                    list now agrees with what the server will accept.
                  */}
                  {initialBalances.map((b) => (
                    <SelectItem key={b.leaveType} value={b.leaveType}>
                      {LEAVE_TYPE_LABELS[b.leaveType as LeaveTypeKey] ?? b.leaveType}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>Start Date</Label>
                <Input type="date" value={form.startDate} onChange={(e) => setForm({ ...form, startDate: e.target.value })} />
              </div>
              <div className="space-y-2">
                <Label>End Date</Label>
                <Input type="date" value={form.endDate} onChange={(e) => setForm({ ...form, endDate: e.target.value })} />
              </div>
            </div>
            {calcWeekdays() > 0 && (
              <p className="text-sm text-muted-foreground">
                {calcWeekdays()} working day(s), less public holidays and half-days (e.g. 24 & 31 Dec) in your region
              </p>
            )}
            <div className="space-y-2">
              <Label>Reason</Label>
              <Textarea value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} rows={3} />
            </div>
            {/* ICR-only: confirm the institution manager has been informed. */}
            {isICR && (
              <label className="flex items-start gap-2.5 cursor-pointer rounded-md border border-amber-200 dark:border-amber-500/30 bg-amber-50/60 dark:bg-amber-500/10 p-3">
                <Checkbox checked={informedInstitution} onCheckedChange={(v) => setInformedInstitution(v === true)} className="mt-0.5" />
                <span className="text-sm text-amber-900 dark:text-amber-200">
                  I confirm I have informed the institution manager about this leave.
                </span>
              </label>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowForm(false)}>Cancel</Button>
            <Button onClick={submitLeave} disabled={!form.startDate || !form.endDate || (isICR && !informedInstitution)}>Submit Request</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
