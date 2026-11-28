import { useState, useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  BookOpenIcon,
  CheckIcon,
  CloseIcon,
  CopyIcon,
  FilmIcon,
  FolderOpenIcon,
  GlobeIcon,
  PuzzleIcon,
} from "./Icons";

interface ExtensionPaths {
  chromium_dir: string;
  firefox_dir: string;
  firefox_xpi: string;
  premiere_dir: string;
  guide_path: string;
}

interface ExtensionModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export default function ExtensionModal({ isOpen, onClose }: ExtensionModalProps) {
  const [activeTab, setActiveTab] = useState<"chromium" | "firefox" | "premiere">("chromium");
  const [paths, setPaths] = useState<ExtensionPaths | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    invoke<ExtensionPaths>("get_extension_paths")
      .then(setPaths)
      .catch((e) => setError(String(e)));

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const copyToClipboard = (text: string, label: string) => {
    navigator.clipboard.writeText(text).then(() => {
      setCopied(label);
      setTimeout(() => setCopied(null), 1800);
    });
  };

  const handleOpenFolder = async (browser: string) => {
    setError(null);
    try {
      await invoke("open_extension_dir", { browser });
    } catch (err) {
      setError(String(err));
    }
  };

  const handleOpenGuide = async () => {
    setError(null);
    try {
      await invoke("open_extension_guide");
    } catch (err) {
      setError(String(err));
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3.5 limbo-fade-in">
      <button
        type="button"
        className="absolute inset-0 bg-black/75 backdrop-blur-[1px]"
        aria-label="Fermer la fenêtre des extensions"
        onClick={onClose}
      />

      <div className="relative z-10 flex max-h-[90vh] w-full max-w-[400px] flex-col overflow-hidden rounded-xl border border-[var(--limbo-border-strong)] bg-[var(--limbo-panel)] text-[var(--limbo-ivory)] shadow-2xl">
        {/* Header */}
        <div className="flex h-11 shrink-0 items-center justify-between border-b border-[var(--limbo-border)] bg-[var(--limbo-bg)]/50 px-4">
          <div className="flex items-center gap-2">
            <PuzzleIcon size={15} className="text-[var(--limbo-gold)]" />
            <h2 className="text-sm font-semibold tracking-wide text-[var(--limbo-gold)]">
              Extensions LiMBo
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--limbo-muted)] transition-colors hover:bg-white/8 hover:text-[var(--limbo-ivory)] cursor-pointer"
            aria-label="Fermer"
          >
            <CloseIcon size={14} />
          </button>
        </div>

        {/* Tab bar */}
        <div className="flex border-b border-[var(--limbo-border)] bg-[var(--limbo-bg)]/30 text-[11px]">
          <button
            type="button"
            onClick={() => setActiveTab("chromium")}
            className={`flex flex-1 items-center justify-center gap-1.5 border-b-2 py-2.5 font-semibold transition-colors cursor-pointer ${
              activeTab === "chromium"
                ? "border-[var(--limbo-gold)] bg-[var(--limbo-surface)] text-[var(--limbo-gold)]"
                : "border-transparent text-[var(--limbo-muted)] hover:text-[var(--limbo-ivory)]"
            }`}
          >
            <GlobeIcon size={13} />
            Chrome / Edge
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("firefox")}
            className={`flex flex-1 items-center justify-center gap-1.5 border-b-2 py-2.5 font-semibold transition-colors cursor-pointer ${
              activeTab === "firefox"
                ? "border-[#ff8c5a] bg-[var(--limbo-surface)] text-[#ff9d70]"
                : "border-transparent text-[var(--limbo-muted)] hover:text-[var(--limbo-ivory)]"
            }`}
          >
            <GlobeIcon size={13} />
            Firefox
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("premiere")}
            className={`flex flex-1 items-center justify-center gap-1.5 border-b-2 py-2.5 font-semibold transition-colors cursor-pointer ${
              activeTab === "premiere"
                ? "border-[#a5a5ff] bg-[var(--limbo-surface)] text-[#b8b8ff]"
                : "border-transparent text-[var(--limbo-muted)] hover:text-[var(--limbo-ivory)]"
            }`}
          >
            <FilmIcon size={13} />
            Premiere Pro
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 space-y-3.5 overflow-y-auto p-4 text-xs">
          {error && (
            <div className="rounded-lg border border-[#7f1d2d] bg-[#2a0c13] p-2.5 text-[11px] text-[#fca5a5]">
              {error}
            </div>
          )}

          {activeTab === "chromium" && (
            <div className="space-y-3.5">
              <p className="text-[11px] leading-relaxed text-[var(--limbo-muted)]">
                Téléchargez en 1 clic depuis Chrome, Edge, Brave, Opera ou Vivaldi.
              </p>

              <div className="space-y-2 rounded-lg border border-[var(--limbo-border)] bg-[var(--limbo-surface)] p-3">
                <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--limbo-muted)]">
                  Dossier de l’extension
                </div>
                <div className="break-all font-mono text-[11px] text-[var(--limbo-gold)] select-all">
                  {paths?.chromium_dir || "Détection en cours…"}
                </div>
                <div className="flex gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => void handleOpenFolder("chromium")}
                    className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-md border border-[var(--limbo-border-strong)] bg-[var(--limbo-surface-elevated)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--limbo-ivory)] transition-colors hover:border-[var(--limbo-gold)] hover:text-[var(--limbo-gold)] cursor-pointer"
                  >
                    <FolderOpenIcon size={13} />
                    Ouvrir dossier
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      paths?.chromium_dir && copyToClipboard(paths.chromium_dir, "cr")
                    }
                    className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-md border border-[var(--limbo-border)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--limbo-ivory-soft)] transition-colors hover:border-[var(--limbo-gold)]/70 hover:text-[var(--limbo-gold)] cursor-pointer"
                  >
                    {copied === "cr" ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
                    {copied === "cr" ? "Copié" : "Copier chemin"}
                  </button>
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold text-[var(--limbo-ivory)]">
                  Installation rapide
                </div>
                <ol className="list-inside list-decimal space-y-1.5 text-[11px] leading-relaxed text-[var(--limbo-muted)]">
                  <li>
                    Ouvrez <code className="font-mono text-[var(--limbo-gold)]">chrome://extensions</code>
                  </li>
                  <li>
                    Activez le <strong className="text-[var(--limbo-ivory)]">Mode développeur</strong> en haut à droite
                  </li>
                  <li>
                    Cliquez sur <strong className="text-[var(--limbo-ivory)]">Charger l’extension non empaquetée</strong> et sélectionnez ce dossier
                  </li>
                </ol>
              </div>
            </div>
          )}

          {activeTab === "firefox" && (
            <div className="space-y-3.5">
              <p className="text-[11px] leading-relaxed text-[var(--limbo-muted)]">
                Téléchargez en 1 clic directement dans Mozilla Firefox.
              </p>

              <div className="space-y-2 rounded-lg border border-[var(--limbo-border)] bg-[var(--limbo-surface)] p-3">
                <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--limbo-muted)]">
                  Dossier add-on Firefox (.xpi)
                </div>
                <div className="break-all font-mono text-[11px] text-[#ff9d70] select-all">
                  {paths?.firefox_dir || "Détection en cours…"}
                </div>
                <div className="flex gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => void handleOpenFolder("firefox")}
                    className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-md border border-[var(--limbo-border-strong)] bg-[var(--limbo-surface-elevated)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--limbo-ivory)] transition-colors hover:border-[#ff8c5a] hover:text-[#ff9d70] cursor-pointer"
                  >
                    <FolderOpenIcon size={13} />
                    Ouvrir dossier
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      paths?.firefox_dir && copyToClipboard(paths.firefox_dir, "ff")
                    }
                    className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-md border border-[var(--limbo-border)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--limbo-ivory-soft)] transition-colors hover:border-[#ff8c5a]/70 hover:text-[#ff9d70] cursor-pointer"
                  >
                    {copied === "ff" ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
                    {copied === "ff" ? "Copié" : "Copier chemin"}
                  </button>
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold text-[var(--limbo-ivory)]">
                  Installation rapide
                </div>
                <ol className="list-inside list-decimal space-y-1.5 text-[11px] leading-relaxed text-[var(--limbo-muted)]">
                  <li>
                    Ouvrez <code className="font-mono text-[#ff9d70]">about:debugging#/runtime/this-firefox</code>
                  </li>
                  <li>
                    Cliquez sur <strong className="text-[var(--limbo-ivory)]">Charger un module temporaire…</strong>
                  </li>
                  <li>
                    Sélectionnez <code className="font-mono text-[var(--limbo-ivory)]">manifest.json</code> ou <code className="font-mono text-[#ff9d70]">LiMBo-firefox.xpi</code>
                  </li>
                </ol>
              </div>
            </div>
          )}

          {activeTab === "premiere" && (
            <div className="space-y-3.5">
              <div className="flex items-center gap-2 rounded-lg border border-emerald-700/50 bg-emerald-950/40 p-2.5 text-[11px] text-emerald-300">
                <CheckIcon size={14} className="shrink-0" />
                <span>Configurée et activée automatiquement par l’installateur.</span>
              </div>

              <p className="text-[11px] leading-relaxed text-[var(--limbo-muted)]">
                Panneau Adobe CEP connecté en direct à LiMBo pour importer vos médias dans le projet ou sur la timeline.
              </p>

              <div className="space-y-2 rounded-lg border border-[var(--limbo-border)] bg-[var(--limbo-surface)] p-3">
                <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--limbo-muted)]">
                  Emplacement Adobe CEP
                </div>
                <div className="break-all font-mono text-[11px] text-[#b8b8ff] select-all">
                  {paths?.premiere_dir || "%APPDATA%\\Adobe\\CEP\\extensions\\LiMBO-premiere"}
                </div>
                <div className="flex gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => void handleOpenFolder("premiere")}
                    className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-md border border-[var(--limbo-border-strong)] bg-[var(--limbo-surface-elevated)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--limbo-ivory)] transition-colors hover:border-[#a5a5ff] hover:text-[#b8b8ff] cursor-pointer"
                  >
                    <FolderOpenIcon size={13} />
                    Ouvrir dossier CEP
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      paths?.premiere_dir && copyToClipboard(paths.premiere_dir, "pr")
                    }
                    className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-md border border-[var(--limbo-border)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--limbo-ivory-soft)] transition-colors hover:border-[#a5a5ff]/70 hover:text-[#b8b8ff] cursor-pointer"
                  >
                    {copied === "pr" ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
                    {copied === "pr" ? "Copié" : "Copier chemin"}
                  </button>
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold text-[var(--limbo-ivory)]">
                  Ouvrir dans Premiere Pro
                </div>
                <ol className="list-inside list-decimal space-y-1.5 text-[11px] leading-relaxed text-[var(--limbo-muted)]">
                  <li>
                    Lancez ou redémarrez <strong className="text-[var(--limbo-ivory)]">Adobe Premiere Pro</strong>
                  </li>
                  <li>Ouvrez un projet vidéo</li>
                  <li>
                    Allez dans <strong className="text-[var(--limbo-gold)]">Fenêtre → Extensions → LiMBO-premiere</strong>
                  </li>
                </ol>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="shrink-0 border-t border-[var(--limbo-border)] bg-[var(--limbo-bg)]/50 p-3.5">
          <button
            type="button"
            onClick={() => void handleOpenGuide()}
            className="flex w-full items-center justify-center gap-2 rounded-lg bg-[var(--limbo-gold)] px-3 py-2 text-xs font-bold text-[var(--limbo-bg)] transition-colors hover:bg-[var(--limbo-gold-hover)] cursor-pointer"
          >
            <BookOpenIcon size={14} />
            Ouvrir le guide visuel pas-à-pas
          </button>
        </div>
      </div>
    </div>
  );
}
