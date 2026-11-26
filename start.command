#!/bin/bash
# Finder double-click entry point. The whole overlay repository must be present.
set -euo pipefail
script_dir="$(cd -- "$(dirname -- "$0")" && pwd -P)"
cd -- "$script_dir"
exec /bin/bash "$script_dir/start-macos.sh" "$@"
