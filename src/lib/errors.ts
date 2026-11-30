import { ANALYSIS_ERROR_STATUS, type AnalysisErrorCode, type AnalysisErrorBody, ANALYSIS_API_SCHEMA_VERSION } from "./common.ts";
export { ANALYSIS_ERROR_STATUS, type AnalysisErrorCode, type AnalysisErrorBody } from "./common.ts";

export function analysisErrorStatus(code: AnalysisErrorCode): number {
  return ANALYSIS_ERROR_STATUS[code];
}

export function analysisErrorBody(code: AnalysisErrorCode, message: string): AnalysisErrorBody {
  return { apiSchemaVersion: ANALYSIS_API_SCHEMA_VERSION, error: message, code };
}

/** Thrown by query services; the interface gateway is the only thing that turns one into a response. */
export class AnalysisRequestError extends Error {
  readonly code: AnalysisErrorCode;

  constructor(code: AnalysisErrorCode, message: string) {
    super(message);
    this.name = "AnalysisRequestError";
    this.code = code;
  }
}
