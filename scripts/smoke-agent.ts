import "dotenv/config";
import { createServer } from "node:http";
import { resolve } from "node:path";
import type { AutomationDefinition } from "@shared/definition";
import { runAutomation } from "../worker/runner";

process.env.AGENT_ENABLED = "true";
process.env.AGENT_INTENT_ENABLED = "true";

const PAGE = `<!doctype html><html><head><title>Agent smoke</title></head><body>
<table id="orders"><thead><tr><th>Order</th><th>Status</th><th>Date</th></tr></thead>
<tbody id="rows">
<tr><td>#1</td><td>fulfilled</td><td>2026-11-05</td></tr>
<tr><td>#2</td><td>pending</td><td>11/03/2026</td></tr>
</tbody></table>
<button id="next">Next</button>
<script>
let page = 1;
document.getElementById('next').addEventListener('click', () => {
  if (page === 1) {
    page = 2;
    document.getElementById('rows').innerHTML =
      '<tr><td>#3</td><td>Fulfilled</td><td>2026-10-30</td></tr>' +
      '<tr><td>#4</td><td>pending</td><td>2026-09-01</td></tr>';
  }
});
</script>
</body></html>`;

function base(port: number): Omit<AutomationDefinition, "steps"> {
  return {
    version: 1,
    startUrl: `http://127.0.0.1:${port}/`,
    fields: [],
    settings: { stepTimeoutMs: 8000, runTimeoutMs: 20000, allowHumanHelp: false },
  };
}

const source = { selectors: [{ kind: "css" as const, value: "#orders" }], alternates: [] };

function filtered(port: number): AutomationDefinition {
  return {
    ...base(port),
    steps: [
      { id: "goto", enabled: true, optional: false, type: "goto", url: base(port).startUrl, criticality: "required" },
      {
        id: "filtered",
        enabled: true,
        optional: false,
        type: "intent",
        criticality: "required",
        outputKey: "filtered",
        intent: {
          type: "fetch_filtered",
          source,
          columns: [],
          filters: [{ field: "Status", op: "equals", value: "fulfilled" }],
          sort: { field: "Date", direction: "desc" },
          limit: 50,
          pagination: { mode: "next_button", max_pages: 2 },
          input_bindings: [],
          output_schema: {},
        },
      },
    ],
  };
}

function latest(port: number): AutomationDefinition {
  return {
    ...base(port),
    steps: [
      { id: "goto", enabled: true, optional: false, type: "goto", url: base(port).startUrl, criticality: "required" },
      {
        id: "latest",
        enabled: true,
        optional: false,
        type: "intent",
        criticality: "required",
        outputKey: "latest",
        intent: {
          type: "fetch_latest",
          source,
          columns: [],
          filters: [],
          limit: 2,
          pagination: { mode: "none", max_pages: 1 },
          input_bindings: [],
          output_schema: {},
        },
      },
    ],
  };
}

async function main() {
  console.log("smoke-agent: starting server");
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html" });
    response.end(PAGE);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;

  console.log("smoke-agent: filtered run");
  try {
  const filteredRun = await runAutomation({
    definition: filtered(port),
    inputs: {},
    secrets: {},
    runDir: resolve("data/artifacts", `agent-smoke-filtered-${Date.now()}`),
    headless: true,
  });
  const filteredRows = (filteredRun.outputs.filtered as Array<Record<string, unknown>> | undefined) ?? [];
  if (filteredRun.status !== "SUCCESS") throw new Error(`filtered run ${filteredRun.status}: ${filteredRun.error}`);
  if (filteredRows.length !== 2) throw new Error(`expected 2 filtered rows, got ${filteredRows.length}`);
  if (!filteredRows.every((row) => String(row.Status ?? row.status).toLowerCase() === "fulfilled")) {
    throw new Error("filtered rows contain a non-fulfilled status");
  }
  console.log("AGENT FETCH_FILTERED OK", filteredRows.map((row) => row.Order ?? row.order).join(","));

  console.log("smoke-agent: latest run");
  const latestRun = await runAutomation({
    definition: latest(port),
    inputs: {},
    secrets: {},
    runDir: resolve("data/artifacts", `agent-smoke-latest-${Date.now()}`),
    headless: true,
  });
  const latestRows = (latestRun.outputs.latest as Array<Record<string, unknown>> | undefined) ?? [];
  if (latestRun.status !== "SUCCESS") throw new Error(`latest run ${latestRun.status}: ${latestRun.error}`);
  if (latestRows.length !== 2) throw new Error(`expected 2 latest rows, got ${latestRows.length}`);
  if (String(latestRows[0]?.Order ?? latestRows[0]?.order) !== "#1") {
    throw new Error(`mixed-date sort failed: first row is ${JSON.stringify(latestRows[0])}`);
  }
  console.log("AGENT FETCH_LATEST OK", latestRows.map((row) => `${row.Order ?? row.order}:${row.Date ?? row.date}`).join(","));
  } finally {
    server.close();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});