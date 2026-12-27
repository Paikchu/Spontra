import { useEffect, useState } from "react";
import { History, Play, Refresh } from "reicon-react";
import type { ResearchPublicationDetail, ResearchRunRecord } from "@/src/agents/research/contract";
import { Button } from "@/web/shared/ui/button";
import { adminApi, AdminApiError } from "./admin-api";
import { fmtDateTime, isAdminUnauthorized } from "./admin-utils";
import { ValuationInsights } from "./valuation-insights";
import "./valuation-stage.css";
import { ResearchMarkdownReader } from "./research-markdown-reader";

type Props = {
  ticker: string;
  onOpenRun: (runId: string) => void;
  onUnauthorized: () => void;
};
function historicalLabel(
  item: ResearchPublicationDetail["availableVersions"][number],
  publication: ResearchPublicationDetail,
) {
  const stamp = fmtDateTime(item.publishedAt);
  const sameMinute = publication.availableVersions.some(
    (r) => r.publicationId !== item.publicationId && r.publishedAt.slice(0, 16) === item.publishedAt.slice(0, 16),
  );
  const time = sameMinute ? stamp + ":" + item.publishedAt.slice(17, 19) : stamp;
  const view = publication.valuationView;
  const prior = view?.attribution;
  const price =
    publication.publicationId === item.publicationId
      ? view?.prices.base
      : prior && prior.previousId === item.publicationId && prior.change !== null
        ? prior.previousPrice
        : null;
  return (
    (item.isCurrent ? "最新 · " : "") +
    time +
    (price && view ? "　" + price.toLocaleString("zh-CN", { maximumFractionDigits: 2 }) + " " + view.currency : "")
  );
}
const researchTypes = { valuation: "公司估值", expectations: "市场预期" };
type ResearchType = keyof typeof researchTypes;

export function AppValuation(props: Props) {
  const [skill, setSkill] = useState<ResearchType>("valuation");
  return <CompanyReport {...props} skill={skill} setSkill={setSkill} key={props.ticker + skill} />;
}

function CompanyReport({
  ticker,
  onOpenRun,
  onUnauthorized,
  skill,
  setSkill,
}: Props & { skill: ResearchType; setSkill: (id: ResearchType) => void }) {
  const symbol = ticker.trim().toUpperCase().replaceAll("-", ".");
  const subject = `${skill}:${symbol}`;
  const label = researchTypes[skill];
  const [publication, setPublication] = useState<ResearchPublicationDetail | null>(null);
  const [version, setVersion] = useState<number>();
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [task, setTask] = useState<{ runId: string; reused: boolean } | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const query = version ? `?version=${version}` : "";
    void adminApi<ResearchPublicationDetail>(`research/publications/${encodeURIComponent(subject)}${query}`, {
      signal,
    })
      .then((report) => {
        if (signal.aborted) return;
        if (
          report.skillId !== skill ||
          report.subjectKey !== subject ||
          report.ticker !== symbol ||
          (version !== undefined && report.versionNumber !== version)
        ) {
          throw new Error("报告与当前股票、研究类型或版本不匹配。");
        }
        setPublication(report);
      })
      .catch((err) => {
        if (signal.aborted) return;
        if (err instanceof AdminApiError && err.status === 404 && !version) {
          setPublication(null);
          return;
        }
        setPublication(null);
        if (isAdminUnauthorized(err)) onUnauthorized();
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [subject, skill, symbol, version, refresh, onUnauthorized]);

  function readVersion(next?: number) {
    setError("");
    setLoading(true);
    setVersion(next);
    setRefresh((n) => n + 1);
  }

  async function startResearch() {
    setSubmitting(true);
    setError("");
    setTask(null);
    try {
      const { run, reused } = await adminApi<{ run: ResearchRunRecord; reused?: boolean }>("research/runs", {
        method: "POST",
        body: JSON.stringify({ skillId: skill, ticker: symbol }),
      });
      if (run.skillId !== skill || run.subjectKey !== subject || run.ticker !== symbol) {
        throw new Error("返回的任务与当前股票或研究类型不匹配。");
      }
      setTask({ runId: run.runId, reused: Boolean(reused) });
    } catch (err) {
      if (isAdminUnauthorized(err)) onUnauthorized();
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="valuation-tools">
        <div className="valuation-tabs" role="group" aria-label="研究类型">
          {(["valuation", "expectations"] as const).map((id) => (
            <button key={id} type="button" aria-pressed={skill === id} onClick={() => setSkill(id)}>
              {researchTypes[id]}
            </button>
          ))}
        </div>
        <div className="valuation-actions">
          {publication?.valuationView && publication.availableVersions.length > 1 && (
            <label className="valuation-history" title="估值更新时间与历史">
              <History size={17} aria-hidden="true" />
              <select
                className="valuation-dates"
                aria-label="估值更新时间与历史"
                value={publication.versionNumber}
                onChange={(e) => readVersion(Number(e.target.value))}
                disabled={loading}
              >
                {publication.availableVersions.map((item) => (
                  <option key={item.publicationId} value={item.versionNumber}>
                    {historicalLabel(item, publication)}
                  </option>
                ))}
              </select>
            </label>
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="刷新"
            title="刷新"
            disabled={loading}
            onClick={() => readVersion()}
          >
            <Refresh size={16} aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={"发起" + label + "研究"}
            title="发起研究将使用已配置模型的额度"
            disabled={submitting}
            onClick={() => void startResearch()}
          >
            <Play size={14} aria-hidden="true" />
            {submitting ? "启动中…" : "发起研究"}
          </Button>
        </div>
      </div>
      {error && (
        <p className="ra-error ra-error-banner" role="alert">
          {error}
        </p>
      )}
      {task && (
        <div role="status" className="flex flex-wrap items-center gap-2 text-sm">
          <span>
            {symbol} 的{label}研究{task.reused ? "正在进行，已复用现有任务" : "已提交"}。
          </span>
          <Button type="button" size="sm" variant="outline" onClick={() => onOpenRun(task.runId)}>
            查看任务进度
          </Button>
        </div>
      )}
      {!loading && publication?.valuationView && (
        <ValuationInsights key={publication.publicationId} report={publication} view={publication.valuationView} />
      )}
      <section className="min-w-0">
        {loading ? (
          <p className="py-12 text-center text-sm text-muted-foreground">正在读取{label}报告…</p>
        ) : publication?.valuationView ? (
          <details className="valuation-disclosure" key={publication.publicationId}>
            <summary>完整报告与五年预测</summary>
            <ResearchMarkdownReader publication={publication} onOpenRun={onOpenRun} />
          </details>
        ) : publication ? (
          <ResearchMarkdownReader publication={publication} onSelectVersion={readVersion} onOpenRun={onOpenRun} />
        ) : (
          !error && (
            <p className="py-12 text-center text-sm text-muted-foreground">
              {symbol} 暂无已发布的{label}报告。{skill === "valuation" && "请先完成业务研究并核对财务资料。"}
            </p>
          )
        )}
      </section>
    </div>
  );
}
