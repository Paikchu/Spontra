import assert from "node:assert/strict";
import test from "node:test";
import { getYahooNews } from "./yahoo-news.ts";
import { YAHOO_HEADERS } from "./yahoo.ts";

const rss = (items: string) => `<?xml version="1.0"?><rss version="2.0"><channel>${items}</channel></rss>`;
const item = (url: string, date = "Fri, 25 Dec 2026 20:05:02 +0000") => `<item>
  <title>Expansion &amp; growth &#x2014; &#20225;&#19994;</title>
  <description><![CDATA[<p>First &amp; second</p><br/><script>hidden()</script><b>Third.</b>]]></description>
  <link>${url}</link><pubDate>${date}</pubDate>
</item>`;
const read = (xml: string) => getYahooNews("DEMO", async () => new Response(xml));

test("Yahoo headlines query one normalized symbol and return bounded plain text with source times", async () => {
  const result = await getYahooNews("  demo.b ", async (url, init) => {
    assert.equal(String(url), "https://feeds.finance.yahoo.com/rss/2.0/headline?s=DEMO-B&region=US&lang=en-US");
    assert.equal(new Headers(init?.headers).get("user-agent"), YAHOO_HEADERS["user-agent"]);
    assert.equal(init?.redirect, "manual");
    assert.ok(init?.signal);
    return new Response(rss(`<description>Latest Financial News for DEMO-B</description>
      <image><link>https://finance.yahoo.com</link></image>
      ${item("https://news.example.com/story?id=2&amp;.tsrc=rss&amp;utm_source=feed#headline")}
      ${item("https://news.example.com/story?id=2&amp;gclid=abc", "Fri, 25 Dec 2026 12:06:02 -0800")}
      <item><title><![CDATA[<em>Earlier</em>]]></title><description>&lt;b&gt;More&lt;/b&gt; news.</description>
      <link><![CDATA[https://news.example.com/b?.tsrc=rss]]></link><pubDate>2026-12-24T10:42:00Z</pubDate></item>`));
  });
  assert.deepEqual(result, [
    { title: "Expansion & growth — 企业", summary: "First & second Third.", url: "https://news.example.com/story?id=2", publishedAt: "2026-12-25T20:06:02.000Z" },
    { title: "Earlier", summary: "More news.", url: "https://news.example.com/b", publishedAt: "2026-12-24T10:42:00.000Z" },
  ]);
});

test("Yahoo headlines reject invalid symbols before network access and never fetch article links", async () => {
  await getYahooNews("1234.HK", async url => {
    assert.equal(new URL(String(url)).searchParams.get("s"), "1234.HK");
    return new Response(rss("<title>Empty</title>"));
  });
  for (const ticker of ["", "##", "A.B.C", "A&B", "A%20B", "A B", "A,B", "ß", "../x", "A".repeat(20)]) {
    await assert.rejects(getYahooNews(ticker, async () => assert.fail("invalid symbol fetched")), /Invalid Yahoo news ticker/);
  }
  const unsafe = ["javascript:alert(1)", "http://news.com", "https://a:b@news.com", "https://foo.local",
    "https://example.org:444", "https://0x7f000001", "https://[::1]", "https://192.168.1.1"];
  const articles = await read(rss(unsafe.map(url => item(url)).join("") +
    item("https://news.example.com/invalid", "not a date") + item("https://news.example.com/ok")));
  assert.deepEqual(articles.map(a => a.url), ["https://news.example.com/ok"]);
});

test("Yahoo headlines distinguish an empty channel from HTTP, partial, malformed and wrong-symbol feeds", async () => {
  assert.deepEqual(await read(rss("<title>Empty</title>")), []);
  await assert.rejects(getYahooNews("DEMO", async () => new Response("unavailable", { status: 429 })), /HTTP 429/);
  await assert.rejects(getYahooNews("DEMO", async () => Response.redirect("https://example.org/", 302)), /HTTP 302/);
  for (const xml of [
    "", "<html>access denied</html>", rss("<item><title>truncated</title>"), rss(item("https://news.example.com")).slice(0, -6),
    rss("<description>Latest Financial News for ELSE</description>"), rss(item("javascript:alert(1)")), rss("<item/>"),
    '<!DOCTYPE rss [<!ENTITY a SYSTEM "file:///private">]>' + rss("&a;"),
  ]) await assert.rejects(read(xml), /Yahoo news/);
});

test("Yahoo headlines enforce a streamed size limit even without Content-Length and cap article count", async () => {
  let cancelled = false;
  await assert.rejects(getYahooNews("DEMO", async () => new Response(new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array(100_000).fill(65)); },
    cancel() { cancelled = true; },
  }))), /size limit/);
  assert.equal(cancelled, true);
  const result = await read(rss(Array.from({ length: 40 }, (_, i) => item(`https://news.example.com/${i}`)).join("")));
  assert.equal(result.length, 30);
});
