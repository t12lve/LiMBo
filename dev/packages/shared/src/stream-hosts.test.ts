import { describe, expect, it } from "vitest";
import {
  buildDoodFinalUrl,
  extractStreamFromHtml,
  identifyStreamHost,
  isDirectMediaUrl,
  isDoodHost,
  isLulustreamHost,
  isStreamCashHost,
  isVidaraHost,
  normalizeEmbedUrl,
  unpackDeanEdwards,
} from "./stream-hosts";

describe("Host Identification", () => {
  it("detects LuluStream domains", () => {
    expect(isLulustreamHost("lulustream.com")).toBe(true);
    expect(isLulustreamHost("www.lulustream.com")).toBe(true);
    expect(isLulustreamHost("luluvdo.com")).toBe(true);
    expect(isLulustreamHost("luluvid.com")).toBe(true);
    expect(isLulustreamHost("luluvdoo.com")).toBe(true);
    expect(isLulustreamHost("example.com")).toBe(false);
  });

  it("detects Doodstream domains", () => {
    expect(isDoodHost("dood.to")).toBe(true);
    expect(isDoodHost("doodstream.com")).toBe(true);
    expect(isDoodHost("dood.so")).toBe(true);
    expect(isDoodHost("dood.watch")).toBe(true);
    expect(isDoodHost("dood.wf")).toBe(true);
    expect(isDoodHost("dood.cx")).toBe(true);
    expect(isDoodHost("dood.sh")).toBe(true);
    expect(isDoodHost("dood.pm")).toBe(true);
    expect(isDoodHost("ds2play.com")).toBe(true);
    expect(isDoodHost("doods.pro")).toBe(true);
    expect(isDoodHost("dooood.com")).toBe(true);
    expect(isDoodHost("example.com")).toBe(false);
  });

  it("detects Vidara domains", () => {
    expect(isVidaraHost("vidara.to")).toBe(true);
    expect(isVidaraHost("vidara.so")).toBe(true);
    expect(isVidaraHost("www.vidara.so")).toBe(true);
    expect(isVidaraHost("example.com")).toBe(false);
  });

  it("detects StreamCash domains", () => {
    expect(isStreamCashHost("streamcash.to")).toBe(true);
    expect(isStreamCashHost("www.streamcash.xyz")).toBe(true);
    expect(isStreamCashHost("streamcash.co")).toBe(true);
    expect(isStreamCashHost("example.com")).toBe(false);
  });

  it("identifies stream host from URL", () => {
    expect(identifyStreamHost("https://luluvdo.com/e/abc123xyz")).toBe("lulustream");
    expect(identifyStreamHost("https://dood.to/e/abc123xyz")).toBe("dood");
    expect(identifyStreamHost("https://d000d.com/e/abc123xyz")).toBe("dood");
    expect(identifyStreamHost("https://myvidplay.com/e/abc123xyz")).toBe("dood");
    expect(identifyStreamHost("https://vidara.so/e/abc123xyz")).toBe("vidara");
    expect(identifyStreamHost("https://streamcash.to/embed/abc123xyz")).toBe("streamcash");
    expect(identifyStreamHost("https://test-streams.mux.dev/test.m3u8")).toBe("generic");
    expect(identifyStreamHost("https://example.com/page")).toBeNull();
  });
});

describe("URL Normalization & Media Check", () => {
  it("normalizes Doodstream /d/ to /e/", () => {
    expect(normalizeEmbedUrl("https://dood.to/d/xyz123")).toBe("https://dood.to/e/xyz123");
  });

  it("normalizes Lulustream watch URL to /e/", () => {
    expect(normalizeEmbedUrl("https://lulustream.com/xyz123")).toBe("https://lulustream.com/e/xyz123");
    expect(normalizeEmbedUrl("https://lulustream.com/d/xyz123")).toBe("https://lulustream.com/e/xyz123");
  });

  it("normalizes Vidara embed and watch URLs", () => {
    expect(normalizeEmbedUrl("https://vidara.so/embed-xyz123.html")).toBe("https://vidara.so/e/xyz123");
    expect(normalizeEmbedUrl("https://vidara.to/watch/xyz123")).toBe("https://vidara.to/e/xyz123");
  });

  it("detects direct media URLs (.m3u8, .mp4)", () => {
    expect(isDirectMediaUrl("https://cdn.example.com/stream/master.m3u8")).toBe(true);
    expect(isDirectMediaUrl("https://cdn.example.com/stream/index.m3u8?token=123")).toBe(true);
    expect(isDirectMediaUrl("https://cdn.example.com/video.mp4")).toBe(true);
    expect(isDirectMediaUrl("https://example.com/segment.ts")).toBe(false);
    expect(isDirectMediaUrl("https://example.com/page.html")).toBe(false);
  });
});

describe("Dean Edwards Unpacker", () => {
  it("unpacks Dean Edwards packed JavaScript safely", () => {
    // Packed version of: var file='https://cdn/video.m3u8';
    const packed = `eval(function(p,a,c,k,e,d){e=function(c){return(c<a?'':e(parseInt(c/a)))+((c=c%a)>35?String.fromCharCode(c+29):c.toString(36))};if(!''.replace(/^/,String)){while(c--)d[e(c)]=k[c]||e(c);k=[function(e){return d[e]}];e=function(){return'\\\\w+'};c=1};while(c--)if(k[c])p=p.replace(new RegExp('\\\\b'+e(c)+'\\\\b','g'),k[c]);return p}('0 1=\\'2://3/4.5\\';',6,6,'var|file|https|cdn|video|m3u8'.split('|'),0,{}))`;
    const unpacked = unpackDeanEdwards(packed);
    expect(unpacked).toContain("https://cdn/video.m3u8");
    expect(unpacked).toContain("file");
  });
});

describe("Stream Extraction from HTML", () => {
  it("extracts packed m3u8 stream from Lulustream HTML", () => {
    const html = `
      <!DOCTYPE html>
      <html>
        <head><title>My Video - LuluStream</title></head>
        <body>
          <script>
            eval(function(p,a,c,k,e,d){e=function(c){return(c<a?'':e(parseInt(c/a)))+((c=c%a)>35?String.fromCharCode(c+29):c.toString(36))};if(!''.replace(/^/,String)){while(c--)d[e(c)]=k[c]||e(c);k=[function(e){return d[e]}];e=function(){return'\\\\w+'};c=1};while(c--)if(k[c])p=p.replace(new RegExp('\\\\b'+e(c)+'\\\\b','g'),k[c]);return p}('0 1=\\'2://3/4.5\\';',6,6,'var|file|https|cdn.lulu.example|master|m3u8'.split('|'),0,{}))
          </script>
        </body>
      </html>
    `;

    const result = extractStreamFromHtml(html, "https://luluvdo.com/e/abc123xyz");
    expect(result).not.toBeNull();
    expect(result?.streamUrl).toBe("https://cdn.lulu.example/master.m3u8");
    expect(result?.hoster).toBe("lulustream");
    expect(result?.title).toBe("My Video");
  });

  it("extracts direct m3u8 stream from Vidara HTML", () => {
    const html = `
      <!DOCTYPE html>
      <html>
        <head><title>Vidara Player</title></head>
        <body>
          <script>
            var player = jwplayer("vplayer");
            player.setup({
              file: "https://stream.vidara.so/hls/test/index.m3u8",
              image: "https://vidara.so/thumbs/test.jpg"
            });
          </script>
        </body>
      </html>
    `;

    const result = extractStreamFromHtml(html, "https://vidara.so/e/test");
    expect(result).not.toBeNull();
    expect(result?.streamUrl).toBe("https://stream.vidara.so/hls/test/index.m3u8");
    expect(result?.hoster).toBe("vidara");
  });

  it("extracts pass_md5 endpoint from Doodstream HTML", () => {
    const html = `
      <!DOCTYPE html>
      <html>
        <head><title>Dood Video</title></head>
        <body>
          <script>
            $.get('/pass_md5/xyz987654321', function(data) {
              console.log(data);
            });
          </script>
        </body>
      </html>
    `;

    const result = extractStreamFromHtml(html, "https://dood.to/e/sample");
    expect(result).not.toBeNull();
    expect(result?.streamUrl).toBe("https://dood.to/pass_md5/xyz987654321");
    expect(result?.hoster).toBe("dood");
  });

  it("extracts full multi-segment pass_md5 path and token from Doodstream HTML", () => {
    const html = `
      <!DOCTYPE html>
      <html>
        <head><title>Dood Video</title></head>
        <body>
          <script>
            $.get('/pass_md5/123456-7890-abcdef/tokenhash99', function(data) {
              var link = data + makePlay() + "?token=realToken42&expiry=" + Date.now();
            });
          </script>
        </body>
      </html>
    `;

    const result = extractStreamFromHtml(html, "https://d000d.com/e/sample");
    expect(result).not.toBeNull();
    expect(result?.streamUrl).toBe("https://d000d.com/pass_md5/123456-7890-abcdef/tokenhash99");
    expect(result?.doodToken).toBe("realToken42");
    expect(result?.hoster).toBe("dood");
  });

  it("unpacks multiple Dean Edwards blocks and finds m3u8 in the second block", () => {
    const firstBlock = `eval(function(p,a,c,k,e,d){return p}('0 1=2;',3,3,'var|adblock|true'.split('|'),0,{}))`;
    const secondBlock = `eval(function(p,a,c,k,e,d){return p}('0 1=\\'2://3/4.5\\';',6,6,'var|file|https|cdn.streamcash.to|master|m3u8'.split('|'),0,{}))`;
    const html = `<html><head><title>Clip - StreamCash</title></head><body><script>${firstBlock}</script><script>${secondBlock}</script></body></html>`;
    const result = extractStreamFromHtml(html, "https://streamcash.to/embed/xyz");
    expect(result).not.toBeNull();
    expect(result?.streamUrl).toBe("https://cdn.streamcash.to/master.m3u8");
    expect(result?.hoster).toBe("streamcash");
    expect(result?.title).toBe("Clip");
  });

  it("builds Doodstream final URL with page token and expiry", () => {
    const base = "https://server1.dood.video/stream/xyz123";
    const finalUrl = buildDoodFinalUrl(base, "realToken42");
    expect(finalUrl.startsWith(base)).toBe(true);
    expect(finalUrl).toContain("token=realToken42");
    expect(finalUrl).toContain("expiry=");
  });
});
