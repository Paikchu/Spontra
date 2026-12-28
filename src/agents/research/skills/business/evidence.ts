import { z } from "zod";
import type { WorkspaceModuleFunctions } from "@cloudflare/computer";
import type { WorkspaceWebState } from "../../../../ai/computer/contract.ts";
import type { ResearchReferenceInput } from "../../contract.ts";

export const BUSINESS_TOOLS = ["collectEvidence"] as const;
export type BusinessToolName = (typeof BUSINESS_TOOLS)[number];

export function businessToolGuide(tools: readonly BusinessToolName[]): string {
  if (!tools.includes("collectEvidence")) return "";
  return `用 import { collectEvidence } from "codemode:business"。await collectEvidence() 返回材料 ID，网页用 read 返回的 id。一次传入 await collectEvidence([{sourceId, quote, claim, scope}])。quote 是带限定条件的原文连续短句，claim 是准备写进报告的简短事实，scope 标出对象和期间。原句重复时补 offset 或扩大引文。返回 located 仅表示定位成功，未经独立审查不得当作支持结论的证明。`;
}

export const businessPacingGuide = `优先在 8–12 轮内完成取证。已知网址时把通用 read 合并到一次 exec，只返回相关片段。集中更新计划，不要回显整份计划。正文建议 2500–4000 个汉字，尽量一次写完。一段只讲一件事，保留计量口径和例外。把已发生的事实和有条件的推演分成两句，假想客户和推断要明示。不要根据产品规格猜实际订单，也不要用功能条款推定用户行为。没有合同或价目表就明确写收费方式未知，禁止凭配置或能力推导实际付费单位。引用请在段内写明，不用“同上”。标题也要有据。长文用 collectEvidence 定位支持关键数字、收费条款和估值假设的具体原句。一次 readFiling 只返回原文的一段，引用该段时在链接旁保留精确 sourceId。修订只改有问题的行，不要重抄整份报告。\n`;

export type SourceDocument = { id: string; title: string; text: string; url?: string; date?: string | null };

export function evidenceDocuments(
  web: WorkspaceWebState,
  references: ResearchReferenceInput[],
  local: SourceDocument[] = [],
): SourceDocument[] {
  const supplied = references.flatMap((r, i) => {
    if (r.kind !== "text" || !r.content.trim()) return [];
    const lines = r.content
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    // A directory of links is not a copy of the linked pages. Only a standalone URL plus
    // substantive supplied text may identify the origin of an operator-provided excerpt.
    const prose = lines.filter(
      (s) =>
        !/https?:\/\//i.test(s) &&
        !/^[\d\s./-]+$/.test(s) &&
        !/^(?:[\s#*_-]*)(?:资料|材料|参考|来源|链接|网址|参考资料|文档|source|links?|references?)?(?:目录|清单|索引|列表|链接|地址|网址|资料|材料|目录页)?[：:\s*_-]*$/i.test(
          s,
        ),
    );
    if (!prose.length || (lines.filter((s) => /https?:\/\//.test(s)).length > 1 && prose.length === 1)) return [];
    const urls = lines.filter((s) => /^https:\/\/\S+$/.test(s));
    return [
      {
        id: `ref-${i + 1}`,
        title: r.label ?? "补充材料",
        text: r.content,
        url: urls.length === 1 ? urls[0] : undefined,
      },
    ];
  });
  return [
    ...Object.values(web.fetched).map((p) => ({
      id: p.id,
      title: p.title,
      text: p.text,
      url: p.url,
      date: p.publishedAt,
    })),
    ...local,
    ...supplied,
  ].filter((d) => d.text.trim());
}

const entry = z.object({
  sourceId: z.string().trim().min(1).max(100),
  quote: z
    .string()
    .trim()
    .min(4)
    .max(180)
    .refine((q) => !/https?:\/\//i.test(q) && /[\p{L}\p{N}]/u.test(q)),
  claim: z.string().trim().min(2).max(240),
  scope: z.string().trim().min(2).max(160),
  offset: z.number().int().nonnegative().optional(),
});
export type EvidenceEntry = z.infer<typeof entry> & { offset: number; url?: string; date?: string | null };

export function passageAt(doc: SourceDocument, e: EvidenceEntry) {
  if (doc.id !== e.sourceId || doc.text.slice(e.offset, e.offset + e.quote.length) !== e.quote) return null;
  const start = Math.max(0, e.offset - 160);
  return { start, text: doc.text.slice(start, e.offset + e.quote.length + 160) };
}

// Match only contiguous verbatim text, allowing layout whitespace to vary; keep original UTF-16 offsets.
function locate(text: string, quote: string, offset?: number) {
  const literal = quote
    .split(/\s+/)
    .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("\\s+");
  const re = new RegExp(literal, offset == null ? "g" : "y");
  re.lastIndex = offset ?? 0;
  const first = re.exec(text);
  if (!first || first[0].length > 512) return { error: "not_found" } as const;
  if (offset == null) {
    re.lastIndex = first.index + 1;
    const next = re.exec(text);
    if (next) return { error: "ambiguous", offsets: [first.index, next.index] } as const;
  }
  return { offset: first.index, quote: first[0] };
}

export function businessTools(opts: {
  ticker: string;
  documents: () => SourceDocument[];
  save: (entries: EvidenceEntry[]) => Promise<void>;
}): WorkspaceModuleFunctions {
  return {
    collectEvidence: async ([raw]) => {
      const docs = opts.documents();
      if (raw == null)
        return docs.map((d) => ({ sourceId: d.id, title: d.title, url: d.url ?? null, date: d.date ?? null }));
      if (!Array.isArray(raw) || !raw.length || raw.length > 12) return { ok: false, message: "请提供 1–12 条引文。" };
      const valid: EvidenceEntry[] = [];
      const rejected = [];
      for (const [index, item] of raw.entries()) {
        const parsed = entry.safeParse(item);
        if (!parsed.success) {
          rejected.push({ index, error: "invalid_entry" });
          continue;
        }
        const e = parsed.data;
        const source = docs.find((d) => d.id === e.sourceId);
        if (!source) {
          rejected.push({ index, sourceId: e.sourceId, error: "unknown_source" });
          continue;
        }
        const match = locate(source.text, e.quote, e.offset);
        if ("error" in match) {
          rejected.push({ index, sourceId: e.sourceId, ...match });
          continue;
        }
        valid.push({ ...e, ...match, url: source.url, date: source.date });
      }
      if (valid.length) await opts.save(valid);
      console.log(
        JSON.stringify({
          event: "business-evidence",
          ticker: opts.ticker,
          saved: valid.length,
          unmatched: rejected.length,
        }),
      );
      return {
        ok: !rejected.length,
        saved: valid.length,
        unmatched: rejected.map((r) => r.sourceId ?? r.index),
        rejected,
        located: valid.map((e) => ({ sourceId: e.sourceId, offset: e.offset, quote: e.quote, support: "pending" })),
      };
    },
  };
}

export function mergeEvidence(prior: EvidenceEntry[], next: EvidenceEntry[]) {
  const unique = new Map(
    [...prior, ...next].map((e) => [JSON.stringify([e.sourceId, e.offset, e.quote, e.claim, e.scope]), e]),
  );
  return [...unique.values()].slice(-32);
}
