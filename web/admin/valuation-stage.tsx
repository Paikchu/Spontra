export function AppValuation({ ticker }: { ticker?: string }) {
  return (
    <section className="flex min-h-[20rem] flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-border bg-muted/15 p-8 text-center">
      <h2 className="text-lg font-semibold text-foreground">
        {ticker ? `${ticker} · 公司估值暂未开放` : "公司估值暂未开放"}
      </h2>
      <p className="max-w-md text-sm leading-6 text-muted-foreground">
        估值分析模块已暂停并与主系统解耦，不再自动生成或读取旧估值报告。后续将以独立 Skill 形式重新开放。
      </p>
    </section>
  );
}
