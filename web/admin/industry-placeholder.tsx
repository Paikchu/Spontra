export function IndustryPlaceholder() {
  return (
    <section className="ra-surface flex min-h-[20rem] flex-col items-center justify-center gap-3 p-10 text-center">
      <h2 className="text-base font-semibold text-foreground">行业研究暂未开放</h2>
      <p className="max-w-md text-[13px] leading-relaxed text-muted-foreground">
        行业研究模块已与主研究引擎解耦并暂停运行，历史数据已清理。后续将作为独立 Skill 重新接入统一的 ResearchAgent。
      </p>
    </section>
  );
}
