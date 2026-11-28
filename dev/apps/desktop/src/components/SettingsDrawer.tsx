import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import {
  CheckIcon,
  CloseIcon,
  FolderOpenIcon,
  PowerIcon,
  PuzzleIcon,
  VolumeIcon,
} from "./Icons";

type PostQueueAction = "none" | "sleep" | "shutdown" | "force_shutdown";
type DefaultQuality = "best_image" | "best_sound";

type AppConfig = {
  output_dir: string | null;
  sound_on_finish: boolean;
  post_queue_action: PostQueueAction;
  cookies_browser: string;
  default_quality: string;
  launch_at_startup: boolean;
};

type Props = {
  open: boolean;
  onClose: () => void;
  onOpenExtensions?: () => void;
};

function ToggleSwitch({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors cursor-pointer ${
        checked
          ? "border-[var(--limbo-gold)] bg-[var(--limbo-gold)]"
          : "border-[var(--limbo-border-strong)] bg-[var(--limbo-bg)]"
      }`}
    >
      <span
        className={`inline-block h-3.5 w-3.5 rounded-full transition-transform ${
          checked
            ? "translate-x-4 bg-[var(--limbo-bg)]"
            : "translate-x-0.5 bg-[var(--limbo-muted)]"
        }`}
      />
    </button>
  );
}

export default function SettingsDrawer({ open: isOpen, onClose, onOpenExtensions }: Props) {
  const [outputDir, setOutputDir] = useState<string>("");
  const [sound, setSound] = useState(true);
  const [action, setAction] = useState<PostQueueAction>("none");
  const [cookies, setCookies] = useState("auto");
  const [detectedBrowser, setDetectedBrowser] = useState<string | null>(null);
  const [quality, setQuality] = useState<DefaultQuality>("best_image");
  const [startup, setStartup] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    void invoke<AppConfig>("get_app_config").then((cfg) => {
      setOutputDir(cfg.output_dir ?? "");
      setSound(cfg.sound_on_finish ?? true);
      setAction(cfg.post_queue_action ?? "none");
      setCookies(cfg.cookies_browser ?? "auto");
      setQuality(cfg.default_quality === "best_sound" ? "best_sound" : "best_image");
      setStartup(cfg.launch_at_startup ?? false);
    });
    void invoke<string | null>("detect_cookies_browser").then((name) => {
      setDetectedBrowser(name);
    });
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen, onClose]);

  function flashSaved() {
    setSaved(true);
    window.setTimeout(() => setSaved(false), 1400);
  }

  async function persist(next: Record<string, unknown>) {
    const cfg = await invoke<AppConfig>("update_prefs", { prefs: next });
    setSound(cfg.sound_on_finish);
    setAction(cfg.post_queue_action);
    setCookies(cfg.cookies_browser);
    setQuality(cfg.default_quality === "best_sound" ? "best_sound" : "best_image");
    setStartup(cfg.launch_at_startup);
    flashSaved();
  }

  async function pickFolder() {
    const selected = await open({ directory: true, multiple: false });
    if (typeof selected === "string") {
      await invoke("set_output_dir", { path: selected });
      setOutputDir(selected);
      flashSaved();
    }
  }

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-40 flex justify-end limbo-fade-in">
      <button
        type="button"
        className="absolute inset-0 bg-black/65 backdrop-blur-[1px]"
        aria-label="Fermer les réglages"
        onClick={onClose}
      />

      <aside className="limbo-slide-in relative z-50 flex h-full w-[86%] max-w-[345px] flex-col border-l border-[var(--limbo-border-strong)] bg-[var(--limbo-panel)] text-xs text-[var(--limbo-ivory)] shadow-2xl">
        {/* Header */}
        <div className="flex h-11 shrink-0 items-center justify-between border-b border-[var(--limbo-border)] px-4">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold tracking-wide text-[var(--limbo-gold)]">
              Réglages
            </h2>
            {saved && (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-950/80 border border-emerald-700/50 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                <CheckIcon size={10} />
                Enregistré
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--limbo-muted)] transition-colors hover:bg-white/8 hover:text-[var(--limbo-ivory)] cursor-pointer"
            aria-label="Fermer les réglages"
          >
            <CloseIcon size={14} />
          </button>
        </div>

        {/* Scrollable settings body */}
        <div className="flex flex-1 flex-col gap-5 overflow-y-auto p-4">
          {/* Group 1: Downloads */}
          <div className="flex flex-col gap-3">
            <h3 className="text-[10px] font-bold uppercase tracking-[0.14em] text-[var(--limbo-muted)]">
              Téléchargements
            </h3>

            <div className="flex flex-col gap-1.5">
              <span className="text-[11px] font-medium text-[var(--limbo-ivory-soft)]">
                Dossier de destination
              </span>
              <div className="flex gap-1.5">
                <button
                  type="button"
                  onClick={() => void pickFolder()}
                  className="min-w-0 flex-1 truncate rounded-md border border-[var(--limbo-border)] bg-[var(--limbo-surface)] px-2.5 py-1.5 text-left text-[11px] text-[var(--limbo-ivory)] transition-colors hover:border-[var(--limbo-gold)]/70 cursor-pointer"
                  title={outputDir}
                >
                  {outputDir || "Choisir un dossier…"}
                </button>
                <button
                  type="button"
                  onClick={() => void invoke("open_output_dir").catch(() => {})}
                  className="flex shrink-0 items-center justify-center rounded-md border border-[var(--limbo-border)] bg-[var(--limbo-surface)] px-2 text-[var(--limbo-ivory-soft)] transition-colors hover:border-[var(--limbo-gold)]/70 hover:text-[var(--limbo-gold)] cursor-pointer"
                  title="Ouvrir dans l'Explorateur"
                  aria-label="Ouvrir le dossier dans l'Explorateur"
                >
                  <FolderOpenIcon size={14} />
                </button>
              </div>
            </div>

            <label className="flex flex-col gap-1.5">
              <span className="text-[11px] font-medium text-[var(--limbo-ivory-soft)]">
                Qualité par défaut
              </span>
              <select
                value={quality}
                onChange={(e) => {
                  const v = e.target.value as DefaultQuality;
                  setQuality(v);
                  void persist({ defaultQuality: v });
                }}
                className="rounded-md border border-[var(--limbo-border)] bg-[var(--limbo-surface)] px-2.5 py-1.5 text-[11px] text-[var(--limbo-ivory)] focus:border-[var(--limbo-gold)]/70 focus:outline-none cursor-pointer"
              >
                <option value="best_image">Meilleure vidéo + son</option>
                <option value="best_sound">Meilleur son uniquement (MP3)</option>
              </select>
            </label>

            <label className="flex flex-col gap-1.5">
              <span className="text-[11px] font-medium text-[var(--limbo-ivory-soft)]">
                Cookies navigateur (batch Desktop)
              </span>
              <select
                value={cookies}
                onChange={(e) => {
                  setCookies(e.target.value);
                  void persist({ cookiesBrowser: e.target.value });
                }}
                className="rounded-md border border-[var(--limbo-border)] bg-[var(--limbo-surface)] px-2.5 py-1.5 text-[11px] text-[var(--limbo-ivory)] focus:border-[var(--limbo-gold)]/70 focus:outline-none cursor-pointer"
              >
                <option value="auto">
                  Auto
                  {detectedBrowser
                    ? ` (${detectedBrowser.charAt(0).toUpperCase()}${detectedBrowser.slice(1)})`
                    : ""}
                </option>
                <option value="vivaldi">Vivaldi</option>
                <option value="chrome">Chrome</option>
                <option value="edge">Edge</option>
                <option value="brave">Brave</option>
                <option value="opera">Opera</option>
                <option value="firefox">Firefox</option>
                <option value="none">Aucun</option>
              </select>
              <span className="text-[10px] leading-snug text-[var(--limbo-muted)]">
                Pour les sites connectés avec navigateur ouvert, l’extension transmet ses cookies directement.
              </span>
            </label>
          </div>

          <hr className="border-[var(--limbo-border)]/70" />

          {/* Group 2: Automation */}
          <div className="flex flex-col gap-3">
            <h3 className="text-[10px] font-bold uppercase tracking-[0.14em] text-[var(--limbo-muted)]">
              Fin de file
            </h3>

            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="text-[11px] font-medium text-[var(--limbo-ivory-soft)]">
                  Son à la fin
                </span>
                <button
                  type="button"
                  onClick={() => void invoke("play_finish_sound").catch(() => {})}
                  className="inline-flex items-center gap-1 rounded border border-[var(--limbo-border)] bg-[var(--limbo-surface)] px-1.5 py-0.5 text-[10px] text-[var(--limbo-muted)] transition-colors hover:border-[var(--limbo-gold)]/60 hover:text-[var(--limbo-gold)] cursor-pointer"
                  title="Tester le bip de fin"
                >
                  <VolumeIcon size={11} />
                  Tester
                </button>
              </div>
              <ToggleSwitch
                checked={sound}
                label="Son à la fin"
                onChange={(checked) => {
                  setSound(checked);
                  void persist({ soundOnFinish: checked });
                }}
              />
            </div>

            <label className="flex flex-col gap-1.5">
              <span className="text-[11px] font-medium text-[var(--limbo-ivory-soft)]">
                Action automatique après la file
              </span>
              <select
                value={action}
                onChange={(e) => {
                  const v = e.target.value as PostQueueAction;
                  setAction(v);
                  void persist({ postQueueAction: v });
                }}
                className="rounded-md border border-[var(--limbo-border)] bg-[var(--limbo-surface)] px-2.5 py-1.5 text-[11px] text-[var(--limbo-ivory)] focus:border-[var(--limbo-gold)]/70 focus:outline-none cursor-pointer"
              >
                <option value="none">Ne rien faire</option>
                <option value="sleep">Mettre le PC en veille</option>
                <option value="shutdown">Éteindre le PC (60 s)</option>
                <option value="force_shutdown">Forcer l’arrêt du PC</option>
              </select>
            </label>
          </div>

          <hr className="border-[var(--limbo-border)]/70" />

          {/* Group 3: System */}
          <div className="flex flex-col gap-2.5">
            <h3 className="text-[10px] font-bold uppercase tracking-[0.14em] text-[var(--limbo-muted)]">
              Système
            </h3>

            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-[var(--limbo-ivory-soft)]">
                Lancer au démarrage Windows
              </span>
              <ToggleSwitch
                checked={startup}
                label="Lancer au démarrage Windows"
                onChange={(checked) => {
                  setStartup(checked);
                  void persist({ launchAtStartup: checked });
                }}
              />
            </div>

            <p className="text-[10px] leading-relaxed text-[var(--limbo-muted)]">
              LiMBo démarre toujours silencieusement dans la zone de notification (près de l’horloge). Un clic sur l’icône affiche ou masque la fenêtre ; clic droit pour quitter.
            </p>
          </div>
        </div>

        {/* Footer actions */}
        <div className="flex shrink-0 flex-col gap-2 border-t border-[var(--limbo-border)] bg-[var(--limbo-bg)]/50 p-3.5">
          {onOpenExtensions && (
            <button
              type="button"
              onClick={onOpenExtensions}
              className="flex items-center justify-center gap-1.5 rounded-lg border border-[var(--limbo-gold)]/45 bg-[var(--limbo-gold-soft)] px-3 py-2 text-xs font-semibold text-[var(--limbo-gold)] transition-colors hover:bg-[var(--limbo-gold)] hover:text-[var(--limbo-bg)] cursor-pointer"
            >
              <PuzzleIcon size={14} />
              Extensions navigateur & Premiere
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              void invoke("quit_app");
            }}
            className="flex items-center justify-center gap-1.5 rounded-lg border border-[var(--limbo-crimson)]/70 px-3 py-1.5 text-xs font-medium text-[var(--limbo-ivory-soft)] transition-colors hover:bg-[var(--limbo-crimson)] hover:text-white cursor-pointer"
          >
            <PowerIcon size={13} />
            Quitter LiMBo
          </button>
        </div>
      </aside>
    </div>
  );
}
