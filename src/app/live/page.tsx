import type { Metadata } from "next";
import { Suspense } from "react";
import { parseDefinition, type Step } from "@shared/definition";
import { PageLoading } from "@/components/dashboard/page-loading";
import { LiveRecorder } from "@/components/live/live-recorder";
import { findAutomation } from "@/lib/ownership";
import { requireUser } from "@/lib/session";

export const metadata: Metadata = {
  title: "Live session ",
};

type SearchParams = Promise<{
  url?: string;
  name?: string;
  autostart?: string;
  fullscreen?: string;
  automationId?: string;
  mode?: string;
}>;

export default function LivePage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense fallback={<PageLoading />}>
      <LiveContent searchParams={searchParams} />
    </Suspense>
  );
}

async function LiveContent({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireUser();
  const params = await searchParams;
  let url = typeof params.url === "string" ? params.url : "";
  let name = typeof params.name === "string" ? params.name : "";
  const autostart = params.autostart === "1";
  const fullscreen = params.fullscreen === "1";
  const automationId = params.mode === "debug" && typeof params.automationId === "string" ? params.automationId : "";
  let debugSteps: Step[] | undefined;

  if (automationId) {
    const automation = await findAutomation(user.teamId, automationId);
    if (automation?.currentVersion) {
      try {
        const definition = parseDefinition(automation.currentVersion.definition);
        debugSteps = definition.steps;
        url = definition.startUrl;
        name = name || automation.name;
      } catch {
        // Fall back to the provided URL when the stored definition is invalid.
      }
    }
  }

  if (user.teamStatus !== "ACTIVE" || !user.allowRecording) {
    return (
      <div className="rounded-2xl border border-[#E5E4DE] bg-white p-6 text-sm text-[#5C6070]">
        {user.teamStatus !== "ACTIVE"
          ? "This account is paused. Contact the administrator."
          : "Live recording is disabled for this account."}
      </div>
    );
  }

  if (fullscreen) {
    return (
      <LiveRecorder
        initialUrl={url}
        initialName={name}
        autostart={autostart}
        fullscreen
        automationId={automationId || undefined}
        debugSteps={debugSteps}
      />
    );
  }

  return (
    <div className="">
      <div className="mb-5">
        <h1 className="display text-[28px] leading-[1.1] tracking-[-0.03em]">Live session</h1>
        <p className="mt-1.5 text-sm text-[#5C6070]">
          The real site opens full screen in a new tab. Record actions and capture page data without any
          screen mirroring.
        </p>
      </div>
      <LiveRecorder initialUrl={url} initialName={name} />
    </div>
  );
}