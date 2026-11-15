import type { Metadata } from "next";
import { Suspense } from "react";
import { ChangePasswordForm } from "@/components/account/change-password-form";
import { PageLoading } from "@/components/dashboard/page-loading";
import { requireUser } from "@/lib/session";

export const metadata: Metadata = {
  title: "Account",
};

export default function AccountPage() {
  return (
    <Suspense fallback={<PageLoading />}>
      <AccountContent />
    </Suspense>
  );
}

async function AccountContent() {
  const user = await requireUser();

  return (
    <div className="max-w-[880px]">
      <h1 className="display text-[34px] leading-[1.05] tracking-[-0.035em] sm:text-[44px]">
        Account
      </h1>
      <p className="mt-2.5 text-base leading-[1.55] text-[#5C6070]">
        Manage the password for your sign-in.
      </p>

      <section className="card mt-9">
        <div className="border-b border-[#E5E4DE] px-7 py-[22px]">
          <h2 className="display text-[22px] font-bold tracking-[-0.02em]">Profile</h2>
        </div>
        <dl className="grid gap-4 px-7 py-6 sm:grid-cols-2">
          <div>
            <dt className="mono text-[12px] tracking-[0.06em] text-[#5C6070]">NAME</dt>
            <dd className="mt-1.5 text-base font-semibold">{user.name}</dd>
          </div>
          <div>
            <dt className="mono text-[12px] tracking-[0.06em] text-[#5C6070]">EMAIL</dt>
            <dd className="mt-1.5 break-all text-base font-semibold">{user.email}</dd>
          </div>
          <div>
            <dt className="mono text-[12px] tracking-[0.06em] text-[#5C6070]">TEAM</dt>
            <dd className="mt-1.5 text-base font-semibold">{user.teamName}</dd>
          </div>
          <div>
            <dt className="mono text-[12px] tracking-[0.06em] text-[#5C6070]">ROLE</dt>
            <dd className="mt-1.5 text-base font-semibold">
              {user.role.toUpperCase()}
              {user.isAdmin ? " · ADMIN" : ""}
            </dd>
          </div>
        </dl>
      </section>

      <section className="card mt-6">
        <div className="border-b border-[#E5E4DE] px-7 py-[22px]">
          <h2 className="display text-[22px] font-bold tracking-[-0.02em]">Change password</h2>
          <p className="mt-1 text-sm text-[#5C6070]">
            Enter your current password, then choose a new one of at least 8 characters.
          </p>
        </div>
        <div className="px-7 py-6">
          <ChangePasswordForm />
        </div>
      </section>
    </div>
  );
}
