import { describe, expect, it } from "vitest";
import { ModelClient } from "./model-client";

function reply(content: string): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

describe("model client", () => {
  it("parses fenced JSON and sends the schema", async () => {
    let body: Record<string, unknown> | undefined;
    const client = new ModelClient({
      baseUrl: "http://127.0.0.1:8080",
      model: "qwen",
      maxQueue: 4,
      fetchImpl: (async (_url, init) => {
        body = JSON.parse(String(init?.body));
        return reply("```json\n{\"action\":\"done\",\"reason\":\"ok\"}\n```");
      }) as typeof fetch,
    });

    const value = await client.request({
      system: "s",
      user: "u",
      schema: { type: "object" },
      priority: "live",
      timeoutMs: 1000,
    });
    expect(value).toEqual({ action: "done", reason: "ok" });
    expect(body?.response_format).toMatchObject({ type: "json_schema" });
    expect(body?.model).toBe("qwen");
  });

  it("rejects when the queue is full", async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const client = new ModelClient({
      baseUrl: "http://127.0.0.1:8080",
      model: "qwen",
      maxQueue: 1,
      fetchImpl: (async () => {
        await gate;
        return reply('{"action":"done","reason":"ok"}');
      }) as typeof fetch,
    });
    const first = client.request({ system: "s", user: "u", schema: {}, priority: "api", timeoutMs: 1000 });
    await new Promise((resolve) => setTimeout(resolve, 0));
    await expect(
      client.request({ system: "s", user: "u", schema: {}, priority: "api", timeoutMs: 1000 }),
    ).rejects.toThrow(/queue is full/i);
    release?.();
    await first;
  });

  it("reports health", async () => {
    const client = new ModelClient({
      baseUrl: "http://127.0.0.1:8080",
      model: "qwen",
      maxQueue: 1,
      fetchImpl: (async () => new Response("ok", { status: 200 })) as typeof fetch,
    });
    expect((await client.health()).ok).toBe(true);
  });
});