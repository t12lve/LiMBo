// Content script running across all frames (top-level and iframes)
// Detects embedded video players (LuluStream, DoodStream, Vidara) and HTML5 video streams.

import {
  extractStreamFromHtml,
  identifyStreamHost,
  isDirectMediaUrl,
  normalizeEmbedUrl,
} from "@limbo/shared";
import type { DetectedMedia, StreamHostType } from "@limbo/shared";

const reportedUrls = new Set<string>();

function reportMedia(media: DetectedMedia): void {
  if (reportedUrls.has(media.url)) return;
  reportedUrls.add(media.url);

  try {
    void chrome.runtime.sendMessage({
      type: "content.mediaDetected",
      media,
    });
  } catch {
    // runtime disconnected or popup closed
  }
}

function scanDocument(): void {
  const pageUrl = window.location.href;
  const hoster = identifyStreamHost(pageUrl);

  // 1. Direct hoster page or iframe inspection (LuluStream, Vidara, DoodStream)
  if (hoster && hoster !== "generic") {
    try {
      const html = document.documentElement.outerHTML;
      const extracted = extractStreamFromHtml(html, pageUrl);
      if (extracted) {
        reportMedia({
          id: crypto.randomUUID(),
          url: extracted.streamUrl,
          pageUrl,
          hoster: extracted.hoster,
          title: extracted.title || document.title || `${extracted.hoster.toUpperCase()} Video`,
          referer: extracted.referer || pageUrl,
          timestamp: Date.now(),
        });
      } else {
        // Embed URL itself can be reported so background or desktop resolver can fetch it
        reportMedia({
          id: crypto.randomUUID(),
          url: normalizeEmbedUrl(pageUrl),
          pageUrl,
          hoster,
          title: document.title || `${hoster.toUpperCase()} Embed`,
          referer: pageUrl,
          timestamp: Date.now(),
        });
      }
    } catch (e) {
      console.debug("[LiMBo content] scan error:", e);
    }
  }

  // 2. Scan HTML5 <video> elements in this frame
  const videos = document.querySelectorAll("video");
  videos.forEach((video) => {
    inspectVideoElement(video);
  });

  // 3. If top frame, scan embedded <iframe> elements for known hosters
  if (window === window.top) {
    const iframes = document.querySelectorAll("iframe");
    iframes.forEach((iframe) => {
      const src = iframe.src || iframe.getAttribute("data-src") || "";
      if (!src) return;

      const iframeHoster = identifyStreamHost(src);
      if (iframeHoster && iframeHoster !== "generic") {
        reportMedia({
          id: crypto.randomUUID(),
          url: normalizeEmbedUrl(src),
          pageUrl: window.location.href,
          hoster: iframeHoster,
          title: iframe.title || document.title || `${iframeHoster.toUpperCase()} Stream`,
          referer: window.location.href,
          timestamp: Date.now(),
        });
      }
    });
  }
}

function inspectVideoElement(video: HTMLVideoElement): void {
  const currentSrc = video.currentSrc || video.src;
  if (currentSrc && !currentSrc.startsWith("blob:") && isDirectMediaUrl(currentSrc)) {
    reportMedia({
      id: crypto.randomUUID(),
      url: currentSrc,
      pageUrl: window.location.href,
      hoster: (identifyStreamHost(currentSrc) as StreamHostType) || "generic",
      title: document.title || "Lecteur Vidéo",
      referer: window.location.href,
      timestamp: Date.now(),
    });
  }

  // Check <source> tags
  const sources = video.querySelectorAll("source");
  sources.forEach((source) => {
    const src = source.src;
    if (src && !src.startsWith("blob:") && isDirectMediaUrl(src)) {
      reportMedia({
        id: crypto.randomUUID(),
        url: src,
        pageUrl: window.location.href,
        hoster: (identifyStreamHost(src) as StreamHostType) || "generic",
        title: document.title || "Lecteur Vidéo",
        referer: window.location.href,
        timestamp: Date.now(),
      });
    }
  });

  // Listen for playback events that populate currentSrc dynamically
  if (!video.dataset.limboMonitored) {
    video.dataset.limboMonitored = "true";
    const onPlayEvent = () => {
      setTimeout(() => inspectVideoElement(video), 200);
    };
    video.addEventListener("play", onPlayEvent);
    video.addEventListener("loadedmetadata", onPlayEvent);
    video.addEventListener("playing", onPlayEvent);
  }
}

// Initial scan
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => {
    scanDocument();
    observeMutations();
  });
} else {
  scanDocument();
  observeMutations();
}

// Observe DOM mutations for dynamic player injection / iframe creation
function observeMutations(): void {
  if (!document.body) return;
  const observer = new MutationObserver(() => {
    scanDocument();
  });
  observer.observe(document.body, {
    childList: true,
    subtree: true,
  });
}

// Respond to manual scan requests from background / popup
chrome.runtime.onMessage.addListener((msg: unknown, _sender, sendResponse) => {
  if (typeof msg === "object" && msg !== null && (msg as { type?: string }).type === "content.scan") {
    scanDocument();
    sendResponse({ ok: true });
    return true;
  }
  return false;
});
