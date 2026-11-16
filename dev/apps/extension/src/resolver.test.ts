import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveStreamUrl } from "./resolver";

describe("Stream Resolver (LuluStream, DoodStream, Vidara)", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("returns direct media streams immediately without extra requests", async () => {
    const directUrl = "https://cdn.example.com/stream/playlist.m3u8";
    const result = await resolveStreamUrl(directUrl);
    expect(result).not.toBeNull();
    expect(result?.streamUrl).toBe(directUrl);
    expect(result?.hoster).toBe("generic");
  });

  it("resolves LuluStream packed HTML embed to .m3u8 stream", async () => {
    const luluEmbedUrl = "https://luluvdo.com/e/testlulu123";
    const sampleHtml = `
      <!DOCTYPE html>
      <html>
        <head><title>Anime Episode 1 - LuluStream</title></head>
        <body>
          <script>
            eval(function(p,a,c,k,e,d){e=function(c){return(c<a?'':e(parseInt(c/a)))+((c=c%a)>35?String.fromCharCode(c+29):c.toString(36))};if(!''.replace(/^/,String)){while(c--)d[e(c)]=k[c]||e(c);k=[function(e){return d[e]}];e=function(){return'\\\\w+'};c=1};while(c--)if(k[c])p=p.replace(new RegExp('\\\\b'+e(c)+'\\\\b','g'),k[c]);return p}('0 1=\\'2://3/4.5\\';',6,6,'var|file|https|cdn.lulu.example|master|m3u8'.split('|'),0,{}))
          </script>
        </body>
      </html>
    `;

    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: () => Promise.resolve(sampleHtml),
    } as unknown as Response);

    const result = await resolveStreamUrl(luluEmbedUrl);
    expect(result).not.toBeNull();
    expect(result?.streamUrl).toBe("https://cdn.lulu.example/master.m3u8");
    expect(result?.hoster).toBe("lulustream");
    expect(result?.title).toBe("Anime Episode 1");
    expect(result?.referer).toBe(luluEmbedUrl);
  });

  it("resolves Vidara embed HTML to .m3u8 stream", async () => {
    const vidaraEmbedUrl = "https://vidara.so/e/vid123";
    const sampleHtml = `
      <!DOCTYPE html>
      <html>
        <head><title>Film Streaming - Vidara</title></head>
        <body>
          <script>
            jwplayer("player").setup({
              file: "https://media.vidara.so/streams/film123/master.m3u8"
            });
          </script>
        </body>
      </html>
    `;

    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: () => Promise.resolve(sampleHtml),
    } as unknown as Response);

    const result = await resolveStreamUrl(vidaraEmbedUrl);
    expect(result).not.toBeNull();
    expect(result?.streamUrl).toBe("https://media.vidara.so/streams/film123/master.m3u8");
    expect(result?.hoster).toBe("vidara");
    expect(result?.title).toBe("Film Streaming");
    expect(result?.referer).toBe(vidaraEmbedUrl);
  });

  it("resolves DoodStream embed HTML and calls pass_md5 endpoint", async () => {
    const doodEmbedUrl = "https://dood.to/e/dood123";
    const sampleHtml = `
      <!DOCTYPE html>
      <html>
        <head><title>Dood Video Title</title></head>
        <body>
          <script>
            $.get('/pass_md5/token99887766', function(data) {});
          </script>
        </body>
      </html>
    `;

    globalThis.fetch = vi
      .fn()
      // First call: embed page
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve(sampleHtml),
      } as unknown as Response)
      // Second call: pass_md5 endpoint
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve("https://doodserver.video/stream/dood123?"),
      } as unknown as Response);

    const result = await resolveStreamUrl(doodEmbedUrl);
    expect(result).not.toBeNull();
    expect(result?.hoster).toBe("dood");
    expect(result?.streamUrl).toContain("https://doodserver.video/stream/dood123?");
    expect(result?.streamUrl).toContain("token=");
    expect(result?.streamUrl).toContain("expiry=");
    expect(result?.title).toBe("Dood Video Title");
    expect(result?.referer).toBe(doodEmbedUrl);
  });

  it("returns null for unsupported domain", async () => {
    const result = await resolveStreamUrl("https://unsupported-site.com/video");
    expect(result).toBeNull();
  });
});
