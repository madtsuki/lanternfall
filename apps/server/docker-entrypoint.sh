#!/bin/sh
# Starts the relay as the unprivileged `node` user. Hosts like Railway mount volumes owned by root, so when we start as
# root we first hand the log folder (and its subfolders) to `node`, then drop privileges.
set -e
LOG_DIR="${LOG_DIR:-/data}"
if [ "$(id -u)" = "0" ]; then
  mkdir -p "$LOG_DIR/matches" "$LOG_DIR/reports" "$LOG_DIR/uploads"
  # -h: never follow a link someone left in the volume
  chown -h node:node "$LOG_DIR" "$LOG_DIR/matches" "$LOG_DIR/reports" "$LOG_DIR/uploads" || echo "[entrypoint] could not chown $LOG_DIR; logs may not be saved"
  exec setpriv --reuid=node --regid=node --init-groups -- node /app/relay.mjs "$@"
fi
exec node /app/relay.mjs "$@"
