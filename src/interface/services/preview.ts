import { readEnrichedArtifactPreview } from "../../agents/company/earnings/index.ts";
import type { ArtifactStoreEnv } from "../../foundation/publishing/artifact/store.ts";
import type { PublishedArtifact } from "../../foundation/publishing/artifact-contract.ts";
import type { InterfaceReadEnv } from "../types.ts";
import { withFilingImpactTranslations } from "./access.ts";

export async function getArtifactPreview(
  env: InterfaceReadEnv,
  token: string,
): Promise<{ schemaVersion: "artifact-preview.v1"; artifact: PublishedArtifact } | null> {
  const draft = await readEnrichedArtifactPreview(env as unknown as ArtifactStoreEnv, token);
  if (!draft) return null;
  return {
    schemaVersion: "artifact-preview.v1",
    artifact: await withFilingImpactTranslations(env.DB!, draft, draft.lang),
  };
}
