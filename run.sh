#!/usr/bin/env bash
# Starts the Vite dev server. Installs dependencies first if node_modules is missing.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

if [ ! -d node_modules ]; then
    npm install
fi

npm run dev
