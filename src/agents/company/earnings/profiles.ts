/**
 * Every filing that gets a report enters one path: a Pi session reads it and publishes
 * the report itself. The profile controls session limits. The filing contract selects deliverables.
 */
export type ProfileId = "periodic" | "current";
export type FilingProfile = {
  id: ProfileId;
  match(form: string): boolean;
  turns: number;
  wallMs: number;
  reasoning: "low" | "medium" | "high";
};

const MINUTE = 60_000;
const PROFILES: readonly FilingProfile[] = [
  {
    id: "periodic",
    match: (form) => /^(?:10-[QK]|20-F|40-F)(?:\/A)?$/.test(form),
    turns: 140,
    wallMs: 150 * MINUTE,
    reasoning: "high",
  },
  {
    id: "current",
    match: (form) => /^(?:8-K|6-K)(?:\/A)?$/.test(form),
    turns: 100,
    wallMs: 60 * MINUTE,
    reasoning: "high",
  },
];

export const profileFor = (form: string): FilingProfile | undefined => PROFILES.find((p) => p.match(form));
export const profileById = (id: string): FilingProfile => {
  const profile = PROFILES.find((p) => p.id === id);
  if (!profile) throw new Error(`Unknown filing profile: ${id}`);
  return profile;
};
