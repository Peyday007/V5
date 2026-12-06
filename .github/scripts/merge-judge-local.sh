#!/usr/bin/env bash
set -euo pipefail

# Download only the pinned public artifacts. Neither the server nor its client receives repository credentials.
runner=$(mktemp -d)
server_pid=''
stop_server() {
  if [ -n "$server_pid" ]; then
    kill -KILL "$server_pid" 2>/dev/null || true
    wait "$server_pid" 2>/dev/null || true
    server_pid=''
  fi
}
cleanup() {
  stop_server
  rm -rf "$runner"
}
trap cleanup EXIT

curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --retry 2 --max-time 600 \
  'https://github.com/ggml-org/llama.cpp/releases/download/b6500/llama-b6500-bin-ubuntu-x64.zip' -o "$runner/llama.zip"
curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --retry 2 --max-time 900 \
  'https://huggingface.co/Qwen/Qwen2.5-Coder-7B-Instruct-GGUF/resolve/13fb94bfda8c8cf22497dc57b78f391a9acb426a/qwen2.5-coder-7b-instruct-q4_k_m.gguf' \
  -o "$runner/model.gguf"
(
  cd "$runner"
  sha256sum --check --status <<'CHECKSUMS'
716803084e565fe779bc2d01ea576c418be141f8fabac97509bc6d7c3cd786b2  llama.zip
509287f78cb4d4cf6b3843734733b914b2c158e43e22a7f4bf5e963800894d3c  model.gguf
CHECKSUMS
  unzip -q llama.zip
)

if curl --noproxy '*' --silent --max-time 2 http://127.0.0.1:18791/health > /dev/null; then
  echo 'The local judge port is already occupied.' >&2
  exit 1
fi
run_review() {
  local context_size=$1
  shift
  local client_flags=(--local)
  if [ "$context_size" -gt 32768 ]; then client_flags+=(--extended-context); fi
  env -i PATH="$PATH" HOME="$runner" "$runner/build/bin/llama-server" \
    --model "$runner/model.gguf" --alias qwen2.5-coder-7b --host 127.0.0.1 --port 18791 \
    --threads 4 --ctx-size "$context_size" --parallel 1 --no-context-shift --no-webui "$@" > "$runner/server.log" 2>&1 &
  server_pid=$!
  for ((attempt = 0; attempt < 90; attempt++)); do
    kill -0 "$server_pid" 2>/dev/null || break
    if curl --noproxy '*' --fail --silent --max-time 2 http://127.0.0.1:18791/health > /dev/null; then
      env -i PATH="$PATH" HOME="$runner" node trusted/scripts/merge-judge-openai.mjs "${client_flags[@]}"
      return $?
    fi
    sleep 2
  done
  echo 'The local judge server did not become ready.' >&2
  return 1
}

status=0
run_review 32768 || status=$?
if [ "$status" -ne 75 ]; then exit "$status"; fi
stop_server
# Qwen uses YaRN beyond its native 32K window. Retry once with the full input and context shifting still disabled.
run_review 65536 --rope-scaling yarn --rope-scale 2 --yarn-orig-ctx 32768
