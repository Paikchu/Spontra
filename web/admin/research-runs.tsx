import { useCallback, useEffect, useRef, useState } from "react";
import { Play, Plus, Refresh, Stop, Trash } from "reicon-react";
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

const STATUS_META: Record<ResearchRunRecord["status"], { label: string; badge: string }> = {
  planning: { label: "制定计划中", badge: "queued" },
  awaiting_plan_approval: { label: "待确认计划", badge: "caution" },
  running: { label: "研究中", badge: "running" },
  writing: { label: "撰写报告中", badge: "running" },
  completed: { label: "已完成", badge: "reviewed" },
  failed: { label: "失败", badge: "failed" },
  cancelled: { label: "已取消", badge: "" },
};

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
  const [loadedDetail, setDetail] = useState<ResearchRunRecord | null>(null);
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
  const [pauseForApproval, setPauseForApproval] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const [planDraft, setPlanDraft] = useState<ResearchPlanItem[]>([]);
  const draftOwner = useRef<string | null>(null);
  const [newGoalText, setNewGoalText] = useState("");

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
      const res = await adminApi<{ run: ResearchRunRecord; steps: ResearchStepRecord[]; lastSeq: number }>(
        `research/runs/${encodeURIComponent(runId)}?afterSeq=${afterSeq}`,
      );
      if (request !== detailRequest.current) return;
      setDetail(res.run);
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
          referenceInputs: refs,
          pauseForPlanApproval: pauseForApproval,
        }),
      });
      setCreateOpen(false);
      setNewObjective("");
      setNewAccession("");
      setNewRefUrl("");
      if (skillFilter && skillFilter !== newSkill) changeFilter(newSkill, res.run.runId);
      else {
        setSelectedId(res.run.runId);
        await loadRuns();
      }
      setNotice(res.reused ? `已复用进行中的任务：${res.run.runId}` : `已创建研究任务：${res.run.runId}`);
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
      await adminApi(`research/runs/${encodeURIComponent(detail.runId)}/plan`, {
        method: "PATCH",
        body: JSON.stringify({ summary: detail.plan?.summary ?? "", items: planDraft }),
      });
      await adminApi(`research/runs/${encodeURIComponent(detail.runId)}/start`, { method: "POST", body: "{}" });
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

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-muted-foreground">
          市场预期由管理员手动发起。公司业务和财报分析也可由系统自动触发。
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="按研究类型筛选任务"
            className="h-8 rounded-md border border-input bg-background px-2 text-sm text-foreground"
            value={skillFilter}
            onChange={(e) => changeFilter(e.target.value as ResearchSkillId | "")}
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

      <div className="grid min-w-0 gap-5 xl:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
        <section className="min-w-0 overflow-x-auto rounded-lg border border-border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>任务</TableHead>
                <TableHead>状态</TableHead>
                <TableHead>触发</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {loading && !runs.length ? (
                <TableRow><TableCell colSpan={3} className="py-8 text-center text-xs text-muted-foreground">加载中…</TableCell></TableRow>
              ) : !runs.length ? (
                <TableRow><TableCell colSpan={3} className="py-8 text-center text-xs text-muted-foreground">暂无研究任务</TableCell></TableRow>
              ) : runs.map((run) => {
                const meta = STATUS_META[run.status];
                return (
                  <TableRow
                    key={run.runId}
                    className={selectedId === run.runId ? "cursor-pointer bg-muted/60" : "cursor-pointer hover:bg-muted/30"}
                    onClick={() => setSelectedId(run.runId)}
                  >
                    <TableCell>
                      <div className="flex flex-col">
                        <span className="font-mono text-xs font-semibold">{run.ticker} · {skillLabels[run.skillId].short}</span>
                        <span className="text-[11px] text-muted-foreground">{fmtDateTime(run.createdAt)}</span>
                      </div>
                    </TableCell>
                    <TableCell><span className="ra-badge" data-status={meta.badge}>{meta.label}</span></TableCell>
                    <TableCell className="text-xs text-muted-foreground">{run.triggerMode === "auto" ? "自动" : "手动"}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </section>

        {detail ? (
          <section className="flex min-w-0 flex-col gap-5 rounded-lg border border-border bg-card p-5">
            <header className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-base font-semibold">
                    {detail.ticker} · {skillLabels[detail.skillId].name}
                  </h2>
                  <span className="ra-badge" data-status={STATUS_META[detail.status].badge}>
                    {STATUS_META[detail.status].label}
                  </span>
                </div>
                <p className="mt-1 font-mono text-[11px] text-muted-foreground">
                  {detail.runId} · Skill v{detail.skillVersion}
                  {detail.skillId === "earnings" && detail.accessionNumber ? ` · ${detail.accessionNumber}` : ""}
                </p>
              </div>
              <div className="flex items-center gap-2">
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
                    重试
                  </Button>
                )}
              </div>
            </header>

            <div className="grid gap-3 sm:grid-cols-4">
              <div className="rounded-md border border-border bg-muted/20 p-3">
                <div className="text-[11px] text-muted-foreground">执行耗时</div>
                <div className="mt-1 font-mono text-sm font-semibold tabular-nums">{fmtDuration(detail.executionMs)}</div>
              </div>
              <div className="rounded-md border border-border bg-muted/20 p-3">
                <div className="text-[11px] text-muted-foreground">模型调用</div>
                <div className="mt-1 font-mono text-sm font-semibold tabular-nums">{detail.modelCalls} 次</div>
              </div>
              <div className="rounded-md border border-border bg-muted/20 p-3">
                <div className="text-[11px] text-muted-foreground">Token 消耗</div>
                <div className="mt-1 font-mono text-sm font-semibold tabular-nums">{detail.tokensUsed.toLocaleString("en-US")}</div>
              </div>
              <div className="rounded-md border border-border bg-muted/20 p-3">
                <div className="text-[11px] text-muted-foreground">搜索 / 补查轮次</div>
                <div className="mt-1 font-mono text-sm font-semibold tabular-nums">
                  {detail.searchesUsed} 次 · 第 {detail.followupRound}/{detail.maxFollowupRounds} 轮
                </div>
              </div>
            </div>

            {detail.progressSummary && (
              <div className="rounded-md border border-border bg-muted/30 px-3 py-2 text-sm text-foreground">
                {detail.progressSummary}
              </div>
            )}

            <div className="flex flex-col gap-2">
              <h3 className="text-sm font-semibold">研究计划</h3>
              {detail.status === "awaiting_plan_approval" ? (
                <div className="flex flex-col gap-2 rounded-md border border-amber-500/40 bg-amber-500/5 p-3">
                  <p className="text-xs text-muted-foreground">等待管理员确认期间不计入研究执行预算。可增删或修改研究问题后点击启动。</p>
                  {planDraft.map((item, idx) => (
                    <div key={item.id} className="flex items-center gap-2">
                      <Input
                        value={item.goal}
                        onChange={(e) => setPlanDraft((prev) => prev.map((p, i) => (i === idx ? { ...p, goal: e.target.value } : p)))}
                      />
                      <Button
                        type="button"
                        size="icon"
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
                <ul className="space-y-1.5 rounded-md border border-border p-3 text-sm">
                  {(detail.plan?.items ?? []).map((item) => (
                    <li key={item.id} className="flex items-start gap-2">
                      <span className="mt-0.5 font-mono text-xs text-muted-foreground">
                        {item.status === "done" ? "✓" : item.status === "in_progress" ? "●" : item.status === "skipped" ? "–" : "○"}
                      </span>
                      <div className="min-w-0">
                        <span className={item.status === "done" ? "text-foreground" : "text-muted-foreground"}>
                          {item.goal}
                        </span>
                        {item.addedInRound ? (
                          <span className="ml-2 text-[11px] text-primary">（第 {item.addedInRound} 轮补查）</span>
                        ) : null}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {detail.sourcesRead.length > 0 && (
              <div className="flex flex-col gap-2">
                <h3 className="text-sm font-semibold">已读取资料（{detail.sourcesRead.length}）</h3>
                <ul className="flex flex-wrap gap-2 text-xs">
                  {detail.sourcesRead.map((s, idx) => (
                    <li key={`${s.title}-${idx}`} className="rounded-md border border-border bg-muted/20 px-2.5 py-1">
                      {s.url && /^https:\/\//i.test(s.url) ? (
                        <a href={s.url} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">
                          {s.title}
                        </a>
                      ) : (
                        <span>{s.title}</span>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="flex flex-col gap-2">
              <h3 className="text-sm font-semibold">执行活动日志</h3>
              <ul className="max-h-72 space-y-1.5 overflow-y-auto rounded-md border border-border bg-muted/15 p-3 text-xs">
                {steps.length === 0 ? (
                  <li className="text-muted-foreground">暂无执行活动记录</li>
                ) : steps.map((st) => (
                  <li key={st.seq} className="flex items-start justify-between gap-3 border-b border-border/40 pb-1 last:border-0">
                    <span className="text-foreground">{st.summary}</span>
                    <time className="shrink-0 font-mono text-[11px] text-muted-foreground">{fmtDateTime(st.createdAt)}</time>
                  </li>
                ))}
              </ul>
            </div>
          </section>
        ) : (
          <div className="flex items-center justify-center rounded-lg border border-dashed border-border p-12 text-sm text-muted-foreground">
            选择左侧任务查看进度
          </div>
        )}
      </div>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>发起研究任务</DialogTitle>
            <DialogDescription>选择研究类型和公司。未填写研究目标时使用该类型的默认模板。</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-3">
            {error && <p className="ra-error" role="alert">{error}</p>}
            <label className="flex flex-col gap-1 text-xs">
              <span className="font-medium text-muted-foreground">研究类型</span>
              <select
                className="h-9 rounded-md border border-input bg-background px-2 text-sm text-foreground"
                value={newSkill}
                onChange={(e) => setNewSkill(e.target.value as ResearchSkillId)}
              >
                <ResearchSkillOptions showId />
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs">
              <span className="font-medium text-muted-foreground">公司代码（Ticker）</span>
              <Input placeholder="例如：AAPL" value={newTicker} onChange={(e) => setNewTicker(e.target.value.toUpperCase())} />
            </label>
            {newSkill === "earnings" && (
              <label className="flex flex-col gap-1 text-xs">
                <span className="font-medium text-muted-foreground">SEC 申报编号（留空则选最新）</span>
                <Input placeholder="0000000000-00-000000" value={newAccession} onChange={(e) => setNewAccession(e.target.value)} />
              </label>
            )}
            <label className="flex flex-col gap-1 text-xs">
              <span className="font-medium text-muted-foreground">自定义研究目标（可选）</span>
              <Textarea rows={3} value={newObjective} onChange={(e) => setNewObjective(e.target.value)}
                placeholder={newSkill === "expectations" ? "当前股价已反映哪些经营预期和风险？接下来哪些事件可能改变预期？" : undefined} />
            </label>
            <label className="flex flex-col gap-1 text-xs">
              <span className="font-medium text-muted-foreground">补充参考链接（可选，仅支持 HTTPS）</span>
              <Input placeholder="https://..." value={newRefUrl} onChange={(e) => setNewRefUrl(e.target.value)} />
            </label>
            <div className="flex items-center justify-between rounded-md border border-border px-3 py-2">
              <div className="flex flex-col">
                <span className="text-xs font-medium">先暂停等待人工确认计划</span>
                <span className="text-[11px] text-muted-foreground">开启后停在「待确认计划」，确认前不计执行预算</span>
              </div>
              <Switch checked={pauseForApproval} onCheckedChange={setPauseForApproval} />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={() => setCreateOpen(false)}>取消</Button>
              <Button type="button" disabled={submitting} onClick={() => void handleCreate()}>
                {submitting ? "创建中…" : pauseForApproval ? "生成研究计划" : "立即开始研究"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
