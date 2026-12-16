import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { identifyStreamHost, normalizeEmbedUrl } from "@limbo/shared";
import { ClipboardIcon, CloseIcon, DownloadIcon, LinkIcon } from "./Icons";

type VideoRes = "best" | "2160" | "1440" | "1080" | "720" | "480";
type VideoFmt = "best" | "mp4" | "webm";
type OutputMode = "combo" | "video" | "audio";

type PendingItem = {
  id: string;
  url: string;
  selected: boolean;
  mode: OutputMode;
  videoRes: VideoRes;
  videoFmt: VideoFmt;
};

function buildFormatId(item: PendingItem): string {
  if (item.mode === "audio") {
    return "ba/b";
  }

  const height =
    item.videoRes === "best" ? null : Number.parseInt(item.videoRes, 10);

  if (item.mode === "video") {
    if (height) {
      return item.videoFmt === "best"
        ? `bv*[height<=${height}]/bv*`
        : `bv*[height<=${height}][ext=${item.videoFmt}]/bv*[height<=${height}]/bv*`;
    }
    return item.videoFmt === "best" ? "bv*" : `bv*[ext=${item.videoFmt}]/bv*`;
  }

  if (height) {
    return `bv*[height<=${height}]+ba/b`;
  }
  return "bv*+ba/b";
}

function newItem(url: string, soundOnlyDefault: boolean): PendingItem {
  return {
    id: crypto.randomUUID(),
    url,
    selected: true,
    mode: soundOnlyDefault ? "audio" : "combo",
    videoRes: "best",
    videoFmt: "mp4",
  };
}

function formatDisplayUrl(raw: string): string {
  return raw.replace(/^https?:\/\/(www\.)?/i, "");
}

export default function UrlBatch() {
  const [paste, setPaste] = useState("");
  const [items, setItems] = useState<PendingItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [soundOnlyDefault, setSoundOnlyDefault] = useState(false);

  useEffect(() => {
    void invoke<{ default_quality?: string }>("get_app_config").then((cfg) => {
      setSoundOnlyDefault(cfg.default_quality === "best_sound");
    });
  }, []);

  const selected = useMemo(() => items.filter((i) => i.selected), [items]);

  function ingestPaste(raw: string) {
    const trimmed = raw.trim();
    if (!trimmed) return;

    const urls = trimmed
      .split(/[\r\n\s]+/)
      .map((s) => s.trim())
      .filter((s) => /^https?:\/\//i.test(s))
      .map((s) => normalizeEmbedUrl(s));

    if (urls.length === 0) {
      setError("Aucun lien http(s) valide détecté.");
      setMessage(null);
      return;
    }

    setItems((prev) => {
      const existing = new Set(prev.map((p) => p.url));
      const added = urls
        .filter((u) => !existing.has(u))
        .map((u) => newItem(u, soundOnlyDefault));
      return [...prev, ...added];
    });
    setPaste("");
    setMessage(null);
    setError(null);
  }

  async function handleClipboardPaste() {
    setError(null);
    try {
      const text = await navigator.clipboard.readText();
      if (!text.trim()) {
        setError("Le presse-papiers est vide.");
        return;
      }
      ingestPaste(text);
    } catch {
      setError("Impossible de lire le presse-papiers (utilisez Ctrl+V).");
    }
  }

  function updateItem(id: string, patch: Partial<PendingItem>) {
    setItems((prev) =>
      prev.map((item) => (item.id === id ? { ...item, ...patch } : item)),
    );
  }

  async function launchBatch() {
    if (selected.length === 0 || busy) return;
    setBusy(true);
    setMessage(null);
    setError(null);
    try {
      const groups = new Map<string, string[]>();
      for (const item of selected) {
        const formatId = buildFormatId(item);
        const list = groups.get(formatId) ?? [];
        list.push(item.url);
        groups.set(formatId, list);
      }

      let total = 0;
      for (const [formatId, urls] of groups) {
        total += await invoke<number>("enqueue_urls", { urls, formatId });
      }

      setMessage(`${total} téléchargement${total > 1 ? "s" : ""} ajouté${total > 1 ? "s" : ""} à la file.`);
      setItems((prev) => prev.filter((i) => !i.selected));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="flex w-full flex-col gap-2.5">
      <div className="flex items-center justify-between">
        <label
          className="flex items-center gap-1.5 text-xs font-semibold tracking-wide text-[var(--limbo-ivory-soft)]"
          htmlFor="limbo-paste"
        >
          <LinkIcon size={13} className="text-[var(--limbo-gold)]" />
          Ajouter des liens
        </label>
        <button
          type="button"
          onClick={() => void handleClipboardPaste()}
          className="inline-flex items-center gap-1.5 rounded-md border border-[var(--limbo-border)] bg-[var(--limbo-surface)] px-2 py-1 text-[11px] font-medium text-[var(--limbo-ivory-soft)] transition-colors hover:border-[var(--limbo-gold)]/60 hover:text-[var(--limbo-gold)] cursor-pointer"
          title="Coller un ou plusieurs liens depuis le presse-papiers"
        >
          <ClipboardIcon size={12} />
          Coller
        </button>
      </div>

      <textarea
        id="limbo-paste"
        value={paste}
        onChange={(e) => {
          setPaste(e.target.value);
          if (error) setError(null);
        }}
        onPaste={(e) => {
          const text = e.clipboardData.getData("text");
          if (text.trim()) {
            e.preventDefault();
            ingestPaste(text);
          }
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            ingestPaste(paste);
          }
        }}
        onBlur={() => {
          if (paste.trim()) ingestPaste(paste);
        }}
        rows={2}
        placeholder="Colle une ou plusieurs URLs YouTube, TikTok, HLS…"
        className="w-full resize-none rounded-lg border border-[var(--limbo-border)] bg-[var(--limbo-surface)] px-3 py-2 text-xs leading-relaxed text-[var(--limbo-ivory)] placeholder:text-[var(--limbo-muted)]/75 transition-colors focus:border-[var(--limbo-gold)]/70 focus:bg-[var(--limbo-surface-elevated)] focus:outline-none"
      />

      {items.length > 0 && (
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between text-[11px] text-[var(--limbo-muted)]">
            <span className="tabular-nums">
              {selected.length}/{items.length} prêt{selected.length > 1 ? "s" : ""}
            </span>
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                className="transition-colors hover:text-[var(--limbo-gold)] cursor-pointer"
                onClick={() => setItems((prev) => prev.map((i) => ({ ...i, selected: true })))}
              >
                Tout
              </button>
              <button
                type="button"
                className="transition-colors hover:text-[var(--limbo-gold)] cursor-pointer"
                onClick={() => setItems((prev) => prev.map((i) => ({ ...i, selected: false })))}
              >
                Aucun
              </button>
              <button
                type="button"
                className="transition-colors hover:text-[#f87171] cursor-pointer"
                onClick={() => setItems([])}
              >
                Vider
              </button>
            </div>
          </div>

          <ul className="flex max-h-56 flex-col gap-2 overflow-y-auto pr-0.5">
            {items.map((item) => {
              const host = identifyStreamHost(item.url);
              const hostLabel =
                host === "lulustream"
                  ? "LuluStream"
                  : host === "dood"
                  ? "DoodStream"
                  : host === "vidara"
                  ? "Vidara"
                  : host === "streamcash"
                  ? "StreamCash"
                  : host === "generic"
                  ? "HLS"
                  : null;

              return (
                <li
                  key={item.id}
                  className={`flex flex-col gap-2 rounded-lg border p-2.5 transition-colors ${
                    item.selected
                      ? "border-[var(--limbo-border-strong)] bg-[var(--limbo-surface-elevated)]"
                      : "border-[var(--limbo-border)]/60 bg-[var(--limbo-surface)]/70 opacity-65"
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={item.selected}
                      onChange={(e) => updateItem(item.id, { selected: e.target.checked })}
                      className="h-3.5 w-3.5 shrink-0 accent-[var(--limbo-gold)] cursor-pointer"
                    />
                    {hostLabel && (
                      <span className="shrink-0 rounded bg-emerald-950/90 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300 border border-emerald-700/50">
                        {hostLabel}
                      </span>
                    )}
                    <p
                      className="min-w-0 flex-1 truncate text-xs font-medium text-[var(--limbo-ivory)]"
                      title={item.url}
                    >
                      {formatDisplayUrl(item.url)}
                    </p>
                    <button
                      type="button"
                      className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--limbo-muted)] transition-colors hover:bg-[var(--limbo-crimson)]/25 hover:text-[#f87171] cursor-pointer"
                      onClick={() => setItems((prev) => prev.filter((i) => i.id !== item.id))}
                      aria-label="Retirer ce lien"
                      title="Retirer"
                    >
                      <CloseIcon size={12} />
                    </button>
                  </div>

                  {/* Mode segmented control + resolution/format */}
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    <div
                      className="inline-flex rounded-md border border-[var(--limbo-border)] bg-[var(--limbo-bg)]/80 p-0.5"
                      role="group"
                      aria-label="Mode de téléchargement"
                    >
                      {(
                        [
                          { id: "combo", label: "Vidéo + Son" },
                          { id: "video", label: "Vidéo" },
                          { id: "audio", label: "Audio MP3" },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => updateItem(item.id, { mode: opt.id })}
                          className={`rounded px-2 py-0.5 text-[10px] font-semibold transition-colors cursor-pointer ${
                            item.mode === opt.id
                              ? "bg-[var(--limbo-gold)] text-[var(--limbo-bg)]"
                              : "text-[var(--limbo-muted)] hover:text-[var(--limbo-ivory)]"
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>

                    {item.mode !== "audio" && (
                      <div className="ml-auto flex items-center gap-1.5">
                        <select
                          aria-label="Résolution vidéo"
                          value={item.videoRes}
                          onChange={(e) =>
                            updateItem(item.id, { videoRes: e.target.value as VideoRes })
                          }
                          className="rounded-md border border-[var(--limbo-border)] bg-[var(--limbo-bg)]/80 px-1.5 py-0.5 text-[11px] text-[var(--limbo-ivory)] focus:border-[var(--limbo-gold)]/70 focus:outline-none cursor-pointer"
                        >
                          <option value="best">Max</option>
                          <option value="2160">2160p</option>
                          <option value="1440">1440p</option>
                          <option value="1080">1080p</option>
                          <option value="720">720p</option>
                          <option value="480">480p</option>
                        </select>

                        {item.mode === "video" && (
                          <select
                            aria-label="Conteneur vidéo"
                            value={item.videoFmt}
                            onChange={(e) =>
                              updateItem(item.id, { videoFmt: e.target.value as VideoFmt })
                            }
                            className="rounded-md border border-[var(--limbo-border)] bg-[var(--limbo-bg)]/80 px-1.5 py-0.5 text-[11px] text-[var(--limbo-ivory)] focus:border-[var(--limbo-gold)]/70 focus:outline-none cursor-pointer"
                          >
                            <option value="mp4">MP4</option>
                            <option value="webm">WebM</option>
                            <option value="best">Auto</option>
                          </select>
                        )}
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>

          <button
            type="button"
            disabled={selected.length === 0 || busy}
            onClick={() => void launchBatch()}
            className="flex items-center justify-center gap-2 rounded-lg bg-[var(--limbo-gold)] px-3 py-2 text-xs font-bold text-[var(--limbo-bg)] shadow-sm transition-colors hover:bg-[var(--limbo-gold-hover)] disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
          >
            <DownloadIcon size={14} />
            {busy
              ? "Ajout en cours…"
              : `Télécharger (${selected.length})`}
          </button>
        </div>
      )}

      {message && (
        <p className="text-[11px] font-medium text-emerald-400">{message}</p>
      )}
      {error && (
        <p className="text-[11px] font-medium text-[#f87171]">{error}</p>
      )}
    </section>
  );
}
