export const ANALYSIS_API_SCHEMA_VERSION = "analysis-api.v1";

export const ANALYSIS_ERROR_STATUS = {
  INVALID_TICKER: 400,
  INVALID_CURSOR: 400,
  ROUTE_NOT_FOUND: 404,
  STORAGE_UNAVAILABLE: 503,
} as const;

export type AnalysisErrorCode = keyof typeof ANALYSIS_ERROR_STATUS;

export type AnalysisErrorBody = {
  apiSchemaVersion: typeof ANALYSIS_API_SCHEMA_VERSION;
  error: string;
  code: AnalysisErrorCode;
};
