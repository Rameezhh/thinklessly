# TRAINING.md — in-house LoRA for Qwen2.5-Instruct (1.5B / 3B)

Do **not** train on the VM. Train on a PC or free Colab GPU, export GGUF, and serve the
adapter with `llama-server --lora`.

The deployed model is **Qwen2.5-3B-Instruct Q4_K_M** (see
`deploy/systemd/llama-server-oracle.service`). Train against the same base so the adapter
loads cleanly.

## Tasks the model is trained for

1. **decide** — pick one page action from the numbered elements (existing).
2. **edit** — turn a plain-language instruction + the current steps into a JSON edit
   program (`agent/edit-ops.ts`). Logged with `action = "edit"`.
3. **distill** — (evidence-first today) the runner records heals/AI actions and
   `agent/distiller.ts` folds them back into the automation; this becomes another
   supervised task once enough traces accumulate.

## 1. Prompting first

`agent/system-prompt.ts` already contains 8 few-shot examples (heal selector, pick field
name, build an intent, dismiss a popup, extract, refuse, injection). Improve those before
considering a fine-tune.

## 2. Learning log

Every model call is logged to `agent_decisions` (masked elements, goal, chosen action,
element/value/reason, layer, verified, latency). Only rows with
`trainingQuality = true` are exported.

## 3. Export datasets

```bash
pnpm training:export  # data/training/verified.jsonl (decide task)
pnpm training:synth   # data/training/synthetic.jsonl (decide task)
pnpm training:edit    # data/training/edit.jsonl    (edit task)
cat data/training/verified.jsonl data/training/synthetic.jsonl data/training/edit.jsonl > data/training/all.jsonl
```

Each line is chat-format: `{"messages":[system,user,assistant]}`.

## 4. Split and eval

Hold out 20% as an eval set. Keep the split by site/session, not by row, so the model
cannot memorize one site.

## 5. Train the LoRA (Colab / PC)

```bash
pip install -U transformers peft trl datasets accelerate bitsandbytes
# Qwen2.5-1.5B-Instruct base; 1–3 epochs; r=16; alpha=32; lr=1e-4; max_seq_len=2048
```

Use TRL `SFTTrainer` with the chat template baked in (`tokenizer.apply_chat_template`).
Save the adapter to `qwen-lora/`.

## 6. Convert to GGUF

```bash
python convert_lora_to_gguf.py qwen-lora --outfile qwen-lora.gguf --outtype q8_0
```

## 7. Serve and evaluate

```bash
llama-server -m data/models/qwen2.5-1.5b-instruct-q4_k_m.gguf \
  --lora data/models/qwen-lora.gguf \
  --host 127.0.0.1 --port 8080 -t 2 -c 2048 --parallel 1 --cache-prompt
```

Run the same 10 real prompts used for the base benchmark:

```bash
pnpm exec tsx scripts/bench-model.ts --label lora --runs 2
```

## 8. Deployment rule

Deploy the adapter **only if** accuracy on the held-out set beats the base model AND
latency stays acceptable. Set `AGENT_LORA_PATH` in `.env` and restart llama-server.

## 9. Safety

- Never train on raw page text; only masked pruned elements and user goals.
- Drop any rows containing credentials, tokens, or card-like numbers.
- Keep page text as data in every prompt; re-check the injection test after training.