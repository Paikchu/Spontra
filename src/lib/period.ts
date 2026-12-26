export type FiscalLabelSource = "xbrl" | "derived" | "unknown";
export type FiscalQuarterNumber = 1 | 2 | 3 | 4;

export type FiscalPeriodFields = {
  fiscalYear: number | null;
  fiscalQuarter: FiscalQuarterNumber | null;
  fiscalYearEndMonth: number | null;
  labelSource: FiscalLabelSource;
};
