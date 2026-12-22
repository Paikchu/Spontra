import { readPreview, type ArtifactStoreEnv } from "../../foundation/publishing/artifact/store.ts";
import type { PublishedArtifact } from "../../foundation/publishing/artifact-contract.ts";
import type { InterfaceReadEnv } from "../types.ts";

export async function getArtifactPreview(
  env: InterfaceReadEnv,
  token: string,
): Promise<{ schemaVersion: "artifact-preview.v1"; artifact: PublishedArtifact } | null> {
  const draft = await readPreview(env as unknown as ArtifactStoreEnv, token);
  if (!draft) return null;
  return {
    schemaVersion: "artifact-preview.v1",
    artifact: draft,
  };
}
