"use client";

import { useState, useTransition } from "react";
import { aiFixApplyAction, aiFixProposeAction, rerunAction } from "@/lib/run-actions";

export function RunActions({ runId, automationId }: { runId: string; automationId: string }) {
  const [instruction, setInstruction] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [proposal, setProposal] = useState<{proposal:string;summary:string}|null>(null);
  const [saved, setSaved] = useState<string|null>(null);
  const [pending, startTransition] = useTransition();

  const liveFixHref = `/live?automationId=${encodeURIComponent(
    automationId,
  )}&mode=debug&fullscreen=1`;

  function rerun() {
    setError(null);
    startTransition(async () => {
      const result = await rerunAction(runId);
      if (result?.error) setError(result.error);
    });
  }

  function fixAndRerun() {
    setError(null); setSaved(null);
    startTransition(async () => {
      const result = await aiFixProposeAction(runId, instruction);
      if (result?.error) setError(result.error);
      else if (result.proposal) setProposal({ proposal: result.proposal, summary: result.summary ?? "" });
    });
  }
  function approve() {
    if (!proposal) return;
    startTransition(async () => {
      const result = await aiFixApplyAction(runId, proposal.proposal);
      if (result?.error) setError(result.error);
      else { setSaved(result.summary ?? "Saved."); setProposal(null); }
    });
  }

  return (
    <div className="mt-4 rounded-2xl border border-[#E5E4DE] bg-[#FBFBF9] p-4">
      <p className="text-sm font-semibold text-[#14151A]">Resolve this run</p>
      <p className="mt-1 text-[13px] text-[#5C6070]">
        Open the live session to watch the automation run and fix the blocking step in front of you, or re-run /
        let the AI adjust it.
      </p>

      <div className="mt-3">
        <a href={liveFixHref} target="_blank" rel="noreferrer" className="btn btn-dark btn-sm inline-flex">
          Open live &amp; fix
        </a>
        <span className="ml-3 text-[12px] text-[#5C6070]">
          Replays the automation in a new tab; your fix is saved as a new version.
        </span>
      </div>

      <div className="mt-3 flex flex-col gap-2 sm:flex-row">
        <button type="button" onClick={rerun} disabled={pending} className="btn btn-outline btn-sm shrink-0">
          Resolve &amp; re-run
        </button>
        <input
          type="text"
          value={instruction}
          maxLength={4000}
          onChange={(event) => setInstruction(event.target.value)}
          placeholder='Optional fix, e.g. "make step 3 optional"'
          className="field"
        />
        <button
          type="button"
          onClick={fixAndRerun}
          disabled={pending}
          className="btn btn-outline btn-sm shrink-0"
        >
          {pending ? "Working..." : "Ask AI to propose fix"}
        </button>
      </div>

      {proposal ? (
        <div className="mt-3 rounded-xl border border-[#E5E4DE] bg-white px-3 py-2 text-sm">
          <p className="font-semibold">AI proposal - review before saving</p>
          <pre className="mt-1 whitespace-pre-wrap text-[13px]">{proposal.summary}</pre>
          <p className="mt-1 text-[12px] text-[#5C6070]">Approving saves a new version only. It will not re-run automatically. Previous version stays for rollback.</p>
          <button type="button" onClick={approve} disabled={pending} className="btn btn-dark btn-sm mt-2">Approve &amp; save</button>
        </div>
      ) : null}
      {saved ? <p className="mt-3 text-sm">{saved}</p> : null}
      {error ? (
        <p role="alert" className="mt-3 rounded-xl border border-[#F2C5C0] bg-[#FDE8E6] px-3 py-2 text-sm text-[#B42318]">
          {error}
        </p>
      ) : null}
    </div>
  );
}