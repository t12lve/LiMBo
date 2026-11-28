import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { useEffect, useState, type ReactNode } from "react";
import WindowControls from "./WindowControls";
import ExtensionModal from "./ExtensionModal";
import { CheckIcon, FolderOpenIcon, PuzzleIcon, SteppingDiscIcon } from "./Icons";

interface AppConfig {
  token: string;
  output_dir: string | null;
}

interface FirstRunGateProps {
  children: ReactNode;
}

function GateChrome({ children }: { children: ReactNode }) {
  return (
    <main className="relative flex h-screen w-screen flex-col overflow-hidden bg-[var(--limbo-bg)] text-[var(--limbo-ivory)]">
      <div
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            "radial-gradient(circle at 20% 115%, rgba(158,28,56,0.24), transparent 55%), linear-gradient(170deg,#16090e 0%,#0c0608 60%,#14090e 100%)",
        }}
      />
      <div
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
        </div>
        <WindowControls />
      </div>
      <div className="relative z-10 flex flex-1 flex-col items-center justify-center gap-5 p-6 text-center">
        {children}
      </div>
    </main>
  );
}

function FirstRunGate({ children }: FirstRunGateProps) {
  const [outputDir, setOutputDir] = useState<string | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [isPicking, setIsPicking] = useState(false);
  const [showExtensionStep, setShowExtensionStep] = useState(false);
  const [extensionModalOpen, setExtensionModalOpen] = useState(false);

  const loadConfig = async () => {
    setError(null);
    try {
      const config = await invoke<AppConfig>("get_app_config");
      setOutputDir(config.output_dir);
    } catch (e) {
      setError(String(e));
    }
  };

  useEffect(() => {
    void loadConfig();
  }, []);

  const handleChooseFolder = async () => {
    setError(null);
    setIsPicking(true);
    try {
      const selected = await open({ directory: true, multiple: false });
      if (typeof selected === "string") {
        await invoke("set_output_dir", { path: selected });
        setOutputDir(selected);
        setShowExtensionStep(true);
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setIsPicking(false);
    }
  };

  if (error && outputDir === undefined) {
    return (
      <GateChrome>
        <p className="text-xs text-[#fca5a5]">{error}</p>
        <button
          type="button"
          onClick={() => void loadConfig()}
          className="rounded-lg bg-[var(--limbo-gold)] px-4 py-2 text-xs font-bold text-[var(--limbo-bg)] transition-colors hover:bg-[var(--limbo-gold-hover)] cursor-pointer"
        >
          Réessayer
        </button>
      </GateChrome>
    );
  }

  if (outputDir === undefined) {
    return (
      <GateChrome>
        <SteppingDiscIcon size={36} className="opacity-80" />
        <p className="text-xs text-[var(--limbo-muted)]">Initialisation…</p>
      </GateChrome>
    );
  }

  if (outputDir === null) {
    return (
      <GateChrome>
        <SteppingDiscIcon size={44} />
        <div className="space-y-1.5">
          <h1 className="text-xl font-bold tracking-tight text-[var(--limbo-gold)]">
            Bienvenue sur LiMBo
          </h1>
          <p className="max-w-[290px] text-xs leading-relaxed text-[var(--limbo-muted)]">
            Choisissez le dossier où seront enregistrées vos vidéos et pistes audio.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void handleChooseFolder()}
          disabled={isPicking}
          className="inline-flex items-center gap-2 rounded-lg bg-[var(--limbo-gold)] px-5 py-2.5 text-xs font-bold text-[var(--limbo-bg)] transition-colors hover:bg-[var(--limbo-gold-hover)] disabled:opacity-50 cursor-pointer"
        >
          <FolderOpenIcon size={15} />
          {isPicking ? "Sélection…" : "Choisir le dossier"}
        </button>
        {error && <p className="text-xs text-[#fca5a5]">{error}</p>}
      </GateChrome>
    );
  }

  if (showExtensionStep) {
    return (
      <GateChrome>
        <div className="flex h-11 w-11 items-center justify-center rounded-full border border-emerald-700/50 bg-emerald-950/40 text-emerald-400">
          <CheckIcon size={20} />
        </div>
        <div className="space-y-1.5">
          <h1 className="text-lg font-bold text-[var(--limbo-gold)]">Dossier configuré</h1>
          <p className="max-w-[300px] text-xs leading-relaxed text-[var(--limbo-muted)]">
            Activez l’extension LiMBo pour télécharger en 1 clic depuis Chrome, Edge, Brave ou Firefox.
          </p>
        </div>
        <div className="flex w-full max-w-[270px] flex-col gap-2">
          <button
            type="button"
            onClick={() => setExtensionModalOpen(true)}
            className="flex items-center justify-center gap-2 rounded-lg bg-[var(--limbo-gold)] px-4 py-2.5 text-xs font-bold text-[var(--limbo-bg)] transition-colors hover:bg-[var(--limbo-gold-hover)] cursor-pointer"
          >
            <PuzzleIcon size={14} />
            Activer l’extension navigateur
          </button>
          <button
            type="button"
            onClick={() => setShowExtensionStep(false)}
            className="rounded-lg border border-[var(--limbo-border-strong)] px-4 py-2 text-xs font-semibold text-[var(--limbo-ivory-soft)] transition-colors hover:border-[var(--limbo-gold)] hover:text-[var(--limbo-ivory)] cursor-pointer"
          >
            Accéder à LiMBo
          </button>
        </div>
        <ExtensionModal
          isOpen={extensionModalOpen}
          onClose={() => {
            setExtensionModalOpen(false);
            setShowExtensionStep(false);
          }}
        />
      </GateChrome>
    );
  }

  return <>{children}</>;
}

export default FirstRunGate;
