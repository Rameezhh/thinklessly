import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { prisma } from "@shared/db";
import { PageLoading } from "@/components/dashboard/page-loading";
import { formatDateTime } from "@/lib/format";
import { requireAdmin } from "@/lib/session";

export const metadata: Metadata = {
  title: "Admin",
};

export default function AdminPage() {
  return (
    <Suspense fallback={<PageLoading />}>
      <AdminContent />
    </Suspense>
  );
}

function startOfUtcDay(): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

async function AdminContent() {
  await requireAdmin();
  const today = startOfUtcDay();

  const [teams, usage, apiUsage, totals] = await Promise.all([
    prisma.team.findMany({
      orderBy: { createdAt: "asc" },
      include: {
        memberships: {
          include: {
            user: {
              select: {
                id: true,
                email: true,
                name: true,
                isSuspended: true,
                lastLoginAt: true,
              },
            },
          },
        },
        _count: { select: { automations: true, runs: true } },
      },
    }),
    prisma.run.groupBy({
      by: ["teamId"],
      where: { createdAt: { gte: today } },
      _count: { _all: true },
    }),
    prisma.run.groupBy({
      by: ["teamId"],
      where: { createdAt: { gte: today }, triggerSource: "API" },
      _count: { _all: true },
    }),
    prisma.user.aggregate({ _count: { _all: true } }),
  ]);

  const runsToday = new Map(usage.map((row) => [row.teamId, row._count._all]));
  const apiToday = new Map(apiUsage.map((row) => [row.teamId, row._count._all]));
  const paused = teams.filter((team) => team.status !== "ACTIVE").length;

  return (
    <div>
      <header className="flex flex-wrap items-end justify-between gap-6">
        <div>
          <span className="pill pill-lime">Platform admin</span>
          <h1 className="display mt-3.5 text-[34px] leading-[1.05] tracking-[-0.035em] sm:text-[44px]">
            Customers
          </h1>
          <p className="mt-2.5 text-[15px] text-[#5C6070]">
            Pause accounts, set daily limits and control each feature per customer.
          </p>
        </div>
        <div className="flex flex-wrap gap-3">
          <div className="rounded-2xl border border-[#E5E4DE] bg-white px-5 py-3">
            <div className="mono text-[11px] tracking-[0.06em] text-[#5C6070]">CUSTOMERS</div>
            <div className="display mt-1 text-[26px] leading-none">{teams.length}</div>
          </div>
          <div className="rounded-2xl border border-[#E5E4DE] bg-white px-5 py-3">
            <div className="mono text-[11px] tracking-[0.06em] text-[#5C6070]">USERS</div>
            <div className="display mt-1 text-[26px] leading-none">{totals._count._all}</div>
          </div>
          <div className="rounded-2xl border border-[#E5E4DE] bg-white px-5 py-3">
            <div className="mono text-[11px] tracking-[0.06em] text-[#5C6070]">PAUSED</div>
            <div className="display mt-1 text-[26px] leading-none">{paused}</div>
          </div>
        </div>
      </header>

      <section className="card mt-8 overflow-hidden">
        <div className="border-b border-[#E5E4DE] px-6 py-5">
          <h2 className="display text-[22px] font-bold tracking-[-0.02em]">Teams</h2>
          <p className="mt-1 text-sm text-[#5C6070]">Open a team to manage its login, limits and features.</p>
        </div>

        {teams.length === 0 ? (
          <div className="px-6 py-10 text-center text-sm text-[#5C6070]">No customers yet.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[860px] border-collapse text-left text-sm">
              <thead>
                <tr className="mono border-b border-[#EFEEE8] text-[11px] tracking-[0.06em] text-[#5C6070]">
                  <th className="px-6 py-3 font-medium">TEAM</th>
                  <th className="px-6 py-3 font-medium">OWNER</th>
                  <th className="px-6 py-3 font-medium">STATUS</th>
                  <th className="px-6 py-3 font-medium">RUNS TODAY</th>
                  <th className="px-6 py-3 font-medium">LIMIT</th>
                  <th className="px-6 py-3 font-medium">AUTOMATIONS</th>
                  <th className="px-6 py-3 font-medium">LAST LOGIN</th>
                </tr>
              </thead>
              <tbody>
                {teams.map((team) => {
                  const owner =
                    team.memberships.find((member) => member.role === "OWNER") ?? team.memberships[0];
                  const used = runsToday.get(team.id) ?? 0;
                  return (
                    <tr key={team.id} className="border-b border-[#F2F1EC] last:border-0 hover:bg-[#FBFBF9]">
                      <td className="px-6 py-4">
                        <Link
                          href={`/dashboard/admin/${team.id}`}
                          className="font-semibold text-[#14151A] underline-offset-2 hover:underline"
                        >
                          {team.name}
                        </Link>
                        <div className="mono mt-0.5 text-[11px] text-[#8A8E9E]">{team.plan}</div>
                      </td>
                      <td className="px-6 py-4">
                        <div className="truncate font-medium">{owner?.user.name ?? "—"}</div>
                        <div className="truncate text-[12px] text-[#5C6070]">
                          {owner?.user.email ?? "No member"}
                          {owner?.user.isSuspended ? " · suspended" : ""}
                        </div>
                      </td>
                      <td className="px-6 py-4">
                        <span
                          className={`pill ${team.status === "ACTIVE" ? "pill-success" : "pill-danger"}`}
                        >
                          {team.status}
                        </span>
                      </td>
                      <td className="px-6 py-4">
                        {used}
                        <span className="text-[#8A8E9E]"> / {apiToday.get(team.id) ?? 0} API</span>
                      </td>
                      <td className="px-6 py-4">{team.dailyRunLimit ?? "Unlimited"}</td>
                      <td className="px-6 py-4">{team._count.automations}</td>
                      <td className="px-6 py-4 text-[12px] text-[#5C6070]">
                        {owner?.user.lastLoginAt ? formatDateTime(owner.user.lastLoginAt) : "Never"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
