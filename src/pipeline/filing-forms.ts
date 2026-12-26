import { isProspectusSupplement } from "../foundation/sec-filings/sec-events/events-runtime.ts";

export const reportedForm = (form: string) => /^(?:10-[QK]|20-F|40-F|8-K|6-K)(?:\/A)?$/.test(form);

export const collectedForm = (form: string, items = "") => /^(?:10-[QK]|20-F)(?:\/A)?$/.test(form) || form === "6-K" || (form === "8-K" && /(^|,)\s*2\.02\b/.test(items));

export const archivedForm = (form: string) => reportedForm(form) || isProspectusSupplement(form);
