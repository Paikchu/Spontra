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

export const filingArtifactEnricher: ArtifactEnricher = {
  async enrichPublished(_env, _id, stored, artifact) {
    if (artifact.kind === "filing-report") {
      artifact.sourceHash = stored.hash;
    }
  },
  async enrichPreview(_env, _id, _version, canonical, artifact) {
    if (artifact.kind === "filing-report") {
      artifact.sourceHash = canonical.hash;
    }
  },
};

export function readEnrichedFilingArtifact(
  env: ArtifactStoreEnv,
  kind: ArtifactKind,
  ticker: string,
  subject: string,
  locale?: Locale | null,
): Promise<PublishedArtifact | null> {
  return readPublishedArtifact(env, kind, ticker, subject, locale, filingArtifactEnricher);
}

export function readEnrichedFilingArtifactEdition(
  env: ArtifactStoreEnv,
  id: string,
  version: number,
  locale?: Locale | null,
  options: { requirePublicationProof?: boolean } = {},
): Promise<PublishedArtifact | null> {
  return readArtifactEdition(env, id, version, locale, {
    requirePublicationProof: options.requirePublicationProof,
    enricher: filingArtifactEnricher,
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
