export type AgentConfig = {
  enabled: boolean;
  intentEnabled: boolean;
  healEnabled: boolean;
  goalEnabled: boolean;
  /** Mid-run AI supervisor: act on detours/errors using the user's objective. */
  pilotEnabled: boolean;
  pilotMaxActions: number;
  model: string;
  loraPath: string | null;
  llamaUrl: string;
  maxSteps: number;
  callTimeoutMs: number;
  totalTimeoutMs: number;
  maxQueue: number;
  allowedDomains: string[];
};

function flag(value: string | undefined): boolean {
  return value === "true" || value === "1";
}

function int(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * All agent behavior is opt-in. With every flag off, callers must take the
 * original deterministic path unchanged.
 */
export function agentConfig(env: Record<string, string | undefined> = process.env): AgentConfig {
  const model = env.AGENT_MODEL?.trim() || "Qwen2.5-1.5B-Instruct-Q4_K_M";
  return {
    // A single master flag also enables the sub-features unless they are
    // explicitly set to "false".
    enabled: flag(env.AGENT_ENABLED),
    intentEnabled: flag(env.AGENT_ENABLED) && env.AGENT_INTENT_ENABLED !== "false",
    healEnabled: flag(env.AGENT_ENABLED) && env.AGENT_HEAL_ENABLED !== "false",
    goalEnabled: flag(env.AGENT_ENABLED) && env.AGENT_GOAL_ENABLED !== "false",
    pilotEnabled: flag(env.AGENT_ENABLED) && env.AGENT_PILOT_ENABLED !== "false",
    pilotMaxActions: int(env.AGENT_PILOT_MAX_ACTIONS, 3),
    model,
    loraPath: env.AGENT_LORA_PATH?.trim() || null,
    llamaUrl: (env.AGENT_LLAMA_URL?.trim() || "http://127.0.0.1:8080").replace(/\/+$/, ""),
    maxSteps: int(env.AGENT_MAX_STEPS, 8),
    callTimeoutMs: int(env.AGENT_CALL_TIMEOUT_MS, 20_000),
    totalTimeoutMs: int(env.AGENT_TOTAL_TIMEOUT_MS, 60_000),
    maxQueue: int(env.AGENT_MAX_QUEUE, 20),
    allowedDomains: (env.ALLOWED_DOMAINS ?? "")
      .split(",")
      .map((domain) => domain.trim().toLowerCase())
      .filter(Boolean),
  };
}

export function isDomainAllowed(url: string, allowed: string[]): boolean {
  if (allowed.length === 0) return true;
  try {
    const host = new URL(url).hostname.toLowerCase();
    return allowed.some((domain) => host === domain || host.endsWith(`.${domain}`));
  } catch {
    return false;
  }
}