"use client";

import { useState } from "react";
import { intentSpecSchema, type IntentSpec } from "@shared/intent-spec";
import type { NewStep } from "@shared/recorder-core";
import { pruneLiveFrame } from "@/lib/live/prune";

type Inference = {
  intent: IntentSpec;
  summary: string;
  matchedValues: Record<string, string[]>;
  needsReview: boolean;
  confidence: number;
  layer?: string;
};

type Props = {
  getDocument: () => Document | null;
  sessionId?: string;
  onAdd: (step: NewStep) => void;
};

function outputKeyFor(intent: IntentSpec): string | undefined {
  if (intent.type === "fetch_latest") return `intent_latest_${Date.now()}`;
  if (intent.type === "fetch_filtered") return `intent_filtered_${Date.now()}`;
  if (intent.type === "fetch_data") return `intent_rows_${Date.now()}`;
  return undefined;
}

export function LiveIntentPanel({ getDocument, sessionId, onAdd }: Props) {
  const [goal, setGoal] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Inference | null>(null);
  const [json, setJson] = useState("");
  const [added, setAdded] = useState(false);

  async function infer() {
    setError(null);
    setAdded(false);
    if (!goal.trim()) {
      setError("Describe what you want, for example: all fulfilled orders from last week.");
      return;
    }
    const prune = pruneLiveFrame(getDocument());
    if (!prune) {
      setError("Could not read the page. Open the table you want first.");
      return;
    }
    setLoading(true);
    try {
      const response = await fetch("/api/agent/intent", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ goal: goal.trim(), prune, sessionId }),
      });
      const data = (await response.json()) as Inference & { error?: string };
      if (!response.ok) {
        setError(data.error ?? "Could not infer an intent.");
        return;
      }
      setResult(data);
      setJson(JSON.stringify(data.intent, null, 2));
    } catch {
      setError("Could not reach the agent.");
    } finally {
      setLoading(false);
    }
  }

  function add() {
    setError(null);
    let parsedIntent: IntentSpec;
    try {
      parsedIntent = intentSpecSchema.parse(JSON.parse(json));
    } catch {
      setError("The intent JSON is invalid. Fix it before adding.");
      return;
    }
    const outputKey = outputKeyFor(parsedIntent);
    onAdd({
      type: "intent",
      intent: parsedIntent,
      ...(outputKey ? { outputKey } : {}),
      label: result?.summary ? `Intent: ${result.summary}` : `Intent: ${parsedIntent.type}`,
      criticality: "required",
    });
    setAdded(true);
  }

  return (
    <div className="card mb-4 p-4">
      <div className="flex items-center justify-between gap-3">
        <h3 className="display text-[18px] tracking-[-0.02em]">Describe a goal (optional)</h3>
        <span className="rounded-full bg-[#F1F0EB] px-2 py-0.5 text-[11px] font-medium text-[#5C6070]">
          Agent
        </span>
      </div>
      <p className="mt-1 text-[13px] leading-relaxed text-[#5C6070]">
        Turn a plain-language goal into a replayable intent. Nothing is saved until you review and
        confirm.
      </p>

      <div className="mt-3 flex flex-col gap-2 sm:flex-row">
        <input
          type="text"
          value={goal}
          maxLength={2000}
          onChange={(event) => setGoal(event.target.value)}
          placeholder="get all fulfilled orders from last week"
          className="field"
        />
        <button type="button" onClick={() => void infer()} disabled={loading} className="btn btn-dark shrink-0">
          {loading ? "Inferring..." : "Infer intent"}
        </button>
      </div>

      {error ? (
        <p role="alert" className="mt-2 rounded-xl border border-[#F2C5C0] bg-[#FDE8E6] px-3 py-2 text-sm text-[#B42318]">
          {error}
        </p>
      ) : null}

      {result ? (
        <div className="mt-3 flex flex-col gap-2">
          <div className="rounded-xl border border-[#E5E4DE] bg-white px-3 py-2 text-[13px] text-[#14151A]">
            <span className="font-semibold">Summary: </span>
            {result.summary}
            {result.layer ? <span className="ml-2 text-[#8A8F9C]">({result.layer})</span> : null}
          </div>

          {Object.keys(result.matchedValues).length > 0 ? (
            <div className="rounded-xl border border-[#CFE58A] bg-[#FAFDEB] px-3 py-2 text-[12px] text-[#3F5A00]">
              <span className="font-semibold">Confirm the matched values: </span>
              {Object.entries(result.matchedValues)
                .map(([field, values]) => `${field} → ${values.join(" / ")}`)
                .join("; ")}
            </div>
          ) : null}

          <label htmlFor="intent-json" className="label">
            Review / edit the intent JSON
          </label>
          <textarea
            id="intent-json"
            value={json}
            onChange={(event) => setJson(event.target.value)}
            rows={12}
            className="field mono text-[12px]"
          />
          <div className="flex items-center gap-3">
            <button type="button" onClick={add} className="btn btn-dark btn-sm">
              Add intent step
            </button>
            {added ? <span className="text-[12px] text-[#3F5A00]">Added to the automation.</span> : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}