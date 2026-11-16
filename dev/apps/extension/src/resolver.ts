// Direct stream resolution for LuluStream, DoodStream, and Vidara URLs.
// Runs in the background service worker where host_permissions allow cross-origin fetch.

import {
  buildDoodFinalUrl,
  extractStreamFromHtml,
  identifyStreamHost,
  isDirectMediaUrl,
  normalizeEmbedUrl,
} from "@limbo/shared";
import type { StreamHostType } from "@limbo/shared";

export type ResolvedStream = {
  streamUrl: string;
  title: string;
  referer: string;
  hoster: StreamHostType;
};

const DEFAULT_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36";

export async function resolveStreamUrl(
  inputUrl: string,
  customReferer?: string,
): Promise<ResolvedStream | null> {
  // If already a direct media stream, no scraping needed
  if (isDirectMediaUrl(inputUrl)) {
    return {
      streamUrl: inputUrl,
      title: "Flux Vidéo",
      referer: customReferer || inputUrl,
      hoster: identifyStreamHost(inputUrl) ?? "generic",
    };
  }

  const hoster = identifyStreamHost(inputUrl);
  if (!hoster || hoster === "generic") {
    return null;
  }

  const normalizedUrl = normalizeEmbedUrl(inputUrl);

  try {
    const res = await fetch(normalizedUrl, {
      headers: {
        "User-Agent": DEFAULT_UA,
        Referer: customReferer || normalizedUrl,
      },
    });

    if (!res.ok) {
      console.warn(`[LiMBo resolver] fetch ${normalizedUrl} failed: ${res.status}`);
      return null;
    }

    const html = await res.text();
    const extracted = extractStreamFromHtml(html, normalizedUrl);

    if (!extracted) {
      return null;
    }

    // DoodStream special handling: pass_md5 endpoint needs a secondary hit
    if (extracted.hoster === "dood" && extracted.streamUrl.includes("/pass_md5/")) {
      const passRes = await fetch(extracted.streamUrl, {
        headers: {
          "User-Agent": DEFAULT_UA,
          Referer: normalizedUrl,
        },
      });

      if (!passRes.ok) {
        console.warn(`[LiMBo resolver] pass_md5 fetch failed: ${passRes.status}`);
        return null;
      }

      const tokenBase = await passRes.text();
      const directVideoUrl = buildDoodFinalUrl(tokenBase);

      return {
        streamUrl: directVideoUrl,
        title: extracted.title,
        referer: normalizedUrl,
        hoster: "dood",
      };
    }

    return {
      streamUrl: extracted.streamUrl,
      title: extracted.title,
      referer: normalizedUrl,
      hoster: extracted.hoster,
    };
  } catch (err) {
    console.warn(`[LiMBo resolver] error resolving ${inputUrl}:`, err);
    return null;
  }
}
