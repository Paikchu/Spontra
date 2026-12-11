import type { ComposerState, TrackedIssue } from "../publishing/artifact/document.ts";

/** Compact persisted message in a studio subagent session (never stores base64 images). */
export type StudioToolCallRecord = {
  id: string;
  name: string;
  arguments: string;
};

export type StudioMessage =
  | { role: "user"; content: string }
  | { role: "assistant"; content: string; reasoning?: string; toolCalls?: StudioToolCallRecord[] }
  | { role: "tool"; toolCallId: string; name: string; content: string };

export type StudioSubagentSession = {
  messages: StudioMessage[];
  calls: number;
  totalTurns: number;
};

export type StudioQaReport = {
  id: string;
  at: string;
  round: number;
  passed: boolean;
  visualReviewed: boolean;
  scores: Record<string, number> | null;
  issues: TrackedIssue[];
  summary: string;
  viewports: string[];
  focusBlocks?: string[];
  unavailable?: string | null;
};

export type StudioDialogueEntry = {
  at: string;
  peer: "designer" | "visual-qa";
  mode?: string;
  prompt: string;
  reply: string;
  changedBlocks?: string[];
  addedCharts?: string[];
  addedDiagrams?: string[];
  reportId?: string;
  contentChanged?: boolean;
};

export type StudioBriefFigure = {
  label: string;
  value: string;
  ref?: string;
  change?: string;
  polarity?: "positive" | "negative" | "risk" | "neutral";
};

export type StudioBriefTable = {
  title: string;
  columns: string[];
  rows: string[][];
  sourceIds?: string[];
};

export type StudioBriefSection = {
  id: string;
  title: string;
  intent: string;
  priority: "hero" | "core" | "supporting" | "appendix";
  keyPoints: string[];
  keyFigures?: StudioBriefFigure[];
  tables?: StudioBriefTable[];
  chartIdeas?: string[];
  diagramIdeas?: string[];
  sourceIds: string[];
};

export type StudioResearchBrief = {
  headline: string;
  thesis: string;
  visualDirection?: string;
  sections: StudioBriefSection[];
  updatedAt: string;
};

export type ArtifactStudioState = {
  brief?: StudioResearchBrief;
  designerSession?: StudioSubagentSession;
  qaSession?: StudioSubagentSession;
  qaReports: StudioQaReport[];
  dialogue: StudioDialogueEntry[];
  semanticPassDigest?: string | null;
  renderPassDigest?: string | null;
};

export function ensureStudioState(composer: Pick<ComposerState, "studio">): ArtifactStudioState {
  return (composer.studio ??= {
    qaReports: [],
    dialogue: [],
    semanticPassDigest: null,
    renderPassDigest: null,
  });
}

export function createSubagentSession(): StudioSubagentSession {
  return { messages: [], calls: 0, totalTurns: 0 };
}
