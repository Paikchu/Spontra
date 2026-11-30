import type { AgentId } from "../../types.ts";

export type EvaluationTargetRef = {
  agentId: AgentId;
  artifactId: string;
  ticker?: string;
  version: string;
  evalGuideVersion: string;
};

export type RubricDimensionScore = {
  dimension: string;
  score: number;
  maxScore: number;
  rationale: string;
};

export type NegativeFeedbackItem = {
  severity: "critical" | "major" | "minor";
  category: "evidence" | "calculation" | "logic" | "presentation" | "completeness";
  description: string;
  targetSection?: string;
  suggestedFix: string;
};

export type ReportQualityEvaluation = {
  schemaVersion: "rsi-evaluation.v1";
  evaluationId: string;
  target: EvaluationTargetRef;
  overallScore: number;
  dimensions: RubricDimensionScore[];
  negativeFeedback: NegativeFeedbackItem[];
  evaluatedAt: string;
};

export type HarnessEvolutionProposal = {
  schemaVersion: "rsi-evolution-proposal.v1";
  proposalId: string;
  targetAgentId: AgentId;
  basedOnEvaluations: string[];
  hypothesis: string;
  proposedHarnessChanges: string[];
  expectedMetricDelta: string;
  status: "proposed" | "accepted" | "rejected" | "applied";
  createdAt: string;
};
