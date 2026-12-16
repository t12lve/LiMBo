// Builds the pure native Rust desktop app in release mode (`cargo build --release`) and
// packages the standalone NSIS installer (`prod/desktop/LiMBo-Installer.exe`) via `makensis`.
//
// Usage: node scripts/build-desktop.mjs (from `dev/`, or via `pnpm build`)

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir, platform } from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const repo = path.resolve(root, "..");
const desktopDir = path.join(root, "apps", "desktop");
const srcTauriDir = path.join(desktopDir, "src-tauri");
const out = path.join(repo, "prod", "desktop");

// 1. Terminate running limbo-desktop instances so files are not locked
if (platform() === "win32") {
  try {
    spawnSync("taskkill", ["/F", "/IM", "limbo-desktop.exe"], { stdio: "ignore" });
  } catch {}
}

const cargoTargetDir =
  platform() === "win32"
    ? path.join(process.env.LOCALAPPDATA ?? path.join(homedir(), "AppData", "Local"), "limbo-desktop-cargo-target")
    : path.join(desktopDir, "src-tauri", "target");

// 2. Build pure native Rust release binary
console.log("[build-desktop] Compiling native Rust binary...");
const cargoRes = spawnSync("cargo", ["build", "--release"], {
  cwd: srcTauriDir,
  stdio: "inherit",
  env: { ...process.env, CARGO_TARGET_DIR: cargoTargetDir },
});
if (cargoRes.status !== 0) {
  console.error("build-desktop: `cargo build --release` failed");
  process.exit(cargoRes.status ?? 1);
}

const releaseDir = path.join(cargoTargetDir, "release");
const exePath = path.join(releaseDir, "limbo-desktop.exe");
if (!existsSync(exePath)) {
  console.error(`build-desktop: binary not found at ${exePath}`);
  process.exit(1);
}

try {
  rmSync(out, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  mkdirSync(out, { recursive: true });
} catch (e) {
  if (e.code === "EPERM" || e.code === "EBUSY") {
    console.warn("build-desktop: prod/desktop est verrouillé.");
  } else {
    throw e;
  }
}

// 3. Locate makensis.exe
function findMakensis() {
  const localAppData = process.env.LOCALAPPDATA ?? path.join(homedir(), "AppData", "Local");
  const candidates = [
    path.join(localAppData, "tauri", "NSIS", "makensis.exe"),
    path.join(localAppData, "tauri", "NSIS-3.13", "makensis.exe"),
    "C:\\Program Files (x86)\\NSIS\\makensis.exe",
    "C:\\Program Files\\NSIS\\makensis.exe",
  ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return "makensis.exe";
}

const pkg = JSON.parse(readFileSync(path.join(desktopDir, "package.json"), "utf-8"));
const ytdlpPath = path.join(repo, "prod", "bin", "yt-dlp.exe");
const ffmpegPath = path.join(repo, "prod", "bin", "ffmpeg.exe");
const extCrPath = path.join(repo, "prod", "extension");
const extFfPath = path.join(repo, "prod", "firefox");
const extPremierePath = path.join(repo, "prod", "premiere");
const guidePath = path.join(root, "apps", "extension", "install-instructions.html");
const iconPath = path.join(srcTauriDir, "icons", "icon.ico");
const outInstaller = path.join(out, "LiMBo-Installer.exe");

const nsiScript = `!include "MUI2.nsh"
!include "LogicLib.nsh"

Name "LiMBo ${pkg.version}"
OutFile "${outInstaller}"
InstallDir "$PROGRAMFILES64\\LiMBo"
InstallDirRegKey HKLM "Software\\LiMBo" "InstallDir"
RequestExecutionLevel admin
Unicode True

!define MUI_ICON "${iconPath}"
!define MUI_UNICON "${iconPath}"
!define MUI_ABORTWARNING

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "French"

Section "LiMBo" SecMain
  SetOutPath "$INSTDIR"

  ; Stop any running instance before replacing files
  nsExec::ExecToLog 'taskkill /F /IM limbo-desktop.exe'

  File "${exePath}"
  File /nonfatal "${ytdlpPath}"
  File /nonfatal "${ffmpegPath}"

  SetOutPath "$INSTDIR\\extension\\chrome"
  File /nonfatal /r "${extCrPath}\\*.*"

  SetOutPath "$INSTDIR\\extension\\firefox"
  File /nonfatal /r "${extFfPath}\\*.*"

  SetOutPath "$INSTDIR\\extension\\premiere"
  File /nonfatal /r "${extPremierePath}\\*.*"

  SetOutPath "$INSTDIR\\extension"
  File /nonfatal "${guidePath}"

  ; Deep link limbo://
  WriteRegStr HKCU "Software\\Classes\\limbo" "" "URL:LiMBo Protocol"
  WriteRegStr HKCU "Software\\Classes\\limbo" "URL Protocol" ""
  WriteRegStr HKCU "Software\\Classes\\limbo\\shell\\open\\command" "" '"$INSTDIR\\limbo-desktop.exe" "%1"'

  ; Launch at Windows startup silently in tray
  WriteRegStr HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Run" "LiMBo" '"$INSTDIR\\limbo-desktop.exe" --minimized'

  ; Shortcuts
  CreateDirectory "$SMPROGRAMS\\LiMBo"
  CreateShortcut "$SMPROGRAMS\\LiMBo\\LiMBo.lnk" "$INSTDIR\\limbo-desktop.exe" "--show"
  CreateShortcut "$SMPROGRAMS\\LiMBo\\Désinstaller LiMBo.lnk" "$INSTDIR\\Uninstall.exe"
  CreateShortcut "$DESKTOP\\LiMBo.lnk" "$INSTDIR\\limbo-desktop.exe" "--show"

  WriteRegStr HKLM "Software\\LiMBo" "InstallDir" "$INSTDIR"
  WriteUninstaller "$INSTDIR\\Uninstall.exe"

  ; Launch silently in tray after silent auto-update, or show guide prompt on interactive install
  \${If} \${Silent}
    Exec '"$INSTDIR\\limbo-desktop.exe" --minimized'
  \${Else}
    Exec '"$INSTDIR\\limbo-desktop.exe" --show'
  \${EndIf}
SectionEnd

Section "Uninstall"
  nsExec::ExecToLog 'taskkill /F /IM limbo-desktop.exe'
  DeleteRegValue HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Run" "LiMBo"
  DeleteRegKey HKCU "Software\\Classes\\limbo"
  DeleteRegKey HKLM "Software\\LiMBo"

  Delete "$DESKTOP\\LiMBo.lnk"
  RMDir /r "$SMPROGRAMS\\LiMBo"
  RMDir /r "$INSTDIR\\extension"
  Delete "$INSTDIR\\limbo-desktop.exe"
  Delete "$INSTDIR\\yt-dlp.exe"
  Delete "$INSTDIR\\ffmpeg.exe"
  Delete "$INSTDIR\\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
`;

const nsiPath = path.join(cargoTargetDir, "limbo-installer.nsi");
writeFileSync(nsiPath, nsiScript, "utf-8");

const makensis = findMakensis();
console.log(`[build-desktop] Packaging NSIS installer with ${makensis}...`);
const nsisRes = spawnSync(makensis, ["/INPUTCHARSET", "UTF8", nsiPath], {
  stdio: "inherit",
});
if (nsisRes.status !== 0 || !existsSync(outInstaller)) {
  console.error("build-desktop: makensis failed");
  process.exit(nsisRes.status ?? 1);
}

console.log(`[build-desktop] Installeur natif Rust prêt : ${outInstaller}`);
