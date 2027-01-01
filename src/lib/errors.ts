import { type AnalysisErrorCode } from "./common.ts";

export class AnalysisRequestError extends Error {
  readonly code: AnalysisErrorCode;

  constructor(code: AnalysisErrorCode, message: string) {
    super(message);
    this.name = "AnalysisRequestError";
    this.code = code;
  }
}
