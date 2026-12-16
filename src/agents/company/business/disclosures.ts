/** Letters and digits only, with `&` read as `and`, so `Compute & Networking` and `ComputeAndNetworking` are one name. */
export const compactName = (value: string) => value.normalize("NFKC").toLowerCase().replace(/&/g, "and").replace(/[^\p{L}\p{N}]+/gu, "");
/**
 * Whether a passage names `name` in full, word for word with punctuation ignored (`Secure Access Service Edge ("SASE")
 * platform` names SASE platform), or as one member of a phrase whose members share their last word, as filings list lines
 * ("online and physical stores" names Online stores; "advertising and subscription services" names Advertising services;
 * "compute, storage, and database services" names Storage services).
 */
export function namedIn(name: string, passage: string): boolean {
  const plain = (value: string, keep = "") => value.normalize("NFKC").toLowerCase().replace(/&/g, " and ").replace(new RegExp(`[^\\p{L}\\p{N}${keep}]+`, "gu"), " ").trim();
  const words = plain(name).split(" ").filter(Boolean);
  if (!words.length) return false;
  if (` ${plain(passage)} `.includes(` ${words.join(" ")} `)) return true;
  if (words.length < 2) return false;
  const escape = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const lead = words.slice(0, -1).map(escape).join(" "), head = escape(words.at(-1)!);
  const member = "[\\p{L}\\p{N}]+(?: [\\p{L}\\p{N}]+){0,2}";
  // The node's own words open a list (or sit inside one) whose last member carries the shared word.
  const listed = new RegExp(`(?:^| )${lead}(?: ?, ?${member})* ?,? (?:and|or) ${member} ${head}(?: |,|$)`, "u");
  return listed.test(plain(passage, ",").replace(/\s*,\s*/g, " , "));
}

const SHARE_CLASS = /\s*(?:[-–—,]\s*)?(?:Class [A-Z]\b.*|(?:New )?(?:Common|Ordinary|Capital) (?:Stock|Shares)\b.*|American Depositary.*)$/i;
const LEGAL_FORM = /[,\s&]+(?:Inc|Incorporated|Corp|Corporation|Ltd|Limited|Holdings|Co|Company|PLC|N\.?V|S\.?A|AG|SE|LLC|L\.?P|Group)\.?$/i;
/**
 * The names filings use for the issuer, from its listing title: `Cloudflare, Inc. Class A Common Stock` gives
 * `Cloudflare, Inc.` and `Cloudflare`. A listing title itself never appears in a filing's prose.
 */
export function issuerNames(listing: string): string[] {
  const issuer = listing.replace(SHARE_CLASS, "").trim() || listing.trim();
  const names = [issuer];
  for (let name = issuer, previous = ""; name !== previous;) {
    previous = name;
    name = name.replace(LEGAL_FORM, "").replace(/[,\s&]+$/, "").trim();
    if (name && compactName(name).length >= 2 && !names.includes(name)) names.push(name);
  }
  return names;
}
/** A region is where a business sells, not what it sells: breaking it into products would repeat the product lines once per region. */
const REGION = /americas|europe|emea|asia|pacific|china|japan|taiwan|international|domestic|united\s?states|north\s?america|latin\s?america|geograph|region/i;
const GEO_RESIDUAL = /^(?:filing-)?(?:all[-_\s]*)?other(?:\s+(?:countries|regions|geographies))?$|^rest\s+of\s+(?:the\s+)?world$|^row$/i;

/** True when every segment in a partition is a geographic region (or a residual "Other" bucket alongside named regions). */
export function isGeographicSegmentPartition(segments: readonly { id: string; name: string }[]): boolean {
  if (!segments.length) return false;
  let hasNamedRegion = false;
  for (const segment of segments) {
    const isRegion = REGION.test(`${segment.id} ${segment.name}`);
    const isResidual = GEO_RESIDUAL.test(segment.id.trim()) || GEO_RESIDUAL.test(segment.name.trim());
    if (!isRegion && !isResidual) return false;
    if (isRegion) hasNamedRegion = true;
  }
  return hasNamedRegion;
}
