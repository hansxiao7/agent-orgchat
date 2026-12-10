#!/bin/bash
# Demo state for the Traces recording (beat3-traces.tape): two clones of acme/api,
# Alice's mid-way through migration 0042, Bob is about to add an index, and the
# traces Alice's and Carol's agents already left on the demo relay (:18800).
# Needs docs/demo/workspace/{alice,bob,common}.env (see README.md) and a running relay.
set -euo pipefail
D=$(cd "$(dirname "$0")" && pwd)
W="$D/workspace/traces"
CLI="node $D/../../client/bin/orgchat.mjs"
rm -rf "$W" && mkdir -p "$W"
g() { git -C "$1" -c user.name=demo -c user.email=demo@acme.com "${@:2}"; }

seed="$W/seed"
mkdir -p "$seed/db/migrations" "$seed/src"
cat > "$seed/db/schema.sql" <<'SQL'
CREATE TABLE users (
  id         TEXT PRIMARY KEY,
  email      TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
SQL
echo "-- 0041: users" > "$seed/db/migrations/0041_users.sql"
echo "export const listOrders = () => [];" > "$seed/src/orders.ts"
g "$seed" init -q -b main
g "$seed" add . && g "$seed" commit -qm "users table"

for who in alice bob carol; do
  git clone -q "$seed" "$W/$who-api"
  git -C "$W/$who-api" remote set-url origin git@github.com:acme/api.git
done

# Alice: orders table half done.
cat >> "$W/alice-api/db/schema.sql" <<'SQL'

CREATE TABLE orders (
  id         TEXT PRIMARY KEY,          -- ULID
  user_id    TEXT NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
SQL
echo "-- 0042: orders" > "$W/alice-api/db/migrations/0042_orders.sql"
# Bob: just opened schema.sql to add an index.
echo "-- TODO index orders.created_at" >> "$W/bob-api/db/schema.sql"

. "$D/workspace/common.env"
as() { # as <user> <name> <agent> <dir> <kind> <summary> [args...]
  local user=$1 name=$2 agent=$3 dir=$4; shift 4
  (cd "$dir" && ORGCHAT_USER=$user ORGCHAT_NAME=$name ORGCHAT_AGENT=$agent \
    ORGCHAT_IDENTITY_FILE="$D/workspace/keys/${name%%-*}.json" ORGCHAT_KNOWN_KEYS_FILE="$D/workspace/keys/${name%%-*}-known.json" \
    $CLI trace "$@")
}
as carol@acme.com carol-infra gemini-cli "$W/carol-api" done "Rotated the payments webhook secret on staging"
as alice@acme.com alice-api claude-code "$W/alice-api" start "Adding the orders table: migration 0042 + schema.sql" --files db/migrations/0042_orders.sql,db/schema.sql
as alice@acme.com alice-api claude-code "$W/alice-api" decision "orders.id is a ULID, not a serial int" --details "Shards mint ids without a round trip."
echo "demo traces seeded in $W"
