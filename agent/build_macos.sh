#!/usr/bin/env bash
# Builds the macOS agent: PyInstaller folder build + .pkg installer for THIS Mac's CPU
# (arm64 on Apple silicon, x86_64 on Intel). Build on each architecture you need to support.
# Needs: Python 3.12 (python.org installer or `brew install python@3.12`), Xcode command line tools.
# Optional signing: MACOS_APP_SIGN_ID="Developer ID Application: ..." MACOS_PKG_SIGN_ID="Developer ID Installer: ..."
set -euo pipefail
cd "$(dirname "$0")"

VERSION=$(tr -d '[:space:]' < VERSION)
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "agent/VERSION must look like 1.2.3" >&2; exit 1; }
ARCH=$(uname -m)
PY=${PYTHON:-python3.12}
command -v "$PY" >/dev/null || { echo "$PY not found (install Python 3.12)" >&2; exit 1; }

rm -rf build dist .venv-mac
"$PY" -m venv .venv-mac
.venv-mac/bin/python -m pip install --upgrade pip --quiet
.venv-mac/bin/python -m pip install --quiet -r requirements-macos.txt -r requirements-build.txt

mkdir -p build
cp ../src/docs/macos-agent.py build/monisys_platform_agent.py

.venv-mac/bin/python -m PyInstaller --noconfirm --clean --onedir \
  --name monisys-agent \
  --paths build \
  --hidden-import monisys_platform_agent \
  --collect-submodules watchdog.observers \
  --osx-bundle-identifier com.monisys.agent \
  --distpath dist --workpath build/pyi --specpath build \
  launcher.py

./dist/monisys-agent/monisys-agent --version

if [ -n "${MACOS_APP_SIGN_ID:-}" ]; then
  codesign --force --deep --options runtime --timestamp --sign "$MACOS_APP_SIGN_ID" dist/monisys-agent/monisys-agent
fi

# ---- pkg payload
ROOT=build/pkgroot
INSTALL_DIR="$ROOT/Library/Application Support/MoniSys/agent"
mkdir -p "$INSTALL_DIR" "$ROOT/Library/LaunchAgents"
cp -R dist/monisys-agent/. "$INSTALL_DIR/"
cp macos/com.monisys.agent.plist "$ROOT/Library/LaunchAgents/"
chmod 644 "$ROOT/Library/LaunchAgents/com.monisys.agent.plist"
chmod +x macos/scripts/preinstall macos/scripts/postinstall

PKG=dist/MoniSysAgent-$VERSION-$ARCH.pkg
pkgbuild --root "$ROOT" --scripts macos/scripts --identifier com.monisys.agent \
  --version "$VERSION" --install-location / build/component.pkg
if [ -n "${MACOS_PKG_SIGN_ID:-}" ]; then
  productbuild --package build/component.pkg --sign "$MACOS_PKG_SIGN_ID" "$PKG"
else
  productbuild --package build/component.pkg "$PKG"
fi
echo "Installer: agent/$PKG"
