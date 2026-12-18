#!/bin/sh
# PD4ML + Jodit: installs the npm packages, then checks Java, PD4ML and the fonts.
set -e
cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js was not found. Install Node.js 18 or newer (https://nodejs.org) and run this again."
  exit 1
fi
if [ ! -d node_modules/express ]; then
  echo "Installing the npm packages ..."
  npm install --omit=dev
fi
exec node scripts/setup.js "$@"
