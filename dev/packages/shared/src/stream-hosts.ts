// Helpers and resolvers for video stream hosts: LuluStream, DoodStream, Vidara, and direct HLS/MP4 streams.

export type StreamHostType = "lulustream" | "dood" | "vidara" | "generic";

export type DetectedMedia = {
  id: string;
  url: string;
  pageUrl: string;
  hoster: StreamHostType;
  title: string;
  referer?: string;
  thumbnail?: string;
  quality?: string;
  timestamp: number;
};

// ---------------------------------------------------------------------------
// Hostname & URL matching
// ---------------------------------------------------------------------------

const LULU_HOST_PATTERNS = [
  "lulustream.com",
  "luluvdo.com",
  "luluvid.com",
  "luluvdoo.com",
];

const VIDARA_HOST_PATTERNS = ["vidara.to", "vidara.so"];

export function isLulustreamHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return LULU_HOST_PATTERNS.some((h) => host === h || host.endsWith("." + h));
}

export function isDoodHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    /(^|\.)dood(stream)?\.[a-z]{2,}(\.[a-z]{2,})?$/i.test(host) ||
    /(^|\.)ds2play\.[a-z]{2,}/i.test(host) ||
    /(^|\.)doply\.net$/i.test(host) ||
    /(^|\.)doods\.pro$/i.test(host) ||
    /(^|\.)dooood\.com$/i.test(host)
  );
}

export function isVidaraHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return VIDARA_HOST_PATTERNS.some((h) => host === h || host.endsWith("." + h));
}

export function identifyStreamHost(urlStr: string): StreamHostType | null {
  try {
    const url = new URL(urlStr);
    if (isLulustreamHost(url.hostname)) return "lulustream";
    if (isDoodHost(url.hostname)) return "dood";
    if (isVidaraHost(url.hostname)) return "vidara";
    if (isDirectMediaUrl(urlStr)) return "generic";
  } catch {
    // invalid URL
  }
  return null;
}

/** Check if a URL is a direct media playlist or video file (e.g. .m3u8, .mp4). */
export function isDirectMediaUrl(urlStr: string): boolean {
  try {
    const url = new URL(urlStr);
    const path = url.pathname.toLowerCase();

    // HLS playlists or MP4/WebM video files (exclude segments like .ts, .m4s, .key)
    if (path.endsWith(".m3u8") || path.includes(".m3u8/")) return true;
    if (path.endsWith(".mp4") || path.endsWith(".webm")) return true;

    // Common HLS URL keywords
    if (
      url.searchParams.has("m3u8") ||
      path.includes("/master.m3u8") ||
      path.includes("/index.m3u8") ||
      path.includes("/playlist.m3u8")
    ) {
      return true;
    }
  } catch {
    // not a valid URL
  }
  return false;
}

/** Normalize an embed/watch link into a canonical embed URL. */
export function normalizeEmbedUrl(rawUrl: string): string {
  try {
    const url = new URL(rawUrl);

    // Doodstream: /d/<id> -> /e/<id>
    if (isDoodHost(url.hostname) && url.pathname.startsWith("/d/")) {
      url.pathname = url.pathname.replace(/^\/d\//, "/e/");
      return url.toString();
    }

    // Lulustream: /<id> -> /e/<id> if id is alphanumeric
    if (isLulustreamHost(url.hostname)) {
      const parts = url.pathname.split("/").filter(Boolean);
      if (parts.length === 1 && parts[0] && parts[0] !== "e" && parts[0] !== "d") {
        url.pathname = `/e/${parts[0]}`;
        return url.toString();
      }
      if (parts.length === 2 && parts[0] === "d") {
        url.pathname = `/e/${parts[1]}`;
        return url.toString();
      }
    }

    // Vidara: /embed-<id>.html or /watch/<id> -> /e/<id>
    if (isVidaraHost(url.hostname)) {
      const match = url.pathname.match(/\/embed-([a-zA-Z0-9_-]+)\.html/);
      if (match && match[1]) {
        url.pathname = `/e/${match[1]}`;
        return url.toString();
      }
      if (url.pathname.startsWith("/watch/")) {
        url.pathname = url.pathname.replace(/^\/watch\//, "/e/");
        return url.toString();
      }
    }

    return url.toString();
  } catch {
    return rawUrl;
  }
}

// ---------------------------------------------------------------------------
// Dean Edwards Packer Unpacker (safe, non-eval)
// ---------------------------------------------------------------------------

/**
 * Safely unpacks Dean Edwards packed JavaScript:
 * `eval(function(p,a,c,k,e,d){...}('payload', radix, count, 'words'.split('|'), 0, {}))`
 * Returns the decoded JavaScript string without executing it.
 */
export function unpackDeanEdwards(packedCode: string): string {
  const match = packedCode.match(
    /}\s*\(\s*(['"])(.*?)\1\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(['"])(.*?)\5\s*\.split\s*\(\s*(['"])\|?\7\s*\)/s,
  );
  if (!match) {
    return packedCode;
  }

  const p = match[2] ?? "";
  const a = Number.parseInt(match[3] ?? "10", 10);
  const c = Number.parseInt(match[4] ?? "0", 10);
  const k = (match[6] ?? "").split("|");

  function encodeRadix(val: number): string {
    return (
      (val < a ? "" : encodeRadix(Math.floor(val / a))) +
      (val % a > 35
        ? String.fromCharCode((val % a) + 29)
        : (val % a).toString(36))
    );
  }

  const dict: Record<string, string> = {};
  for (let i = 0; i < c; i++) {
    const key = encodeRadix(i);
    dict[key] = k[i] || key;
  }

  // Replace all word tokens with dictionary entries
  return p.replace(/\b\w+\b/g, (token) => {
    return dict[token] !== undefined && dict[token] !== "" ? dict[token] : token;
  });
}

// ---------------------------------------------------------------------------
// HTML stream extraction
// ---------------------------------------------------------------------------

export type ExtractedMedia = {
  streamUrl: string;
  title: string;
  hoster: StreamHostType;
  referer?: string;
};

/**
 * Extracts a playable video stream URL (.m3u8 or .mp4) from the HTML content of a page or iframe.
 * Handles Lulustream, Vidara, Doodstream, and generic players (JWPlayer, VideoJS, HLS.js).
 */
export function extractStreamFromHtml(
  html: string,
  pageUrl: string,
): ExtractedMedia | null {
  const hoster = identifyStreamHost(pageUrl) ?? "generic";

  // Extract page title if available
  const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
  let title = titleMatch ? titleMatch[1]?.trim() : "";
  if (title) {
    // Strip common suffixes like "- Watch Video", "LuluStream", etc.
    title = title.replace(/\s*[-–|]\s*(LuluStream|DoodStream|Vidara|Watch Video).*$/i, "").trim();
  }
  if (!title) {
    try {
      const u = new URL(pageUrl);
      title = `${hoster.toUpperCase()} Video (${u.pathname.split("/").pop() || "embed"})`;
    } catch {
      title = `${hoster.toUpperCase()} Video`;
    }
  }

  // 1. Try unpacking Dean Edwards packed script (very common on LuluStream & Vidara)
  let searchSpace = html;
  if (html.includes("eval(function(p,a,c,k,e,d)")) {
    const unpacked = unpackDeanEdwards(html);
    searchSpace = html + "\n" + unpacked;
  }

  // 2. Search for direct .m3u8 URLs anywhere in the page/scripts
  const m3u8Match = searchSpace.match(
    /(https?:\/\/[^"'\\<>\s]+\.m3u8(?:\?[^"'\\<>\s]*)?)/i,
  );

  if (m3u8Match && m3u8Match[1]) {
    return {
      streamUrl: m3u8Match[1],
      title,
      hoster,
      referer: pageUrl,
    };
  }

  // 3. Search for direct video MP4 URLs (e.g. for Doodstream or direct players)
  const mp4Match =
    searchSpace.match(/(?:file|source|src)\s*[:=]\s*\\?["'](https?:\/\/[^"'\\<>\s]+\.mp4(?:\?[^"'\\<>\s]*)?)\\?["']/i) ||
    searchSpace.match(/<video[^>]+src=["'](https?:\/\/[^"'\\<>\s]+)["']/i) ||
    searchSpace.match(/<source[^>]+src=["'](https?:\/\/[^"'\\<>\s]+\.mp4(?:\?[^"'\\<>\s]*)?)["']/i);

  if (mp4Match && mp4Match[1]) {
    return {
      streamUrl: mp4Match[1],
      title,
      hoster,
      referer: pageUrl,
    };
  }

  // 4. Doodstream specific: extract /pass_md5/ endpoint
  if (hoster === "dood" || html.includes("/pass_md5/")) {
    const passMatch = searchSpace.match(/(\/pass_md5\/[a-zA-Z0-9_\-]+)/);
    if (passMatch && passMatch[1]) {
      try {
        const u = new URL(pageUrl);
        const passUrl = `${u.origin}${passMatch[1]}`;
        return {
          streamUrl: passUrl, // Handled downstream by dood fetcher
          title,
          hoster: "dood",
          referer: pageUrl,
        };
      } catch {
        // invalid URL
      }
    }
  }

  return null;
}

/**
 * Builds the final Doodstream video stream URL from the pass_md5 endpoint response.
 */
export function buildDoodFinalUrl(tokenBase: string): string {
  const trimmed = tokenBase.trim();
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let rnd = "";
  for (let i = 0; i < 10; i++) {
    rnd += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  const expiry = Date.now();

  if (trimmed.includes("?token=")) {
    return `${trimmed}${rnd}`;
  }
  return `${trimmed}${rnd}?token=${rnd}&expiry=${expiry}`;
}
