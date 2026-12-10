import type { ModelPriority } from "./types";

export type JsonSchema = Record<string, unknown>;

export type ModelRequest = {
  system: string;
  user: string;
  schema: JsonSchema;
  priority: ModelPriority;
  timeoutMs: number;
  maxTokens?: number;
};

type Job = {
  request: ModelRequest;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
};

export type ModelClientOptions = {
  baseUrl: string;
  model: string;
  maxQueue: number;
  fetchImpl?: typeof fetch;
};

/**
 * Serializes model calls in-process (live calls first). Cross-process
 * serialization is guaranteed by llama-server `--parallel 1`; this queue keeps
 * latency fair for live sessions and gives every call a hard timeout.
 */
export class ModelClient {
  private readonly liveQueue: Job[] = [];
  private readonly apiQueue: Job[] = [];
  private active = 0;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: ModelClientOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  get queued(): number {
    return this.liveQueue.length + this.apiQueue.length;
  }

  private next(): Job | undefined {
    return this.liveQueue.shift() ?? this.apiQueue.shift();
  }

  private pump(): void {
    if (this.active >= 1) return;
    const job = this.next();
    if (!job) return;
    this.active += 1;
    void this.run(job).finally(() => {
      this.active -= 1;
      this.pump();
    });
  }

  private async run(job: Job): Promise<void> {
    try {
      const value = await this.call(job.request);
      job.resolve(value);
    } catch (error) {
      job.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  private async call(request: ModelRequest): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), request.timeoutMs);
    try {
      const response = await this.fetchImpl(`${this.options.baseUrl}/v1/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          model: this.options.model,
          messages: [
            { role: "system", content: request.system },
            { role: "user", content: request.user },
          ],
          temperature: 0,
          max_tokens: request.maxTokens ?? 512,
          stream: false,
          cache_prompt: true,
          response_format: { type: "json_schema", json_schema: { schema: request.schema } },
        }),
      });

      if (!response.ok) {
        const text = await response.text().catch(() => "");
        throw new Error(`llama-server ${response.status}: ${text.slice(0, 200)}`);
      }

      const data = (await response.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const content = data.choices?.[0]?.message?.content;
      if (typeof content !== "string" || !content.trim()) {
        throw new Error("llama-server returned an empty response");
      }
      return parseJson(content);
    } finally {
      clearTimeout(timer);
    }
  }

  request<T>(request: ModelRequest): Promise<T> {
    if (this.queued + this.active >= this.options.maxQueue) {
      return Promise.reject(new Error("Model queue is full"));
    }
    return new Promise<T>((resolve, reject) => {
      const job: Job = {
        request,
        resolve: (value) => resolve(value as T),
        reject,
      };
      if (request.priority === "live") this.liveQueue.push(job);
      else this.apiQueue.push(job);
      this.pump();
    });
  }

  async health(): Promise<{ ok: boolean; latencyMs: number }> {
    const started = Date.now();
    try {
      const response = await this.fetchImpl(`${this.options.baseUrl}/health`, {
        signal: AbortSignal.timeout(2000),
      });
      return { ok: response.ok, latencyMs: Date.now() - started };
    } catch {
      return { ok: false, latencyMs: Date.now() - started };
    }
  }
}

function parseJson(content: string): unknown {
  const trimmed = content.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  const payload = fenced?.[1] ?? trimmed;
  try {
    return JSON.parse(payload);
  } catch {
    const start = payload.indexOf("{");
    const end = payload.lastIndexOf("}");
    if (start >= 0 && end > start) {
      return JSON.parse(payload.slice(start, end + 1));
    }
    throw new Error("Model did not return valid JSON");
  }
}