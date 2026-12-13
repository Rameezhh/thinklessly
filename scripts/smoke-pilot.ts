import "dotenv/config";
import { agentConfig } from "@shared/agent-config";
import { openBrowser } from "../worker/browser/launch";
import { createAgentClient } from "../agent/index";
import { runPilot } from "../agent/supervisor";

const html = `<!doctype html><html><body>
  <h1>Dashboard</h1>
  <div id="till" role="dialog" aria-modal="true" style="position:fixed;left:25%;top:20%;width:50%;height:55%;background:#fff;border:1px solid #ccc;padding:20px;z-index:9999;">
    <h2>Select Till</h2>
    <input placeholder="Search tills..." />
    <div id="row-1" style="cursor:pointer;padding:10px;">printerAssignedTill</div>
    <div id="row-2" style="cursor:pointer;padding:10px;">TestProductFlagTill</div>
    <div id="row-3" style="cursor:pointer;padding:10px;">testingBusinessLocation7</div>
    <button id="go" type="button" disabled>Continue</button>
  </div>
  <script>
    document.querySelectorAll('#till [style*="cursor"]').forEach(function (row) {
      row.addEventListener('click', function () { document.getElementById('go').disabled = false; });
    });
    document.getElementById('go').addEventListener('click', function () {
      window.__tillContinued = true;
      document.getElementById('till').style.display = 'none';
    });
  </script>
</body></html>`;

async function main(): Promise<void> {
  const config = agentConfig();
  if (!config.enabled) {
    console.error("FAIL: AGENT_ENABLED is not true (check .env).");
    process.exit(1);
  }
  const client = createAgentClient(config);
  const health = await client.health().catch(() => ({ ok: false, latencyMs: 0 }));
  console.log(`model: enabled=${config.enabled} ok=${health.ok} latency=${health.latencyMs}ms`);
  if (!health.ok) {
    console.error("FAIL: model not reachable (is the tunnel up?).");
    process.exit(1);
  }

  const session = await openBrowser({ headless: true, keepSession: false });
  try {
    const page = session.context.pages()[0] ?? (await session.context.newPage());
    await page.goto(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`, {
      waitUntil: "domcontentloaded",
    });

    const started = Date.now();
    const outcome = await runPilot({
      page,
      objective: "where a Select Till dialog appears, select the first till option then click continue",
      context: "A Select Till dialog is open with a list of tills and a Continue button.",
      client,
      config,
      log: (entry) => console.log(`  [pilot] ${entry.level}: ${entry.message}`),
    });
    console.log(`outcome: ${JSON.stringify(outcome)} (${Date.now() - started}ms)`);

    const hidden = await page.locator("#till").isHidden().catch(() => false);
    const continued = await page.evaluate(() =>
      Boolean((window as { __tillContinued?: boolean }).__tillContinued),
    );
    if (!hidden || !continued) {
      console.error(`FAIL: dialog not cleared (hidden=${hidden}, continued=${continued}).`);
      process.exit(1);
    }
    console.log("PILOT SMOKE OK");
  } finally {
    await session.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});