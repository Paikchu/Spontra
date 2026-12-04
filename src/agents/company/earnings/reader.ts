import { getAbsorbedEarningsAccessions, getMergedEarningsContext, getPublicFiling, getPublicFilingPage } from "./sec/public-api.ts";
import { readEventsResponse } from "./sec-events/read.ts";
import { readEventsPublication, trimEventsForRail } from "./sec-events/events-runtime.ts";
import { readFilingImpact } from "./impact-publication.ts";
import {
  filingArtifactEnricher,
  listFilingArtifactEditions,
  readEnrichedArtifactPreview,
  readEnrichedFilingArtifact,
  readEnrichedFilingArtifactEdition,
} from "./artifact-reader.ts";

export const earningsAgentReader = {
  getAbsorbedEarningsAccessions,
  getMergedEarningsContext,
  getPublicFiling,
  getPublicFilingPage,
  readEventsResponse,
  readEventsPublication,
  trimEventsForRail,
  readFilingImpact,
  filingArtifactEnricher,
  listFilingArtifactEditions,
  readEnrichedFilingArtifact,
  readEnrichedFilingArtifactEdition,
  readEnrichedArtifactPreview,
};

export {
  getAbsorbedEarningsAccessions,
  getMergedEarningsContext,
  getPublicFiling,
  getPublicFilingPage,
  readEventsResponse,
  readEventsPublication,
  trimEventsForRail,
  readFilingImpact,
  filingArtifactEnricher,
  listFilingArtifactEditions,
  readEnrichedFilingArtifact,
  readEnrichedFilingArtifactEdition,
  readEnrichedArtifactPreview,
};
