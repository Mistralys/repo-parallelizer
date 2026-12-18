#!/usr/bin/env bash
# repo-parallelizer — Unix launcher script
# Launches the interactive CLI menu.
# Usage: ./menu.sh [command] [options]
cd "$(dirname "$0")"

# Auto-setup: install dependencies and build if needed
if [ ! -d "node_modules" ]; then
    echo "Installing dependencies..."
    npm install || { echo "npm install failed."; exit 1; }
fi

# Rebuild when dist/ is missing or older than src/ (see scripts/ensure-build.js)
node scripts/ensure-build.js || exit 1

node dist/index.js menu "$@"
