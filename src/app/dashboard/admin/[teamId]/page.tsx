import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { prisma } from "@shared/db";
import { CustomerPasswordForm, TeamSettingsForm } from "@/components/admin/team-controls";
import { PageLoading } from "@/components/dashboard/page-loading";
import { formatDateTime } from "@/lib/format";
import { toggleTeamStatusAction, toggleUserSuspensionAction } from "@/lib/admin-actions";
import { requireAdmin } from "@/lib/session";

export const metadata: Metadata = {
  title: "Customer",
};

type Props = { params: Promise<{ teamId: string }> };

export default function AdminTeamPage({ params }: Props) {
  return (
    <Suspense fallback={<PageLoading />}>
      <TeamContent params={params} />
    </Suspense>
  );
}

function startOfUtcDay(): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

async function TeamContent({ params }: Props) {
  await requireAdmin();
  const { teamId } = await params;
  const today = startOfUtcDay();

  const team = await prisma.team.findUnique({
    where: { id: teamId },
    include: {
      memberships: {
        include: {
          user: {
            select: {
                id: true,
                name: true,
                email: true,
                isAdmin: true,
              isSuspended: true,
              lastLoginAt: true,
              createdAt: true,
            },
          },
        },
        orderBy: { role: "asc" },
      },
      _count: { select: { automations: true, runs: true, apiKeys: true } },
    },
  });

  if (!team) notFound();

  const [runsToday, apiToday, lastRun] = await Promise.all([
    prisma.run.count({ where: { teamId: team.id, createdAt: { gte: today } } }),
    prisma.run.count({ where: { teamId: team.id, createdAt: { gte: today }, triggerSource: "API" } }),
    prisma.run.findFirst({
      where: { teamId: team.id },
      orderBy: { createdAt: "desc" },
      select: { status: true, createdAt: true },
    }),
  ]);

  return (
    <div className="max-w-[980px]">
      <Link href="/dashboard/admin" className="text-sm font-medium text-[#5C6070] hover:underline">
        ← All customers
      </Link>

      <header className="mt-4 flex flex-wrap items-end justify-between gap-5">
        <div className="min-w-0">
          <h1 className="display truncate text-[32px] leading-[1.05] tracking-[-0.035em] sm:text-[40px]">
            {team.name}
          </h1>
          <p className="mt-2 text-[15px] text-[#5C6070]">
            {team.plan} · created {formatDateTime(team.createdAt)}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <span className={`pill ${team.status === "ACTIVE" ? "pill-success" : "pill-danger"}`}>
            {team.status}
          </span>
          <form action={toggleTeamStatusAction.bind(null, team.id)}>
            <button type="submit" className={team.status === "ACTIVE" ? "btn btn-danger btn-sm" : "btn btn-dark btn-sm"}>
              {team.status === "ACTIVE" ? "Pause account" : "Activate account"}
            </button>
          </form>
        </div>
      </header>

      <div className="mt-7 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="card px-5 py-4">
          <div className="mono text-[11px] tracking-[0.06em] text-[#5C6070]">RUNS TODAY</div>
          <div className="display mt-2 text-[30px] leading-none">
            {runsToday}
            <span className="text-[14px] text-[#8A8E9E]"> / {team.dailyRunLimit ?? "∞"}</span>
          </div>
        </div>
        <div className="card px-5 py-4">
          <div className="mono text-[11px] tracking-[0.06em] text-[#5C6070]">API TODAY</div>
          <div className="display mt-2 text-[30px] leading-none">
            {apiToday}
            <span className="text-[14px] text-[#8A8E9E]"> / {team.dailyApiLimit ?? "∞"}</span>
          </div>
        </div>
        <div className="card px-5 py-4">
          <div className="mono text-[11px] tracking-[0.06em] text-[#5C6070]">AUTOMATIONS</div>
          <div className="display mt-2 text-[30px] leading-none">{team._count.automations}</div>
        </div>
        <div className="card px-5 py-4">
          <div className="mono text-[11px] tracking-[0.06em] text-[#5C6070]">LAST RUN</div>
          <div className="mt-2 text-sm font-semibold">
            {lastRun ? `${lastRun.status} · ${formatDateTime(lastRun.createdAt)}` : "None"}
          </div>
        </div>
      </div>

      <section className="card mt-6">
        <div className="border-b border-[#E5E4DE] px-7 py-[22px]">
          <h2 className="display text-[22px] font-bold tracking-[-0.02em]">Limits and features</h2>
          <p className="mt-1 text-sm text-[#5C6070]">Empty daily limit means unlimited. Changes apply to new runs.</p>
        </div>
        <TeamSettingsForm
          team={{
            id: team.id,
            name: team.name,
            plan: team.plan,
            status: team.status,
            dailyRunLimit: team.dailyRunLimit,
            dailyApiLimit: team.dailyApiLimit,
            allowAutomations: team.allowAutomations,
            allowApi: team.allowApi,
            allowScheduling: team.allowScheduling,
            allowRecording: team.allowRecording,
          }}
        />
      </section>

      <section className="card mt-6">
        <div className="border-b border-[#E5E4DE] px-7 py-[22px]">
          <h2 className="display text-[22px] font-bold tracking-[-0.02em]">Customer logins</h2>
          <p className="mt-1 text-sm text-[#5C6070]">
            {team._count.apiKeys} API keys · suspend a login or set a new password.
          </p>
        </div>
        <ul>
          {team.memberships.map((member, index) => (
            <li
              key={member.user.id}
              className={`px-7 py-6 ${index < team.memberships.length - 1 ? "border-b border-[#EFEEE8]" : ""}`}
            >
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-base font-semibold">{member.user.name}</span>
                    <span className="pill pill-neutral">{member.role}</span>
                    {member.user.isAdmin ? <span className="pill pill-dark">ADMIN</span> : null}
                    {member.user.isSuspended ? <span className="pill pill-danger">SUSPENDED</span> : null}
                  </div>
                  <div className="mt-1 break-all text-sm text-[#5C6070]">{member.user.email}</div>
                  <div className="mono mt-1 text-[12px] text-[#8A8E9E]">
                    Last login: {member.user.lastLoginAt ? formatDateTime(member.user.lastLoginAt) : "Never"}
                  </div>
                </div>
                <form action={toggleUserSuspensionAction.bind(null, member.user.id)}>
                  <button
                    type="submit"
                    className={member.user.isSuspended ? "btn btn-outline btn-sm" : "btn btn-danger btn-sm"}
                  >
                    {member.user.isSuspended ? "Unsuspend login" : "Suspend login"}
                  </button>
                </form>
              </div>
              <div className="mt-5 max-w-[520px]">
                <CustomerPasswordForm userId={member.user.id} />
              </div>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
