import { planAnalysis, type ReviewDraft, type ReviewEvidence } from "../../../../ai/analysis/index.ts";
import type { WorkspaceWebState } from "../../../../ai/computer/contract.ts";
import { sha256 } from "../../../../lib/sha256.ts";
import type { BusinessTree, TreeBranch, TreeNode } from "../tree-contract.ts";
import type { TreeSpec, TreeState } from "./agent.ts";

export function businessAnalysisPlan(spec: TreeSpec) {
  return planAnalysis({
    kind: "business",
    evidenceCount: spec.filings.length + spec.business.children.length + Number(Boolean(spec.section)),
    historyCount: spec.history?.length ?? 0,
    complex: !spec.section || spec.business.children.length >= 4 || spec.others.length >= 4,
  });
}

/** Only previously published, earlier-period observations from this company and branch.
 * These are hypotheses for the researcher to retest, never sources for the reviewer. */
export function earlierBusinessViews(
  previous: BusinessTree | null,
  ticker: string,
  periodEnd: string,
  asOf: string,
): Record<string, string[]> {
  if (
    !previous ||
    previous.ticker !== ticker ||
    previous.periodEnd >= periodEnd ||
    !(Date.parse(previous.generatedAt) < Date.parse(asOf))
  )
    return {};
  return Object.fromEntries(
    previous.branches.map((branch) => {
      const context = [
        branch.summary?.text,
        ...branch.children.map((node) =>
          [node.name, node.summary?.text, ...node.revenue.map((model) => model.text)].filter(Boolean).join(" — "),
        ),
      ];
      return [
        branch.flowNodeId,
        context
          .filter(Boolean)
          .slice(0, 8)
          .map((text) => previous.periodEnd + " " + text!.slice(0, 400)),
      ];
    }),
  );
}

const DISCLOSURE = "disclosed-structure";

/** Only the host is allowed to supply evidence. Never use source bodies or URLs authored in tree.json. */
export function treeReviewEvidence(spec: TreeSpec, web: WorkspaceWebState): ReviewEvidence[] {
  const evidence: ReviewEvidence[] = [
    {
      id: DISCLOSURE,
      label: "Disclosed segment and its reported children",
      period: spec.periodEnd,
      text: JSON.stringify({ business: spec.business, otherBusinesses: spec.others }),
    },
  ];
  if (spec.section)
    evidence.push({
      id: "own-section",
      label: spec.section.title,
      url: spec.section.url,
      text: spec.section.text,
    });
  for (const page of Object.values(web.fetched).sort((a, b) => a.id.localeCompare(b.id))) {
    evidence.push({
      id: page.id,
      label: page.title,
      text: page.text.slice(0, 30_000),
      url: page.url,
      ...(page.publishedAt ? { period: page.publishedAt } : {}),
    });
  }
  return evidence;
}

export async function treeReviewDraft(spec: TreeSpec, state: TreeState, web: WorkspaceWebState): Promise<ReviewDraft> {
  const sections = [
    {
      id: "root",
      text: JSON.stringify({ company: spec.companyName, business: spec.business, summary: state.rootSummary }),
      refs: [DISCLOSURE, ...(state.rootSummary?.sourceIds ?? [])],
    },
  ];
  for (const node of state.drafts) {
    const parent = state.drafts.find((other) => other.id === node.parentId);
    const refs = new Set([
      ...(node.flowNodeId ? [DISCLOSURE] : []),
      ...(node.anchor?.sourceIds ?? []),
      ...(node.summary?.sourceIds ?? []),
      ...node.revenue.flatMap((entry) => entry.sourceIds),
    ]);
    sections.push({
      id: "node-" + node.id,
      text: JSON.stringify({ parent: parent?.name ?? spec.business.name, ...node }),
      refs: [...refs],
    });
  }
  const fingerprint = await sha256(
    JSON.stringify({
      ticker: spec.ticker,
      period: spec.periodEnd,
      asOf: spec.now,
      history: spec.history,
      sections,
      evidence: treeReviewEvidence(spec, web),
    }),
  );
  return { sections, fingerprint };
}

/** An approved branch is assembled without model-authored additions after its review. */
export function reviewedBranch(spec: TreeSpec, state: TreeState): TreeBranch {
  const children = (parentId: string | null): TreeNode[] =>
    state.drafts
      .filter((n) => n.parentId === parentId)
      .map(({ id, name, gloss, kind, flowNodeId, anchor, summary, revenue }) => ({
        id,
        name,
        kind,
        flowNodeId,
        gloss,
        summary,
        anchor,
        revenue,
        children: children(id),
      }));
  return {
    flowNodeId: spec.business.flowNodeId,
    name: spec.business.name,
    summary: state.rootSummary,
    children: children(null),
  };
}
