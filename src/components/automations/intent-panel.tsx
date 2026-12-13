"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { aiEditAutomationAction, saveIntentAction, type IntentState } from "@/lib/intent-actions";

const EXAMPLES = [
  "use all pages",
  "limit 25",
  "only the latest",
  "remove step 3",
  "make step 2 optional",
];

export function IntentPanel({ automationId, intent }: { automationId: string; intent: string }) {
  const router = useRouter();
  const [text, setText] = useState(intent);
  const [instruction, setInstruction] = useState("");
  const [state, setState] = useState<IntentState>({});
  const [pending, startTransition] = useTransition();

  function save() {
    setState({});
    startTransition(async () => {
      const result = await saveIntentAction(automationId, text);
      setState(result);
      if (!result.error) router.refresh();
    });
  }

  function apply() {
    if (!instruction.trim()) return;
    setState({});
    startTransition(async () => {
      const result = await aiEditAutomationAction(automationId, instruction);
      setState(result);
      if (!result.error) {
        setInstruction("");
        router.refresh();
      }
    });
  }

  return (
    <section className="card">
      <div className="card-head">
        <h2 className="card-title">What should this automation do?</h2>
        <p className="card-desc">
          The AI writes this from your recording. Edit it in plain language — for example “take every
          page of results” or “only the newest one” — then tell the AI to apply changes.
        </p>
      </div>

      <div className="px-7 py-5">
        <label htmlFor="automation-intent" className="label">
          Automation description
        </label>
        <textarea
          id="automation-intent"
          value={text}
          onChange={(event) => setText(event.target.value)}
          rows={4}
          maxLength={4000}
          placeholder="Search the catalog for whatever I type and collect every result from all pages."
          className="field mt-2"
        />
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <button type="button" onClick={save} disabled={pending} className="btn btn-dark btn-sm">
            {pending ? "Saving..." : "Save description"}
          </button>
        </div>

        <div className="mt-6 rounded-2xl border border-[#E5E4DE] bg-[#FBFBF9] p-4">
          <label htmlFor="automation-ai-edit" className="label">
            Ask the AI to change this automation
          </label>
          <div className="mt-2 flex flex-col gap-2 sm:flex-row">
            <input
              id="automation-ai-edit"
              type="text"
              value={instruction}
              maxLength={4000}
              onChange={(event) => setInstruction(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  apply();
                }
              }}
              placeholder="e.g. use all pages and only the latest 10"
              className="field"
            />
            <button
              type="button"
              onClick={apply}
              disabled={pending || !instruction.trim()}
              className="btn btn-dark btn-sm shrink-0"
            >
              Apply with AI
            </button>
          </div>
          <p className="mt-2 text-[12px] text-[#5C6070]">
            Works without any model. Try:{" "}
            {EXAMPLES.map((example) => (
              <button
                key={example}
                type="button"
                onClick={() => setInstruction(example)}
                className="mr-1 rounded-full bg-[#F1F0EB] px-2 py-0.5 text-[11px] font-medium text-[#14151A] hover:bg-[#E7E5DC]"
              >
                {example}
              </button>
            ))}
          </p>
        </div>

        {state.error ? (
          <p role="alert" className="mt-3 rounded-xl border border-[#F2C5C0] bg-[#FDE8E6] px-3 py-2 text-sm text-[#B42318]">
            {state.error}
          </p>
        ) : null}
        {state.message ? (
          <p className="mt-3 rounded-xl border border-[#CFE58A] bg-[#FAFDEB] px-3 py-2 text-sm text-[#3F5A00]">
            {state.message}
          </p>
        ) : null}
      </div>
    </section>
  );
}