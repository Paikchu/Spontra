type Dimension = Record<string, number>;

const dimensionKey = (dimension: Dimension) => Object.entries(dimension).filter(([, power]) => power).sort(([a], [b]) => a.localeCompare(b)).map(([name, power]) => `${name}^${power}`).join("*") || "ratio";
const same = (a: Dimension, b: Dimension) => dimensionKey(a) === dimensionKey(b);
const baseUnit = (dimension: Dimension) => same(dimension, {}) ? "ratio" : same(dimension, { shares: 1 }) ? "shares" : Object.keys(dimension).length === 1 && Object.values(dimension)[0] === 1 ? Object.keys(dimension)[0]! : Object.entries(dimension).filter(([, power]) => power > 0).map(([name, power]) => `${name}${power === 1 ? "" : `^${power}`}`).join("*") + "/" + Object.entries(dimension).filter(([, power]) => power < 0).map(([name, power]) => `${name}${power === -1 ? "" : `^${-power}`}`).join("*");
const CURRENCIES = new Set(["USD", "EUR", "GBP", "JPY", "CNY", "HKD", "TWD", "KRW", "INR", "CAD", "AUD", "CHF", "SEK", "NOK", "DKK", "BRL", "MXN", "SGD", "ILS", "ZAR", "RUB", "NZD", "PLN", "TRY", "IDR", "THB", "MYR", "PHP", "SAR", "AED"]);
export function arithmeticUnit(unit: string): { dimension: Dimension; scale: number; baseUnit: string; ratioEvidence: boolean } {
  const name = unit.toLowerCase().replace(/[\s_()]/g, "");
  const scale = (suffix = "") => /^(k|thousands?)$/.test(suffix) ? 1e3 : /^(m|mm|mn|millions?)$/.test(suffix) ? 1e6 : /^(b|bn|billions?)$/.test(suffix) ? 1e9 : 1;
  let dimension: Dimension, factor = 1;
  if (["ratio", "pure", "number", "decimal", "fraction", "ratedecimal", "x", "multiple", "multiples", "turns", "turn"].includes(name)) dimension = {};
  else if (["percent", "%", "ratepercent", "percentagepoints"].includes(name)) { dimension = {}; factor = 0.01; }
  else if (["bp", "bps", "basispoint", "basispoints"].includes(name)) { dimension = {}; factor = 0.0001; }
  else if (["weeks", "week"].includes(name)) dimension = { weeks: 1 };
  else if (["gw", "entity", "segment"].includes(name)) dimension = { [name === "gw" ? "GW" : name]: 1 };
  else if (["days", "day", "years", "year"].includes(name)) dimension = { [name.startsWith("day") ? "days" : "years"]: 1 };
  else {
    const shares = /^shares?(k|thousands?|m|mm|mn|millions?|b|bn|billions?)?$/.exec(name);
    const money = /^([a-z]{3})(k|thousands?|m|mm|mn|millions?|b|bn|billions?)?(\/shares?)?$/.exec(name);
    if (shares) { dimension = { shares: 1 }; factor = scale(shares[1]); }
    else if (money && CURRENCIES.has(money[1]!.toUpperCase())) { dimension = { [money[1]!.toUpperCase()]: 1, ...(money[3] ? { shares: -1 } : {}) }; factor = scale(money[2]); }
    else throw new Error(`Unknown or unsupported source/output unit: ${unit}`);
  }
  return { dimension, scale: factor, baseUnit: baseUnit(dimension), ratioEvidence: same(dimension, {}) && name !== "number" };
}
