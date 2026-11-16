// MV3 service worker entry point.
import { connectAndAuth } from "./ws-client";
import { flushQueue } from "./queue";
import { requestDownload, requestFormats } from "./popup-handlers";
import { isPopupRequest } from "./popup-messages";
import type { DetectedMedia, StreamHostType } from "@limbo/shared";
import { identifyStreamHost, isDirectMediaUrl } from "@limbo/shared";
import { resolveStreamUrl } from "./resolver";

console.log("LiMBo SW with Lulustream, Dood & Vidara support");

// In-memory store of detected video media streams per browser tab
const tabMedia = new Map<number, DetectedMedia[]>();

function addTabMedia(tabId: number, media: DetectedMedia): void {
  const current = tabMedia.get(tabId) ?? [];
  // Avoid duplicate stream URLs
  if (current.some((m) => m.url === media.url)) {
    return;
  }
  const updated = [media, ...current];
  tabMedia.set(tabId, updated);

  try {
    void chrome.action.setBadgeText({
      tabId,
      text: String(updated.length),
    });
    void chrome.action.setBadgeBackgroundColor({
      tabId,
      color: "#16a34a", // emerald green to signify available video stream
    });
  } catch {
    // action badge might fail in non-supported browser contexts
  }
}

async function getMediaForTab(tabId: number, tabUrl: string): Promise<DetectedMedia[]> {
  const existing = tabMedia.get(tabId) ?? [];
  if (existing.length > 0) {
    return existing;
  }

  // If the active tab is directly on a supported hoster (Lulustream, Dood, Vidara), resolve it now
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
// Passive WebRequest Sniffer for media streams (.m3u8, .mp4)
// ---------------------------------------------------------------------------
if (chrome.webRequest?.onBeforeRequest) {
  chrome.webRequest.onBeforeRequest.addListener(
    (details) => {
      if (details.tabId <= 0) return undefined;
      const url = details.url;

      if (isDirectMediaUrl(url)) {
        const hoster =
          identifyStreamHost(url) ||
          identifyStreamHost(details.initiator || "") ||
          ("generic" as StreamHostType);

        addTabMedia(details.tabId, {
          id: crypto.randomUUID(),
          url,
          pageUrl: details.initiator || url,
          hoster,
          title: `${hoster === "generic" ? "Flux" : hoster.toUpperCase()} Vidéo`,
          referer: details.initiator,
          timestamp: Date.now(),
        });
      }
      return undefined;
    },
    { urls: ["<all_urls>"] },
  );
}

// Tab navigation cleanup
chrome.tabs.onRemoved.addListener((tabId) => {
  tabMedia.delete(tabId);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === "loading") {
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
    if (tabId && tabId > 0 && media) {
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
    void requestFormats(message.url).then(sendResponse);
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
