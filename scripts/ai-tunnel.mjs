// Keeps an SSH tunnel open so the local app can reach the AI model running on
// the Oracle VM at 127.0.0.1:8080 — no public API, no open port.
import "dotenv/config";
import net from "node:net";
import { spawn } from "node:child_process";

const host = process.env.AI_TUNNEL_HOST || "ubuntu@80.225.69.156";
const key = process.env.AI_TUNNEL_KEY || "";
const localPort = Number(process.env.AI_TUNNEL_LOCAL_PORT || 8080);
const remotePort = Number(process.env.AI_TUNNEL_REMOTE_PORT || 8080);

function portOpen() {
  return new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port: localPort });
    const done = (value) => {
      socket.destroy();
      resolve(value);
    };
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
    setTimeout(() => done(false), 1500);
  });
}

let stopping = false;
process.on("SIGINT", () => {
  stopping = true;
  process.exit(0);
});
process.on("SIGTERM", () => {
  stopping = true;
  process.exit(0);
});

async function loop() {
  if (stopping) return;
  if (await portOpen()) {
    console.log(`[ai-tunnel] 127.0.0.1:${localPort} is already reachable; not starting another tunnel.`);
    setTimeout(loop, 15000);
    return;
  }

  const args = [
    "-N",
    "-T",
    "-o",
    "ServerAliveInterval=30",
    "-o",
    "ServerAliveCountMax=3",
    "-o",
    "StrictHostKeyChecking=no",
    "-o",
    "UserKnownHostsFile=NUL",
  ];
  if (key) args.push("-i", key);
  args.push("-L", `${localPort}:127.0.0.1:${remotePort}`, host);

  console.log(`[ai-tunnel] forwarding 127.0.0.1:${localPort} -> ${host}:${remotePort}`);
  const child = spawn("ssh", args, { stdio: "inherit" });
  child.on("error", (error) => console.error(`[ai-tunnel] ${error.message}`));
  child.on("exit", (code) => {
    if (stopping) return;
    console.log(`[ai-tunnel] ssh exited (${code}); retrying in 5s`);
    setTimeout(loop, 5000);
  });
}

loop();