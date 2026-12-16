// MV3 service worker entry point.
import { connectAndAuth } from "./ws-client";
import { flushQueue } from "./queue";
import { requestDownload, requestFormats } from "./popup-handlers";
import { isPopupRequest } from "./popup-messages";
import type { DetectedMedia, StreamHostType } from "@limbo/shared";
import {
  extractYoutubeVideoUrl,
  identifyStreamHost,
  isDirectMediaUrl,
} from "@limbo/shared";
import { resolveStreamUrl } from "./resolver";

console.log("LiMBo SW with YouTube, LuluStream, DoodStream, Vidara & StreamCash support");

// In-memory store of detected video media streams per browser tab
const tabMedia = new Map<number, DetectedMedia[]>();
// Exact Referer header observed on outgoing requests (keyed by requestId)
const requestReferers = new Map<string, string>();

function isIgnoredMediaUrl(urlStr: string): boolean {
  try {
    const u = new URL(urlStr);
    const host = u.hostname.toLowerCase();
    if (
      host.endsWith("youtube.com") ||
      host.endsWith("youtu.be") ||
      host.endsWith("googlevideo.com") ||
      host.endsWith("ytimg.com")
    ) {
      return true;
    }
    const path = u.pathname.toLowerCase();
    if (
      path.endsWith(".ts") ||
      path.endsWith(".m4s") ||
      path.endsWith(".vtt") ||
      path.endsWith(".srt") ||
      path.endsWith(".key")
    ) {
      return true;
    }
  } catch {
    return true;
  }
  return false;
}

function isHlsOrVideoContentType(contentType: string): "hls" | "video" | null {
  const lower = contentType.toLowerCase().split(";")[0]?.trim() ?? "";
  if (
    lower === "application/vnd.apple.mpegurl" ||
    lower === "application/x-mpegurl" ||
    lower === "audio/mpegurl" ||
    lower === "audio/x-mpegurl"
  ) {
    return "hls";
  }
  if (lower === "video/mp4" || lower === "video/webm") {
    return "video";
  }
  return null;
}

function addTabMedia(tabId: number, media: DetectedMedia): void {
  const current = tabMedia.get(tabId) ?? [];
  // If already recorded, upgrade its referer if we now have a better one
  const existingIdx = current.findIndex((m) => m.url === media.url);
  if (existingIdx !== -1) {
    const existing = current[existingIdx]!;
    if (!existing.referer && media.referer) {
      current[existingIdx] = { ...existing, referer: media.referer };
      tabMedia.set(tabId, [...current]);
    }
    return;
  }

  // Prioritize direct playable streams (.m3u8/.mp4/sniffed) ahead of raw embed page URLs
  const isDirect = isDirectMediaUrl(media.url) || media.hoster === "generic";
  const updated = isDirect ? [media, ...current] : [...current, media];
  tabMedia.set(tabId, updated.slice(0, 20));

  try {
    void chrome.action.setBadgeText({
      tabId,
      text: String(Math.min(updated.length, 99)),
    });
    void chrome.action.setBadgeBackgroundColor({
      tabId,
      color: "#16a34a",
    });
  } catch {
    // action badge might fail in non-supported browser contexts
  }
}

async function getMediaForTab(tabId: number, tabUrl: string): Promise<DetectedMedia[]> {
  // On YouTube, always let the popup use the canonical YouTube watch URL
  if (extractYoutubeVideoUrl(tabUrl)) {
    return [];
  }

  const existing = tabMedia.get(tabId) ?? [];
  if (existing.length > 0) {
    return existing;
  }

  // If the active tab is directly on a supported hoster, resolve it on demand
  const hoster = identifyStreamHost(tabUrl);
  if (hoster && hoster !== "generic") {
    try {
      const resolved = await resolveStreamUrl(tabUrl);
      if (resolved) {
        const item: DetectedMedia = {
          id: crypto.randomUUID(),
          url: resolved.streamUrl,
          pageUrl: tabUrl,
          hoster: resolved.hoster,
          title: resolved.title,
          referer: resolved.referer,
          timestamp: Date.now(),
        };
        addTabMedia(tabId, item);
        return [item];
      }
    } catch (e) {
      console.debug("[LiMBo background] failed to resolve tab URL:", e);
    }
  }

  return [];
}

// ---------------------------------------------------------------------------
// Passive WebRequest Sniffer: exact Referer + URL pattern + Content-Type
// ---------------------------------------------------------------------------
if (chrome.webRequest?.onBeforeSendHeaders) {
  chrome.webRequest.onBeforeSendHeaders.addListener(
    (details) => {
      if (details.tabId <= 0) return undefined;
      const refHeader = details.requestHeaders?.find(
        (h) => h.name.toLowerCase() === "referer",
      );
      if (refHeader?.value) {
        if (requestReferers.size > 500) {
          requestReferers.clear();
        }
        requestReferers.set(details.requestId, refHeader.value);
      }
      return undefined;
    },
    { urls: ["<all_urls>"] },
    ["requestHeaders", "extraHeaders"],
  );
}

if (chrome.webRequest?.onBeforeRequest) {
  chrome.webRequest.onBeforeRequest.addListener(
    (details) => {
      if (details.tabId <= 0) return undefined;
      const url = details.url;
      if (isIgnoredMediaUrl(url)) return undefined;

      if (isDirectMediaUrl(url)) {
        const referer =
          requestReferers.get(details.requestId) || details.initiator || undefined;
        const hoster =
          identifyStreamHost(referer || "") ||
          identifyStreamHost(url) ||
          ("generic" as StreamHostType);

        addTabMedia(details.tabId, {
          id: crypto.randomUUID(),
          url,
          pageUrl: referer || url,
          hoster,
          title: `${hoster === "generic" ? "Flux" : hoster.toUpperCase()} Vidéo`,
          referer,
          timestamp: Date.now(),
        });
      }
      return undefined;
    },
    { urls: ["<all_urls>"] },
  );
}

if (chrome.webRequest?.onHeadersReceived) {
  chrome.webRequest.onHeadersReceived.addListener(
    (details) => {
      const referer =
        requestReferers.get(details.requestId) || details.initiator || undefined;
      requestReferers.delete(details.requestId);

      if (details.tabId <= 0 || details.statusCode < 200 || details.statusCode >= 400) {
        return undefined;
      }
      if (isIgnoredMediaUrl(details.url)) return undefined;

      const ctHeader = details.responseHeaders?.find(
        (h) => h.name.toLowerCase() === "content-type",
      );
      if (!ctHeader?.value) return undefined;

      const kind = isHlsOrVideoContentType(ctHeader.value);
      if (!kind) return undefined;

      // Ignore tiny MP4/WebM clips (ads, hover previews, UI animations < 200 KB)
      if (kind === "video") {
        const lenHeader = details.responseHeaders?.find(
          (h) => h.name.toLowerCase() === "content-length",
        );
        const bytes = lenHeader?.value ? Number.parseInt(lenHeader.value, 10) : NaN;
        if (Number.isFinite(bytes) && bytes < 200_000) {
          return undefined;
        }
      }

      const hoster =
        identifyStreamHost(referer || "") ||
        identifyStreamHost(details.url) ||
        ("generic" as StreamHostType);

      addTabMedia(details.tabId, {
        id: crypto.randomUUID(),
        url: details.url,
        pageUrl: referer || details.url,
        hoster,
        title: `${hoster === "generic" ? "Flux" : hoster.toUpperCase()} ${kind === "hls" ? "HLS" : "Vidéo"}`,
        referer,
        timestamp: Date.now(),
      });
      return undefined;
    },
    { urls: ["<all_urls>"] },
    ["responseHeaders"],
  );
}

// Tab navigation cleanup
chrome.tabs.onRemoved.addListener((tabId) => {
  tabMedia.delete(tabId);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === "loading" || changeInfo.url) {
    tabMedia.delete(tabId);
    try {
      void chrome.action.setBadgeText({ tabId, text: "" });
    } catch {}
  }
});

// ---------------------------------------------------------------------------
// Messaging: Content script & Popup
// ---------------------------------------------------------------------------
chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  // 1. Content script media detection
  if (
    typeof message === "object" &&
    message !== null &&
    (message as { type?: string }).type === "content.mediaDetected"
  ) {
    const tabId = sender.tab?.id;
    const media = (message as { media?: DetectedMedia }).media;
    if (tabId && tabId > 0 && media && !isIgnoredMediaUrl(media.url)) {
      addTabMedia(tabId, media);
    }
    return false;
  }

  // 2. Popup messages
  if (!isPopupRequest(message)) {
    return false;
  }

  if (message.type === "popup.getDetectedMedia") {
    void getMediaForTab(message.tabId, message.tabUrl).then((media) => {
      sendResponse({ ok: true, media });
    });
    return true;
  }

  if (message.type === "popup.formats") {
    void requestFormats(message.url, message.referer).then(sendResponse);
    return true;
  }

  void requestDownload(message.payload).then(sendResponse);
  return true;
});

// ---------------------------------------------------------------------------
// Reconnect alarm & WebSocket bootstrap
// ---------------------------------------------------------------------------
const RECONNECT_ALARM = "limbo-ws-reconnect";

chrome.runtime.onInstalled.addListener(() => {
  void bootstrap();
});

chrome.runtime.onStartup.addListener(() => {
  void bootstrap();
});

chrome.alarms.create(RECONNECT_ALARM, { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === RECONNECT_ALARM) {
    void bootstrap();
  }
});

async function bootstrap(): Promise<void> {
  try {
    await connectAndAuth();
    await flushQueue();
  } catch (err) {
    console.warn("[LiMBo] background: connectAndAuth failed", err);
  }
}

void bootstrap();
