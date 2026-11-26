#!/bin/bash
# Compatible with the Bash 3.2 shipped by macOS.
set -euo pipefail
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
export PATH="$HOME/.vite-plus/bin:$HOME/.local/bin:$HOME/Library/Application Support/vite-plus/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

info() { printf '[T3 Direct MCP] %s\n' "$*"; }
fail() { info "$*" >&2; exit 1; }
readonly_mode=0
skip_install=0
for argument in "$@"; do
  if [ "$argument" = '--help' ]; then
    cat <<'HELP'
T3 Direct MCP — macOS
  bash start-macos.sh --agent-mode       Set up and start the coding-agent tools
  bash start-macos.sh                   Reuse your saved settings
  bash start-macos.sh --pair            Generate a fresh ChatGPT sign-in code
  bash start-macos.sh --check-compatibility --t3-path '/path/to/t3code'
  --tunnel none                        Local access only, without ngrok
  --install-root PATH --t3-path PATH --overlay-path PATH
  --startup-timeout 600 --watch-server --stable-server
  --enable-write --enable-scripts --enable-agent-tools --enable-shell
  --disable-write --disable-scripts --disable-agent-tools --disable-shell
  --read-only --skip-dependency-install --ngrok-url HTTPS_ORIGIN
Keep Terminal open. Ctrl+C stops only services started by this launcher.
HELP
    exit 0
  fi
  case "$argument" in --check-compatibility|--pair) readonly_mode=1 ;; --skip-dependency-install) skip_install=1 ;; esac
done

if [ "$readonly_mode" -eq 1 ]; then
  # Do not install packages or modify shell configuration during a preflight.
  if command -v node >/dev/null 2>&1; then exec node "$script_dir/scripts/macos-launcher.mjs" "$@"; fi
  if command -v vp >/dev/null 2>&1; then exec vp node "$script_dir/scripts/macos-launcher.mjs" "$@"; fi
  fail 'Node.js or Vite+ is required for this command. Run the normal setup first.'
fi

[ "$(uname -s)" = 'Darwin' ] || fail 'This launcher is for macOS. Use start.ps1 on Windows.'

require_brew_tool() {
  local name="$1"
  if command -v "$name" >/dev/null 2>&1; then return; fi
  [ "$skip_install" -eq 0 ] || fail "Missing $name. Install it before using --skip-dependency-install."
  command -v brew >/dev/null 2>&1 || fail "Missing $name. Install Homebrew from https://brew.sh, then rerun this file (or install $name manually)."
  info "Installing $name with Homebrew."
  brew install "$name"
  command -v "$name" >/dev/null 2>&1 || fail "$name is still unavailable. Reopen Terminal and rerun."
}

require_brew_tool git
git --version >/dev/null 2>&1 || fail 'Git is not ready. Run xcode-select --install, finish Apple Command Line Tools setup, then rerun.'
if ! command -v vp >/dev/null 2>&1; then
  [ "$skip_install" -eq 0 ] || fail 'Vite+ is missing. Install it from https://viteplus.dev/guide/global-cli.'
  info 'Installing Vite+ using its official HTTPS installer at https://vite.plus.'
  installer="$(mktemp -t t3-vite-installer.XXXXXX)"
  trap 'rm -f -- "$installer"' EXIT
  curl --fail --silent --show-error --location https://vite.plus -o "$installer"
  bash "$installer"
  rm -f -- "$installer"
  trap - EXIT
  export PATH="$HOME/.vite-plus/bin:$HOME/.local/bin:$HOME/Library/Application Support/vite-plus/bin:$PATH"
fi
command -v vp >/dev/null 2>&1 || fail 'Vite+ was installed but is not on PATH. Reopen Terminal and rerun.'

# A managed runtime avoids dependence on whichever system Node Finder inherited.
exec vp env exec --node 26 node "$script_dir/scripts/macos-launcher.mjs" "$@"
