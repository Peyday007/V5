#!/bin/sh
# The engineering watch's delegation to Factory, inside the deployed container
# (scripts/engineering-delegate.ts). Same shape as factory.sh: one pooler
# client, a patient connect timeout, lowest CPU priority beside the server.
set -e
cd "$(dirname "$0")/.."
export BRAIN_DATABASE_POOL_SIZE="${BRAIN_DATABASE_POOL_SIZE:-1}"
export BRAIN_DATABASE_CONNECT_TIMEOUT_MS="${BRAIN_DATABASE_CONNECT_TIMEOUT_MS:-60000}"
exec nice -n 19 node --import tsx scripts/engineering-delegate.ts "$@"
