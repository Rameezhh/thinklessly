# DEPLOY_AGENT.md — Oracle ARM VM (2 OCPU / 12 GB, no GPU)

Two paths: **systemd (primary)** and an optional compose file. No Redis is used;
the queue is the database.

## 0. Build llama.cpp (ARM64)

```bash
sudo apt-get update && sudo apt-get install -y build-essential cmake git curl
git clone https://github.com/ggml-org/llama.cpp /opt/llama.cpp
cmake -S /opt/llama.cpp -B /opt/llama.cpp/build -DLLAMA_NATIVE=ON -DCMAKE_BUILD_TYPE=Release
cmake --build /opt/llama.cpp/build --config Release -j2 --target llama-server
sudo cp /opt/llama.cpp/build/bin/llama-server /opt/thinklessly/bin/llama-server
```

## 1. Model (one model only)

```bash
cd /opt/thinklessly
bash deploy/llama/download-model.sh ./data/models
```

License: **Qwen2.5-1.5B-Instruct is Apache-2.0** → commercial SaaS use is permitted.
Verify the current model card before shipping.

## 2. Install the app

```bash
cd /opt/thinklessly
pnpm install --frozen-lockfile
pnpm db:generate
pnpm exec prisma migrate deploy        # SQLite (default)
pnpm build
```

For Postgres instead:

```bash
pnpm db:pg:generate
pnpm db:pg:migrate
```

## 3. Environment

Copy `.env.example` to `.env` and set at minimum `ENCRYPTION_KEY`, `SESSION_SECRET`,
`APP_BASE_URL`. Agent flags stay `false` until you have run the benchmark.

## 4. swap (2–4 GB)

```bash
sudo fallocate -l 4G /swapfile && sudo chmod 600 /swapfile
sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```

## 5. systemd

```bash
sudo cp deploy/systemd/*.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now llama-server thinklessly-wisp thinklessly-web thinklessly-worker
```

`llama-server` is capped with `MemoryMax=2G` and binds `127.0.0.1:8080` only.
The worker runs at `Nice=10`; enable `WORKER_LOW_PRIORITY=true` for aggressive lowering.

## 6. Benchmark before enabling the agent

```bash
# With llama-server running:
pnpm exec tsx scripts/bench-model.ts --label qwen1.5b --runs 2
# Then optionally restart llama-server with Llama-3.2-1B and repeat:
pnpm exec tsx scripts/bench-model.ts --label llama1b
```

Record tokens/sec and accuracy. Only after that set `AGENT_ENABLED=true` (and the
sub-flags you want). The recommendation is Qwen2.5-1.5B unless it is too slow.

## 7. Health

`GET /api/health` returns live sessions, active runs, queue length, model latency,
free RAM, and success rate by layer.

## 8. Optional compose

`docker compose -f deploy/docker-compose.optional.yml up -d --build` (no Redis; verify
on the VM before relying on it). Systemd is the tested path.

## Rollback

1. Set all `AGENT_*` flags to `false` and restart web + worker. Behavior returns to
   the pre-agent path.
2. `sudo systemctl disable --now llama-server` to free ~2 GB.
3. Database changes are additive; no down-migration is required.

## Resource budget

| Component | RAM | CPU |
|---|---|---|
| OS + Caddy | 0.5–1.0 GB | idle |
| web | 0.3–0.5 GB | bursty |
| worker | 0.2–0.3 GB | poll |
| Chromium + ~5 contexts | 1.0–1.7 GB | medium |
| llama-server | 1.5–2.0 GB | 2 threads when active |
| **Total** | **3.5–5.5 GB** | saturated only during LLM calls |