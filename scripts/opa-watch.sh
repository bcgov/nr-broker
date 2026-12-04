#!/usr/bin/env bash
# Rebuilds the OPA policy bundle (opa/bundle.tar.gz) whenever the Rego sources
# in opa/policies change. The opa image is distroless (no shell) and holds its
# binary at /opa, so the repo is mounted at /workspace and the image's own opa
# binary does the build.
[ -n "$ZSH_VERSION" ] && this_dir=$(dirname "${(%):-%x}") \
    || this_dir=$(dirname "${BASH_SOURCE[0]:-$0}")
repo_root=$(cd "$this_dir/.." && pwd)
OPA_IMAGE=${OPA_IMAGE:-docker.io/openpolicyagent/opa:1.21.4-static}

echo "Watching opa/policies; rebuilding opa/bundle.tar.gz on change (Ctrl-C to stop)..."
last=""
while true; do
  current=$(find "$repo_root/opa/policies" -type f -exec md5sum {} + 2>/dev/null | sort)
  if [ "$current" != "$last" ]; then
    # The image's /opa holds the opa binary and cannot be overmounted, so the
    # repo is mounted at /workspace instead.
    if podman run --rm \
        --entrypoint /opa \
        -v "$repo_root/opa:/workspace" \
        "$OPA_IMAGE" \
        build -t wasm -b /workspace/policies -o /workspace/bundle.tar.gz; then
      echo "$(date -u +%H:%M:%S) rebuilt opa/bundle.tar.gz"
    else
      echo "$(date -u +%H:%M:%S) OPA policy build failed" >&2
    fi
    last="$current"
  fi
  sleep 5
done