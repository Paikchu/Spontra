import { readFileSync } from "node:fs";
import { evaluate, loadSuite } from "./score.mjs";
const [batch, review, flag] = process.argv.slice(2);
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
if (!batch) {
  const suite = loadSuite();
  console.table(
    suite.cases.map((c) => ({
      id: c.id,
      sector: c.sector,
      form: c.form,
      questions: c.facts.length + 2,
      risks: c.risks.length,
    })),
  );
  console.log(
    "Inventory only. To score: npm run --silent benchmark:filings -- runs.json [reviews.json] [--strict]",
  );
} else {
  const result = evaluate(read(batch), review && review !== "--strict" ? read(review) : {});
  console.log(JSON.stringify(result, null, 2));
  if ((review === "--strict" || flag === "--strict") && !result.summary.fullComparisonReady)
    process.exitCode = 1;
}
