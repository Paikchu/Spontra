import assert from "node:assert/strict";
import test from "node:test";
import type { AnalysisEnv } from "../../operations.ts";
import { SEC_DOMAIN } from "../../foundation/sec-archive/sec-sources.ts";
import { DirectPageProvider, readPageDirect } from "../web-search/page.ts";
import type { SearchProvider } from "../web-search/types.ts";
import { publicUrl } from "../web-search/validation.ts";
import { emptyWorkspaceWebState, executeWebRead } from "./web-module.ts";

const env = {} as AnalysisEnv;
const policy = { operationId: "test", maxSearches: 1, maxWebReads: 1 };
const ir = "https://ir.example.org/releases/latest";
const wire = "https://media.example.org/article";
const fallback: SearchProvider = {
  id: "offline",
  async search() { throw new Error("unexpected search"); },
  async fetchContent({ url }) {
    return { kind: "content", url, text: "Fallback text", format: "markdown", completeness: "unverified" };
  },
};

test("the source ledger cites the actual destination across relative and external redirects", async () => {
  const state = emptyWorkspaceWebState();
  state.hits.push({ id: "h1", url: ir, title: "IR release", snippet: "", publishedAt: "2026-01-01" });
  const visits: string[] = [];
  const reader = new DirectPageProvider(fallback, {
    fetcher: async (input, init) => {
      assert.equal(init?.redirect, "manual");
      visits.push(String(input));
      if (input === ir) return new Response(null, { status: 302, headers: { location: "./redirect" } });
      if (input !== wire) return Response.redirect(wire);
      return new Response("A wire story. ".repeat(60));
    },
  });
  const page = await executeWebRead(env, policy, state, "h1", { fetchPage: url => reader.fetchContent({ url }) });
  assert.deepEqual(visits, [ir, "https://ir.example.org/releases/redirect", wire]);
  assert.equal(state.fetched[page.id]?.url, wire);
  assert.equal(state.fetched[page.id]?.finalUrl, wire);
  assert.equal(page.title, "media.example.org");
  assert.equal(page.publishedAt, null);
  assert.match(page.text, /<untrusted source="media\.example\.org">/);
  for (const target of ["h1", ir, wire]) {
    const prior = await executeWebRead(env, policy, state, target);
    assert.equal(prior.reused, true);
    assert.equal(prior.id, page.id);
  }
  assert.equal(state.used.webReads, 1);
  await assert.rejects(executeWebRead(env, { ...policy, allowedDomains: ["ir.example.org"] }, state, ir), /outside allowedDomains/);
});

test("a direct page has a known final URL, but an opaque fallback cannot establish provenance", async () => {
  for (const direct of [true, false]) {
    const state = emptyWorkspaceWebState();
    const reader = new DirectPageProvider(fallback, {
      fetcher: async () => direct ? new Response("Official release. ".repeat(60)) : new Response(null, { status: 403 }),
    });
    const page = await executeWebRead(env, policy, state, ir, { fetchPage: url => reader.fetchContent({ url }) });
    assert.equal(page.url, ir);
    assert.equal(state.fetched[page.id]?.finalUrl, direct ? ir : undefined);
    assert.match(page.text, direct ? /Official release/ : /Fallback text/);
  }
});

test("a redirect cannot bypass workspace domain restrictions or charge a rejected read", async () => {
  const state = emptyWorkspaceWebState();
  const restricted = { ...policy, allowedDomains: ["ir.example.org"] };
  for (const finalUrl of [wire, "https://x.com/post", `https://www.${SEC_DOMAIN}/Archives/data`]) {
    await assert.rejects(executeWebRead(env, restricted, state, ir, {
      fetchPage: async () => ({ text: "Rejected", finalUrl }),
    }), /outside allowedDomains|excluded by policy|SEC archive/);
  }
  assert.deepEqual(state, emptyWorkspaceWebState());
});

test("trailing-dot hostnames cannot bypass publicUrl, redirects, or excluded-host policy", async () => {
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

  const state = emptyWorkspaceWebState();
  await assert.rejects(
    executeWebRead(env, policy, state, "https://x.com./post", {
      fetchPage: async (url) => ({ text: "marker", finalUrl: url }),
    }),
    /excluded by policy/,
  );

  await assert.rejects(
    executeWebRead(env, policy, state, ir, {
      fetchPage: async () => ({ text: "marker", finalUrl: "https://x.com./post" }),
    }),
    /excluded by policy/,
  );

  const allowedPage = await executeWebRead(
    env,
    { ...policy, allowedDomains: ["ir.example.org"] },
    state,
    "https://ir.example.org./releases/latest",
    {
      fetchPage: async (url) => ({ text: "Official release.", finalUrl: url }),
    },
  );
  assert.equal(allowedPage.url, "https://ir.example.org./releases/latest");
  assert.match(allowedPage.text, /<untrusted source="ir\.example\.org">/);
});
