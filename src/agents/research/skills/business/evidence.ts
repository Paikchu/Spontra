import type { ResearchReferenceInput } from "../../contract.ts";

export const businessPacingGuide = `优先在 8–12 轮内完成取证。已知网址直接用 web_fetch 读取正文，多篇独立资料可并行调用 web_search、web_fetch 或 read/grep。正文建议 2500–4000 个汉字，尽量一次写完。一段只讲一件事，保留计量口径和例外。把已发生的事实和有条件的推演分成两句，假想客户和推断要明示。不要根据产品规格猜实际订单，也不要用功能条款推定用户行为。没有合同或价目表就明确写收费方式未知，禁止凭配置或能力推导实际付费单位。引用请在段内写明，不用“同上”。标题也要有据。引用 /workspace/in/prior-filings/ 申报文件时，在链接旁保留文件头标出的精确 sourceId（sec-...）。修订只改有问题的行，不要重抄整份报告。\n`;

export type SourceDocument = {
  id: string;
  title: string;
  text: string;
  url?: string;
  finalUrl?: string;
  date?: string | null;
  sha256?: string;
};

type WebPageLike = {
  id: string;
  title: string;
  text: string;
  url: string;
  finalUrl?: string;
  publishedAt?: string | null;
  fetchedAt?: string;
  sha256?: string;
  r2Key?: string | null;
  createdAt?: number;
};

type WebDocumentsInput =
  | { used?: { searches: number; webReads: number }; pages: ReadonlyArray<WebPageLike> }
  | { fetched?: Record<string, WebPageLike> };

function extractWebPages(web: WebDocumentsInput): readonly WebPageLike[] {
  if ("pages" in web && Array.isArray(web.pages) && web.pages.length > 0) return web.pages;
  if ("fetched" in web && web.fetched) return Object.values(web.fetched);
  if ("pages" in web && Array.isArray(web.pages)) return web.pages;
  return [];
}

export function evidenceDocuments(
  web: WebDocumentsInput,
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
    ...extractWebPages(web).map((p) => ({
      id: p.id,
      title: p.title,
      text: p.text,
      url: p.finalUrl || p.url,
      ...(p.finalUrl && p.finalUrl !== p.url ? { finalUrl: p.url } : {}),
      date: p.publishedAt ?? null,
      ...(p.sha256 ? { sha256: p.sha256 } : {}),
    })),
    ...local,
    ...supplied,
  ].filter((d) => d.text.trim());
}

export type EvidenceEntry = {
  sourceId: string;
  quote: string;
  claim: string;
  scope: string;
  offset: number;
  url?: string;
  date?: string | null;
};

export function passageAt(doc: SourceDocument, e: EvidenceEntry) {
  if (doc.id !== e.sourceId || doc.text.slice(e.offset, e.offset + e.quote.length) !== e.quote) return null;
  const start = Math.max(0, e.offset - 160);
  return { start, text: doc.text.slice(start, e.offset + e.quote.length + 160) };
}
