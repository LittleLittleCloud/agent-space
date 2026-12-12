/**
 * The one-line installers behind `curl -fsSL <site>/connector/install.sh | sh -s -- <args>` and
 * `& ([scriptblock]::Create((irm <site>/connector/install.ps1))) <args>`: they download the
 * connector for this computer into ~/.agent-space/bin from <site>/connector/download/<target>
 * and run it with the arguments (usually `pair …`).
 */

export const installSh = (base: string) => `#!/bin/sh
# Agent Space connector installer (macOS, Linux).
set -eu
case "$(uname -s)" in
  Darwin) os=osx ;;
  Linux) os=linux ;;
  *) echo "Unsupported system: $(uname -s). On Windows, use the PowerShell command from the space page." >&2; exit 1 ;;
esac
case "$(uname -m)" in
  x86_64|amd64) arch=x64 ;;
  arm64|aarch64) arch=arm64 ;;
  *) echo "Unsupported processor: $(uname -m)" >&2; exit 1 ;;
esac
dir="\${AGENT_SPACE_HOME:-$HOME/.agent-space}/bin"
mkdir -p "$dir"
bin="$dir/msc"
tmp="$bin.download"
url="${base}/connector/download/$os-$arch"
echo "Downloading the Agent Space connector ($os-$arch)..."
if command -v curl >/dev/null 2>&1; then
  curl -fSL --progress-bar -o "$tmp" "$url"
else
  wget -q -O "$tmp" "$url"
fi
chmod 755 "$tmp"
if [ "$os" = osx ]; then xattr -d com.apple.quarantine "$tmp" 2>/dev/null || true; fi
mv -f "$tmp" "$bin"
echo "Installed $bin"
# Make \`msc\` a command: link it from ~/.local/bin when that is on PATH, else say how.
case ":$PATH:" in
  *":$dir:"*) ;;
  *":$HOME/.local/bin:"*) mkdir -p "$HOME/.local/bin" && ln -sf "$bin" "$HOME/.local/bin/msc" && echo "Linked $HOME/.local/bin/msc" ;;
  *) echo "To run it as msc, add this line to ~/.zshrc or ~/.bashrc: export PATH=$dir:\\$PATH" ;;
esac
if [ "$#" -gt 0 ]; then
  # Piped into sh, stdin is this script: give the connector the terminal when there is one.
  if (: </dev/tty) 2>/dev/null; then exec "$bin" "$@" </dev/tty; fi
  exec "$bin" "$@"
fi
echo "Run it: msc (or $bin)"
`;

export const installPs1 = (base: string) => `# Agent Space connector installer (Windows).
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }
$root = if ($env:AGENT_SPACE_HOME) { $env:AGENT_SPACE_HOME } else { Join-Path $HOME '.agent-space' }
$dir = Join-Path $root 'bin'
New-Item -ItemType Directory -Force -Path $dir | Out-Null
$exe = Join-Path $dir 'msc.exe'
$tmp = "$exe.download"
Write-Host "Downloading the Agent Space connector (win-$arch)..."
Invoke-WebRequest -UseBasicParsing -Uri "${base}/connector/download/win-$arch" -OutFile $tmp
Unblock-File $tmp
# The running connector locks its exe; then run the download, which replaces it when it installs.
try { Move-Item -Force $tmp $exe; $run = $exe } catch { $run = $tmp }
Write-Host "Installed $exe"
# Make \`msc\` a command in new terminals: add the folder to the user's PATH once.
$userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
if (-not (($userPath -split ';') -contains $dir)) {
  [Environment]::SetEnvironmentVariable('Path', ((@($userPath, $dir) | Where-Object { $_ }) -join ';'), 'User')
  Write-Host "Added $dir to your PATH (open a new terminal to use msc)."
}
if ($args.Count -gt 0) {
  & $run @args
  exit $LASTEXITCODE
}
Write-Host "Run it: msc (or $exe)"
`;
