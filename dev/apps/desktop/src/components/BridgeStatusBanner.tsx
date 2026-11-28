import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { AlertIcon } from "./Icons";

/// Mirrors the payload of `ws_server::WS_STATUS_EVENT` on the Rust side.
type WsStatus = { available: boolean; error?: string | null };

/**
 * Shows a banner when the local WebSocket bridge (127.0.0.1:4567) could not be started.
 */
export default function BridgeStatusBanner() {
  const [status, setStatus] = useState<WsStatus | null>(null);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void listen<WsStatus>("ws-status", (event) => {
      setStatus(event.payload);
    }).then((fn) => {
      unlisten = fn;
    });
    return () => unlisten?.();
  }, []);

  if (!status || status.available) {
    return null;
  }

  return (
    <div
      role="alert"
      className="relative z-10 flex shrink-0 items-start gap-2 border-b border-[var(--limbo-crimson)] bg-[#320b15] px-3 py-2 text-[11px] leading-snug text-[#f5cbd5]"
    >
      <AlertIcon size={14} className="mt-0.5 shrink-0 text-[#f87171]" />
      <span>
        Serveur local indisponible (port 4567) : l’extension ne pourra pas se connecter.
        {status.error ? ` — ${status.error}` : ""}
      </span>
    </div>
  );
}
