import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { WebFetchError, type WebFetchSource } from "agents/webfetch";
import { WebSearchError } from "agents/websearch";
import { SEC_DOMAIN } from "../../foundation/sec-archive/sec-sources.ts";
import type { AnalysisEnv } from "../../operations.ts";
import { readPageDirect } from "../web-search/page.ts";
import { publicUrl } from "../web-search/validation.ts";
import {
  createDeepSeekWebFetchSource,
  createDeepSeekWebSearchSource,
  createResearchSdkWebTools,
  createUserChatSdkWebTools,
  emptySdkWebCounters,
  isPublishedAfterAsOf,
  type SdkWebCounters,
  type StoredSdkWebPage,
} from "./web-sources.ts";

describe("isPublishedAfterAsOf", () => {
  it("handles date-only and timestamp precision cutoffs", () => {
    assert.equal(isPublishedAfterAsOf("2026-05-02", "2026-05-01"), true);
    assert.equal(isPublishedAfterAsOf("2026-05-01", "2026-05-01"), false);
    assert.equal(isPublishedAfterAsOf("2026-05-01T18:00:00Z", "2026-05-01T12:00:00Z"), true);
    assert.equal(isPublishedAfterAsOf("2026-05-01T11:59:59Z", "2026-05-01T12:00:00Z"), false);
    assert.equal(isPublishedAfterAsOf("2026-05-01", "2026-05-01T12:00:00Z", true), true);
    assert.equal(isPublishedAfterAsOf("2026-04-30", "2026-05-01T12:00:00Z", true), false);
  });
});

describe("createDeepSeekWebSearchSource", () => {
  it("filters SEC links and post-asOf results while recording rejected URLs", async () => {
    let counters: SdkWebCounters = emptySdkWebCounters();
    const source = createDeepSeekWebSearchSource({
      env: {} as AnalysisEnv,
      runId: "run_1",
      ticker: "AAPL",
      asOf: "2026-05-01T16:00:00Z",
      maxSearches: 2,
      getCounters: () => counters,
      saveCounters: (next) => {
        counters = next;
      },
      searchFn: async () => ({
        kind: "search",
        results: [
          {
            title: "SEC 10-Q",
            url: `https://www.${SEC_DOMAIN}/Archives/edgar/data/320193/q2.htm`,
            snippet: "filing",
            publishedAt: "2026-04-30",
            score: null,
          },
          {
            title: "Post cutoff article",
            url: "https://news.example.com/after-cutoff#top",
            snippet: "later news",
            publishedAt: "2026-05-01T17:30:00Z",
            score: null,
          },
          {
            title: "Valid earnings release",
            url: "https://ir.example.com/q2-release",
            snippet: "Revenue grew 12% YoY",
            publishedAt: "2026-05-01T15:00:00Z",
            score: null,
          },
        ],
      }),
    });

    const res = await source.search({ query: "AAPL Q2 earnings", limit: 5 });
    assert.equal(res.items.length, 1);
    assert.equal(res.items[0]?.url, "https://ir.example.com/q2-release");
    assert.equal(res.items[0]?.description, "Revenue grew 12% YoY");
    assert.equal(counters.searches, 1);
    assert.equal(counters.searchAttempts, 1);
    assert.deepEqual(counters.rejectedUrls, ["https://news.example.com/after-cutoff"]);
  });

  it("enforces maxSearches and maxAttempts budgets with WebSearchError", async () => {
    let counters: SdkWebCounters = emptySdkWebCounters();
    let calls = 0;
    const flaky = createDeepSeekWebSearchSource({
      env: {} as AnalysisEnv,
      runId: "run_2",
      ticker: "MSFT",
      maxSearches: 1,
      maxAttempts: 2,
      getCounters: () => counters,
      saveCounters: (next) => {
        counters = next;
      },
      searchFn: async () => {
        calls += 1;
        throw new Error("upstream 502");
      },
    });

    await assert.rejects(() => flaky.search({ query: "q1" }), (err: unknown) => err instanceof WebSearchError);
    await assert.rejects(() => flaky.search({ query: "q2" }), (err: unknown) => err instanceof WebSearchError);
    await assert.rejects(
      () => flaky.search({ query: "q3" }),
      (err: unknown) => err instanceof WebSearchError && err.code === "web_search_rate_limited" && err.status === 429,
    );
    assert.equal(calls, 2);

    const disabled = createDeepSeekWebSearchSource({
      env: {} as AnalysisEnv,
      runId: "run_3",
      ticker: "MSFT",
      maxSearches: 0,
      getCounters: () => emptySdkWebCounters(),
      saveCounters: () => {},
    });
    await assert.rejects(
      () => disabled.search({ query: "q" }),
      (err: unknown) => err instanceof WebSearchError && err.status === 403,
    );
  });
});

describe("createDeepSeekWebFetchSource", () => {
  it("uses direct fetch first, caches stored pages, and archives to R2", async () => {
    let counters = emptySdkWebCounters();
    const pages = new Map<string, StoredSdkWebPage>();
    const r2 = new Map<string, string>();
    let directCalls = 0;
    let fallbackCalls = 0;

    const directSource: WebFetchSource = {
      async fetch(req) {
        directCalls += 1;
        const body = "Apple Q2 fiscal revenue reached $95.4 billion with Services up 14% YoY. ".repeat(4);
        return {
          url: req.url,
          finalUrl: req.url,
          status: 200,
          contentType: "text/markdown",
          via: "converted",
          content: body,
          totalChars: body.length,
          title: "Apple Q2 Release",
          headers: {},
          bytes: Buffer.byteLength(body),
          redirects: [],
        };
      },
    };

    const source = createDeepSeekWebFetchSource({
      env: {
        SEC_FILINGS: {
          put: async (key: string, val: string) => {
            r2.set(key, val);
          },
        },
      } as unknown as AnalysisEnv,
      runId: "run_fetch_1",
      ticker: "AAPL",
      maxReads: 2,
      getCounters: () => counters,
      saveCounters: (next) => {
        counters = next;
      },
      getCachedPage: (url) => pages.get(url) ?? null,
      onPageStored: (page, next) => {
        pages.set(page.url, page);
        counters = next;
      },
      directSource,
      fallbackFetch: async () => {
        fallbackCalls += 1;
        return { url: "https://unused.example.com", text: "unused" };
      },
    });

    const first = await source.fetch({ url: "https://ir.example.com/q2" });
    assert.equal(directCalls, 1);
    assert.equal(fallbackCalls, 0);
    assert.equal(counters.webReads, 1);
    assert.equal(r2.size, 1);
    assert.ok(pages.get("https://ir.example.com/q2")?.r2Key?.startsWith("public-research/evidence/"));
    assert.match(first.content, /Services up 14%/);

    // Second fetch of same URL serves from cache without network or counter increment.
    const second = await source.fetch({ url: "https://ir.example.com/q2" });
    assert.equal(directCalls, 1);
    assert.equal(counters.webReads, 1);
    assert.equal(second.content, first.content.trim());
  });

  it("falls back to DeepSeek Fetch on blocked direct read and leaves r2Key null on R2 write error", async () => {
    let counters = emptySdkWebCounters();
    const storedPages: StoredSdkWebPage[] = [];
    let fallbackCalls = 0;

    const blockedDirect: WebFetchSource = {
      async fetch(req) {
        throw new WebFetchError("403 Forbidden", {
          status: 403,
          code: "web_fetch_blocked",
          retryable: false,
          url: req.url,
        });
      },
    };

    const source = createDeepSeekWebFetchSource({
      env: {
        SEC_FILINGS: {
          put: async () => {
            throw new Error("R2 down");
          },
        },
      } as unknown as AnalysisEnv,
      runId: "run_fetch_2",
      ticker: "NVDA",
      maxReads: 3,
      getCounters: () => counters,
      saveCounters: (next) => {
        counters = next;
      },
      onPageStored: (page, next) => {
        storedPages.push(page);
        counters = next;
      },
      directSource: blockedDirect,
      fallbackFetch: async (url) => {
        fallbackCalls += 1;
        return {
          url,
          title: "DeepSeek Fallback Release",
          text: "Data Center revenue climbed 73% year-over-year driven by Blackwell ramp across hyperscalers.",
        };
      },
    });

    const page = await source.fetch({ url: "https://newsroom.example.com/q4" });
    assert.equal(fallbackCalls, 1);
    assert.match(page.content, /Blackwell ramp/);
    assert.equal(counters.webReads, 1);
    assert.equal(storedPages.length, 1);
    assert.equal(storedPages[0]?.r2Key, null);
    assert.equal(storedPages[0]?.title, "DeepSeek Fallback Release");
  });

  it("blocks SEC URLs, SEC redirects, and post-asOf rejected URLs", async () => {
    const counters: SdkWebCounters = {
      ...emptySdkWebCounters(),
      rejectedUrls: ["https://news.example.com/future-post"],
    };
    const redirectToSec: WebFetchSource = {
      async fetch(req) {
        return {
          url: req.url,
          finalUrl: `https://www.${SEC_DOMAIN}/Archives/edgar/data/1/filing.htm`,
          status: 200,
          contentType: "text/plain",
          via: "raw",
          content: "SEC filing text ".repeat(20),
          totalChars: 320,
          headers: {},
          bytes: 320,
          redirects: [req.url],
        };
      },
    };
    const source = createDeepSeekWebFetchSource({
      env: {} as AnalysisEnv,
      runId: "run_fetch_3",
      ticker: "AAPL",
      maxReads: 5,
      getCounters: () => counters,
      saveCounters: () => {},
      onPageStored: () => {},
      directSource: redirectToSec,
    });

    await assert.rejects(
      () => source.fetch({ url: `https://www.${SEC_DOMAIN}/Archives/edgar/1.htm` }),
      (err: unknown) => err instanceof WebFetchError && err.code === "web_fetch_disallowed_url",
    );
    await assert.rejects(
      () => source.fetch({ url: "https://news.example.com/future-post#section" }),
      (err: unknown) => err instanceof WebFetchError && err.code === "web_fetch_disallowed_url",
    );
    await assert.rejects(
      () => source.fetch({ url: "https://shortener.example.com/go" }),
      (err: unknown) => err instanceof WebFetchError && err.code === "web_fetch_disallowed_redirect",
    );
  });
});

describe("createResearchSdkWebTools", () => {
  it("registers official web_search and web_fetch Pi tools with pagination support", async () => {
    let counters = emptySdkWebCounters();
    const longBody = `HEADER\n${"Segment operating margin expanded by 210 bps YoY. ".repeat(100)}\nTAIL_MARKER`;
    const search = createDeepSeekWebSearchSource({
      env: {} as AnalysisEnv,
      runId: "run_tools",
      ticker: "TEST",
      maxSearches: 2,
      getCounters: () => counters,
      saveCounters: (next) => {
        counters = next;
      },
      searchFn: async () => ({
        kind: "search",
        results: [{ title: "Release", url: "https://ir.example.com/margin", snippet: "margin up", publishedAt: "2026-04-01", score: null }],
      }),
    });
    const fetch = createDeepSeekWebFetchSource({
      env: {} as AnalysisEnv,
      runId: "run_tools",
      ticker: "TEST",
      maxReads: 2,
      getCounters: () => counters,
      saveCounters: (next) => {
        counters = next;
      },
      onPageStored: (_page, next) => {
        counters = next;
      },
      directSource: null,
      fallbackFetch: async (url) => ({ url, title: "Release", text: longBody }),
    });

    const tools = createResearchSdkWebTools(async () => ({ search, fetch }));
    assert.deepEqual(tools.map((t) => t.name), ["web_search", "web_fetch"]);
    const [searchTool, fetchTool] = tools;
    const searchRes = await searchTool!.execute({ query: "TEST margin" }, {} as never, {} as never);
    assert.equal(searchRes.isError, undefined);
    const searchText = (searchRes.output ?? []).map((p) => (p.type === "text" ? p.text : "")).join("\n");
    assert.match(searchText, /https:\/\/ir\.example\.com\/margin/);

    const fetchRes = await fetchTool!.execute(
      { url: "https://ir.example.com/margin", offset: 0 },
      {} as never,
      {} as never,
    );
    assert.equal(fetchRes.isError, undefined);
    const fetchText = (fetchRes.output ?? []).map((p) => (p.type === "text" ? p.text : "")).join("\n");
    assert.match(fetchText, /HEADER/);
    assert.match(fetchText, /TAIL_MARKER/);
  });

  it("uses URL-based page IDs, blocks excluded hosts, inherits hitMeta dates on same-host fetch, and keeps unverified fallback finalUrl empty", async () => {
    let counters = emptySdkWebCounters();
    const stored: StoredSdkWebPage[] = [];
    const search = createDeepSeekWebSearchSource({
      env: {} as AnalysisEnv,
      runId: "run_meta",
      ticker: "DEMO",
      asOf: "2026-06-01T18:00:00Z",
      maxSearches: 2,
      getCounters: () => counters,
      saveCounters: (next) => {
        counters = next;
      },
      searchFn: async () => ({
        kind: "search",
        results: [
          { title: "Reddit rumor", url: "https://www.reddit.com/r/stocks/demo", snippet: "rumor", publishedAt: "2026-06-01T10:00:00Z", score: null },
          { title: "Official PR 1", url: "https://ir.demo.example/pr-1#top", snippet: "pr1", publishedAt: "2026-06-01T12:00:00Z", score: null },
          { title: "Official PR 2", url: "https://ir.demo.example/pr-2", snippet: "pr2", publishedAt: "2026-06-01T12:30:00Z", score: null },
        ],
      }),
    });

    const res = await search.search({ query: "DEMO announcement" });
    assert.equal(res.items.length, 2);
    assert.ok(res.items.every((item) => !item.url.includes("reddit.com")));

    const fetch = createDeepSeekWebFetchSource({
      env: {} as AnalysisEnv,
      runId: "run_meta",
      ticker: "DEMO",
      asOf: "2026-06-01T18:00:00Z",
      maxReads: 3,
      getCounters: () => counters,
      saveCounters: (next) => {
        counters = next;
      },
      onPageStored: (page, next) => {
        stored.push(page);
        counters = next;
      },
      directSource: null,
      // Identical body across two distinct URLs, with no verified finalUrl from fallback.
      fallbackFetch: async (url) => ({ url, text: "Identical announcement body across mirror URLs. ".repeat(4) }),
    });

    await assert.rejects(
      () => fetch.fetch({ url: "https://reddit.com/r/stocks/demo" }),
      (err: unknown) => err instanceof WebFetchError && err.code === "web_fetch_disallowed_url",
    );

    await fetch.fetch({ url: "https://ir.demo.example/pr-1#top" });
    await fetch.fetch({ url: "https://ir.demo.example/pr-2" });
    assert.equal(stored.length, 2);
    assert.notEqual(stored[0]?.id, stored[1]?.id);
    assert.equal(stored[0]?.url, "https://ir.demo.example/pr-1");
    assert.equal(stored[0]?.finalUrl, "");
    assert.equal(stored[0]?.publishedAt, "2026-06-01T12:00:00.000Z");
    assert.equal(stored[0]?.title, "Official PR 1");
    assert.equal(stored[1]?.publishedAt, "2026-06-01T12:30:00.000Z");
  });
});

describe("createUserChatSdkWebTools", () => {
  it("runs official web_search and web_fetch with SEC filtering, direct-to-fallback fetch, and offset pagination", async () => {
    const longPage = `START_PAGE\n${"Quarterly revenue guidance beat consensus by 4%. ".repeat(350)}\nEND_PAGE`;
    let directAttempts = 0;
    let fallbackAttempts = 0;
    const tools = createUserChatSdkWebTools({
      getContext: () => ({
        env: {} as AnalysisEnv,
        userHash: "user_1",
        conversationId: "op_1",
      }),
      searchFn: async () => ({
        kind: "search",
        results: [
          { title: "SEC Filing", url: `https://www.${SEC_DOMAIN}/Archives/edgar/1.htm`, snippet: "filing", publishedAt: "2026-05-01", score: null },
          { title: "Reddit Post", url: "https://www.reddit.com/r/investing/1", snippet: "rumor", publishedAt: "2026-05-01", score: null },
          { title: "Reuters", url: "https://ir.example.com/markets/chip-demand", snippet: "demand rose", publishedAt: "2026-05-01", score: null },
        ],
      }),
      directSource: {
        async fetch(req) {
          directAttempts += 1;
          if (req.url.includes("sec-redirect")) {
            return {
              url: req.url,
              finalUrl: `https://www.${SEC_DOMAIN}/Archives/edgar/data/1/filing.htm`,
              status: 200,
              contentType: "text/plain",
              via: "raw",
              content: "SEC filing text ".repeat(20),
              totalChars: 320,
              headers: {},
              bytes: 320,
              redirects: [req.url],
            };
          }
          throw new WebFetchError("403 blocked", {
            status: 403,
            code: "web_fetch_blocked",
            retryable: true,
            url: req.url,
          });
        },
      },
      fallbackFetch: async (url) => {
        fallbackAttempts += 1;
        return { url, finalUrl: url, text: longPage };
      },
    });

    assert.deepEqual(tools.map((t) => t.name), ["web_search", "web_fetch"]);
    const [searchTool, fetchTool] = tools;
    const searchRes = await searchTool!.execute({ query: "chip demand", limit: 5 }, {} as never, {} as never);
    assert.equal(searchRes.isError, undefined);
    const searchText = (searchRes.output ?? []).map((p) => (p.type === "text" ? p.text : "")).join("\n");
    assert.match(searchText, /ir\.example\.com\/markets\/chip-demand/);
    assert.doesNotMatch(searchText, /sec\.gov|reddit\.com/);

    // Direct blocked -> DeepSeek fallback + SDK pagination + <untrusted_web_content> wrapper.
    const page1 = await fetchTool!.execute(
      { url: "https://ir.example.com/markets/chip-demand", offset: 0 },
      {} as never,
      {} as never,
    );
    assert.equal(page1.isError, undefined);
    assert.equal(directAttempts, 1);
    assert.equal(fallbackAttempts, 1);
    const text1 = (page1.output ?? []).map((p) => (p.type === "text" ? p.text : "")).join("\n");
    assert.match(text1, /<untrusted_web_content>/);
    assert.match(text1, /START_PAGE/);
    assert.doesNotMatch(text1, /END_PAGE/);

    const nextOffset = (page1.structuredOutput as { nextOffset?: number | null } | undefined)?.nextOffset;
    assert.equal(typeof nextOffset, "number");
    const page2 = await fetchTool!.execute(
      { url: "https://ir.example.com/markets/chip-demand", offset: nextOffset! },
      {} as never,
      {} as never,
    );
    assert.equal(page2.isError, undefined);
    const text2 = (page2.output ?? []).map((p) => (p.type === "text" ? p.text : "")).join("\n");
    assert.match(text2, /END_PAGE/);

    // Redirect to SEC is rejected without invoking fallback.
    const secRedirect = await fetchTool!.execute(
      { url: "https://ir.example.com/sec-redirect" },
      {} as never,
      {} as never,
    );
    assert.equal(secRedirect.isError, true);
    assert.equal(fallbackAttempts, 2);
  });
});

describe("trailing-dot hostname normalization", () => {
  it("rejects trailing-dot internal/reserved hostnames in publicUrl and readPageDirect redirects", async () => {
    for (const blocked of [
      "https://localhost./probe",
      "https://service.internal./probe",
      "https://intranet./",
      "https://./",
      "https://127.0.0.1./probe",
    ]) {
      assert.throws(() => publicUrl(blocked));
    }

    assert.equal(publicUrl("https://ir.example.org./releases/latest"), "https://ir.example.org./releases/latest");

    for (const location of ["https://localhost./probe", "https://service.internal./probe"]) {
      let targetReached = false;
      await assert.rejects(
        readPageDirect("https://ir.example.org/start", "basic", {
          fetcher: async (u) => {
            if (String(u).endsWith("/start")) {
              return new Response(null, { status: 302, headers: { location } });
            }
            targetReached = true;
            return new Response("marker".repeat(100), { status: 200, headers: { "content-type": "text/plain" } });
          },
        }),
        /redirect-not-public/,
      );
      assert.equal(targetReached, false);
    }
  });

  it("blocks trailing-dot excluded hosts in web search, direct fetch, and redirects", async () => {
    let counters = emptySdkWebCounters();
    const search = createDeepSeekWebSearchSource({
      env: {} as AnalysisEnv,
      runId: "run_trailing_dot",
      ticker: "DEMO",
      maxSearches: 2,
      getCounters: () => counters,
      saveCounters: (next) => {
        counters = next;
      },
      searchFn: async () => ({
        kind: "search",
        results: [
          { title: "Excluded X", url: "https://x.com./post", snippet: "post", publishedAt: "2026-06-01", score: null },
          { title: "Excluded SEC", url: `https://www.${SEC_DOMAIN}./Archives/edgar/1.htm`, snippet: "filing", publishedAt: "2026-06-01", score: null },
          { title: "Public IR", url: "https://ir.example.org./releases/latest", snippet: "release", publishedAt: "2026-06-01", score: null },
        ],
      }),
    });

    const res = await search.search({ query: "DEMO trailing dot" });
    assert.deepEqual(res.items.map((item) => item.url), ["https://ir.example.org./releases/latest"]);

    const redirectToExcluded: WebFetchSource = {
      async fetch(req) {
        return {
          url: req.url,
          finalUrl: "https://x.com./post",
          status: 200,
          contentType: "text/plain",
          via: "raw",
          content: "marker ".repeat(40),
          totalChars: 280,
          headers: {},
          bytes: 280,
          redirects: [req.url],
        };
      },
    };
    const fetch = createDeepSeekWebFetchSource({
      env: {} as AnalysisEnv,
      runId: "run_trailing_dot",
      ticker: "DEMO",
      maxReads: 3,
      getCounters: () => counters,
      saveCounters: (next) => {
        counters = next;
      },
      onPageStored: (_page, next) => {
        counters = next;
      },
      directSource: redirectToExcluded,
    });

    await assert.rejects(
      () => fetch.fetch({ url: "https://x.com./post" }),
      (err: unknown) => err instanceof WebFetchError && err.code === "web_fetch_disallowed_url",
    );
    await assert.rejects(
      () => fetch.fetch({ url: "https://ir.example.org/start" }),
      (err: unknown) => err instanceof WebFetchError && err.code === "web_fetch_disallowed_redirect",
    );
  });
});
