import type { Locale } from "../../lib/locale.ts";
import { omit } from "../../lib/omit.ts";
import type { HomeDigest } from "../support/home-contract.ts";
import { readHomeDigest } from "../support/home-digest.ts";
import { parseHomeDigest } from "../support/home-model.ts";
import type { InterfaceResult } from "../types.ts";

export async function getHomeDigest(database: D1Database, locale: Locale | null): Promise<InterfaceResult<HomeDigest>> {
  const digest = await readHomeDigest(database, locale);
  const validatorPayload = omit(digest, "generatedAt");
  return {
    payload: digest,
    cachePolicy: "cacheable",
    validatorPayload,
  };
}

export async function getPublicHomeDigest(database: D1Database, locale: Locale | null): Promise<HomeDigest | null> {
  const digest = await readHomeDigest(database, locale);
  return parseHomeDigest(digest);
}
