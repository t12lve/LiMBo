import { useEffect, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import SettingsDrawer from "./SettingsDrawer";
import WindowControls from "./WindowControls";
import ExtensionModal from "./ExtensionModal";
import BridgeStatusBanner from "./BridgeStatusBanner";
import { FolderOpenIcon, PuzzleIcon, SettingsIcon, SteppingDiscIcon } from "./Icons";

type Props = {
  children: ReactNode;
  activeCount?: number;
};

export default function AppShell({ children, activeCount = 0 }: Props) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [extensionOpen, setExtensionOpen] = useState(false);
  const [outputDir, setOutputDir] = useState<string>("");

  const refreshOutputDir = () => {
    void invoke<{ output_dir: string | null }>("get_app_config")
      .then((cfg) => setOutputDir(cfg.output_dir ?? ""))
      .catch(() => {});
  };

  useEffect(() => {
    refreshOutputDir();
  }, []);

  const handleOpenFolder = () => {
    void invoke("open_output_dir").catch(() => {});
  };

  return (
    <div className="relative flex h-screen w-screen flex-col overflow-hidden bg-[var(--limbo-bg)] text-[var(--limbo-ivory)]">
      {/* Subtle ambient crimson depth */}
      <div
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            "radial-gradient(circle at 12% 115%, rgba(158,28,56,0.22), transparent 52%), linear-gradient(170deg,#16090e 0%,#0c0608 55%,#14090e 100%)",
        }}
      />

      {/* Frameless custom titlebar */}
      <header
        className="relative z-10 flex h-11 shrink-0 items-center justify-between border-b border-[var(--limbo-border)] bg-[var(--limbo-panel)]/95 pl-3 pr-1.5"
        data-tauri-drag-region
      >
        <div className="flex items-center gap-2" data-tauri-drag-region>
          <SteppingDiscIcon size={20} />
          <span
            className="text-[13px] font-bold tracking-[0.16em] text-[var(--limbo-gold)]"
            data-tauri-drag-region
          >
            LIMBO
          </span>
          {activeCount > 0 && (
            <span className="ml-1 inline-flex items-center gap-1.5 rounded-full border border-[var(--limbo-gold)]/35 bg-[var(--limbo-gold-soft)] px-2 py-0.5 text-[10px] font-semibold tabular-nums text-[var(--limbo-gold)]">
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--limbo-gold)]" />
              {activeCount} en cours
            </span>
          )}
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={handleOpenFolder}
            className="flex h-7 w-7 items-center justify-center rounded-md border border-transparent text-[var(--limbo-ivory-soft)] transition-colors hover:border-[var(--limbo-border-strong)] hover:bg-[var(--limbo-surface-elevated)] hover:text-[var(--limbo-gold)] cursor-pointer"
            title={outputDir ? `Ouvrir ${outputDir}` : "Ouvrir le dossier de téléchargement"}
            aria-label="Ouvrir le dossier de téléchargement"
          >
            <FolderOpenIcon size={15} />
          </button>
          <button
            type="button"
            onClick={() => setExtensionOpen(true)}
            className="flex h-7 w-7 items-center justify-center rounded-md border border-transparent text-[var(--limbo-ivory-soft)] transition-colors hover:border-[var(--limbo-border-strong)] hover:bg-[var(--limbo-surface-elevated)] hover:text-[var(--limbo-gold)] cursor-pointer"
            title="Extensions navigateur & Premiere Pro"
            aria-label="Extensions navigateur et Premiere Pro"
          >
            <PuzzleIcon size={15} />
          </button>
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="flex h-7 w-7 items-center justify-center rounded-md border border-transparent text-[var(--limbo-gold)] transition-colors hover:border-[var(--limbo-gold)]/45 hover:bg-[var(--limbo-gold-soft)] cursor-pointer"
            title="Réglages"
            aria-label="Ouvrir les réglages"
          >
            <SettingsIcon size={15} />
          </button>
          <WindowControls />
        </div>
      </header>

      <BridgeStatusBanner />

      <main className="relative z-10 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-3.5 py-3.5">
        {children}
      </main>

      {/* Functional status footer */}
      <footer className="relative z-10 flex h-8 shrink-0 items-center justify-between gap-2 border-t border-[var(--limbo-border)]/70 bg-[var(--limbo-panel)]/80 px-3.5 text-[10px] text-[var(--limbo-muted)]">
        <button
          type="button"
          onClick={handleOpenFolder}
          className="flex min-w-0 items-center gap-1.5 truncate text-left transition-colors hover:text-[var(--limbo-gold)] cursor-pointer"
          title={outputDir ? `Ouvrir dans l'Explorateur : ${outputDir}` : "Dossier de téléchargement"}
        >
          <FolderOpenIcon size={12} className="shrink-0 opacity-80" />
          <span className="truncate">{outputDir || "Dossier non défini"}</span>
        </button>
        <span className="shrink-0 font-medium tracking-[0.12em] uppercase opacity-75">
          v0.3.6
        </span>
      </footer>

      <SettingsDrawer
        open={settingsOpen}
        onClose={() => {
          setSettingsOpen(false);
          refreshOutputDir();
        }}
        onOpenExtensions={() => {
          setSettingsOpen(false);
          setExtensionOpen(true);
        }}
      />
      <ExtensionModal isOpen={extensionOpen} onClose={() => setExtensionOpen(false)} />
    </div>
  );
}
