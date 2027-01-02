import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft2, Play, Plus, Refresh, Stop, Trash } from "reicon-react";
import type {
  ResearchPlanItem,
  ResearchRunRecord,
  ResearchSkillId,
  ResearchStepRecord,
} from "@/src/agents/research/contract";
import { Button } from "@/web/shared/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/web/shared/ui/dialog";
import { Input } from "@/web/shared/ui/input";
import { Switch } from "@/web/shared/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/web/shared/ui/table";
import { Textarea } from "@/web/shared/ui/textarea";
import { adminApi } from "./admin-api";
import { fmtDateTime, isAdminUnauthorized } from "./admin-utils";
import { ResearchSkillOptions, skillLabels } from "./research-skill-options";
import type { NewsFinding } from "@/src/agents/research/news-contract";
import { NewsFindingView, newsUrl } from "./news-finding";

type ResearchRunDetail = ResearchRunRecord & { newsResult?: NewsFinding | null };

const STATUS_META: Record<ResearchRunRecord["status"], { label: string; badge: string }> = {
  planning: { label: "制定计划中", badge: "queued" },
  awaiting_plan_approval: { label: "待确认计划", badge: "caution" },
  running: { label: "研究中", badge: "running" },
  writing: { label: "撰写报告中", badge: "running" },
  completed: { label: "已完成", badge: "reviewed" },
  failed: { label: "失败", badge: "failed" },
  cancelled: { label: "已取消", badge: "" },
};

function statusLabel(run: ResearchRunRecord) {
  if (run.skillId === "news") {
    if (run.status === "planning") return "准备材料";
    if (run.status === "writing") return "整理结论";
  }
  return STATUS_META[run.status].label;
}

function newsHeadline(run: ResearchRunRecord): string {
  const ref = run.skillId === "news" && run.referenceInputs?.find(item => item.kind === "text" && item.label === "news");
  if (!ref) return "";
  try {
    const title = JSON.parse(ref.content)?.title;
    return typeof title === "string" ? title : "";
  } catch { return ""; }
}

function fmtDuration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

export function ResearchRunsAdmin({
  initialRunId,
  onOpenPublication,
  onUnauthorized,
  onAuthenticated,
}: {
  initialRunId?: string | null;
  onOpenPublication?: (publicationId: string) => void;
  onUnauthorized?: () => void;
  onAuthenticated?: () => void;
}) {
  const [runs, setRuns] = useState<ResearchRunRecord[]>([]);
  const [skillFilter, setSkillFilter] = useState<ResearchSkillId | "">("");
  const [selectedId, setSelectedId] = useState<string | null>(initialRunId ?? null);
  const [mobilePane, setMobilePane] = useState<"list" | "detail">(() => (initialRunId ? "detail" : "list"));
  const [loadedDetail, setDetail] = useState<ResearchRunDetail | null>(null);
  const detail = loadedDetail?.runId === selectedId ? loadedDetail : null;
  const [steps, setSteps] = useState<ResearchStepRecord[]>([]);
  const lastSeqRef = useRef(0);
  const listRequest = useRef(0);
  const detailRequest = useRef(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const [createOpen, setCreateOpen] = useState(false);
  const [newSkill, setNewSkill] = useState<ResearchSkillId>("business");
  const [newTicker, setNewTicker] = useState("");
  const [newAccession, setNewAccession] = useState("");
  const [newObjective, setNewObjective] = useState("");
  const [newRefUrl, setNewRefUrl] = useState("");
  const [newsTitle, setNewsTitle] = useState("");
  const [newsSummary, setNewsSummary] = useState("");
  const [newsTime, setNewsTime] = useState("");
  const [pauseForApproval, setPauseForApproval] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const [planDraft, setPlanDraft] = useState<ResearchPlanItem[]>([]);
  const draftOwner = useRef<string | null>(null);
  const [newGoalText, setNewGoalText] = useState("");
  const [steerText, setSteerText] = useState("");

  const loadRuns = useCallback(async () => {
    const request = ++listRequest.current;
    try {
      const qs = new URLSearchParams({ limit: "60" });
      if (skillFilter) qs.set("skill", skillFilter);
      const res = await adminApi<{ runs: ResearchRunRecord[] }>(`research/runs?${qs}`);
      if (request !== listRequest.current) return;
      onAuthenticated?.();
      setRuns(res.runs);
      setSelectedId((prev) => prev ?? res.runs[0]?.runId ?? null);
    } catch (err) {
      if (request !== listRequest.current) return;
      if (isAdminUnauthorized(err)) onUnauthorized?.();
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (request === listRequest.current) setLoading(false);
    }
  }, [skillFilter, onAuthenticated, onUnauthorized]);

  const loadDetail = useCallback(async (runId: string, reset = false) => {
    const request = ++detailRequest.current;
    const afterSeq = reset ? 0 : lastSeqRef.current;
    try {
      const res = await adminApi<{ run: ResearchRunRecord; steps: ResearchStepRecord[]; lastSeq: number; newsResult?: NewsFinding | null }>(
        `research/runs/${encodeURIComponent(runId)}?afterSeq=${afterSeq}`,
      );
      if (request !== detailRequest.current) return;
      setDetail({ ...res.run, newsResult: res.newsResult });
      // A newly submitted run can first return a plan on a later poll.
      // Seed the editor once and keep manual edits on subsequent polls.
      if (reset || (res.run.status === "awaiting_plan_approval" && draftOwner.current !== runId)) {
        draftOwner.current = res.run.status === "awaiting_plan_approval" ? runId : null;
        setPlanDraft(res.run.plan?.items ?? []);
        setNewGoalText("");
      }
      if (reset) {
        setSteps(res.steps);
      } else if (res.steps.length > 0) {
        setSteps((prev) => [...prev, ...res.steps]);
      }
      lastSeqRef.current = res.lastSeq;
    } catch (err) {
      if (request !== detailRequest.current) return;
      if (isAdminUnauthorized(err)) onUnauthorized?.();
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [onUnauthorized]);

  function changeFilter(skillId: ResearchSkillId | "", runId: string | null = null) {
    // Invalidate in-flight polls before switching to another skill's list.
    listRequest.current++;
    detailRequest.current++;
    setSkillFilter(skillId);
    setLoading(true);
    setRuns([]);
    setDetail(null);
    setSelectedId(runId);
    setError("");
    setNotice("");
  }

  useEffect(() => {
    let active = true;
    const t = window.setTimeout(() => { if (active) void loadRuns(); }, 0);
    return () => { active = false; window.clearTimeout(t); };
  }, [loadRuns]);

  useEffect(() => {
    if (!selectedId) return;
    lastSeqRef.current = 0;
    void loadDetail(selectedId, true);
  }, [selectedId, loadDetail]);

  useEffect(() => {
    if (!detail || !["planning", "awaiting_plan_approval", "running", "writing"].includes(detail.status)) return;
    const id = window.setInterval(() => {
      void loadDetail(detail.runId, false);
      void loadRuns();
    }, 3000);
    return () => window.clearInterval(id);
  }, [detail, loadDetail, loadRuns]);

  async function handleCreate() {
    if (!newTicker.trim()) { setError("请输入公司代码（Ticker）"); return; }
    const published = Date.parse(newsTime);
    if (newSkill === "news") {
      if (!newsTitle.trim()) { setError("请输入新闻标题。"); return; }
      if (!newsUrl(newRefUrl.trim())) { setError("请输入公开的 HTTPS 新闻链接。"); return; }
      if (!Number.isFinite(published) || published > Date.now()) { setError("请填写不晚于当前时间的报道发布时间。"); return; }
    }
    setSubmitting(true);
    setError("");
    setNotice("");
    try {
      const refs = newRefUrl.trim().startsWith("https://")
        ? [{ kind: "url" as const, content: newRefUrl.trim() }]
        : [];
      const res = await adminApi<{ run: ResearchRunRecord; reused?: boolean }>("research/runs", {
        method: "POST",
        body: JSON.stringify({
          skillId: newSkill,
          ticker: newTicker.trim().toUpperCase(),
          accessionNumber: newSkill === "earnings" && newAccession.trim() ? newAccession.trim() : null,
          objective: newObjective.trim() || undefined,
          ...(newSkill === "news"
            ? { news: { title: newsTitle.trim(), summary: newsSummary.trim(), url: newRefUrl.trim(), publishedAt: new Date(published).toISOString() } }
            : { referenceInputs: refs, pauseForPlanApproval: pauseForApproval }),
        }),
      });
      setCreateOpen(false);
      setNewObjective("");
      setNewAccession("");
      setNewRefUrl("");
      setNewsTitle("");
      setNewsSummary("");
      setNewsTime("");
      setMobilePane("detail");
      if (skillFilter && skillFilter !== newSkill) changeFilter(newSkill, res.run.runId);
      else {
        setSelectedId(res.run.runId);
        await loadRuns();
      }
      setNotice(res.reused ? `已复用现有任务 ${res.run.runId}` : `已创建研究任务 ${res.run.runId}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSavePlanAndStart() {
    if (!detail) return;
    setSubmitting(true);
    setError("");
    try {
      const updated = await adminApi<{ planRevision?: number }>(
        `research/runs/${encodeURIComponent(detail.runId)}/plan`,
        {
          method: "PATCH",
          body: JSON.stringify({
            summary: detail.plan?.summary ?? "",
            items: planDraft,
            expectedPlanRevision: detail.planRevision,
          }),
        },
      );
      await adminApi(`research/runs/${encodeURIComponent(detail.runId)}/start`, {
        method: "POST",
        body: JSON.stringify({
          ...(typeof updated.planRevision === "number" ? { expectedPlanRevision: updated.planRevision } : {}),
        }),
      });
      setNotice("已确认研究计划并开始执行研究（开始计时）。");
      await loadDetail(detail.runId, true);
      await loadRuns();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleAction(action: "cancel" | "retry") {
    if (!detail) return;
    setSubmitting(true);
    setError("");
    try {
      const res = await adminApi<{ run: ResearchRunRecord }>(`research/runs/${encodeURIComponent(detail.runId)}/${action}`, {
        method: "POST",
        body: "{}",
      });
      if (action === "retry") {
        setSelectedId(res.run.runId);
        await loadDetail(res.run.runId, true);
      } else {
        await loadDetail(detail.runId, true);
      }
      await loadRuns();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSteer() {
    if (!detail) return;
    const instruction = steerText.trim();
    if (!instruction) return;
    setSubmitting(true);
    setError("");
    setNotice("");
    try {
      await adminApi(`research/runs/${encodeURIComponent(detail.runId)}/steer`, {
        method: "POST",
        body: JSON.stringify({ instruction }),
      });
      setSteerText("");
      setNotice("已发送运行中补充指令，将在当前工具轮次后注入。");
      await loadDetail(detail.runId, false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  const showMobileDetail = mobilePane === "detail" && Boolean(detail);

  return (
    <div className="flex min-w-0 flex-col gap-4 sm:gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-[13px] text-muted-foreground">
          市场预期和首版估值由管理员发起，已覆盖公司可开启估值自动复核。
          新闻调研按事件复用，点击任务查看结论和来源。
        </p>
        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          <select
            aria-label="按研究类型筛选任务"
            className="ra-select max-sm:min-w-0 max-sm:flex-1"
            data-size="sm"
            value={skillFilter}
            onChange={(e) => {
              setMobilePane("list");
              changeFilter(e.target.value as ResearchSkillId | "");
            }}
          >
            <option value="">全部类型</option>
            <ResearchSkillOptions />
          </select>
          <Button type="button" variant="outline" size="sm" onClick={() => void loadRuns()}>
            <Refresh size={14} aria-hidden="true" />
            刷新
          </Button>
          <Button type="button" size="sm" onClick={() => {
            setError("");
            if (skillFilter) setNewSkill(skillFilter);
            setCreateOpen(true);
          }}>
            <Plus size={14} aria-hidden="true" />
            发起研究任务
          </Button>
        </div>
      </div>

      {error && !createOpen && <p className="ra-error ra-error-banner" role="alert">{error}</p>}
      {notice && <p className="ra-notice" role="status">{notice}</p>}

      {showMobileDetail && detail && (
        <div className="ra-mobile-back-bar">
          <button
            type="button"
            className="ra-mobile-back-btn"
            onClick={() => setMobilePane("list")}
          >
            <ArrowLeft2 size={16} strokeWidth={1.7} aria-hidden="true" />
            <span>任务列表 ({runs.length})</span>
          </button>
          <span className="ra-badge" data-status={STATUS_META[detail.status].badge}>
            {detail.ticker} · {statusLabel(detail)}
          </span>
        </div>
      )}

      <div className="grid min-w-0 items-start gap-5 lg:grid-cols-[minmax(0,21rem)_minmax(0,1fr)] xl:grid-cols-[minmax(0,22.5rem)_minmax(0,1fr)]">
        <section className={`ra-surface min-w-0 overflow-hidden lg:sticky lg:top-[70px] lg:max-h-[calc(100dvh-6rem)] lg:overflow-y-auto ${showMobileDetail ? "hidden lg:block" : "block"}`}>
          <Table>
            <TableHeader className="sticky top-0 z-10 bg-card">
              <TableRow>
                <TableHead>任务</TableHead>
                <TableHead>状态</TableHead>
                <TableHead className="text-right">触发</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {loading && !runs.length ? (
                Array.from({ length: 5 }, (_, idx) => (
                  <TableRow key={idx}>
                    <TableCell colSpan={3} className="py-3">
                      <div className="space-y-1.5">
                        <span className="ra-skeleton-block h-3.5 w-28" />
                        <span className="ra-skeleton-block h-3 w-40" />
                      </div>
                    </TableCell>
                  </TableRow>
                ))
              ) : !runs.length ? (
                <TableRow><TableCell colSpan={3} className="py-10 text-center text-[13px] text-muted-foreground">暂无研究任务</TableCell></TableRow>
              ) : runs.map((run) => {
                const meta = STATUS_META[run.status];
                const isSelected = selectedId === run.runId;
                return (
                  <TableRow
                    key={run.runId}
                    data-state={isSelected ? "selected" : undefined}
                    className={`cursor-pointer ${isSelected ? "shadow-[inset_3px_0_0_var(--primary)]" : ""}`}
                    onClick={() => {
                      setSelectedId(run.runId);
                      setMobilePane("detail");
                      if (window.innerWidth < 1024) window.scrollTo({ top: 0, behavior: "smooth" });
                    }}
                  >
                    <TableCell className="py-3">
                      <div className="flex flex-col gap-0.5">
                        <span className="text-[13px] font-semibold text-foreground">{run.ticker} · {skillLabels[run.skillId].short}</span>
                        {run.skillId === "news" && <span className="line-clamp-2 max-w-44 text-xs whitespace-normal wrap-anywhere">{newsHeadline(run)}</span>}
                        <span className="text-xs text-muted-foreground tabular-nums">{fmtDateTime(run.createdAt)}</span>
                      </div>
                    </TableCell>
                    <TableCell className="py-3"><span className="ra-badge" data-status={meta.badge}>{statusLabel(run)}</span></TableCell>
                    <TableCell className="py-3 text-right text-xs text-muted-foreground">{run.triggerMode === "auto" ? "自动" : "手动"}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </section>

        {detail ? (
          <section className={`ra-surface ra-surface-mobile-bleed min-w-0 flex-col divide-y divide-border p-4 sm:p-6 ${showMobileDetail ? "flex" : "hidden lg:flex"}`}>
            <header className="flex flex-wrap items-start justify-between gap-3 pb-4">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-3">
                  <h2 className="text-base font-semibold tracking-[-0.015em]">
                    {detail.ticker} · {skillLabels[detail.skillId].name}
                  </h2>
                  <span className="ra-badge" data-status={STATUS_META[detail.status].badge}>
                    {statusLabel(detail)}
                  </span>
                </div>
                <p className="font-mono text-xs text-muted-foreground break-all">
                  {detail.runId} · Skill v{detail.skillVersion}
                  {detail.skillId === "earnings" && detail.accessionNumber ? ` · ${detail.accessionNumber}` : ""}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {detail.publicationId && onOpenPublication && (
                  <Button type="button" size="sm" variant="outline" onClick={() => onOpenPublication(detail.publicationId!)}>
                    阅读报告
                  </Button>
                )}
                {["planning", "awaiting_plan_approval", "running", "writing"].includes(detail.status) && (
                  <Button type="button" size="sm" variant="outline" disabled={submitting} onClick={() => void handleAction("cancel")}>
                    <Stop size={14} aria-hidden="true" />
                    停止研究
                  </Button>
                )}
                {["failed", "cancelled"].includes(detail.status) && (
                  <Button type="button" size="sm" disabled={submitting} onClick={() => void handleAction("retry")}>
                    <Refresh size={14} aria-hidden="true" />
                    {detail.skillId === "news" && detail.triggerMode === "auto" ? "改为手动重试" : "重试"}
                  </Button>
                )}
              </div>
            </header>

            {detail.skillId === "news" && (
              <div className="space-y-1 py-4 text-[13px] leading-relaxed text-muted-foreground wrap-anywhere">
                <p>报道线索 · {newsHeadline(detail)}</p>
                {detail.triggerMode === "admin" && <p>手动调研仅供查看，不触发持仓提醒。</p>}
                {detail.triggerMode === "auto" && ["failed", "cancelled"].includes(detail.status) &&
                  <p>手动重试会创建独立任务，不触发持仓提醒。</p>}
              </div>
            )}

            <div className="grid grid-cols-2 gap-y-3 py-4 sm:grid-cols-4 sm:divide-x sm:divide-border sm:gap-y-0">
              <div className="pr-3 sm:pr-4">
                <div className="text-xs text-muted-foreground">执行耗时</div>
                <div className="mt-1 text-base font-semibold tabular-nums">{fmtDuration(detail.executionMs)}</div>
              </div>
              <div className="border-l border-border pl-3 sm:px-4">
                <div className="text-xs text-muted-foreground">模型调用</div>
                <div className="mt-1 text-base font-semibold tabular-nums">{detail.modelCalls} 次</div>
              </div>
              <div className="border-t border-border pt-3 pr-3 sm:border-t-0 sm:px-4 sm:pt-0">
                <div className="text-xs text-muted-foreground">Token 消耗</div>
                <div className="mt-1 text-base font-semibold tabular-nums">{detail.tokensUsed.toLocaleString("en-US")}</div>
              </div>
              <div className="border-t border-l border-border pt-3 pl-3 sm:border-t-0 sm:pt-0 sm:pl-4">
                <div className="text-xs text-muted-foreground">{detail.skillId === "news" ? "搜索次数" : "搜索 / 补查轮次"}</div>
                <div className="mt-1 text-base font-semibold tabular-nums">
                  {detail.searchesUsed} 次{detail.skillId !== "news" && ` · ${detail.followupRound}/${detail.maxFollowupRounds} 轮`}
                </div>
              </div>
            </div>

            {detail.newsResult && (
              <section className="min-w-0 py-4" aria-label="新闻调研结果">
                <NewsFindingView item={detail.newsResult} />
              </section>
            )}
            {!detail.newsResult && detail.progressSummary && (
              <div className="py-4">
                <div className="rounded-[var(--sp-radius-sm)] bg-muted/45 px-3.5 py-2.5 text-[13px] leading-relaxed text-foreground">
                  {detail.progressSummary}
                </div>
              </div>
            )}

            {detail.skillId !== "news" && detail.status === "running" && (
              <div className="flex flex-col gap-2 py-4">
                <label htmlFor="research-steer-input" className="text-xs font-medium text-muted-foreground">
                  运行中补充指令 / 纠偏（将在当前工具轮次后注入）
                </label>
                <div className="flex items-start gap-2">
                  <Textarea
                    id="research-steer-input"
                    rows={2}
                    maxLength={2000}
                    placeholder="例如：优先核查 10-K 中关于订阅续约率与主要客户集中度的披露…"
                    value={steerText}
                    onChange={(e) => setSteerText(e.target.value)}
                  />
                  <Button
                    type="button"
                    size="sm"
                    disabled={submitting || !steerText.trim()}
                    onClick={() => void handleSteer()}
                  >
                    发送
                  </Button>
                </div>
              </div>
            )}

            {detail.skillId !== "news" && <div className="flex flex-col gap-3 py-5">
              <h3 className="text-sm font-semibold">研究计划</h3>
              {detail.status === "awaiting_plan_approval" ? (
                <div className="flex flex-col gap-2.5 rounded-[var(--sp-radius-sm)] border border-[var(--caution)]/35 bg-[var(--caution-soft)]/50 p-4">
                  <p className="text-xs text-muted-foreground">等待管理员确认期间不计入研究执行预算。可增删或修改研究问题后点击启动。</p>
                  {planDraft.map((item, idx) => (
                    <div key={item.id} className="flex items-center gap-2">
                      <Input
                        value={item.goal}
                        onChange={(e) => setPlanDraft((prev) => prev.map((p, i) => (i === idx ? { ...p, goal: e.target.value } : p)))}
                      />
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        aria-label="删除问题"
                        onClick={() => setPlanDraft((prev) => prev.filter((_, i) => i !== idx))}
                      >
                        <Trash size={14} aria-hidden="true" />
                      </Button>
                    </div>
                  ))}
                  <div className="flex items-center gap-2 pt-1">
                    <Input
                      placeholder="新增研究问题…"
                      value={newGoalText}
                      onChange={(e) => setNewGoalText(e.target.value)}
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        if (!newGoalText.trim()) return;
                        setPlanDraft((prev) => [
                          ...prev,
                          { id: `p${prev.length + 1}`, goal: newGoalText.trim(), status: "pending", findings: [], openQuestions: [], sources: [] },
                        ]);
                        setNewGoalText("");
                      }}
                    >
                      添加
                    </Button>
                  </div>
                  <div className="pt-2">
                    <Button type="button" size="sm" disabled={submitting || !planDraft.length} onClick={() => void handleSavePlanAndStart()}>
                      <Play size={14} aria-hidden="true" />
                      确认计划并开始研究
                    </Button>
                  </div>
                </div>
              ) : (
                <ul className="space-y-2 text-[13px] leading-relaxed">
                  {(detail.plan?.items ?? []).map((item) => (
                    <li key={item.id} className="flex items-start gap-2.5">
                      <span className={`mt-0.5 text-xs font-semibold ${item.status === "done" ? "text-[var(--gain)]" : item.status === "in_progress" ? "text-primary" : "text-muted-foreground"}`}>
                        {item.status === "done" ? "✓" : item.status === "in_progress" ? "●" : item.status === "skipped" ? "–" : "○"}
                      </span>
                      <div className="min-w-0">
                        <span className={item.status === "done" ? "text-foreground" : "text-muted-foreground"}>
                          {item.goal}
                        </span>
                        {item.addedInRound ? (
                          <span className="ml-2 text-xs text-primary">（第 {item.addedInRound} 轮补查）</span>
                        ) : null}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>}

            {detail.sourcesRead.length > 0 && (
              <div className="flex flex-col gap-2.5 py-5">
                <h3 className="text-sm font-semibold">已读取资料（{detail.sourcesRead.length}）</h3>
                <ul className="flex flex-wrap gap-x-4 gap-y-1.5 text-[13px]">
                  {detail.sourcesRead.map((s, idx) => (
                    <li key={`${s.title}-${idx}`}>
                      {s.url && /^https:\/\//i.test(s.url) ? (
                        <a href={s.url} target="_blank" rel="noopener noreferrer" className="text-primary underline-offset-3 hover:underline">
                          {s.title}
                        </a>
                      ) : (
                        <span className="text-muted-foreground">{s.title}</span>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="flex flex-col gap-2.5 pt-5">
              <h3 className="text-sm font-semibold">执行活动日志</h3>
              <ul className="max-h-80 divide-y divide-border/60 overflow-y-auto text-[13px]">
                {steps.length === 0 ? (
                  <li className="py-3 text-muted-foreground">暂无执行活动记录</li>
                ) : steps.map((st) => (
                  <li key={st.seq} className="flex items-start justify-between gap-4 py-2">
                    <span className="leading-relaxed text-foreground">{st.summary}</span>
                    <time className="shrink-0 text-xs text-muted-foreground tabular-nums">{fmtDateTime(st.createdAt)}</time>
                  </li>
                ))}
              </ul>
            </div>
          </section>
        ) : (
          <div className="ra-surface hidden min-h-64 items-center justify-center p-12 text-[13px] text-muted-foreground lg:flex">
            选择左侧研究任务查看执行详情
          </div>
        )}
      </div>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="max-h-[90dvh] max-w-lg overflow-y-auto">
          <DialogHeader>
            <DialogTitle>发起研究任务</DialogTitle>
            <DialogDescription>
              {newSkill === "news"
                ? "提交一条公开报道，研究助手会直接给出结论。手动调研不触发持仓提醒，请勿填写个人信息。"
                : "选择研究类型和公司。未填写研究目标时使用该类型的默认模板。"}
            </DialogDescription>
          </DialogHeader>
          <div className="flex min-w-0 flex-col gap-3.5">
            {error && <p className="ra-error" role="alert">{error}</p>}
            <label className="flex flex-col gap-1.5 text-xs">
              <span className="font-medium text-muted-foreground">研究类型</span>
              <select
                className="ra-select w-full"
                value={newSkill}
                onChange={(e) => setNewSkill(e.target.value as ResearchSkillId)}
              >
                <ResearchSkillOptions showId />
              </select>
            </label>
            <label className="flex flex-col gap-1.5 text-xs">
              <span className="font-medium text-muted-foreground">公司代码（Ticker）</span>
              <Input placeholder="输入美股股票代码…" value={newTicker} onChange={(e) => setNewTicker(e.target.value.toUpperCase())} />
            </label>
            {newSkill === "earnings" && (
              <label className="flex flex-col gap-1.5 text-xs">
                <span className="font-medium text-muted-foreground">SEC 申报编号（留空则选最新）</span>
                <Input placeholder="0000000000-00-000000" value={newAccession} onChange={(e) => setNewAccession(e.target.value)} />
              </label>
            )}
            {newSkill === "news" && (
              <>
                <label className="flex flex-col gap-1.5 text-xs">
                  <span className="font-medium text-muted-foreground">新闻标题</span>
                  <Input value={newsTitle} onChange={(e) => setNewsTitle(e.target.value)} maxLength={320} />
                </label>
                <label className="flex flex-col gap-1.5 text-xs">
                  <span className="font-medium text-muted-foreground">报道发布时间（浏览器本地时间）</span>
                  <Input type="datetime-local" value={newsTime} onChange={(e) => setNewsTime(e.target.value)} />
                </label>
                <label className="flex flex-col gap-1.5 text-xs">
                  <span className="font-medium text-muted-foreground">新闻摘要（可选）</span>
                  <Textarea rows={2} value={newsSummary} onChange={(e) => setNewsSummary(e.target.value)} maxLength={900} />
                </label>
              </>
            )}
            <label className="flex flex-col gap-1.5 text-xs">
              <span className="font-medium text-muted-foreground">自定义研究目标（可选）</span>
              <Textarea rows={3} value={newObjective} onChange={(e) => setNewObjective(e.target.value)}
                placeholder={newSkill === "expectations" ? "当前股价已反映哪些经营预期和风险？接下来哪些事件可能改变预期？" : undefined} />
            </label>
            <label className="flex flex-col gap-1.5 text-xs">
              <span className="font-medium text-muted-foreground">{newSkill === "news" ? "新闻原文链接（HTTPS）" : "补充参考链接（可选，仅支持 HTTPS）"}</span>
              <Input placeholder="https://..." value={newRefUrl} onChange={(e) => setNewRefUrl(e.target.value)} />
            </label>
            {newSkill !== "news" && <div className="flex items-center justify-between gap-3 rounded-[var(--sp-radius-sm)] bg-muted/45 px-3.5 py-2.5">
              <div className="flex flex-col gap-0.5">
                <span className="text-[13px] font-medium">先暂停等待人工确认计划</span>
                <span className="text-xs text-muted-foreground">开启后停在「待确认计划」，确认前不计执行预算</span>
              </div>
              <Switch checked={pauseForApproval} onCheckedChange={setPauseForApproval} />
            </div>}
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={() => setCreateOpen(false)}>取消</Button>
              <Button type="button" disabled={submitting} onClick={() => void handleCreate()}>
                {submitting ? "创建中…" : newSkill !== "news" && pauseForApproval ? "生成研究计划" : "立即开始研究"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
