#!/usr/bin/env bash
# Downloads the one allowed model into a persistent directory.
# Qwen2.5-1.5B-Instruct is Apache-2.0 (commercial SaaS permitted).
# ARM64: build or install llama.cpp separately; this script only fetches weights.
set -euo pipefail

DEST="${1:-./data/models}"
FILE="qwen2.5-1.5b-instruct-q4_k_m.gguf"
URL="https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/main/${FILE}?download=true"

mkdir -p "$DEST"
if [ -f "$DEST/$FILE" ]; then
  echo "Model already present: $DEST/$FILE"
  exit 0
fi

echo "Downloading Qwen2.5-1.5B-Instruct Q4_K_M to $DEST/$FILE"
curl -L --fail --retry 3 -o "$DEST/$FILE.part" "$URL"
mv "$DEST/$FILE.part" "$DEST/$FILE"
echo "Done. Set AGENT_MODEL=qwen2.5-1.5b-instruct-q4_k_m and keep AGENT_LLAMA_URL=http://127.0.0.1:8080"