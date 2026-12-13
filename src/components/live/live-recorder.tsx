"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { Selector, Step } from "@shared/definition";
import { autoPayloadFields } from "@shared/fields";
import { summarizeAutomation } from "@shared/intent-summary";
import { outputIssuesForSteps } from "@shared/outputs";
import { RecorderReview } from "@/components/automations/recorder-review";
import { LiveIntentPanel } from "@/components/live/live-intent-panel";
import { DebugSaveForm, LiveSaveForm } from "@/components/live/live-save";
import { findElementBySelectors } from "@/lib/live/dom-extract";
import { clearSafeInterstitial, detectProxyFailure, type ProxyFailure } from "@/lib/live/failure";
import { injectRecorder } from "@/lib/live/inject";
import {
  configureTransport,
  createScramjetController,
  defaultWispUrl,
  ensureLiveAssets,
  purgeLiveState,
  registerLiveServiceWorker,
  type ScramjetFrameLike,
} from "@/lib/live/scramjet";
import { LiveRecorderSession, type LiveSnapshot } from "@/lib/live/session";

type Phase = "setup" | "launched" | "starting" | "recording" | "stopped";

const NAVIGATION_TIMEOUT_MS = 20_000;

const inputClass = "field";

const emptySnapshot: LiveSnapshot = { fields: [], steps: [], previews: {}, previewTotals: {} };

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong.";
}

type Props = {
  initialUrl: string;
  initialName?: string;
  autostart?: boolean;
  fullscreen?: boolean;
  /** When set, this session replays an existing automation and saves a fix. */
  automationId?: string;
  debugSteps?: Step[];
};

export function LiveRecorder({
  initialUrl,
  initialName = "",
  autostart = false,
  fullscreen = false,
  automationId,
  debugSteps,
}: Props) {
  const router = useRouter();
  const isDebug = Boolean(automationId);
  const [phase, setPhase] = useState<Phase>("setup");
  const [name, setName] = useState(initialName);
  const [url, setUrl] = useState(initialUrl);
  const [captureData, setCaptureData] = useState(true);
  const [startedUrl, setStartedUrl] = useState(initialUrl);
  const [snapshot, setSnapshot] = useState<LiveSnapshot>(emptySnapshot);
  const [error, setError] = useState<string | null>(() =>
    fullscreen && autostart && !initialUrl ? "No starting URL was provided." : null,
  );
  const [failure, setFailure] = useState<ProxyFailure | null>(null);
  const [pausedAt, setPausedAt] = useState<number | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const frameRef = useRef<ScramjetFrameLike | null>(null);
  const sessionRef = useRef<LiveRecorderSession | null>(null);
  const liveSessionIdRef = useRef(`live-${Math.random().toString(36).slice(2, 10)}`);
  const captureDataRef = useRef(captureData);
  const autoStartedRef = useRef(false);
  const watchdogRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const injectTimerRef = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  const originalStepsRef = useRef<Step[]>(debugSteps ? debugSteps.map((step) => ({ ...step })) : []);
  const replayRef = useRef(false);
  const stopIndexRef = useRef(0);

  useEffect(() => {
    captureDataRef.current = captureData;
  }, [captureData]);

  useEffect(() => {
    function onMessage(event: MessageEvent) {
      const data = event.data as { __thinklessly?: string } | undefined;
      if (!data || typeof data.__thinklessly !== "string") return;
      // Ignore the programmatic clicks the replay performs so the fixed flow is
      // not duplicated with the original steps.
      if (data.__thinklessly === "record" && replayRef.current) return;
      sessionRef.current?.handleMessage(data);
    }
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
      if (watchdogRef.current) clearTimeout(watchdogRef.current);
      if (injectTimerRef.current) clearInterval(injectTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    function onServiceWorkerMessage(event: MessageEvent) {
      const data = event.data as { __thinklessly?: string; entry?: unknown } | undefined;
      if (data?.__thinklessly === "network") sessionRef.current?.addNetworkEntry(data.entry);
    }
    navigator.serviceWorker.addEventListener("message", onServiceWorkerMessage);
    return () => navigator.serviceWorker.removeEventListener("message", onServiceWorkerMessage);
  }, []);

  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel("thinklessly-network");
    channel.onmessage = (event: MessageEvent) => {
      const data = event.data as { __thinklessly?: string; entry?: unknown } | undefined;
      if (data?.__thinklessly === "network") sessionRef.current?.addNetworkEntry(data.entry);
    };
    return () => channel.close();
  }, []);

  function ensureRecorder() {
    const frame = frameRef.current;
    if (!frame) return;
    try {
      const doc = frame.frame.contentDocument;
      const win = frame.frame.contentWindow as
        | (Window & {
            __thinklesslyRecorderInstalled?: boolean;
            __thinklesslyToolbarInstalled?: boolean;
            __thinklesslyToolbarAttach?: () => void;
          })
        | null;
      if (!doc || !win) return;

      if (win.__thinklesslyRecorderInstalled) {
        // Soft navigations can remove the toolbar without reloading the
        // document. Re-attach the existing host instead of reinstalling.
        if (captureDataRef.current && win.__thinklesslyToolbarInstalled) {
          win.__thinklesslyToolbarAttach?.();
        } else {
          injectRecorder(doc, captureDataRef.current);
        }
        return;
      }

      if (!doc.body) return;
      injectRecorder(doc, captureDataRef.current);
    } catch {
      // The frame may be navigating; the interval and load handler retry.
    }
  }

  function startInjectionWatch() {
    stopInjectionWatch();
    injectTimerRef.current = setInterval(ensureRecorder, 1200);
  }

  function stopInjectionWatch() {
    if (injectTimerRef.current) clearInterval(injectTimerRef.current);
    injectTimerRef.current = undefined;
  }

  function clearWatchdog() {
    if (watchdogRef.current) clearTimeout(watchdogRef.current);
    watchdogRef.current = undefined;
  }

  function startWatchdog() {
    clearWatchdog();
    watchdogRef.current = setTimeout(() => {
      void runWatchdog();
    }, NAVIGATION_TIMEOUT_MS);
  }

  async function runWatchdog() {
    const doc = currentDoc();
    if (await clearSafeInterstitial(doc)) {
      window.setTimeout(() => setFailure(detectProxyFailure(currentDoc())), 600);
      return;
    }
    const detected = detectProxyFailure(doc);
    if (detected) {
      setFailure(detected);
      return;
    }
    if (doc && doc.readyState === "loading" && !doc.body) {
      setFailure({
        kind: "timeout",
        title: "This page is taking too long",
        message:
          "The page has not finished loading. It may be blocked, require a bot check, or depend on a resource the proxy cannot fetch.",
      });
      return;
    }
    if (doc && doc.readyState === "complete") {
      const body = doc.body;
      const text = body?.innerText?.trim() ?? "";
      if (!body || (text.length === 0 && body.children.length === 0)) {
        setFailure({
          kind: "error",
          title: "This page rendered nothing",
          message:
            "The proxy returned an empty page. Click Retry, then Reset proxy if it stays blank. Some heavily protected sites only work in a real browser.",
        });
      }
    }
  }

  function currentDoc(): Document | null {
    try {
      return frameRef.current?.frame.contentDocument ?? null;
    } catch {
      return null;
    }
  }

  function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => window.setTimeout(resolve, ms));
  }

  async function findInFrame(selectors: Selector[], timeoutMs: number): Promise<Element | null> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const doc = currentDoc();
      if (doc?.body) {
        const found = findElementBySelectors(doc, selectors);
        if (found) return found;
      }
      await sleep(250);
    }
    return null;
  }

  function setNativeValue(input: Element, value: string): void {
    // The element lives in the proxied iframe realm, so read its own prototype.
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")?.set;
    if (setter) setter.call(input, value);
    else (input as HTMLInputElement).value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function applyReplayStep(step: Step, element: Element): void {
    const target = element as HTMLElement;
    switch (step.type) {
      case "click":
        target.click();
        break;
      case "fill": {
        target.focus?.();
        const value = step.value.mode === "literal" ? step.value.text : "";
        setNativeValue(element, value);
        break;
      }
      case "select": {
        target.focus?.();
        const value = typeof step.value === "string" ? step.value : step.value.mode === "literal" ? step.value.text : "";
        (element as HTMLSelectElement).value = value;
        element.dispatchEvent(new Event("input", { bubbles: true }));
        element.dispatchEvent(new Event("change", { bubbles: true }));
        break;
      }
      case "check": {
        target.focus?.();
        const checked = typeof step.checked === "boolean" ? step.checked : false;
        (element as HTMLInputElement).checked = checked;
        element.dispatchEvent(new Event("input", { bubbles: true }));
        element.dispatchEvent(new Event("change", { bubbles: true }));
        break;
      }
      case "press":
        target.focus?.();
        target.dispatchEvent(new KeyboardEvent("keydown", { key: step.key, bubbles: true }));
        target.dispatchEvent(new KeyboardEvent("keyup", { key: step.key, bubbles: true }));
        break;
      default:
        break;
    }
  }

  async function replayStep(step: Step, index: number): Promise<boolean> {
    switch (step.type) {
      case "goto":
        if (index === 0) {
          await sleep(400);
          return true;
        }
        frameRef.current?.go(step.url);
        await sleep(1800);
        return true;
      case "wait": {
        if (step.kind === "selector") {
          await findInFrame([{ kind: "css", value: String(step.value) }], 4000);
          return true;
        }
        if (step.kind === "url") {
          const deadline = Date.now() + 5000;
          while (Date.now() < deadline) {
            const href = currentDoc()?.defaultView?.location?.href ?? "";
            if (href.includes(String(step.value))) break;
            await sleep(250);
          }
          return true;
        }
        const ms = step.kind === "networkIdle" ? 800 : typeof step.value === "number" ? step.value : Number(step.value);
        await sleep(Number.isFinite(ms) ? Math.min(ms, 5000) : 500);
        return true;
      }
      case "click":
      case "fill":
      case "select":
      case "check":
      case "press": {
        const selectors = "selectors" in step && step.selectors ? step.selectors : [];
        if (selectors.length === 0) return true;
        const element = await findInFrame(selectors, 4000);
        if (!element) return false;
        applyReplayStep(step, element);
        await sleep(700);
        return true;
      }
      default:
        return true;
    }
  }

  async function replayOriginalSteps(): Promise<void> {
    const steps = originalStepsRef.current;
    if (steps.length === 0) return;
    replayRef.current = true;
    let index = 0;
    try {
      const readyDeadline = Date.now() + 8000;
      while (Date.now() < readyDeadline) {
        if (currentDoc()?.body) break;
        await sleep(300);
      }
      for (; index < steps.length; index += 1) {
        const ok = await replayStep(steps[index], index);
        if (!ok) break;
      }
    } catch {
      // Pause wherever the replay could not continue.
    } finally {
      replayRef.current = false;
      stopIndexRef.current = Math.min(index, steps.length);
      setPausedAt(index < steps.length ? index : null);
      const session = sessionRef.current;
      if (session) setSnapshot(session.snapshot());
    }
  }

  /** Merges the recorded fix into the original flow at the point it was blocked. */
  function mergedDebugSteps(): Step[] {
    const original = originalStepsRef.current;
    const count = original.length;
    const base = snapshot.steps.slice(0, count);
    const tail = snapshot.steps.slice(count);
    if (tail.length === 0) return base;
    const stop = Math.min(Math.max(stopIndexRef.current, 0), base.length);
    const merged = [...base.slice(0, stop), ...tail, ...base.slice(stop)];
    const seen = new Set<string>();
    return merged.map((step) => {
      let id = step.id;
      let suffix = 1;
      while (seen.has(id)) {
        id = `${step.id}-fix${suffix++}`;
      }
      seen.add(id);
      return id === step.id ? step : { ...step, id };
    });
  }

  async function checkFailure() {
    const doc = currentDoc();
    if (await clearSafeInterstitial(doc)) {
      window.setTimeout(() => setFailure(detectProxyFailure(currentDoc())), 600);
      return;
    }
    setFailure(detectProxyFailure(doc));
  }

  function onFrameLoad() {
    window.setTimeout(() => {
      ensureRecorder();
      clearWatchdog();
      void checkFailure();
    }, 60);
  }

  function onNavigation() {
    startWatchdog();
    window.setTimeout(() => void checkFailure(), 1200);
  }

  async function startRecording() {
    setError(null);
    setFailure(null);
    let parsed: URL;
    try {
      parsed = new URL(url.trim());
    } catch {
      setError("Enter a valid starting URL.");
      setPhase("setup");
      return;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      setError("The starting URL must use http:// or https://.");
      setPhase("setup");
      return;
    }

    setPhase("starting");
    setStartedUrl(parsed.toString());

    try {
      await ensureLiveAssets();
      const controller = await createScramjetController();
      await registerLiveServiceWorker();
      await configureTransport(defaultWispUrl());
      const frame = controller.createFrame();
      frame.frame.className = "h-full w-full border-0 bg-white";
      frame.frame.title = "Live site";
      containerRef.current?.replaceChildren(frame.frame);
      frameRef.current = frame;
      frame.frame.addEventListener("load", onFrameLoad);

      const session = new LiveRecorderSession(
        () => frameRef.current?.frame.contentDocument ?? null,
        (value: string) => {
          try {
            return controller.decodeUrl(value);
          } catch {
            return value;
          }
        },
      );
      sessionRef.current = session;
      session.subscribe((next) => setSnapshot(next));
      session.onError((issue) => setError(issue.message));

      frame.addEventListener("urlchange", (event) => {
        if (!replayRef.current) session.scheduleNavigation(event.url);
        onNavigation();
        window.setTimeout(ensureRecorder, 200);
        window.setTimeout(ensureRecorder, 900);
      });
      session.begin(parsed.toString());

      if (isDebug && originalStepsRef.current.length > 0) {
        // Show the automation's existing flow and let the replay drive it.
        session.core.steps = originalStepsRef.current.map((step) => ({ ...step }));
        session.core.fields = [];
        setSnapshot(session.snapshot());
      }

      frame.go(parsed.toString());
      setPhase("recording");
      startWatchdog();
      startInjectionWatch();
      window.setTimeout(onFrameLoad, 600);

      if (isDebug && originalStepsRef.current.length > 0) {
        window.setTimeout(() => void replayOriginalSteps(), 1600);
      }
    } catch (startError) {
      setPhase("setup");
      setError(errorText(startError));
    }
  }

  useEffect(() => {
    if (!fullscreen || !autostart || autoStartedRef.current) return;
    autoStartedRef.current = true;
    if (!initialUrl) return;
    window.setTimeout(() => void startRecording(), 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fullscreen, autostart]);

  function launchNewTab() {
    setError(null);
    if (!name.trim()) {
      setError("Enter a name for the automation.");
      return;
    }
    let parsed: URL;
    try {
      parsed = new URL(url.trim());
    } catch {
      setError("Enter a valid starting URL.");
      return;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      setError("The starting URL must use http:// or https://.");
      return;
    }

    const target = `/live?url=${encodeURIComponent(parsed.toString())}&name=${encodeURIComponent(
      name.trim(),
    )}&autostart=1&fullscreen=1`;
    const win = window.open(target, "_blank");
    if (!win) {
      router.push(target);
      return;
    }
    setStartedUrl(parsed.toString());
    setPhase("launched");
  }

  function retryFrame() {
    setFailure(null);
    clearWatchdog();
    frameRef.current?.reload();
    startWatchdog();
  }

  async function resetProxy() {
    clearWatchdog();
    try {
      const registrations = await navigator.serviceWorker.getRegistrations();
      await Promise.all(
        registrations
          .filter((registration) => registration.scope.includes("/live/"))
          .map((registration) => registration.unregister()),
      );
      if ("caches" in window) {
        const keys = await caches.keys();
        await Promise.all(
          keys
            .filter((key) => key.includes("live") || key.includes("scram"))
            .map((key) => caches.delete(key)),
        );
      }
      for (const key of Object.keys(localStorage)) {
        if (key.startsWith("bare-mux")) localStorage.removeItem(key);
      }
    } catch {
      // Best effort: reload even if clearing failed.
    }
    window.location.reload();
  }

  async function endRecording() {
    const session = sessionRef.current;
    if (!session) return;
    const frameWindow = frameRef.current?.frame.contentWindow as
      | (Window & { __thinklesslyFlush?: () => void })
      | null;
    try {
      frameWindow?.__thinklesslyFlush?.();
    } catch {
      // The iframe may already be navigating.
    }
    await new Promise((resolve) => window.setTimeout(resolve, 180));
    stopInjectionWatch();
    session.stop();
    if (!isDebug) {
      const normalized = autoPayloadFields(session.core.fields, session.core.steps);
      session.core.fields = normalized.fields;
      session.core.steps = normalized.steps;
    }
    setSnapshot(session.snapshot());
    setError(null);
    setFailure(null);
    setPhase("stopped");
    // Nothing from the live site (cookies, auth, localStorage) is kept.
    void purgeLiveState();
  }

  function cancelRecording() {
    stopInjectionWatch();
    sessionRef.current?.stop();
    clearWatchdog();
    const frame = frameRef.current;
    frame?.frame.removeEventListener("load", onFrameLoad);
    frameRef.current = null;
    sessionRef.current = null;
    containerRef.current?.replaceChildren();
    setSnapshot({ ...emptySnapshot });
    setError(null);
    setFailure(null);
    setPhase("setup");
    void purgeLiveState();
  }

  function exitSession() {
    if (!fullscreen) {
      cancelRecording();
      return;
    }
    window.close();
    window.setTimeout(() => router.push("/dashboard/automations/create"), 150);
  }

  const outputIssues = useMemo(() => outputIssuesForSteps(snapshot.steps), [snapshot.steps]);
  const definitionJson = useMemo(() => {
    if (snapshot.steps.length === 0) return "";
    return JSON.stringify({
      version: 1,
      startUrl: startedUrl,
      intent: summarizeAutomation(snapshot.steps, startedUrl),
      fields: snapshot.fields,
      steps: snapshot.steps,
      settings: { stepTimeoutMs: 15000, runTimeoutMs: 300000, allowHumanHelp: true },
    });
  }, [snapshot, startedUrl]);

  const debugStepsOut = isDebug && phase === "stopped" ? mergedDebugSteps() : snapshot.steps;
  const debugStepsJson = JSON.stringify(debugStepsOut);

  if (fullscreen) {
    return (
      <div className="fixed inset-0 bg-white">
        <div ref={containerRef} className="h-full w-full" />

        {phase === "starting" ? (
          <div className="fixed inset-0 z-30 flex flex-col items-center justify-center gap-4 bg-[#F7F7F4] text-sm text-[#5C6070]">
            <span className="h-7 w-7 animate-spin rounded-full border-2 border-[#0E0F13] border-t-transparent" />
            Loading the live site...
          </div>
        ) : null}

        {error ? (
          <div className="animate-fade fixed left-1/2 top-3 z-40 max-w-[min(90vw,32rem)] -translate-x-1/2 rounded-xl bg-[#B42318] px-4 py-2.5 text-sm text-white shadow-lg">
            {error}
          </div>
        ) : null}

        {isDebug && phase === "recording" && pausedAt !== null ? (
          <div className="animate-fade fixed bottom-24 left-1/2 z-30 max-w-[min(92vw,40rem)] -translate-x-1/2 rounded-2xl border border-[#CFE58A] bg-[#FAFDEB] px-4 py-3 text-[13px] leading-relaxed text-[#3F5A00] shadow-lg">
            The automation paused at step {pausedAt + 1}. Fix the blocking step in the page now — your clicks and
            inputs are recorded. Press “End automation” when the flow works.
          </div>
        ) : null}

        {phase === "recording" && !failure ? (
          <div className="animate-rise fixed bottom-4 left-1/2 z-30 flex -translate-x-1/2 items-center gap-1.5 rounded-2xl bg-[#0E0F13] p-2 shadow-[0_18px_50px_rgba(14,15,19,0.4)]">
            <span className="flex items-center gap-2 px-3 py-2 text-[13px] font-medium text-white">
              <span className="animate-pulse-dot h-2.5 w-2.5 rounded-full bg-[#FF5A4D]" />
              Recording
            </span>
            <button
              type="button"
              onClick={endRecording}
              className="rounded-[10px] bg-[#C8F23B] px-3.5 py-2 text-[13px] font-semibold text-[#0E0F13] transition-transform hover:-translate-y-0.5"
            >
              End automation
            </button>
            <button
              type="button"
              onClick={exitSession}
              className="rounded-[10px] px-3 py-2 text-[13px] font-medium text-[#C9CCD6] transition-colors hover:bg-white/5 hover:text-white"
            >
              Cancel
            </button>
          </div>
        ) : null}

        {failure ? (
          <div className="pointer-events-none fixed inset-x-0 bottom-20 z-40 flex justify-center px-3">
            <div className="animate-fade pointer-events-auto w-full max-w-2xl rounded-2xl border border-[#E5E4DE] bg-white p-4 shadow-[0_18px_50px_rgba(14,15,19,0.18)]">
              <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1">
                  <h2 className="display text-[18px] tracking-[-0.02em]">{failure.title}</h2>
                  <p className="mt-1 text-[13px] leading-relaxed text-[#5C6070]">{failure.message}</p>
                  <p className="mt-2 text-[12px] leading-relaxed text-[#3F5A00]">
                    This banner does not block the page. Click Continue, the captcha or the close button directly
                    in the site; recording keeps running.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setFailure(null)}
                  aria-label="Dismiss"
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[18px] leading-none text-[#71717A] transition-colors hover:bg-[#F1F0EB] hover:text-[#14151A]"
                >
                  ×
                </button>
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                <button type="button" onClick={retryFrame} className="btn btn-dark btn-sm">
                  Retry
                </button>
                <button type="button" onClick={() => void resetProxy()} className="btn btn-outline btn-sm">
                  Reset proxy
                </button>
                <button type="button" onClick={() => setFailure(null)} className="btn btn-outline btn-sm">
                  Dismiss
                </button>
                <button type="button" onClick={exitSession} className="btn btn-outline btn-sm">
                  Close
                </button>
                <button type="button" onClick={endRecording} className="btn btn-outline btn-sm">
                  End automation
                </button>
              </div>
            </div>
          </div>
        ) : null}

        {phase === "stopped" ? (
          <div className="fixed inset-0 z-40 flex justify-end bg-black/40 backdrop-blur-[2px]">
            <div className="animate-slide-left h-full w-full max-w-2xl overflow-auto bg-[#F7F7F4] p-5 sm:p-6">
              <div className="mb-4 flex items-center justify-between gap-3">
                <h2 className="display text-[26px] tracking-[-0.02em]">
                  {isDebug ? "Review the fixed flow" : "Review and save"}
                </h2>
                <button
                  type="button"
                  onClick={() => window.location.reload()}
                  className="btn btn-outline btn-sm"
                >
                  Start over
                </button>
              </div>

              {isDebug ? (
                <>
                  <div className="mb-4 rounded-2xl border border-[#CFE58A] bg-[#FAFDEB] px-4 py-3 text-[13px] leading-relaxed text-[#3F5A00]">
                    {pausedAt !== null
                      ? `The automation paused at step ${pausedAt + 1} — that was the blocking point. Your fix is included in the flow below.`
                      : "The automation replayed to the end. Your actions are included in the flow below."}
                  </div>
                  <RecorderReview
                    steps={debugStepsOut}
                    fields={snapshot.fields}
                    previews={snapshot.previews}
                    previewTotals={snapshot.previewTotals}
                    editable={false}
                    onChange={() => undefined}
                  />
                  <div className="mt-4">
                    <DebugSaveForm
                      automationId={automationId ?? ""}
                      stepsJson={debugStepsJson}
                      canSave={debugStepsOut.length > 0}
                    />
                  </div>
                </>
              ) : (
                <>
                  <RecorderReview
                    steps={snapshot.steps}
                    fields={snapshot.fields}
                    previews={snapshot.previews}
                    previewTotals={snapshot.previewTotals}
                    editable
                    onChange={(steps: Step[]) => setSnapshot((current) => ({ ...current, steps }))}
                  />
                  <div className="mt-4">
                    <LiveIntentPanel
                      getDocument={currentDoc}
                      sessionId={liveSessionIdRef.current}
                      getSteps={() => sessionRef.current?.core.steps ?? []}
                      getNetwork={() => sessionRef.current?.network ?? []}
                      onAddIntent={(intent, info) => {
                        const session = sessionRef.current;
                        if (!session) return;
                        let nextIntent = intent;
                        if (info.field) {
                          const key = session.core.addField({
                            key: info.field.key,
                            label: info.field.label,
                            type: "text",
                          });
                          if (key !== info.field.key && "input_bindings" in intent) {
                            nextIntent = {
                              ...intent,
                              input_bindings: intent.input_bindings.map((binding) => ({ ...binding, field: key })),
                            } as typeof intent;
                          }
                        }
                        const pushed = session.core.pushStep({
                          type: "intent",
                          intent: nextIntent,
                          ...(info.outputKey ? { outputKey: info.outputKey } : {}),
                          label: info.label,
                          criticality: "required",
                        });
                        if (pushed) setSnapshot(session.snapshot());
                      }}
                    />
                  </div>
                  <div className="mt-4">
                    <LiveSaveForm
                      name={name}
                      definitionJson={definitionJson}
                      issueCount={outputIssues.length}
                      canSave={snapshot.steps.length > 0}
                      onStartOver={() => window.location.reload()}
                    />
                  </div>
                </>
              )}
            </div>
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center gap-3">
        <span className="mono flex h-[30px] w-[30px] items-center justify-center rounded-full bg-[#0E0F13] text-[13px] text-[#C8F23B]">
          1
        </span>
        <h2 className="display text-[24px] font-bold tracking-[-0.02em]">Start here</h2>
      </div>
      <p className="-mt-2 text-[15px] leading-[1.6] text-[#5C6070]">
        The real site opens full screen in a new tab. Use the floating toolbar to capture data and
        interact with the page to record steps. Come back here after you close that tab.
      </p>

      <div className="flex flex-wrap gap-[18px]">
        <div className="flex min-w-0 flex-[1_1_220px] flex-col gap-2">
          <label htmlFor="live-name" className="label">
            Automation name
          </label>
          <input
            id="live-name"
            type="text"
            maxLength={120}
            value={name}
            onChange={(event) => setName(event.target.value)}
            disabled={phase !== "setup" && phase !== "launched"}
            placeholder="Login to my account"
            className={inputClass}
          />
        </div>
        <div className="flex min-w-0 flex-[1_1_220px] flex-col gap-2">
          <label htmlFor="live-url" className="label">
            Starting URL
          </label>
          <input
            id="live-url"
            type="url"
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            disabled={phase !== "setup" && phase !== "launched"}
            placeholder="https://example.com"
            className={inputClass}
          />
        </div>
      </div>

      <label className="flex cursor-pointer items-start gap-3.5 rounded-2xl border-[1.5px] border-[#CFE58A] bg-[#FAFDEB] px-5 py-4">
        <input
          type="checkbox"
          checked={captureData}
          onChange={(event) => setCaptureData(event.target.checked)}
          disabled={phase !== "setup" && phase !== "launched"}
          className="mt-0.5 h-5 w-5 shrink-0 rounded accent-[#0E0F13]"
        />
        <span>
          <span className="block text-base font-semibold text-[#14151A]">Capture data from page</span>
          <span className="mt-1 block text-sm leading-[1.55] text-[#4A4E5C]">
            Shows the Thinklessly toolbar over the live site so you can save any table, list, card or
            section as fresh JSON on every run.
          </span>
        </span>
      </label>

      {error ? (
        <p
          role="alert"
          className="animate-fade rounded-xl border border-[#F2C5C0] bg-[#FDE8E6] px-3.5 py-2.5 text-sm text-[#B42318]"
        >
          {error}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-4">
        <button type="button" onClick={launchNewTab} className="btn btn-dark btn-lg">
          <span className="h-2.5 w-2.5 rounded-full bg-[#FF5A4D]" />
          Start recording
        </button>
        <span className="text-sm text-[#5C6070]">Opens the site in a new tab</span>
        {phase === "launched" ? (
          <span className="animate-fade mono w-full text-[12px] text-[#3F5A00]">
            Opened in a new full-screen tab. Finish and save there.
          </span>
        ) : null}
      </div>
    </div>
  );
}