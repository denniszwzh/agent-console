#!/usr/bin/env bash
# Agent Console workstation install for Ubuntu (and WSL).
#
# Run it from a clone of the repository:
#
#   ./scripts/install.sh [--skip-install] [setup options]
#
# It checks Node.js 22.12+, npm and Git, runs "npm install" in the repository, makes the agent-console command
# available, then runs "agent-console setup" with the remaining options, for example --yes, --no-hooks,
# --no-remote, --host <name>, --remote-port <n>, --no-autostart. --skip-install skips the npm steps and the
# command link, and only runs setup. A lone "--" is ignored.
#
# Making agent-console available never uses sudo and never edits npm settings, ~/.npmrc or shell profiles:
# - If the global npm folders are writable (for example Node.js from nvm), "npm install -g ." is used.
# - Otherwise (for example Node.js from apt or NodeSource) ~/.local/bin/agent-console is linked to
#   dist/cli/main.js.
#
# Exit code: the exit code of setup, or 1 when a check or an install step fails.
# Test hook: with AC_INSTALL_DRY_RUN=1 the script prints the parsed arguments and exits 0.
set -euo pipefail

skip_install=false
setup_args=()
for arg in "$@"; do
  case "$arg" in
    --) ;;
    --skip-install) skip_install=true ;;
    *) setup_args+=("$arg") ;;
  esac
done

# "${setup_args[@]+...}" keeps an empty array working under set -u in older bash versions.
if [ "${AC_INSTALL_DRY_RUN:-}" = "1" ]; then
  echo "skip-install=$skip_install"
  echo "setup-args=${setup_args[*]+${setup_args[*]}}"
  exit 0
fi

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
main="$repo/dist/cli/main.js"

is_wsl=false
if [ -n "${WSL_DISTRO_NAME:-}" ] || grep -qi microsoft /proc/version 2>/dev/null; then
  is_wsl=true
fi
if [ "$is_wsl" = true ]; then
  case "$repo" in
    /mnt/*) echo "Warning: the repository is on a Windows drive ($repo). It is slow from WSL, and node_modules built here and on Windows overwrite each other. A clone in the Linux file system (for example ~/agent-console) is safer." >&2 ;;
  esac
fi

# In WSL, Windows programs under /mnt/ may be found on PATH; they do not count.
linux_command() {
  local found
  found="$(command -v "$1" 2>/dev/null)" || return 1
  if [ "$is_wsl" = true ]; then
    case "$found" in /mnt/*) return 1 ;; esac
  fi
  return 0
}

node_help="Install Node.js 22.12 or newer with nvm (https://github.com/nvm-sh/nvm) or NodeSource (https://github.com/nodesource/distributions); see also https://nodejs.org/"
missing=false
if ! linux_command node; then
  echo "Node.js was not found. $node_help"
  missing=true
else
  node_version="$(node -p 'process.versions.node' 2>/dev/null || true)"
  node_major="${node_version%%.*}"
  node_minor="${node_version#*.}"
  node_minor="${node_minor%%.*}"
  case "$node_major.$node_minor" in
    .* | *. | *[!0-9.]*)
      echo "Could not read the Node.js version (\"node -p process.versions.node\" failed)."
      missing=true
      ;;
    *)
      if [ "$node_major" -lt 22 ] || { [ "$node_major" -eq 22 ] && [ "$node_minor" -lt 12 ]; }; then
        echo "Node.js $node_version is too old. $node_help"
        missing=true
      fi
      ;;
  esac
fi
if ! linux_command npm; then
  echo "npm was not found. It is installed together with Node.js; see https://nodejs.org/"
  missing=true
fi
if ! linux_command git; then
  echo "Git was not found. Install it with \"sudo apt install git\" or see https://git-scm.com/"
  missing=true
fi
if [ "$missing" = true ]; then
  exit 1
fi
if ! command -v claude >/dev/null 2>&1 && ! command -v codex >/dev/null 2>&1; then
  echo "Warning: neither claude (Claude Code) nor codex (Codex CLI) was found on PATH. Agent Console works with their sessions; install at least one of them." >&2
fi

# A folder counts as writable when it is, or when it does not exist yet and its parent is.
writable_dir() {
  if [ -e "$1" ]; then
    [ -d "$1" ] && [ -w "$1" ]
  else
    [ -w "$(dirname "$1")" ]
  fi
}

if [ "$skip_install" = false ]; then
  cd "$repo"
  echo "Running npm install ..."
  if ! npm install; then
    echo "Step failed: npm install."
    exit 1
  fi

  if ! npm_prefix="$(npm prefix -g)"; then
    echo "Step failed: npm prefix -g."
    exit 1
  fi
  if writable_dir "$npm_prefix/lib/node_modules" && writable_dir "$npm_prefix/bin"; then
    echo "Running npm install -g . ..."
    if ! npm install -g .; then
      echo "Step failed: npm install -g ."
      exit 1
    fi
  else
    bin_dir="$HOME/.local/bin"
    link="$bin_dir/agent-console"
    echo "The global npm folders under $npm_prefix are not writable; linking $link instead (no sudo)."
    if ! mkdir -p "$bin_dir" || ! chmod +x "$main"; then
      echo "Step failed: preparing $link."
      exit 1
    fi
    if [ -L "$link" ] || [ ! -e "$link" ]; then
      if ! ln -sfn "$main" "$link"; then
        echo "Step failed: ln -sfn $main $link"
        exit 1
      fi
      echo "Linked $link -> $main"
    else
      echo "$link already exists and is not a symbolic link, so it was left unchanged. Remove it and run this script again to link it, or run: node \"$main\""
    fi
    case ":$PATH:" in
      *":$bin_dir:"*) ;;
      *) echo "Note: $bin_dir is not on PATH yet. On Ubuntu, ~/.profile adds it the next time you log in. Until then run $link" ;;
    esac
  fi
fi

if [ ! -f "$main" ]; then
  echo "$main was not found. Run this script without --skip-install to build it."
  exit 1
fi

exec node "$main" setup "${setup_args[@]+"${setup_args[@]}"}"
