#!/usr/bin/env bash
# Test the actual archive in a disposable user directory with spaces in its name.
set -euo pipefail
cd "$(dirname "$0")/.."
version=$(node -p 'require("./package.json").version')
name="AgentSpaces-Desktop-$version-linux-x64"
root=$(mktemp -d)
trap 'rm -rf -- "$root"' EXIT
export HOME="$root/test user"
export XDG_DATA_HOME="$HOME/.local/share" XDG_CONFIG_HOME="$HOME/.config" XDG_CACHE_HOME="$HOME/.cache"
mkdir -p "$HOME"
tar -xzf "dist/$name.tar.gz" -C "$root"
folder="$root/$name"
worker="$folder/resources/runtime/node"
setup="$folder/resources/app/scripts/install-linux.mjs"
"$worker" "$setup"
installed="$HOME/.local/opt/agentspaces-desktop/$version"
test -x "$installed/agentspaces-desktop"
test -x "$installed/resources/runtime/node"
grep -Fqx "Exec=\"$installed/agentspaces-desktop\"" "$XDG_DATA_HOME/applications/com.agentspaces.desktop.desktop"
if "$worker" "$setup" >"$root/reinstall.log" 2>&1; then
  echo 'Second install should have preserved the existing directory.' >&2
  exit 1
fi
grep -q 'existing installation has been preserved' "$root/reinstall.log"
cmp "$folder/resources/runtime/build-manifest.json" "$installed/resources/runtime/build-manifest.json"

# A native module can load on a new builder but fail on Ubuntu 24.04 (glibc 2.39).
# Inspect each binary we start and the terminal addon before the offline smoke test.
for binary in "$installed/agentspaces-desktop" "$installed/resources/runtime/node" \
  "$installed/resources/app/node_modules/node-pty/build/Release/pty.node"; do
  versions=$(LC_ALL=C readelf --version-info "$binary" | grep -oE 'GLIBC_[0-9]+(\.[0-9]+)+' | sort -Vu)
  if [[ $(printf '%s\n' "$versions" GLIBC_2.39 | sort -V | tail -1) != GLIBC_2.39 ]]; then
    echo "Incompatible with Ubuntu 24.04. $(basename "$binary") requires $(tail -1 <<< "$versions")." >&2
    exit 1
  fi
done
node -e 'require("./scripts/verify-package.cjs")({appOutDir:process.argv[1],electronPlatformName:"linux"}).catch(error=>{console.error(error);process.exit(1)})' "$installed"
echo 'Linux installer, launcher, native dependencies and duplicate-install refusal verified.'
