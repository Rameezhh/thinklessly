// Starts the local llama.cpp server that powers the AI. Safe to run repeatedly:
// it exits quickly if the server is already up or the model is not downloaded.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import net from "node:net";
import { resolve } from "node:path";

const port = Number(process.env.AGENT_LLAMA_PORT || 8080);
const exe = process.platform === "win32" ? "llama-server.exe" : "llama-server";
const server = resolve("data", "llama", exe);
const model = resolve("data", "models", process.env.AGENT_MODEL_FILE || "qwen2.5-1.5b-instruct-q4_k_m.gguf");

function portOpen() {
  return new Promise((done) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    socket.once("connect", () => {
      socket.destroy();
      done(true);
    });
    socket.once("error", () => done(false));
  });
}

if (await portOpen()) {
  console.log(`llama-server already running on http://127.0.0.1:${port}`);
  process.exit(0);
}
if (!existsSync(server)) {
  console.error(`llama-server not found at ${server}. See DEPLOY_AGENT.md section 0.`);
  process.exit(0);
}
if (!existsSync(model)) {
  console.error(`Model not found at ${model}. Run the download step in DEPLOY_AGENT.md section 1.`);
  process.exit(0);
}

const child = spawn(
  server,
  ["-m", model, "--host", "127.0.0.1", "--port", String(port), "-t", "4", "-c", "2048", "--parallel", "1"],
  { cwd: resolve("data", "llama"), detached: true, stdio: "ignore" },
);
child.unref();
console.log(`llama-server starting on http://127.0.0.1:${port}`);
process.exit(0);