import type { ArtifactKind, PublishedArtifact } from "../../../foundation/publishing/artifact-contract.ts";
import {
  artifactId,
  listPublishedArtifactEditions,
  readArtifactEdition,
  readPreview,
  readPublishedArtifact,
  type ArtifactEnricher,
  type ArtifactStoreEnv,
} from "../../../foundation/publishing/artifact/store.ts";
import type { Locale } from "../../../lib/locale.ts";
import { companyResearchDependencyStatus, publicClaimUsable, readPublicResearch } from "../../market/shared/index.ts";
import { readFilingImpact } from "./impact-publication.ts";

function makeFilingArtifactEnricher(includeImpact = true): ArtifactEnricher {
  return {
    async enrichPublished(env, id, stored, artifact) {
      const [impact, freshness] = await Promise.all([
        includeImpact && artifact.kind === "filing-report"
          ? readFilingImpact(env, id, artifact.version, stored.hash)
          : Promise.resolve(undefined),
        artifact.researchContext
          ? companyResearchDependencyStatus(env, `${id}:v${stored.document.version}`).catch(() => ({ status: "unavailable" as const }))
          : Promise.resolve(null),
      ]);
      if (artifact.kind === "filing-report") {
        artifact.sourceHash = stored.hash;
        if (includeImpact) {
          artifact.filingImpact = impact ?? null;
          artifact.filingImpactState = "published";
        }
      }
      if (freshness) {
        artifact.researchFreshness = freshness.status;
      }
    },
    async enrichPreview(env, id, version, canonical, artifact) {
      if (artifact.kind === "filing-report") {
        artifact.sourceHash = canonical.hash;
        artifact.filingImpact = await readFilingImpact(env, id, version, canonical.hash);
        artifact.filingImpactState = "preview";
        artifact.researchContext = canonical.document.researchContext;
        artifact.researchFreshness = "valid";
        for (const use of artifact.researchContext?.uses ?? []) {
          if (use.decision === "adopted") {
            const source = await readPublicResearch(env, use.reportId, { version: use.version });
            if (!source.report || !publicClaimUsable(source.report, use.claimId)) {
              artifact.researchFreshness = "review_required";
            }
          }
        }
      }
    },
  };
}

export const filingArtifactEnricher: ArtifactEnricher = makeFilingArtifactEnricher(true);
const filingArtifactEnricherNoImpact: ArtifactEnricher = makeFilingArtifactEnricher(false);

export function readEnrichedFilingArtifact(
  env: ArtifactStoreEnv,
  kind: ArtifactKind,
  ticker: string,
  subject: string,
  locale?: Locale | null,
  options: { includeImpact?: boolean } = {},
): Promise<PublishedArtifact | null> {
  return readPublishedArtifact(
    env,
    kind,
    ticker,
    subject,
    locale,
    options.includeImpact === false ? filingArtifactEnricherNoImpact : filingArtifactEnricher,
  );
}

export function readEnrichedFilingArtifactEdition(
  env: ArtifactStoreEnv,
  id: string,
  version: number,
  locale?: Locale | null,
  options: { requirePublicationProof?: boolean; includeImpact?: boolean } = {},
): Promise<PublishedArtifact | null> {
  return readArtifactEdition(env, id, version, locale, {
    requirePublicationProof: options.requirePublicationProof,
    enricher: options.includeImpact === false ? filingArtifactEnricherNoImpact : filingArtifactEnricher,
  });
}

export function readEnrichedArtifactPreview(
  env: ArtifactStoreEnv,
  token: string,
  now = Date.now(),
): Promise<PublishedArtifact | null> {
  return readPreview(env, token, now, filingArtifactEnricher);
}

export function listFilingArtifactEditions(
  env: Pick<ArtifactStoreEnv, "DB">,
  ticker: string,
  subjects: readonly string[],
  options: { requirePublicationProof?: boolean; limit?: number } = {},
) {
  return listPublishedArtifactEditions(env, "filing-report", ticker, subjects, options);
}

export { artifactId, type ArtifactStoreEnv };
