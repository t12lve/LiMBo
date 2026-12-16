// Helpers and resolvers for video stream hosts:
// LuluStream, DoodStream, Vidara, StreamCash, and direct HLS/MP4 streams.

export type StreamHostType =
  | "lulustream"
  | "dood"
  | "vidara"
  | "streamcash"
  | "generic";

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
  "lulustream.co",
  "luluvdo.com",
  "luluvdo.net",
  "luluvid.com",
  "luluvid.net",
  "luluvdoo.com",
  "luluvideo.com",
  "lulu.st",
];

const VIDARA_HOST_PATTERNS = [
  "vidara.to",
  "vidara.so",
  "vidara.cc",
  "vidara.co",
  "vidara.tv",
  "vidara.stream",
];

const STREAMCASH_HOST_PATTERNS = [
  "streamcash.to",
  "streamcash.xyz",
  "streamcash.co",
  "streamcash.cc",
  "streamcash.net",
  "streamcash.com",
  "streamcash.io",
  "streamcash.me",
  "streamcash.tv",
];

export function isLulustreamHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return LULU_HOST_PATTERNS.some((h) => host === h || host.endsWith("." + h));
}

export function isDoodHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    /(^|\.)dood(stream|cdn)?\.[a-z]{2,}(\.[a-z]{2,})?$/i.test(host) ||
    /(^|\.)d0{2,4}d\.[a-z]{2,}$/i.test(host) ||
    /(^|\.)d[o0]{2,4}d\.[a-z]{2,}$/i.test(host) ||
    /(^|\.)ds2(play|video)\.[a-z]{2,}/i.test(host) ||
    /(^|\.)doply\.net$/i.test(host) ||
    /(^|\.)doods\.pro$/i.test(host) ||
    /(^|\.)dooood\.com$/i.test(host) ||
    /(^|\.)myvidplay\.com$/i.test(host) ||
    /(^|\.)vide0\.net$/i.test(host) ||
    /(^|\.)d-s\.io$/i.test(host) ||
    /(^|\.)playmogo\.com$/i.test(host)
  );
}

export function isVidaraHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return VIDARA_HOST_PATTERNS.some((h) => host === h || host.endsWith("." + h));
}

export function isStreamCashHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return STREAMCASH_HOST_PATTERNS.some(
    (h) => host === h || host.endsWith("." + h),
  );
}

export function identifyStreamHost(urlStr: string): StreamHostType | null {
  try {
    const url = new URL(urlStr);
    if (isLulustreamHost(url.hostname)) return "lulustream";
    if (isDoodHost(url.hostname)) return "dood";
    if (isVidaraHost(url.hostname)) return "vidara";
    if (isStreamCashHost(url.hostname)) return "streamcash";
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
    const host = url.hostname.toLowerCase();
    // Never treat YouTube / Google Video DASH chunks as direct standalone streams
    if (
      host.endsWith("googlevideo.com") ||
      host.endsWith("youtube.com") ||
      host.endsWith("youtu.be")
    ) {
      return false;
    }

    const path = url.pathname.toLowerCase();

    // Exclude individual HLS/DASH segments & subtitles
    if (
      path.endsWith(".ts") ||
      path.endsWith(".m4s") ||
      path.endsWith(".vtt") ||
      path.endsWith(".srt") ||
      path.endsWith(".key") ||
      path.endsWith(".jpg") ||
      path.endsWith(".jpeg") ||
      path.endsWith(".png") ||
      path.endsWith(".webp")
    ) {
      return false;
    }

    // HLS playlists or MP4/WebM video files
    if (path.endsWith(".m3u8") || path.includes(".m3u8/")) return true;
    if (path.endsWith(".mp4") || path.endsWith(".webm")) return true;

    // Common HLS URL patterns (including .txt / obfuscated master playlists on streaming CDNs)
    if (
      url.searchParams.has("m3u8") ||
      path.includes("/master.m3u8") ||
      path.includes("/index.m3u8") ||
      path.includes("/playlist.m3u8") ||
      path.endsWith("/master.txt") ||
      path.includes("/hls2/")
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

    // Lulustream: /<id> or /d/<id> -> /e/<id>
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

    // Vidara: /embed-<id>.html or /watch/<id> or /v/<id> -> /e/<id>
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
      if (url.pathname.startsWith("/v/")) {
        url.pathname = url.pathname.replace(/^\/v\//, "/e/");
        return url.toString();
      }
    }

    // StreamCash: /d/<id> or /f/<id> or /v/<id> -> /e/<id> (keep /embed/ and /e/ intact)
    if (isStreamCashHost(url.hostname)) {
      const match = url.pathname.match(/^\/(?:d|f|v)\/([a-zA-Z0-9_-]+)/);
      if (match && match[1]) {
        url.pathname = `/e/${match[1]}`;
        return url.toString();
      }
    }

    return url.toString();
  } catch {
    return rawUrl;
  }
}

// ---------------------------------------------------------------------------
// Dean Edwards Packer Unpacker (safe, non-eval, multi-block)
// ---------------------------------------------------------------------------

function unpackSingleBlock(
  p: string,
  a: number,
  c: number,
  k: string[],
): string {
  if (!Number.isFinite(a) || a < 2 || a > 62 || !Number.isFinite(c) || c <= 0) {
    return p;
  }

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

  // Unescape JS string escapes inside the payload before replacing tokens
  const unescaped = p.replace(/\\(['"\\])/g, "$1").replace(/\\\//g, "/");
  return unescaped.replace(/\b\w+\b/g, (token) => {
    return dict[token] !== undefined && dict[token] !== "" ? dict[token] : token;
  });
}

/**
 * Safely unpacks ALL Dean Edwards packed JavaScript blocks in a document:
 * `eval(function(p,a,c,k,e,d){...}('payload', radix, count, 'words'.split('|'), 0, {}))`
 * Returns the concatenated decoded JavaScript string without executing it.
 */
export function unpackDeanEdwards(packedCode: string): string {
  const regex =
    /}\s*\(\s*(['"])((?:\\.|(?!\1)[^\\])*)\1\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(['"])((?:\\.|(?!\5)[^\\])*)\5\s*\.split\s*\(\s*(['"])\|?\7\s*\)/gs;

  const decoded: string[] = [];
  for (const match of packedCode.matchAll(regex)) {
    const p = match[2] ?? "";
    const a = Number.parseInt(match[3] ?? "10", 10);
    const c = Number.parseInt(match[4] ?? "0", 10);
    const k = (match[6] ?? "").split("|");
    decoded.push(unpackSingleBlock(p, a, c, k));
  }

  if (decoded.length === 0) {
    return packedCode;
  }
  return decoded.join("\n");
}

// ---------------------------------------------------------------------------
// HTML stream extraction
// ---------------------------------------------------------------------------

export type ExtractedMedia = {
  streamUrl: string;
  title: string;
  hoster: StreamHostType;
  referer?: string;
  /** Extracted DoodStream `?token=...` query parameter when present in the embed JS. */
  doodToken?: string;
};

/**
 * Extracts a playable video stream URL (.m3u8 or .mp4) from the HTML content of a page or iframe.
 * Handles LuluStream, Vidara, DoodStream, StreamCash, and generic players (JWPlayer, VideoJS, HLS.js).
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
    title = title
      .replace(
        /\s*[-–|]\s*(LuluStream|DoodStream|Vidara|StreamCash|Watch Video).*$/i,
        "",
      )
      .trim();
  }
  if (!title) {
    try {
      const u = new URL(pageUrl);
      title = `${hoster.toUpperCase()} Video (${u.pathname.split("/").pop() || "embed"})`;
    } catch {
      title = `${hoster.toUpperCase()} Video`;
    }
  }

  // 1. Unpack ALL Dean Edwards packed script blocks (common on LuluStream, Vidara, StreamCash)
  let searchSpace = html;
  if (html.includes("eval(function(p,a,c,k,e,")) {
    const unpacked = unpackDeanEdwards(html);
    searchSpace = html + "\n" + unpacked;
  }

  // Unescape JSON-escaped forward slashes (`https:\/\/...`)
  searchSpace = searchSpace.replace(/\\\//g, "/");

  // Also decode simple atob("...") base64 strings that contain http(s) URLs
  for (const b64 of searchSpace.matchAll(/atob\s*\(\s*['"]([A-Za-z0-9+/=]{16,})['"]\s*\)/g)) {
    try {
      const decoded = atob(b64[1] ?? "");
      if (/^https?:\/\//i.test(decoded)) {
        searchSpace += "\n" + decoded;
      }
    } catch {
      // ignore invalid base64
    }
  }

  // 2. Search for direct .m3u8 URLs anywhere in the page/scripts
  const m3u8Match = searchSpace.match(
    /(https?:\/\/[^"'\\<>\s)]+\.m3u8(?:\?[^"'\\<>\s)]*)?)/i,
  );

  if (m3u8Match && m3u8Match[1]) {
    return {
      streamUrl: m3u8Match[1],
      title,
      hoster,
      referer: pageUrl,
    };
  }

  // 3. Search for obfuscated HLS master.txt / hls2 URLs in player configs
  const hlsAltMatch = searchSpace.match(
    /(?:file|source|src|hls|stream|url)\s*[:=]\s*["'](https?:\/\/[^"'\\<>\s)]+(?:\/hls2\/|\/master\.txt|\/playlist\.txt)[^"'\\<>\s)]*)["']/i,
  );
  if (hlsAltMatch && hlsAltMatch[1]) {
    return {
      streamUrl: hlsAltMatch[1],
      title,
      hoster,
      referer: pageUrl,
    };
  }

  // 4. Search for direct video MP4/WebM URLs
  const mp4Match =
    searchSpace.match(
      /(?:file|source|src|url)\s*[:=]\s*\\?["'](https?:\/\/[^"'\\<>\s)]+\.(?:mp4|webm)(?:\?[^"'\\<>\s)]*)?)\\?["']/i,
    ) ||
    searchSpace.match(/<video[^>]+src=["'](https?:\/\/[^"'\\<>\s)]+)["']/i) ||
    searchSpace.match(
      /<source[^>]+src=["'](https?:\/\/[^"'\\<>\s)]+\.(?:mp4|webm)(?:\?[^"'\\<>\s)]*)?)["']/i,
    );

  if (mp4Match && mp4Match[1]) {
    return {
      streamUrl: mp4Match[1],
      title,
      hoster,
      referer: pageUrl,
    };
  }

  // 5. DoodStream specific: extract FULL `/pass_md5/<hash>/<token>` endpoint (note the slash!)
  if (hoster === "dood" || searchSpace.includes("/pass_md5/")) {
    const passMatch = searchSpace.match(/(\/pass_md5\/[^'"\s<)\\]+)/);
    if (passMatch && passMatch[1]) {
      // Extract the real `?token=<val>` from the embed JS if present
      const tokenMatch = searchSpace.match(/[?&]token=([a-zA-Z0-9_-]+)/);
      try {
        const u = new URL(pageUrl);
        const passUrl = `${u.origin}${passMatch[1]}`;
        return {
          streamUrl: passUrl,
          title,
          hoster: "dood",
          referer: pageUrl,
          doodToken: tokenMatch?.[1],
        };
      } catch {
        // invalid URL
      }
    }
  }

  return null;
}

/**
 * Builds the final DoodStream video stream URL from the pass_md5 endpoint response.
 */
export function buildDoodFinalUrl(
  tokenBase: string,
  pageToken?: string,
): string {
  const trimmed = tokenBase.trim();
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let rnd = "";
  for (let i = 0; i < 10; i++) {
    rnd += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  const expiry = Date.now();
  const token = pageToken || rnd;

  if (trimmed.includes("?token=")) {
    return `${trimmed}${rnd}`;
  }
  return `${trimmed}${rnd}?token=${token}&expiry=${expiry}`;
}
