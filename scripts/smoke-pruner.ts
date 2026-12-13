import { openBrowser } from "../worker/browser/launch";
import { prunePage } from "../agent/page-pruner";

const html = `<!doctype html><html><body>
  <div role="dialog" aria-modal="true" style="position:fixed;left:20%;top:20%;width:60%;height:60%;background:#fff;border:1px solid #ccc;padding:20px;z-index:9999;">
    <h2>Select Till</h2>
    <input placeholder="Search tills..." />
    <div class="list">
      <div style="cursor:pointer;padding:10px;">printerAssignedTill</div>
      <div style="cursor:pointer;padding:10px;">TestProductFlagTill</div>
      <div style="cursor:pointer;padding:10px;">testingBusinessLocation7</div>
    </div>
    <button>Logout</button>
    <button disabled>Continue</button>
  </div>
</body></html>`;

async function main(): Promise<void> {
  const session = await openBrowser({ headless: true, keepSession: false });
  try {
    const page = session.context.pages()[0] ?? (await session.context.newPage());
    await page.goto(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`, {
      waitUntil: "domcontentloaded",
    });
    const prune = await prunePage(page);
    const names = prune.elements.map((element) => element.name);
    if (!names.some((name) => name.includes("printerAssignedTill"))) {
      console.error(`FAIL: till rows not exposed to the AI. Elements: ${JSON.stringify(names)}`);
      process.exit(1);
    }
    console.log("PRUNER SMOKE OK");
    console.log(`rows: ${names.filter((name) => /Till/i.test(name)).join(" | ")}`);
  } finally {
    await session.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});