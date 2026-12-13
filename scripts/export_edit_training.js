/* eslint-disable @typescript-eslint/no-require-imports */
require("dotenv/config");
const fs = require("node:fs");
const path = require("node:path");
const { PrismaClient } = require("@prisma/client");

const prisma = new PrismaClient();

const SYSTEM =
  "You edit a browser automation. Given the current steps, run context, and the user's instruction, " +
  "return ONLY a JSON edit program with an ops array (add_step, remove_step, set_enabled, set_selectors, " +
  "update_step, set_pagination, reorder, set_objective). Use pagination.mode scroll + minRows for " +
  '"scroll until N rows". Reference steps by their existing id.';

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

function parseJson(value, fallback) {
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

async function main() {
  const out = arg("out", path.join("data", "training", "edit.jsonl"));
  const limit = Number.parseInt(arg("limit", "2000"), 10);

  const rows = await prisma.agentDecision.findMany({
    where: { action: "edit", trainingQuality: true },
    orderBy: { createdAt: "asc" },
    take: Number.isFinite(limit) ? limit : 2000,
  });

  const lines = [];
  for (const row of rows) {
    const spec = parseJson(row.intentSpec, null);
    if (!spec || typeof spec.prompt !== "string" || !spec.program) continue;
    lines.push(
      JSON.stringify({
        synthetic: false,
        source: { action: row.action, createdAt: row.createdAt },
        messages: [
          { role: "system", content: SYSTEM },
          { role: "user", content: spec.prompt },
          { role: "assistant", content: JSON.stringify(spec.program) },
        ],
      }),
    );
  }

  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, `${lines.join("\n")}\n`);
  console.log(`Exported ${lines.length} edit example(s) to ${out}`);
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
