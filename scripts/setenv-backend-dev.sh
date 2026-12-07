#!/usr/bin/env bash
[ -n "$ZSH_VERSION" ] && this_dir=$(dirname "${(%):-%x}") \
    || this_dir=$(dirname "${BASH_SOURCE[0]:-$0}")

# Only a production vault instance should have real secrets
if [ -n "$1" ] && [ "kinesis" = "$1" ]; then
  source $this_dir/setenv-common.sh prod
  if [ $? != 0 ]; then [ $PS1 ] && return || exit; fi
  export VAULT_TOKEN=$(eval $VAULT_TOKEN_CMD)
  AUDIT_ROLE_ID=$(vault read -format json auth/$VAULT_APPROLE_PATH/role/$VAULT_AUDIT_ROLE/role-id | jq -r '.data.role_id')
  AUDIT_SECRET_ID=$(vault write -format json -f auth/$VAULT_APPROLE_PATH/role/$VAULT_AUDIT_ROLE/secret-id | jq -r '.data.secret_id')
  AUDIT_VAULT_TOKEN=$(vault write -format json -f auth/$VAULT_APPROLE_PATH/login role_id=$AUDIT_ROLE_ID secret_id=$AUDIT_SECRET_ID | jq -r '.auth.client_token')
fi

# Build the OPA policy bundle into opa/bundle.tar.gz, which the watch script
# and the backend both use. Prefer a local opa CLI; fall back to the OPA
# container image so podman-only developers still get a policy.
echo "Building OPA policies..."
OPA_DIR=$(cd "$this_dir/../opa" && pwd)
OPA_BUNDLE="$OPA_DIR/bundle.tar.gz"
if command -v opa >/dev/null 2>&1; then
  opa build -t wasm -b "$OPA_DIR/policies" -o "$OPA_BUNDLE" || {
    echo "OPA policy build failed; continuing without a local policy." >&2
  }
elif command -v podman >/dev/null 2>&1; then
  # The image is distroless with its binary at /opa, so mount the repo at
  # /workspace and let the image's opa binary do the build.
  podman run --rm --entrypoint /opa \
    -v "$OPA_DIR:/workspace" \
    docker.io/openpolicyagent/opa:1.23.0-static \
    build -t wasm -b /workspace/policies -o /workspace/bundle.tar.gz || {
    echo "OPA policy build failed; continuing without a local policy." >&2
  }
else
  echo "Neither opa nor podman found; continuing without a local policy." >&2
fi
export OPA_WASM_FILE="$OPA_BUNDLE"

# Use local for broker development
source $this_dir/setenv-common.sh local
if [ $? != 0 ]; then [ $PS1 ] && return || exit; fi

export AUDIT_URL_TEMPLATE="https://audit.example/dashboard?from=<%= intention.transaction.start %>&to=<%= intention.transaction.end %>&hash=<%= intention.transaction.hash %>"
export VAULT_TOKEN=$(eval $VAULT_TOKEN_CMD)
if [ -z "$1" ]; then
  export GITHUB_OAUTH_CLIENT_ID=$(vault kv get -field=GITHUB_OAUTH_CLIENT_ID apps/prod/vault/vsync)
  export GITHUB_OAUTH_CLIENT_SECRET=$(vault kv get -field=GITHUB_OAUTH_CLIENT_SECRET apps/prod/vault/vsync)
  export GITHUB_SYNC_CLIENT_ID=$(vault kv get -field=GITHUB_SYNC_CLIENT_ID apps/prod/vault/vsync)
  export GITHUB_SYNC_PRIVATE_KEY=$(vault kv get -field=GITHUB_SYNC_PRIVATE_KEY apps/prod/vault/vsync)
  export JWT_KEYS=$(vault kv get -field=JWT_KEYS apps/prod/vault/vsync)
fi
BROKER_ROLE_ID=$(vault read -format json auth/$VAULT_APPROLE_PATH/role/$VAULT_BROKER_ROLE/role-id | jq -r '.data.role_id')
BROKER_SECRET_ID=$(vault write -format json -f auth/$VAULT_APPROLE_PATH/role/$VAULT_BROKER_ROLE/secret-id | jq -r '.data.secret_id')
export BROKER_TOKEN=$(vault write -format json -f auth/$VAULT_APPROLE_PATH/login role_id=$BROKER_ROLE_ID secret_id=$BROKER_SECRET_ID | jq -r '.auth.client_token')
MONGODB_AUTH=$(vault read -format json database/creds/broker-role)
export VAULT_TOKEN=""
if [ -n "$1" ] && [ "kinesis" = "$1" ]; then
  export VAULT_TOKEN=$AUDIT_VAULT_TOKEN
  export APP_ENVIRONMENT=development
else
  unset APP_ENVIRONMENT
fi

export JWT_SECRET=secret

export HOSTNAME=nr-broker-app-0

export NESTJS_UI_ROOT_PATH=../ui/dist/ui/browser
export NESTJS_HELMET_HSTS=off

export OAUTH2_CLIENT_REGISTRATION_LOGIN_REDIRECT_URI=http://localhost:3000/auth/callback
export OAUTH2_CLIENT_REGISTRATION_LOGIN_POST_LOGOUT_REDIRECT_URI=http://localhost:3000
export OAUTH2_CLIENT_SESSION_SECRET=super+secret+session+key

export MONGODB_URL="mongodb://{{username}}:{{password}}@localhost:27017/brokerDB?authSource=admin"
export MONGODB_USERNAME=$(echo $MONGODB_AUTH | jq -r '.data.username')
export MONGODB_PASSWORD=$(echo $MONGODB_AUTH | jq -r '.data.password')
