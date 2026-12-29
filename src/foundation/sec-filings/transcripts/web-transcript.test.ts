import test from "node:test";
import assert from "node:assert/strict";
import { validateWebTranscript } from "./web-transcript.ts";

const req = { ticker: "DEMO", fiscalYear: 2026, quarter: 3, periodEnd: "2026-09-30", filedAt: "2026-10-28" } as const;
const article = "The CEO and CFO discussed operating trends and reviewed questions from the Q&A session. ".repeat(100);

test("a long earnings recap with officer titles and Q&A tags is not a transcript", () => {
  for (const headline of ["Earnings Call Highlights", "Earnings Call Summary", "Q3 results and key takeaways"]) {
    assert.equal(validateWebTranscript("# DEMO Q3 2026 " + headline + "\n" + article, req), null);
  }
});

test("transcripts can use speaker turns or a formal conference call opening", () => {
  const dialogue = ("**Lee Smith:** Good morning everyone. Our CFO will discuss operating costs.\n" +
    "**Pat Smith:** Thank you. We have a new question for the CEO.\n").repeat(45);
  const title = "# DEMO Q3 2026 Earnings Call Transcript\n";
  const ending = "\nOperator: This concludes the call. You may now disconnect.";
  assert.equal(validateWebTranscript(title + dialogue, req), null);
  assert.equal(validateWebTranscript("Navigation ".repeat(110) + "Earnings call highlights\n" + dialogue + ending, req), null);
  assert.ok(validateWebTranscript(title + dialogue + ending, req));
  assert.ok(validateWebTranscript(title + "Operator\nThank you for standing by. Welcome to the earnings call.\n" + article + ending, req));
  assert.equal(validateWebTranscript(title.replace("2026", "2024") + dialogue, req), null);
  assert.equal(validateWebTranscript(title.replace("Q3", "Q1") + dialogue, req), null);
  assert.equal(validateWebTranscript(title.replace("DEMO", "OTHER") + dialogue, req), null);
});

test("a long opening that promises Q&A and stops during prepared remarks is incomplete", () => {
  const intro = "# DEMO Q3 2026 Earnings Call Transcript\nOperator: Welcome to the earnings call. " +
    "A question-and-answer session will follow the formal presentation.\n";
  const remarks = intro + ("Chief Financial Officer: Revenue increased during the period.\n").repeat(320);
  assert.equal(validateWebTranscript(remarks, req), null);
  assert.equal(validateWebTranscript(remarks + "\n[More](https://example.org/results?ref=footer)", req), null);
  assert.ok(validateWebTranscript(remarks + "\nAnalyst: What changed?\nCEO: Orders increased.", req));
  assert.ok(validateWebTranscript(remarks + "\nOperator: There are no questions. This concludes our call.", req));
});
