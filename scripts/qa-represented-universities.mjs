/**
 * Represented-universities assignment on a rep's profile.
 * PUT /api/hr/employees/[id]/represented-institutions sets the rep's ICR team
 * rows (add/remove); HR/admin only; validates institution ids.
 *
 *   npx tsx --env-file=.env.local scripts/qa-represented-universities.mjs
 */
import { db, createAndLogin, destroyUser, api, startSection, expect, summary, TAG } from "./qa-lib.mjs";

let admin, rep, other;
const instIds = [];
const mkInst = async (label, createdById) => {
  const i = await db.institution.create({ data: { name: `${TAG} ${label}`, country: "QA", type: "UNIVERSITY", createdById }, select: { id: true } });
  instIds.push(i.id);
  return i.id;
};
const repRows = () => db.institutionUser.findMany({ where: { userId: rep.user.id, accountRole: "ICR", assignmentStatus: "ACTIVE" }, select: { institutionId: true } });
const path = () => `/api/hr/employees/${rep.employee.id}/represented-institutions`;

try {
  admin = await createAndLogin({ role: "SUPER_ADMIN", withEmployee: true });
  rep = await createAndLogin({ role: "ICR", withEmployee: true });
  other = await createAndLogin({ role: "EMPLOYEE", withEmployee: true });
  const a = await mkInst("Alpha College", admin.user.id);
  const b = await mkInst("Beta University", admin.user.id);

  startSection("HR sets represented universities");
  {
    const r1 = await api(admin.jar, "PUT", path(), { institutionIds: [a] });
    expect(r1.status === 200, "PUT one university → 200", `got ${r1.status}`);
    let rows = await repRows();
    expect(rows.length === 1 && rows[0].institutionId === a, "one ICR team row created");

    const r2 = await api(admin.jar, "PUT", path(), { institutionIds: [a, b] });
    expect(r2.status === 200, "PUT two → 200");
    rows = await repRows();
    expect(rows.length === 2, "both represented", `got ${rows.length}`);

    const r3 = await api(admin.jar, "PUT", path(), { institutionIds: [b] });
    expect(r3.status === 200, "drop one → 200");
    rows = await repRows();
    expect(rows.length === 1 && rows[0].institutionId === b, "only the kept one remains");

    const r4 = await api(admin.jar, "PUT", path(), { institutionIds: [] });
    expect(r4.status === 200, "clear all → 200");
    expect((await repRows()).length === 0, "none represented after clear");
  }

  startSection("Guards");
  {
    const forbidden = await api(other.jar, "PUT", path(), { institutionIds: [a] });
    expect(forbidden.status === 403, "non-HR (EMPLOYEE) → 403", `got ${forbidden.status}`);
    expect((await repRows()).length === 0, "no change from the forbidden attempt");

    const bad = await api(admin.jar, "PUT", path(), { institutionIds: ["00000000-0000-0000-0000-000000000000"] });
    expect(bad.status === 422, "unknown institution id → 422", `got ${bad.status}`);
  }
} finally {
  await db.institutionUser.deleteMany({ where: { userId: rep?.user?.id } }).catch(() => {});
  for (const id of instIds) await db.institutionUser.deleteMany({ where: { institutionId: id } }).catch(() => {});
  for (const id of instIds) await db.institution.delete({ where: { id } }).catch(() => {});
  for (const u of [admin, rep, other]) if (u) await destroyUser(u).catch(() => {});
  await db.$disconnect().catch(() => {});
  summary();
}
