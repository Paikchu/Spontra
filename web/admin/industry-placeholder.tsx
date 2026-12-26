export function IndustryPlaceholder() {
  return (
    <section className="flex min-h-[20rem] flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-border bg-muted/15 p-8 text-center">
      <h2 className="text-lg font-semibold text-foreground">行业研究暂未开放</h2>
      <p className="max-w-md text-sm leading-6 text-muted-foreground">
        行业研究模块已与主研究引擎解耦并暂停运行，历史数据已清理。后续将作为独立 Skill 重新接入统一的 ResearchAgent。
      </p>
    </section>
  );
}
