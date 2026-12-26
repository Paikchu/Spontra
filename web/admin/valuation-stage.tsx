export function AppValuation({ ticker }: { ticker?: string }) {
  return (
    <section className="flex min-h-[20rem] flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-border bg-muted/15 p-8 text-center">
      <h2 className="text-lg font-semibold text-foreground">
        {ticker ? `${ticker} · 公司估值暂未开放` : "公司估值暂未开放"}
      </h2>
      <p className="max-w-md text-sm leading-6 text-muted-foreground">
        请在「财报与动态」和「公司业务」中查看已发布的研究报告。
      </p>
    </section>
  );
}
