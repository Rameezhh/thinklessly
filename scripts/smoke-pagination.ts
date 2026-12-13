import { resolve } from "node:path";
import type { AutomationDefinition, Step } from "../shared/definition";
import { runAutomation } from "../worker/runner";

// Keep the AI out of this deterministic check.
process.env.AGENT_ENABLED = "false";

const html = `<!doctype html><html><body>
  <table id="tbl">
    <thead><tr><th>ID</th><th>Name</th></tr></thead>
    <tbody id="body"></tbody>
  </table>
  <div class="pagination">
    <button data-page="1">1</button>
    <button data-page="2">2</button>
    <button data-page="3">3</button>
  </div>
  <script>
    var pages = {
      1: [["A1","Alpha"],["A2","Alpine"]],
      2: [["B1","Beta"],["B2","Bravo"]],
      3: [["C1","Charlie"]]
    };
    function render(n){
      document.getElementById('body').innerHTML =
        pages[n].map(function(r){ return '<tr><td>'+r[0]+'</td><td>'+r[1]+'</td></tr>'; }).join('');
      document.querySelectorAll('.pagination button').forEach(function(b){
        b.classList.toggle('active', Number(b.dataset.page) === n);
      });
    }
    document.querySelectorAll('.pagination button').forEach(function(b){
      b.addEventListener('click', function(){ render(Number(b.dataset.page)); });
    });
    render(1);
  </script>
</body></html>`;

const url = `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;

const steps: Step[] = [
  { id: "goto", type: "goto", enabled: true, url, criticality: "required", optional: false },
  {
    id: "rows",
    type: "extractStructured",
    enabled: true,
    criticality: "required",
    optional: false,
    selectors: [{ kind: "css", value: "#tbl" }],
    root: {
      kind: "list",
      key: "rows",
      selector: "tbody tr",
      limit: 100,
      fields: [
        { kind: "value", key: "id", selector: ":scope", attribute: "text", column: 0 },
        { kind: "value", key: "name", selector: ":scope", attribute: "text", column: 1 },
      ],
    },
    pagination: { maxPages: 10 },
  },
];

const definition: AutomationDefinition = {
  version: 1,
  startUrl: url,
  fields: [],
  steps,
  settings: { stepTimeoutMs: 5000, runTimeoutMs: 30000, allowHumanHelp: true },
};

function fail(message: string): never {
  console.error(`FAIL: ${message}`);
  process.exit(1);
}

async function main(): Promise<void> {
  const result = await runAutomation({
    definition,
    inputs: {},
    secrets: {},
    runDir: resolve("data", "artifacts", "smoke-pagination"),
    headless: true,
    profileKey: "smoke",
  });

  if (result.status !== "SUCCESS") fail(`expected SUCCESS, got ${result.status}: ${result.error ?? ""}`);
  const rows = result.outputs.rows;
  if (!Array.isArray(rows)) fail(`rows is not a list: ${JSON.stringify(rows)}`);
  const ids = (rows as Array<{ id?: string }>).map((row) => row.id);
  for (const expected of ["A1", "A2", "B1", "B2", "C1"]) {
    if (!ids.includes(expected)) fail(`missing row ${expected}; got ${JSON.stringify(ids)}`);
  }
  if (rows.length !== 5) fail(`expected 5 rows across 3 pages, got ${rows.length}`);

  console.log("PAGINATION SMOKE OK");
  console.log(`ids: ${ids.join(", ")}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});