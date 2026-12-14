#!/usr/bin/env sh
# Pulls the default models into the compose Ollama service.
# Usage: infrastructure/ollama/pull-models.sh [model ...]
# Super admins can also pull from the dashboard (Providers → Ollama), limited by OLLAMA_PULL_ALLOWLIST.
set -eu
cd "$(dirname "$0")/../.."
MODELS="${*:-qwen3.5:4b qwen3-embedding:0.6b}"
for m in $MODELS; do
  echo "Pulling $m ..."
  docker compose exec -T ollama ollama pull "$m"
done
docker compose exec -T ollama ollama list
