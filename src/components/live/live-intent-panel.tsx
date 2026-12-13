"use client";

import { useState } from "react";
import { intentSpecSchema, type IntentSpec } from "@shared/intent-spec";
import { pruneLiveFrame } from "@/lib/live/prune";

type Inference = {
  intent: IntentSpec;
  summary: string;
  matchedValues: Record<string, string[]>;
  needsReview: boolean;
  confidence: number;
  field?: { key: string; label: string };
  layer?: string;
};

type Sample = { method?: string; url: string; status?: number; body?: unknown };

export type AddIntentInfo = {
  outputKey?: string;
  label: string;
  field?: { key: string; label: string };
};

type Props = {
  getDocument: () => Document | null;
  getSteps?: () => unknown[];
  getNetwork?: () => Sample[];
  sessionId?: string;
  onAddIntent: (intent: IntentSpec, info: AddIntentInfo) => void;
};

function outputKeyFor(intent: IntentSpec): string | undefined {
  if (intent.type === "fetch_latest") return `intent_latest_${Date.now()}`;
  if (intent.type === "fetch_filtered") return `intent_filtered_${Date.now()}`;
  if (intent.type === "fetch_data") return `intent_rows_${Date.now()}`;
  return undefined;
}

/** Keeps the request small: JSON bodies only, newest last, capped in size. */
function sanitizeNetwork(entries: Sample[]): Sample[] {
  const out: Sample[] = [];
  for (const entry of entries.slice(-40)) {
    if (entry.body === undefined) continue;
    let serialized: string;
    try {
      serialized = JSON.stringify(entry.body);
    } catch {
      continue;
    }
    if (serialized.length > 20_000) continue;
    out.push({ method: entry.method, url: entry.url, status: entry.status, body: entry.body });
    if (out.length >= 20) break;
  }
  return out;
}

export function LiveIntentPanel({ getDocument, getSteps, getNetwork, sessionId, onAddIntent }: Props) {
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
      setError("Describe what you want, for example: get ALL search results for whatever I type.");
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
        body: JSON.stringify({
          goal: goal.trim(),
          prune,
          sessionId,
          steps: getSteps?.() ?? [],
          network: sanitizeNetwork(getNetwork?.() ?? []),
        }),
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
    onAddIntent(parsedIntent, {
      outputKey: outputKeyFor(parsedIntent),
      label: result?.summary ? `Intent: ${result.summary}` : `Intent: ${parsedIntent.type}`,
      field: result?.field,
    });
    setAdded(true);
  }

  return (
    <div className="card mb-4 p-4">
      <div className="flex items-center justify-between gap-3">
        <h3 className="display text-[18px] tracking-[-0.02em]">Describe the goal</h3>
        <span className="rounded-full bg-[#F1F0EB] px-2 py-0.5 text-[11px] font-medium text-[#5C6070]">
          AI intent
        </span>
      </div>
      <p className="mt-1 text-[13px] leading-relaxed text-[#5C6070]">
        Tell the AI what the automation is really for. It maps the page, the steps you recorded and the
        captured API responses into a replayable intent. Nothing is saved until you confirm.
      </p>

      <div className="mt-3 flex flex-col gap-2 sm:flex-row">
        <input
          type="text"
          value={goal}
          maxLength={2000}
          onChange={(event) => setGoal(event.target.value)}
          placeholder="get ALL search results (every page) for whatever I type in search"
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

          {result.field ? (
            <div className="rounded-xl border border-[#CFE58A] bg-[#FAFDEB] px-3 py-2 text-[12px] text-[#3F5A00]">
              Adds a run-time input <span className="mono">{result.field.key}</span> so the search works for
              any value on every run.
            </div>
          ) : null}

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