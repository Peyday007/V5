#!/usr/bin/env bash
set -euo pipefail

# Decline excluded cases before starting the model or downloading artifacts.
env -i PATH="$PATH" node trusted/scripts/merge-judge-openai.mjs --check-local-scope

# Download only the pinned public artifacts. Neither the server nor its client receives repository credentials.
runner=$(mktemp -d)
server_pid=''
local_stage='DOWNLOAD_RUNNER'
cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then
    # Fixed stage and exit code only; the temporary server log and PR content are never uploaded.
    env -i PATH="$PATH" node trusted/scripts/merge-judge.mjs diagnostic local-runtime "$local_stage" "$status" 2>/dev/null || true
  fi
  if [ -n "$server_pid" ]; then
    kill -KILL "$server_pid" 2>/dev/null || true
    wait "$server_pid" 2>/dev/null || true
  fi
  rm -rf "$runner"
}
trap cleanup EXIT

curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --retry 2 --max-time 600 \
  'https://github.com/ggml-org/llama.cpp/releases/download/b6500/llama-b6500-bin-ubuntu-x64.zip' -o "$runner/llama.zip"
local_stage='DOWNLOAD_MODEL'
curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --retry 2 --max-time 900 \
  'https://huggingface.co/Qwen/Qwen2.5-Coder-7B-Instruct-GGUF/resolve/13fb94bfda8c8cf22497dc57b78f391a9acb426a/qwen2.5-coder-7b-instruct-q4_k_m.gguf' \
  -o "$runner/model.gguf"
local_stage='CHECKSUM'
(
  cd "$runner"
  sha256sum --check --status <<'CHECKSUMS'
716803084e565fe779bc2d01ea576c418be141f8fabac97509bc6d7c3cd786b2  llama.zip
509287f78cb4d4cf6b3843734733b914b2c158e43e22a7f4bf5e963800894d3c  model.gguf
CHECKSUMS
  unzip -q llama.zip
)

local_stage='SERVER_START'
if curl --noproxy '*' --silent --max-time 2 http://127.0.0.1:18791/health > /dev/null; then
  echo 'The local judge port is already occupied.' >&2
  exit 1
fi
env -i PATH="$PATH" HOME="$runner" "$runner/build/bin/llama-server" \
  --model "$runner/model.gguf" --alias qwen2.5-coder-7b --host 127.0.0.1 --port 18791 \
  --threads 4 --ctx-size 32768 --parallel 1 --no-context-shift --no-webui > "$runner/server.log" 2>&1 &
server_pid=$!
for ((attempt = 0; attempt < 90; attempt++)); do
  kill -0 "$server_pid" 2>/dev/null || break
  if curl --noproxy '*' --fail --silent --max-time 2 http://127.0.0.1:18791/health > /dev/null; then
    local_stage='LOCAL_INFERENCE'
    env -i PATH="$PATH" HOME="$runner" node trusted/scripts/merge-judge-openai.mjs --local
    exit
  fi
  sleep 2
done
echo 'The local judge server did not become ready.' >&2
exit 1
