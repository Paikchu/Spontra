import assert from "node:assert/strict";
import test from "node:test";
import type { AnalysisEnv } from "../../../operations.ts";
import { secArchiveRoot } from "../../../foundation/sec-archive/sec-sources.ts";
import { createMacroEdgarReader } from "./macro-edgar.ts";
import type { MacroCompanyEvidence } from "./macro-evidence.ts";

const asOf = "2026-11-05T15:00:00Z";
const before = "2026-11-05T14:00:00Z";
const period = "2026-09-30";
const acc = (n: number) => "0000000042-26-" + String(n).padStart(6, "0");
const env = { SEC_USER_AGENT: "Spontra local test contact@test.invalid" } as AnalysisEnv;

function local(ticker = "TEST"): MacroCompanyEvidence {
  return { ticker, asOf, status: "missing", latestFiling: null, latestUpdate: null, business: null, earnings: null, gaps: [] };
}
function prior(): MacroCompanyEvidence {
  return {
    ...local(), status: "current",
    latestFiling: {
      form: "10-Q", reportDate: "2026-06-30", filingDate: "2026-08-01", items: "", acceptedAt: "2026-08-01T12:00:00Z",
      documentUrl: secArchiveRoot(42, acc(1)) + "/1.htm", accessionNumber: acc(1), excerpt: "old facts",
    },
    earnings: { publicationId: "old", dataAsOf: "2026-08-01", publishedAt: before, accessionNumber: acc(1), title: "earnings", excerpt: "old report" },
  };
}

function filing(n: number, form: string, accepted = before, reportDate = period, items = "") {
  return {
    accessionNumber: acc(n), acceptanceDateTime: accepted, form, items, reportDate,
    filingDate: (accepted || asOf).slice(0, 10), primaryDocument: n + ".htm",
  };
}
function submissions(rows: ReturnType<typeof filing>[], cik = 42) {
  const fields = Object.keys(rows[0]!) as (keyof ReturnType<typeof filing>)[];
  const recent = Object.fromEntries(fields.map((k) => [k, rows.map((r) => r[k])]));
  return Response.json({ cik, tickers: ["TEST"], filings: { recent } });
}

function fixture(respond: (path: string) => Response) {
  const calls: string[] = [];
  const fetcher: typeof fetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    calls.push(path);
    assert.equal(init?.method ?? "GET", "GET");
    assert.equal(new Headers(init?.headers).get("user-agent"), env.SEC_USER_AGENT);
    if (path.includes("/files/")) return Response.json({ fields: ["cik", "name", "ticker"], data: [[42, "Test", "TEST"], [99, "Other", "OTHER"]] });
    return respond(path);
  };
  return { calls, read: createMacroEdgarReader(env, fetcher) };
}

test("EDGAR verifies the period, issuer, accepted time, accession and units before selecting XBRL revisions", async () => {
  const fact = { accn: acc(2), form: "10-Q", filed: "2026-11-05", start: "2026-07-01", end: period, val: 12345 };
  const { calls, read } = fixture((path) => {
    if (path.includes("/submissions/")) return submissions([
      filing(5, "10-Q/A", "2026-11-05T15:01:00Z"),
      filing(4, "10-Q/A", ""), filing(3, "10-Q/A", "2026-11-05T14:15:00Z", "2026-06-30"),
      filing(2, "10-Q"), filing(1, "10-Q", "2026-08-01T12:00:00Z", "2026-06-30"),
    ]);
    return Response.json({ cik: 42, facts: { "us-gaap": {
      Revenues: { units: { USD: [
        fact, { ...fact, start: "2026-01-01", val: 22222 }, { ...fact, end: "2026-06-30", val: 33333 },
        { ...fact, form: "10-K", val: 44444 }, { ...fact, filed: "2026-12-01", accn: acc(5), val: 55555 },
      ] } },
      EarningsPerShareDiluted: { units: { USD: [{ ...fact, val: 66666 }] } },
    } } });
  });
  const result = await read("TEST", asOf, prior());
  assert.equal(result.latestFiling?.accessionNumber, acc(2));
  assert.match(result.latestFiling!.excerpt!, /单季.*revenue 12345 USD/);
  assert.equal(result.latestUpdate?.accessionNumber, acc(3));
  assert.equal(result.earnings, null);
  assert.equal(result.status, "partial");
  assert.match(result.gaps.join(" "), /同日/);
  assert.doesNotMatch(JSON.stringify(result), /22222|33333|44444|55555|66666|old facts|old report/);
  assert.equal(calls.length, 3);
});

test("a standalone Item 2.02 release stays separate and cites its own visible exhibit", async () => {
  const { read } = fixture((path) => {
    if (path.includes("/submissions/")) return submissions([
      filing(4, "8-K", "2026-11-05T14:35:00Z", "", "5.02"), filing(3, "8-K", before, "", "2.02,9.01"),
    ]);
    if (path.endsWith("-index.htm")) return new Response(
      '<tr><td>2</td><td>Earnings release</td><td><a href="/release.htm">Press</a></td><td>EX-99.1</td></tr>');
    if (path.endsWith("release.htm")) return new Response(
      '<div hidden><p>Revenue increased by 77% this quarter due to demand.</p></div>' +
      '<p>Quarterly revenue increased by 12% due to higher demand for operating services.</p>');
    throw new Error("Unexpected request");
  });
  const result = await read("TEST", asOf, local());
  assert.equal(result.latestFiling, null);
  assert.equal(result.latestUpdate?.accessionNumber, acc(4));
  assert.equal(result.latestUpdate?.excerpt, null);
  assert.equal(result.earningsRelease?.documentUrl, secArchiveRoot(42, acc(3)) + "/release.htm");
  assert.match(result.earningsRelease!.excerpt!, /increased by 12%/);
  assert.doesNotMatch(result.earningsRelease!.excerpt!, /77%/);
});

test("a newer amendment with inaccessible content cannot inherit an earlier quarter or a different issuer's facts", async () => {
  const { read } = fixture((path) => {
    if (path.includes("/submissions/")) return submissions([filing(2, "10-Q/A")]);
    if (path.includes("/companyfacts/")) return Response.json({ cik: 99, facts: { "us-gaap": {
      Revenues: { units: { USD: [{ form: "10-Q/A", accn: acc(2), start: "2026-07-01", end: period, filed: "2026-11-05", val: 12345 }] } },
    } } });
    return new Response("<p>Revenue increased by 22% following recent improvements in pricing.</p>", { headers: { "content-length": "9000000" } });
  });
  const result = await read("TEST", asOf, prior());
  assert.equal(result.status, "partial");
  assert.equal(result.latestFiling?.accessionNumber, acc(2));
  assert.equal(result.earnings, null);
  assert.equal(result.latestFiling?.excerpt, null);
});

test("a batch shares one directory and stops SEC requests after a rate limit response", async () => {
  const { calls, read } = fixture(() => new Response(null, { status: 429 }));
  const saved = prior();
  const [a, b] = await Promise.all([read("TEST", asOf, saved), read("OTHER", asOf, local("OTHER"))]);
  assert.equal(calls.length, 2);
  assert.equal(a.status, "partial");
  assert.equal(saved.status, "current");
  assert.equal(a.latestFiling?.excerpt, "old facts");
  assert.match(a.gaps.join(" "), /未能从 SEC/);
  assert.equal(b.status, "missing");
  assert.equal(b.latestFiling, null);
});

test("a verified 10-Q reuses the matching local report, without requesting Company Facts", async () => {
  const { calls, read } = fixture(() => submissions([
    filing(2, "10-Q", "2026-11-05T16:00:00Z"), filing(1, "10-Q", "2026-08-01T12:00:00Z", "2026-06-30"),
  ]));
  const result = await read("TEST", asOf, prior());
  assert.equal(result.status, "current");
  assert.equal(result.latestFiling?.accessionNumber, acc(1));
  assert.equal(result.earnings?.publicationId, "old");
  assert.equal(calls.length, 2);
});

test("company submissions from another issuer cannot overwrite local data", async () => {
  const { calls, read } = fixture(() => submissions([filing(2, "10-Q")], 99));
  const result = await read("TEST", asOf, prior());
  assert.equal(result.status, "partial");
  assert.equal(result.latestFiling?.accessionNumber, acc(1));
  assert.match(result.gaps.join(" "), /未能从 SEC/);
  assert.equal(calls.length, 2);
});

test("an unlabelled 6-K can supply visible source text but never becomes an annual filing", async () => {
  const { read } = fixture((path) => {
    if (path.includes("/submissions/")) return submissions([filing(5, "6-K")]);
    if (path.endsWith("-index.htm")) return new Response("<html>no exhibits</html>");
    return new Response("<p>During the third quarter, revenue rose 12% thanks to increasing demand.</p>");
  });
  const result = await read("TEST", asOf, local());
  assert.equal(result.status, "partial");
  assert.equal(result.latestFiling, null);
  assert.equal(result.earnings, null);
  assert.equal(result.latestUpdate?.form, "6-K");
  assert.match(result.latestUpdate!.excerpt!, /rose 12%/);
});
