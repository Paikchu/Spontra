import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Xmark as X } from "reicon-react";
import type { ReportAdminRunItem, ReportAdminRunsResponse } from "@/src/api/admin/types/admin";
import { adminApi, AdminApiError } from "./admin-api";
import "./filing-run-control.css";

type ExecutionMode = "resume" | "fresh";

type SupplementDraft = {
  id: number;
  title: string;
  url: string;
  content: string;
};

export type FilingRunControlDialogProps = {
  open: boolean;
  onClose: () => void;
  ticker: string;
  accession: string;
  formLabel: string;
  initialMode?: ExecutionMode;
  initialRunId?: string | null;
  onUnauthorized?: () => void;
  onSubmitted: (result: { mode: ExecutionMode; runId: string }) => void;
};

const RUN_STATUS_LABEL: Record<string, string> = {
  complete: "已完成",
  published: "已发布",
  failed: "失败",
  running: "运行中",
  queued: "排队中",
};

function validateUrlLines(raw: string): string | null {
  const lines = raw.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  for (const line of lines) {
    let parsed: URL;
    try {
      parsed = new URL(line);
    } catch {
      return `存在无效链接，请检查格式（需包含 https://）：${line}`;
    }
    if (parsed.protocol !== "https:") {
      return `仅支持安全的 https:// 链接：${line}`;
    }
  }
  return null;
}

/** Accessible native `<dialog>` control panel to resume along an exact `runId` or start a fresh `runId`. */
export function FilingRunControlDialog({
  open,
  onClose,
  ticker,
  accession,
  formLabel,
  initialMode = "resume",
  initialRunId = null,
  onUnauthorized,
  onSubmitted,
}: FilingRunControlDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const nextSupId = useRef(1);

  const titleId = useId();
  const runSelectId = useId();
  const manualRunId = useId();
  const guidanceId = useId();
  const guidanceHelpId = useId();
  const urlsId = useId();
  const urlsHelpId = useId();
  const urlsErrId = useId();
  const queriesId = useId();

  const [mode, setMode] = useState<ExecutionMode>(initialMode);
  const [runsState, setRunsState] = useState<{ loadedKey: string; runs: ReportAdminRunItem[] }>({ loadedKey: "", runs: [] });
  const [selectedRunId, setSelectedRunId] = useState<string>(initialRunId ?? "");
  const [customRunId, setCustomRunId] = useState<string>("");
  const [guidance, setGuidance] = useState<string>("");
  const [fetchUrlsRaw, setFetchUrlsRaw] = useState<string>("");
  const [urlsError, setUrlsError] = useState<string | null>(null);
  const [webSearchQueriesRaw, setWebSearchQueriesRaw] = useState<string>("");
  const [supplements, setSupplements] = useState<SupplementDraft[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const runsTargetKey = open ? `${ticker}:${accession}` : "";
  const runsLoading = Boolean(runsTargetKey) && runsState.loadedKey !== runsTargetKey;
  const runs = runsTargetKey && runsState.loadedKey === runsTargetKey ? runsState.runs : [];

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    if (!runsTargetKey) return;
    const controller = new AbortController();
    void adminApi<ReportAdminRunsResponse>(`reports/${ticker}/${accession}/runs`, { signal: controller.signal })
      .then((res) => {
        setRunsState({ loadedKey: runsTargetKey, runs: res.runs });
        setSelectedRunId((prev) => {
          if (prev && res.runs.some(r => r.runId === prev)) return prev;
          const resumable = res.runs.find(r => r.canResume);
          return resumable?.runId ?? res.runs[0]?.runId ?? prev;
        });
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        if (error instanceof AdminApiError && (error.status === 401 || error.status === 403)) {
          onUnauthorized?.();
        }
        setRunsState({ loadedKey: runsTargetKey, runs: [] });
      });
    return () => controller.abort();
  }, [runsTargetKey, ticker, accession, onUnauthorized]);

  const activeRunId = customRunId.trim() || selectedRunId.trim();
  const selectedRunMeta = runs.find(r => r.runId === activeRunId);

  function addSupplement() {
    const id = nextSupId.current;
    nextSupId.current += 1;
    setSupplements(prev => [...prev, { id, title: "", url: "", content: "" }]);
  }

  function updateSupplement(id: number, patch: Partial<SupplementDraft>) {
    setSupplements(prev => prev.map(item => (item.id === id ? { ...item, ...patch } : item)));
  }

  function removeSupplement(id: number) {
    setSupplements(prev => prev.filter(item => item.id !== id));
  }

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setSubmitError(null);

    const urlValidation = validateUrlLines(fetchUrlsRaw);
    if (urlValidation) {
      setUrlsError(urlValidation);
      document.getElementById(urlsId)?.focus();
      return;
    }

    if (mode === "resume" && !activeRunId) {
      setSubmitError("请选择或输入需要断点续跑的 runId；若尚无可用会话，请改选“开启新 runId 重新分析”。");
      return;
    }

    for (const sup of supplements) {
      const hasAny = sup.title.trim() || sup.content.trim() || sup.url.trim();
      if (hasAny && (!sup.title.trim() || !sup.content.trim())) {
        setSubmitError("请将已添加的补充资料标题和正文填写完整，或移除空白条目。");
        return;
      }
    }

    const fetchUrls = fetchUrlsRaw.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    const webSearchQueries = webSearchQueriesRaw.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    const cleanedSupplements = supplements
      .filter(s => s.title.trim() && s.content.trim())
      .map(s => ({
        title: s.title.trim(),
        ...(s.url.trim() ? { url: s.url.trim() } : {}),
        content: s.content.trim(),
      }));

    const payload = {
      ...(guidance.trim() ? { guidance: guidance.trim() } : {}),
      ...(fetchUrls.length ? { fetchUrls } : {}),
      ...(webSearchQueries.length ? { webSearchQueries } : {}),
      ...(cleanedSupplements.length ? { supplements: cleanedSupplements } : {}),
    };

    setSubmitting(true);
    try {
      const endpoint = mode === "resume"
        ? `reports/${ticker}/${accession}/runs/${encodeURIComponent(activeRunId)}/resume`
        : `reports/${ticker}/${accession}/regenerate`;
      const res = await adminApi<{ jobId?: string; runId?: string }>(endpoint, {
        method: "POST",
        headers: { "idempotency-key": crypto.randomUUID() },
        body: JSON.stringify(payload),
      });
      const resultingRunId = res.runId ?? res.jobId ?? activeRunId;
      onSubmitted({ mode, runId: resultingRunId });
      onClose();
    } catch (error) {
      if (error instanceof AdminApiError && (error.status === 401 || error.status === 403)) {
        onUnauthorized?.();
      }
      setSubmitError(error instanceof Error ? error.message : "提交运行失败，请稍后重试。");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className="frc-dialog"
      aria-labelledby={titleId}
      onClose={() => {
        if (open) onClose();
      }}
    >
      <div className="frc-head">
        <div>
          <h1 id={titleId} className="frc-title">
            {ticker} · {formLabel} 断点续跑与重新分析
          </h1>
          <p className="frc-subtitle">
            文件编号 <span className="ra-mono">{accession}</span> · 断点续跑保留原沙盒 `/workspace/` 与对话上下文；重新分析开启全新 `runId`
          </p>
        </div>
        <button
          type="button"
          className="frc-close-btn"
          aria-label="关闭对话框"
          onClick={() => dialogRef.current?.close()}
        >
          <X size={18} strokeWidth={1.6} aria-hidden="true" />
        </button>
      </div>

      <form className="frc-form" onSubmit={(e) => { void handleSubmit(e); }} noValidate>
        <div className="frc-body">
          <fieldset className="frc-fieldset">
            <legend>执行方式</legend>
            <div className="frc-radio-group">
              <label className="frc-radio-item">
                <input
                  type="radio"
                  name="executionMode"
                  value="resume"
                  checked={mode === "resume"}
                  onChange={() => setMode("resume")}
                />
                <span>沿着指定 runId 断点续跑</span>
              </label>
              <label className="frc-radio-item">
                <input
                  type="radio"
                  name="executionMode"
                  value="fresh"
                  checked={mode === "fresh"}
                  onChange={() => setMode("fresh")}
                />
                <span>开启新 runId 重新分析</span>
              </label>
            </div>
          </fieldset>

          {mode === "resume" && (
            <fieldset className="frc-fieldset">
              <legend>选择断点 runId</legend>
              <div className="frc-field">
                <label htmlFor={runSelectId}>历史运行记录</label>
                <select
                  id={runSelectId}
                  name="selectedRunId"
                  className="frc-control ra-mono"
                  value={selectedRunId}
                  disabled={runsLoading}
                  onChange={(e) => setSelectedRunId(e.target.value)}
                >
                  {!runs.length && <option value="">{runsLoading ? "读取运行记录中…" : "暂无历史 runId"}</option>}
                  {runs.map((r) => {
                    const st = RUN_STATUS_LABEL[r.status] ?? r.status;
                    const tag = r.runtimeMode === "legacy" ? "旧容器·不可续跑" : r.runtimeMode === "pi" ? "Pi·可续跑" : "Pi/待查";
                    return (
                      <option key={r.runId} value={r.runId}>
                        {r.runId.slice(-16)} | {st} | 第{r.attempt}次 | {r.calls}调用 | {tag} | {r.updatedAt.slice(0, 16).replace("T", " ")}
                      </option>
                    );
                  })}
                </select>
              </div>
              <div className="frc-field">
                <label htmlFor={manualRunId}>或直接粘贴完整 runId（可选覆盖）</label>
                <input
                  id={manualRunId}
                  name="customRunId"
                  type="text"
                  className="frc-control ra-mono"
                  value={customRunId}
                  onChange={(e) => setCustomRunId(e.target.value)}
                  placeholder="例如 filing-TICKER-...（留空则使用上方选中项）"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                />
              </div>
              {selectedRunMeta && (
                <div className="frc-run-meta">
                  <div>
                    <strong className="ra-mono">{selectedRunMeta.runId}</strong> · 模型 {selectedRunMeta.model ?? "当前配置"} · 尝试 #{selectedRunMeta.attempt} ·{" "}
                    {selectedRunMeta.canResume ? "支持断点续跑（将加载后台最新模型路由）" : "不可断点续跑（旧容器记录或仍在执行中）"}
                  </div>
                  {selectedRunMeta.errorDetail && <div>上次中断原因：{selectedRunMeta.errorDetail}</div>}
                </div>
              )}
            </fieldset>
          )}

          <div className="frc-field">
            <label htmlFor={guidanceId}>新的指引 / 修正要求（可选）</label>
            <textarea
              id={guidanceId}
              name="guidance"
              rows={3}
              className="frc-control"
              value={guidance}
              onChange={(e) => setGuidance(e.target.value)}
              aria-describedby={guidanceHelpId}
              placeholder="例如：请重点核对业绩说明会中管理层关于下季度毛利率下调原因的表述，或修正某个计算公式后重新 verify/preview…"
            />
            <p id={guidanceHelpId} className="frc-hint">
              对上次报错/卡住的 Pi 运行记录，若此处及下方均留空，则直接原位从断点帧恢复继续运行；若已发布，请至少填写一条新指引或补充信息。
            </p>
          </div>

          <fieldset className="frc-fieldset">
            <legend>让 Agent 获取新文章或检索外部信息（可选）</legend>
            <div className="frc-field">
              <label htmlFor={urlsId}>指定抓取文章 URL（每行一个，仅限 https://）</label>
              <textarea
                id={urlsId}
                name="fetchUrls"
                rows={2}
                className="frc-control ra-mono"
                value={fetchUrlsRaw}
                onChange={(e) => {
                  setFetchUrlsRaw(e.target.value);
                  if (urlsError) setUrlsError(null);
                }}
                onBlur={() => setUrlsError(validateUrlLines(fetchUrlsRaw))}
                aria-invalid={urlsError ? "true" : undefined}
                aria-describedby={urlsError ? `${urlsHelpId} ${urlsErrId}` : urlsHelpId}
                placeholder="https://example.com/article-1"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
              />
              <p id={urlsHelpId} className="frc-hint">
                Agent 会自动调用 `codemode:web.read(url)` 读取并存档到 `/workspace/in/operator/` 供引用核对。
              </p>
              {urlsError && (
                <p id={urlsErrId} className="frc-error-text" role="alert">
                  {urlsError}
                </p>
              )}
            </div>
            <div className="frc-field">
              <label htmlFor={queriesId}>让 Agent 联网检索的关键词 / 问题（每行一个）</label>
              <textarea
                id={queriesId}
                name="webSearchQueries"
                rows={2}
                className="frc-control"
                value={webSearchQueriesRaw}
                onChange={(e) => setWebSearchQueriesRaw(e.target.value)}
                placeholder="例如：最新一季业绩电话会毛利率指引与产能爬坡评论"
              />
            </div>
          </fieldset>

          <fieldset className="frc-fieldset">
            <legend>我直接提供补充信息（可选，自动挂载并生成可引用 ref）</legend>
            {supplements.map((sup, index) => (
              <div key={sup.id} className="frc-sup-item">
                <div className="frc-sup-head">
                  <span>补充资料 #{index + 1}</span>
                  <button
                    type="button"
                    className="fm-button"
                    onClick={() => removeSupplement(sup.id)}
                  >
                    移除
                  </button>
                </div>
                <div className="frc-sup-grid">
                  <div className="frc-field">
                    <label htmlFor={`sup-title-${sup.id}`}>资料标题</label>
                    <input
                      id={`sup-title-${sup.id}`}
                      type="text"
                      className="frc-control"
                      value={sup.title}
                      onChange={(e) => updateSupplement(sup.id, { title: e.target.value })}
                      placeholder="例如：管理层电话会纪要节选"
                    />
                  </div>
                  <div className="frc-field">
                    <label htmlFor={`sup-url-${sup.id}`}>来源链接（可选）</label>
                    <input
                      id={`sup-url-${sup.id}`}
                      type="url"
                      className="frc-control ra-mono"
                      value={sup.url}
                      onChange={(e) => updateSupplement(sup.id, { url: e.target.value })}
                      placeholder="https://..."
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                    />
                  </div>
                </div>
                <div className="frc-field">
                  <label htmlFor={`sup-content-${sup.id}`}>补充正文 / 原文摘录 / 数据</label>
                  <textarea
                    id={`sup-content-${sup.id}`}
                    rows={3}
                    className="frc-control"
                    value={sup.content}
                    onChange={(e) => updateSupplement(sup.id, { content: e.target.value })}
                    placeholder="粘贴原文、纪要或外部事实说明；提交后将挂载进沙盒 `/workspace/in/operator/` 供 Agent 计算与引用…"
                  />
                </div>
              </div>
            ))}
            <div>
              <button type="button" className="fm-button" onClick={addSupplement}>
                + 添加补充资料
              </button>
            </div>
          </fieldset>

          {submitError && (
            <p className="frc-error-text" role="alert">
              {submitError}
            </p>
          )}
        </div>

        <div className="frc-foot">
          <span className="frc-hint" role="status">
            {submitting ? "正在提交任务…" : mode === "resume" ? "将沿着选定 runId 继续运行（切换模型/供应商即时生效）" : "将分配全新 runId 从头分析"}
          </span>
          <div className="frc-foot-actions">
            <button
              type="button"
              className="frc-btn-secondary"
              disabled={submitting}
              onClick={() => dialogRef.current?.close()}
            >
              取消
            </button>
            <button type="submit" className="frc-btn-primary" disabled={submitting}>
              {submitting ? "提交中…" : mode === "resume" ? "提交断点续跑" : "开启新 runId 重新分析"}
            </button>
          </div>
        </div>
      </form>
    </dialog>
  );
}
