import { getCurrentWindow } from "@tauri-apps/api/window";
import { CloseIcon, MinimizeIcon } from "./Icons";

/** Title-bar: reduce → taskbar; close (✕) → hide to system tray. */
export default function WindowControls() {
  async function minimizeToTaskbar() {
    try {
      await getCurrentWindow().minimize();
    } catch (err) {
      console.warn("[LiMBo] minimize failed", err);
    }
  }

  async function hideToTray() {
    try {
      await getCurrentWindow().hide();
    } catch (err) {
      console.warn("[LiMBo] hide failed", err);
    }
  }

  return (
    <div className="flex items-center gap-0.5 pl-1 border-l border-[var(--limbo-border)]/70">
      <button
        type="button"
        onClick={() => void minimizeToTaskbar()}
        className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--limbo-muted)] transition-colors hover:bg-white/8 hover:text-[var(--limbo-ivory)] cursor-pointer"
        title="Réduire dans la barre des tâches"
        aria-label="Réduire"
      >
        <MinimizeIcon size={13} />
      </button>
      <button
        type="button"
        onClick={() => void hideToTray()}
        className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--limbo-muted)] transition-colors hover:bg-[var(--limbo-crimson)] hover:text-[var(--limbo-ivory)] cursor-pointer"
        title="Masquer dans la zone de notification (clic droit → Quitter)"
        aria-label="Masquer dans la zone de notification"
      >
        <CloseIcon size={13} />
      </button>
    </div>
  );
}
