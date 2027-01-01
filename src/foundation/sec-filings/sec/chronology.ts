// The SEC filing day is what readers see. Within it, use the acceptance
// instant, then the accession. A reporting period or transaction date is not a filing time.
export function acceptanceTime(value: unknown): string | undefined {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/i.test(value)) return;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

type Disclosure = { acceptedAt?: string } & ({ filingDate: string; accessionNumber: string } | { filedAt: string; id: string });

export function newestDisclosure(a: Disclosure, b: Disclosure): number {
  const dayA = "filingDate" in a ? a.filingDate : a.filedAt;
  const dayB = "filingDate" in b ? b.filingDate : b.filedAt;
  if (dayA !== dayB) return dayB.localeCompare(dayA);
  const byTime = (b.acceptedAt ?? "").localeCompare(a.acceptedAt ?? "");
  return byTime || ("id" in b ? b.id : b.accessionNumber).localeCompare("id" in a ? a.id : a.accessionNumber);
}
