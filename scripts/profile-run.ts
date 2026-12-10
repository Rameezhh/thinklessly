import "dotenv/config";
import { createServer } from "node:http";
import { resolve } from "node:path";
import type { AutomationDefinition } from "@shared/definition";
import { openBrowser, closeSharedBrowser } from "../worker/browser/launch";
import { runAutomation } from "../worker/runner";

const PAGE = `<!doctype html><html><head><title>Profile</title></head><body>
<button id="load">Load rows</button>
<table id="t"><thead><tr><th>Order</th><th>Status</th><th>Total</th><th>Date</th></tr></thead>
<tbody>
${Array.from({ length: 20 }, (_, i) => `<tr><td>#${1000 + i}</td><td>${i % 2 ? "fulfilled" : "pending"}</td><td>$${(i + 1) * 10}.00</td><td>2026-11-${String((i % 28) + 1).padStart(2, "0")}</td></tr>`).join("")}
</tbody></table>
<script>document.getElementById('load').addEventListener('click',()=>{document.getElementById('t').dataset.loaded='1';});</script>
</body></html>`;

function definition(port: number): AutomationDefinition {
  return {
    version: 1,
    startUrl: `http://127.0.0.1:${port}/`,
    fields: [],
    steps: [
      { id: "goto", enabled: true, optional: false, type: "goto", url: `http://127.0.0.1:${port}/`, criticality: "required" },
      { id: "click", enabled: true, optional: false, type: "click", selectors: [{ kind: "css", value: "#load" }], criticality: "preferred" },
      {
        id: "extract",
        enabled: true,
        optional: false,
        type: "extractStructured",
        selectors: [{ kind: "css", value: "#t" }],
        criticality: "required",
        root: {
          kind: "list",
          key: "rows",
          selector: "tbody tr",
          limit: 100,
          fields: [
            { kind: "value", key: "order", selector: ":scope > td:nth-child(1)", attribute: "text" },
            { kind: "value", key: "status", selector: ":scope > td:nth-child(2)", attribute: "text" },
            { kind: "value", key: "total", selector: ":scope > td:nth-child(3)", attribute: "text" },
          ],
        },
      },
    ],
    settings: { stepTimeoutMs: 15000, runTimeoutMs: 120000, allowHumanHelp: false },
  };
}

async function main() {
  const iterations = Number.parseInt(process.argv[2] ?? "2", 10);
  const shared = process.argv.includes("--shared");

  const server = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end(PAGE);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;

  const launchStart = Date.now();
  const session = await openBrowser({ headless: true });
  const launchMs = Date.now() - launchStart;
  await session.close();

  const runs: Array<Record<string, unknown>> = [];
  for (let index = 0; index < iterations; index += 1) {
    const started = Date.now();
    const result = await runAutomation({
      definition: definition(port),
      inputs: {},
      secrets: {},
      runDir: resolve("data/artifacts", `profile-${Date.now()}-${index}`),
      headless: true,
      sharedBrowser: shared,
    });
    const rows = (result.outputs.rows as unknown[] | undefined)?.length ?? 0;
    runs.push({
      status: result.status,
      ms: Date.now() - started,
      rows,
      steps: result.timings,
      rssMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
    });
  }

  server.close();
  await closeSharedBrowser();
  console.log(
    JSON.stringify(
      {
        shared,
        launchMs,
        runs,
        note: "Run on the Oracle ARM VM; compare --shared off/on for the browser-reuse win.",
      },
      null,
      2,
    ),
  );
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});