"use client";

import * as React from "react";
import Link from "next/link";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { InteractionType } from "@prisma/client";
import { EnrollmentChart } from "./enrollment-chart";
import { ContractList } from "./contract-list";
import { EngagementLog } from "./engagement-log";
import { GovernanceTab } from "./governance-tab";
import { TeamTab } from "./team-tab";
import { ContactsPanel } from "./contacts-panel";
import { DocumentsPanel } from "./documents-panel";
import { KpiManager } from "./kpi-manager";
import { PipelinePanel } from "./pipeline-panel";
import { AccountHealthCard } from "./account-health-card";
import { ClientIssuesPanel } from "./client-issues-panel";
import { LeadEmailsPanel } from "./lead-emails-panel";
import type { LeadStage } from "@prisma/client";

// ─── Types ─────────────────────────────────────────────────────────────────

interface Contact {
  id: string;
  name: string;
  title: string | null;
  email: string | null;
  phone: string | null;
  isPrimary: boolean;
}

interface Contract {
  id: string;
  title: string;
  value: number | null;
  startDate: Date | string;
  endDate: Date | string;
  status: string;
  documentUrl: string | null;
  notes: string | null;
}

interface LogEntry {
  id: string;
  type: InteractionType;
  date: Date | string;
  notes: string | null;
  outcome: string | null;
  user: { id: string; name: string | null; image: string | null };
}

interface EnrollmentTarget {
  id: string;
  year: number;
  target: number;
  actual: number;
}

interface Document {
  id: string;
  name: string;
  type: string;
  uploadedAt: Date | string;
  url: string;
}

interface TeamMember {
  id: string;
  name: string | null;
  email: string;
  role: string;
  /** Per-client account role (InstitutionUser.accountRole); may be null. */
  accountRole?: string | null;
  image?: string | null;
}

interface InstitutionTabsClientProps {
  institutionId: string;
  /** Tab to open first, read from ?tab= on the server so deep links render the
   *  right tab even before hydration. */
  initialTab?: string;
  /** institutions:write — may raise and update issues. */
  canWrite: boolean;
  /** institutions.set_health — may change the red/amber/green rating. */
  canSetHealth: boolean;
  counts: { leads: number; contacts: number; contracts: number; engagementLogs: number; activities: number };
  enrolledCount: number;
  enrollmentTargets: EnrollmentTarget[];
  contacts: Contact[];
  contracts: Contract[];
  engagementLogs: LogEntry[];
  deliverablesCount: number;
  documents: Document[];
  governanceData: {
    stats: {
      totalLeads: number;
      enrolledCount: number;
      activitiesCount: number;
      openRisks: number;
      openCompliance: number;
      openIssues?: number;
      deliverablesPending: number;
      deliverablesCompleted: number;
    };
    /// Spec §11 — traffic-light account health. Optional to keep old test
    /// harnesses passing during rollout.
    accountHealth?: "GREEN" | "AMBER" | "RED" | "GREY" | null;
    kpis: Array<{
      id: string;
      name: string;
      category: string;
      targetValue: number;
      currentValue: number;
      unit: string;
    }>;
    recentActivities: Array<{
      id: string;
      title: string;
      type: string;
      date: string | Date;
      outcomes: string | null;
    }>;
  };
  teamData: {
    accountManager: TeamMember | null;
    assignedUsers: TeamMember[];
  };
  strategicObjectives: string | null;
  /// Spec §2 (Clients) — student pipeline panel data (all leads with stage).
  leads: Array<{ id: string; stage: LeadStage }>;
  /// When false, the figure/commercial tabs (Governance, Overview, Contracts,
  /// Engagement, Issues, KPIs, Documents) are hidden — read-only roles like ICR
  /// get the people only: Team and Contacts.
  showFigures?: boolean;
}

// ─── Component ─────────────────────────────────────────────────────────────

export function InstitutionTabsClient({
  institutionId,
  initialTab,
  canWrite,
  canSetHealth,
  counts,
  enrolledCount,
  enrollmentTargets,
  contacts,
  contracts,
  engagementLogs,
  deliverablesCount,
  documents,
  governanceData,
  teamData,
  strategicObjectives,
  leads,
  showFigures = true,
}: InstitutionTabsClientProps) {
  // Controlled so a figure tile can jump to another tab, and so a deep link
  // like /institutions/<id>?tab=issues (e.g. from a governance "Open Issues"
  // tile) opens the right tab.
  const [tab, setTab] = React.useState<string>(initialTab ?? (showFigures ? "governance" : "team"));
  // Fallback for client-side navigations that change ?tab without a full load.
  React.useEffect(() => {
    const t = new URLSearchParams(window.location.search).get("tab");
    if (t) setTab(t);
  }, []);
  return (
    <Tabs value={tab} onValueChange={setTab}>
      <TabsList className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex-wrap h-auto">
        {showFigures && <TabsTrigger value="governance">Governance</TabsTrigger>}
        {showFigures && <TabsTrigger value="overview">Overview</TabsTrigger>}
        <TabsTrigger value="team">Team</TabsTrigger>
        <TabsTrigger value="contacts">Contacts{showFigures ? ` (${counts.contacts})` : ""}</TabsTrigger>
        {showFigures && <TabsTrigger value="contracts">Contracts ({counts.contracts})</TabsTrigger>}
        {showFigures && <TabsTrigger value="engagement">Engagement ({counts.engagementLogs})</TabsTrigger>}
        {showFigures && <TabsTrigger value="issues">Issues</TabsTrigger>}
        {showFigures && <TabsTrigger value="kpis">KPIs</TabsTrigger>}
        {showFigures && <TabsTrigger value="documents">Documents</TabsTrigger>}
        {/* Automated emails — only for roles that can configure them
            (institutions:write). The API rejects the writes regardless. */}
        {canWrite && <TabsTrigger value="emails">Automated emails</TabsTrigger>}
      </TabsList>

      {/* Figure tabs (Governance, Issues, Overview) — hidden for read-only
          roles like ICR, who see Team and Contacts only. */}
      {showFigures && (
      <>
      {/* Governance Dashboard */}
      <TabsContent value="governance" className="mt-4 space-y-6">
        {/* The rating and its interventions were modelled and had no way to be
            set. Placed above the dashboard because it is the one thing on this
            tab a person acts on rather than reads. */}
        <AccountHealthCard institutionId={institutionId} canSetHealth={canSetHealth} />
        <GovernanceTab
          stats={governanceData.stats}
          accountHealth={governanceData.accountHealth ?? null}
          kpis={governanceData.kpis}
          recentActivities={governanceData.recentActivities}
          institutionId={institutionId}
          onOpenTab={setTab}
        />
      </TabsContent>

      {/* Client issues */}
      <TabsContent value="issues" className="mt-4">
        <ClientIssuesPanel institutionId={institutionId} canWrite={canWrite} />
      </TabsContent>

      {/* Overview */}
      <TabsContent value="overview" className="mt-4 space-y-6">
        {/* Spec §2 (Clients) — 8-stage pipeline panel. Sits above the summary
            tiles so an AM opening the tab sees the live pipeline immediately. */}
        <PipelinePanel leads={leads} institutionId={institutionId} />

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          {([
            { label: "Total Leads", value: counts.leads, cls: "text-slate-900 dark:text-slate-100", href: `/students?institution=${institutionId}` },
            { label: "Enrolled", value: enrolledCount, cls: "text-green-600 dark:text-green-400", href: `/students?institution=${institutionId}&stage=ENROLLED` },
            { label: "Contracts", value: counts.contracts, cls: "text-slate-900 dark:text-slate-100", onClick: () => setTab("contracts") },
            { label: "Activities", value: counts.activities, cls: "text-cyan-600 dark:text-cyan-400", href: `/field-operations?institution=${institutionId}` },
          ] as const).map((s) => {
            const inner = (
              <CardContent className="p-4 text-center">
                <p className={`text-2xl font-bold ${s.cls}`}>{s.value}</p>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">{s.label}</p>
              </CardContent>
            );
            const cardCls = "cursor-pointer transition-shadow hover:shadow-md active:scale-[0.99]";
            if ("href" in s) {
              return <Link key={s.label} href={s.href} className="block"><Card className={cardCls}>{inner}</Card></Link>;
            }
            return (
              <Card key={s.label} role="button" tabIndex={0} onClick={s.onClick}
                onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); s.onClick(); } }}
                className={cardCls}>
                {inner}
              </Card>
            );
          })}
        </div>

        {strategicObjectives && (
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm font-semibold text-slate-700 dark:text-slate-300">Strategic Objectives</CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-sm text-slate-600 dark:text-slate-400 whitespace-pre-wrap leading-relaxed">
                {strategicObjectives}
              </p>
            </CardContent>
          </Card>
        )}

        <Card>
          <CardContent className="pt-4">
            <p className="text-sm font-semibold text-slate-700 dark:text-slate-300 mb-3">Enrollment Targets vs Actual</p>
            <EnrollmentChart targets={enrollmentTargets} />
          </CardContent>
        </Card>
      </TabsContent>
      </>
      )}

      {/* Team */}
      <TabsContent value="team" className="mt-4">
        <TeamTab
          accountManager={teamData.accountManager}
          assignedUsers={teamData.assignedUsers}
        />
      </TabsContent>

      {/* Contacts */}
      <TabsContent value="contacts" className="mt-4">
        <ContactsPanel contacts={contacts} institutionId={institutionId} canWrite={canWrite} />
      </TabsContent>

      {/* Figure tabs (Contracts, Engagement, KPIs) — hidden for read-only
          roles like ICR. */}
      {showFigures && (
      <>
      {/* Contracts */}
      <TabsContent value="contracts" className="mt-4">
        <ContractList contracts={contracts} institutionId={institutionId} canWrite={canWrite} />
      </TabsContent>

      {/* Engagement */}
      <TabsContent value="engagement" className="mt-4">
        <EngagementLog logs={engagementLogs} institutionId={institutionId} canWrite={canWrite} />
      </TabsContent>

      {/* KPIs */}
      <TabsContent value="kpis" className="mt-4 space-y-6">
        {/* Spec §8 (Clients) — auto-computed metrics from student records
            appear above the manual KPI tracker. The disclaimer text is
            spec-mandated: "Based on student records maintained within Illume
            CRM." */}
        <PipelinePanel leads={leads} institutionId={institutionId} />
        <div className="rounded-md border border-slate-200 bg-slate-50 dark:bg-slate-900/40 dark:border-slate-800 p-3 text-xs text-slate-600 dark:text-slate-400">
          <p className="font-medium text-slate-700 dark:text-slate-300">Manual KPI targets</p>
          <p className="mt-0.5">
            The auto-computed pipeline above comes from student records. Use
            the section below to record manual KPI targets your Account Manager
            tracks separately (e.g. quarterly enquiry targets).
          </p>
        </div>
        <KpiManager institutionId={institutionId} canWrite={canWrite} />
      </TabsContent>
      </>
      )}

      {/* Documents — client files (contracts, agreements), hidden for ICR. */}
      {showFigures && (
      <TabsContent value="documents" className="mt-4">
        <DocumentsPanel documents={documents} institutionId={institutionId} canWrite={canWrite} />
      </TabsContent>
      )}

      {/* Automated workflow emails to students — configure per stage. */}
      {canWrite && (
      <TabsContent value="emails" className="mt-4">
        <LeadEmailsPanel institutionId={institutionId} canWrite={canWrite} />
      </TabsContent>
      )}
    </Tabs>
  );
}
