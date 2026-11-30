import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import { notFound, redirect } from "next/navigation";
import { deriveLeaveBalances } from "@/lib/leave-policy";
import { policiesForRegion } from "@/lib/leave-policy-resolver";
import { Badge } from "@/components/ui/badge";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/utils";
import { getInitials } from "@/lib/utils";
import { ArrowLeft, Mail, Phone, Building2, Calendar } from "lucide-react";
import Link from "next/link";
import { EditEmployeeTrigger } from "./_components/edit-employee-trigger";
import { EmployeeTabsClient } from "./_components/employee-tabs-client";
import { RepresentedUniversitiesCard } from "./_components/represented-universities-card";
import { ACTIVE_EMPLOYEE } from "@/lib/hr-scope";

export default async function EmployeeDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams?: Promise<{ tab?: string }>;
}) {
  const { id } = await params;
  const initialTab = (await searchParams)?.tab;
  const session = await auth();
  if (!session) redirect("/login");

  const employee = await db.employee.findUnique({
    where: { id },
    include: {
      user: { include: { region: true } },
      department: true,
      manager: { include: { user: true } },
      directReports: { include: { user: true } },
      leaveBalances: { where: { year: new Date().getFullYear() } },
      trainingRecords: { orderBy: { createdAt: "desc" }, take: 10 },
      assetAssignments: {
        where: { returnedAt: null },
        include: { asset: true },
      },
      worklogs: { orderBy: { date: "desc" }, take: 14 },
      performanceReviews: { orderBy: { createdAt: "desc" } },
    },
  });

  if (!employee) notFound();

  const { role, id: currentUserId } = session.user;
  const [departments, managers, regions] = await Promise.all([
    db.department.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
    db.employee.findMany({
      select: { id: true, user: { select: { name: true } } },
      where: ACTIVE_EMPLOYEE,
      orderBy: { user: { name: "asc" } },
    }),
    db.region.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
  ]);
  const isHR = role === "HR_MANAGER" || role === "SUPER_ADMIN";
  const isSuperAdmin = role === "SUPER_ADMIN";
  const isOwnProfile = employee.userId === currentUserId;

  /**
   * ★ A MANAGER MAY OPEN THEIR OWN REPORT'S RECORD — FOR DOCUMENTS ONLY.
   *
   * There is no HR function at Illume, so the line manager is it, and they
   * cannot put a contract on somebody's record from a page they are redirected
   * away from.
   *
   * What they must NOT gain by being let in is the rest of this page. The
   * Profile tab carries a home address and a next-of-kin phone number, which
   * have nothing to do with filing a contract. So the page opens for them and
   * EmployeeTabsClient shows them the Documents tab and nothing else.
   */
  const viewerEmployee = await db.employee.findFirst({
    where: { userId: currentUserId },
    select: { id: true },
  });
  const isManagerOfThis =
    !!viewerEmployee && employee.managerId === viewerEmployee.id;

  if (!isHR && !isOwnProfile && !isManagerOfThis) redirect("/hr");

  /** A line manager, here to file documents and nothing else. */
  const documentsOnly = !isHR && !isOwnProfile && isManagerOfThis;

  const EMPLOYMENT_LABELS: Record<string, string> = {
    FULL_TIME: "Full-time", PART_TIME: "Part-time", CONTRACT: "Contract", INTERN: "Intern",
  };

  // This employee's region policy (default when their region has no override).
  const leavePolicies = await policiesForRegion(employee.user.regionId);

  // Represented universities (for recruiter roles) — the colleges this rep works,
  // stored as their ICR team rows. Only loaded when the card will show.
  const isRep = employee.user.role === "ICR" || employee.user.role === "EMPLOYEE";
  const showRepresented = isRep && !documentsOnly && (isHR || isOwnProfile);
  const [allInstitutions, representedRows] = showRepresented
    ? await Promise.all([
        db.institution.findMany({ where: { deletedAt: null }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
        db.institutionUser.findMany({ where: { userId: employee.user.id, accountRole: "ICR", assignmentStatus: "ACTIVE" }, select: { institutionId: true } }),
      ])
    : [[], []];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center gap-3 mb-2">
        <Button variant="ghost" size="sm" asChild>
          <Link href="/hr"><ArrowLeft className="h-4 w-4 mr-1" /> Back to HR</Link>
        </Button>
      </div>

      <div className="flex items-start gap-6 p-6 bg-white dark:bg-slate-900 rounded-xl border shadow-sm">
        <Avatar className="h-20 w-20">
          <AvatarImage src={employee.photoUrl ?? undefined} />
          <AvatarFallback className="text-2xl bg-[#1E3A5F] text-white">
            {getInitials(employee.user.name)}
          </AvatarFallback>
        </Avatar>
        <div className="flex-1">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h1 className="text-2xl font-bold">{employee.user.name}</h1>
              <p className="text-muted-foreground">{employee.jobTitle}</p>
              <div className="flex items-center gap-2 mt-1">
                <Badge variant="secondary" className="font-mono">{employee.employeeId}</Badge>
                <Badge variant={employee.isActive ? "success" : "secondary"}>
                  {employee.isActive ? "Active" : "Inactive"}
                </Badge>
                <Badge variant="outline">{EMPLOYMENT_LABELS[employee.employmentType] ?? employee.employmentType}</Badge>
              </div>
            </div>
            {(isHR || isOwnProfile) && (
              <EditEmployeeTrigger
                employeeId={employee.id}
                initial={{
                  jobTitle: employee.jobTitle,
                  employmentType: employee.employmentType,
                  startDate: employee.startDate.toISOString(),
                  phone: employee.phone,
                  emergencyContact: employee.emergencyContact,
                  emergencyPhone: employee.emergencyPhone,
                  address: employee.address,
                  isActive: employee.isActive,
                  departmentId: employee.departmentId,
                  managerId: employee.managerId,
                  // Gender was missing here, and its absence did not merely hide
                  // the value — it deleted it. The form falls back to the "none"
                  // sentinel when `initial.gender` is undefined, and on save it
                  // sends `gender: null` for "none". So opening this dialog and
                  // changing anything at all silently wiped a gender that had
                  // been set correctly at onboarding, and the field read as blank
                  // every time it was reopened. Exactly the failure the timesheet
                  // note below describes, on the field that decides maternity and
                  // paternity eligibility.
                  gender: employee.gender,
                  firstName: employee.user.firstName,
                  lastName: employee.user.lastName,
                  email: employee.user.email,
                  role: employee.user.role,
                  regionId: employee.user.regionId ?? null,
                  // Timesheet configuration (migration 028). Passed through so
                  // the form opens showing the current settings — without these
                  // the toggle would read as "off" for someone already enabled,
                  // and saving would quietly switch them off.
                  timesheetRequired: employee.timesheetRequired,
                  timesheetFrequency: employee.timesheetFrequency,
                  standardWorkingHours: employee.standardWorkingHours,
                  timesheetApproverId: employee.timesheetApproverId,
                  costCentre: employee.costCentre,
                }}
                departments={departments}
                managers={managers}
                regions={regions}
                isHR={isHR}
                isSuperAdmin={isSuperAdmin}
              />
            )}
          </div>
          {/*
            ★ WRAPPING, NOT A FOUR-COLUMN GRID.

            This was `grid grid-cols-2 md:grid-cols-4`, which gives every item
            a quarter of the width whatever is in it. A long address —
            deepdarshansingrodia22@gmail.com is 32 characters — does not fit a
            quarter, and since nothing clipped it the text ran straight over
            the next cell: the email and the joining date printed on top of
            each other, with the calendar icon in the middle of a word.

            A fixed track cannot be right here, because the items are optional
            (phone and department are often blank) and an email can be any
            length. Flex-wrap sizes each one to its content and moves it to the
            next line when it will not fit, so nothing can ever overlap. The
            icons are shrink-0 so they are never squeezed, min-w-0 lets a long
            value shrink rather than push its neighbour, and break-all is the
            last resort for an address with no spaces to break at.
          */}
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 mt-4 text-sm">
            <div className="flex items-center gap-2 text-muted-foreground min-w-0">
              <Mail className="h-4 w-4 shrink-0" />
              <span className="break-all">{employee.user.email}</span>
            </div>
            {/* A personal mobile number is not needed to file a contract, and
                it renders in the page header rather than inside the tabs — so
                withholding it from the Profile tab was not enough. */}
            {employee.phone && !documentsOnly && (
              <div className="flex items-center gap-2 text-muted-foreground min-w-0">
                <Phone className="h-4 w-4 shrink-0" />
                <span className="break-all">{employee.phone}</span>
              </div>
            )}
            {employee.department && (
              <div className="flex items-center gap-2 text-muted-foreground min-w-0">
                <Building2 className="h-4 w-4 shrink-0" />
                <span className="truncate">{employee.department.name}</span>
              </div>
            )}
            <div className="flex items-center gap-2 text-muted-foreground shrink-0">
              <Calendar className="h-4 w-4 shrink-0" />
              <span className="whitespace-nowrap">Since {formatDate(employee.startDate)}</span>
            </div>
          </div>
        </div>
      </div>

      {/* Represented universities (recruiter roles) */}
      {showRepresented && (
        <RepresentedUniversitiesCard
          employeeId={employee.id}
          canEdit={isHR}
          allInstitutions={allInstitutions}
          initialIds={representedRows.map((r) => r.institutionId)}
        />
      )}

      {/* Tabs */}
      <EmployeeTabsClient
        employeeId={employee.id}
        initialTab={initialTab}
        /*
          ★ HIDING A TAB IS NOT WITHHOLDING THE DATA.

          Everything below is serialised into the page and sent to the
          browser. The first version of the documents-only view hid the
          Profile TAB and still passed the address and next-of-kin number as
          props — invisible on screen, and sitting in View Source for any
          manager who looked. The tab was the curtain; this is the wall.

          A manager here to file a contract gets the empty shape and none of
          the values. Nothing is withheld from the person themselves, or from
          an administrator.
        */
        profile={documentsOnly ? {
          name: employee.user.name,
          // Empty, not null: the prop is typed string and a documents-only
          // viewer has no business with the address either way.
          email: "",
          phone: null,
          regionName: null,
          address: null,
          emergencyContact: null,
          emergencyPhone: null,
          managerName: null,
          directReports: [],
        } : {
          name: employee.user.name,
          email: employee.user.email,
          phone: employee.phone,
          regionName: employee.user.region?.name ?? null,
          address: employee.address,
          emergencyContact: employee.emergencyContact,
          emergencyPhone: employee.emergencyPhone,
          managerName: employee.manager?.user.name ?? null,
          directReports: employee.directReports,
        }}
        leaveBalances={documentsOnly ? [] : deriveLeaveBalances(employee.startDate, employee.leaveBalances, employee.gender, undefined, leavePolicies)}
        isOwnProfile={isOwnProfile}
        isICR={employee.user.role === "ICR"}
        documentsOnly={documentsOnly}
        worklogs={documentsOnly ? [] : employee.worklogs}
        isHR={isHR}
        trainingRecords={documentsOnly ? [] : employee.trainingRecords}
        assetAssignments={documentsOnly ? [] : employee.assetAssignments}
        performanceReviews={documentsOnly ? [] : employee.performanceReviews}
      />
    </div>
  );
}
