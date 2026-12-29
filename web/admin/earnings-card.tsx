import { ArrowDown, ArrowUp } from "reicon-react";
import type { FilingCardHighlight, FilingOverallSignal } from "@/src/foundation/sec-filings/report-contract";

export function EarningsSignal({ signal }: { signal: FilingOverallSignal | null | undefined }) {
  if (!signal) return null;
  const up = signal.direction === "up";
  const Icon = up ? ArrowUp : ArrowDown;
  const label = `基本面${up ? "改善" : "承压"}，强度 ${signal.strength} / 3`;
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className={`inline-flex shrink-0 items-center rounded-full px-1.5 py-0.5 -space-x-0.5 ${up ? "bg-gain-soft text-gain" : "bg-loss-soft text-loss"}`}
    >
      {Array.from({ length: signal.strength }, (_, i) => <Icon key={i} size={13} strokeWidth={2.2} aria-hidden="true" />)}
    </span>
  );
}

const markers = {
  positive: ["改善", "text-gain", <ArrowUp key="up" size={12} strokeWidth={2} />],
  negative: ["承压", "text-loss", <ArrowDown key="down" size={12} strokeWidth={2} />],
  risk: ["风险", "text-caution", "!"],
  neutral: ["中性", "text-muted-foreground", "•"],
} as const;

export function EarningsHighlights({ points, compact = false }: { points?: FilingCardHighlight[]; compact?: boolean }) {
  if (!points?.length) return null;
  return (
    <span className={`my-1 grid gap-1.5 text-left leading-relaxed [overflow-wrap:anywhere] ${compact ? "text-xs" : "text-sm"}`}>
      {points.map(({ signal, text }) => {
        const [label, color, marker] = markers[signal];
        return (
          <span key={text} className="flex items-start gap-1.5">
            <span className={`mt-px inline-flex size-4 shrink-0 items-center justify-center rounded-full border border-current/30 font-semibold ${color}`} aria-hidden="true">
              {marker}
            </span>
            <span><span className="sr-only">{label}，</span>{text}</span>
          </span>
        );
      })}
    </span>
  );
}
