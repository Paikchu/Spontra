import { useCallback, useEffect, useState } from "react";
import { Check, Refresh } from "reicon-react";
import type { ResearchSkillConfig, ResearchSkillId } from "@/src/agents/research/contract";
import type { AiModelSettings } from "@/src/api/admin/types/ai-models-admin";
import { Button } from "@/web/shared/ui/button";
import { Input } from "@/web/shared/ui/input";
import { Switch } from "@/web/shared/ui/switch";
import { Textarea } from "@/web/shared/ui/textarea";
import { adminApi } from "./admin-api";
import { fmtDateTime, isAdminUnauthorized } from "./admin-utils";

export function ResearchSkillsAdmin({
  onUnauthorized,
  onAuthenticated,
}: {
  onUnauthorized?: () => void;
  onAuthenticated?: () => void;
}) {
  const [skills, setSkills] = useState<ResearchSkillConfig[]>([]);
  const [models, setModels] = useState<AiModelSettings | null>(null);
  const [draft, setDraft] = useState<ResearchSkillConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [skillsRes, modelsRes] = await Promise.all([
        adminApi<{ skills: ResearchSkillConfig[] }>("research/skills"),
        adminApi<AiModelSettings>("ai/models").catch(() => null),
      ]);
      onAuthenticated?.();
      setSkills(skillsRes.skills);
      setModels(modelsRes);
      setDraft((prev) => {
        const targetId = prev?.skillId ?? "earnings";
        const picked = skillsRes.skills.find((s) => s.skillId === targetId) ?? skillsRes.skills[0] ?? null;
        return picked ? { ...picked } : null;
      });
    } catch (err) {
      if (isAdminUnauthorized(err)) onUnauthorized?.();
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [onAuthenticated, onUnauthorized]);

  useEffect(() => {
    let active = true;
    const t = window.setTimeout(() => { if (active) void load(); }, 0);
    return () => { active = false; window.clearTimeout(t); };
  }, [load]);

  function selectSkill(id: ResearchSkillId) {
    const found = skills.find((s) => s.skillId === id);
    if (found) setDraft({ ...found });
    setNotice("");
    setError("");
  }

  async function save(resetToDefault = false) {
    if (!draft) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const res = await adminApi<{ skill: ResearchSkillConfig }>(`research/skills/${draft.skillId}`, {
        method: "PUT",
        body: JSON.stringify(
          resetToDefault
            ? { resetToDefault: true }
            : {
                providerId: draft.providerId,
                modelId: draft.modelId,
                reasoningEffort: draft.reasoningEffort,
                webSearchEnabled: draft.webSearchEnabled,
                maxWallMs: draft.maxWallMs,
                maxTokens: draft.maxTokens,
                maxSearches: draft.maxSearches,
                maxFollowupRounds: draft.maxFollowupRounds,
                defaultObjective: draft.defaultObjective,
                instructionsMd: draft.instructionsMd,
              },
        ),
      });
      setSkills((prev) => prev.map((s) => (s.skillId === res.skill.skillId ? res.skill : s)));
      setDraft({ ...res.skill });
      setNotice(resetToDefault ? `已恢复默认配置并发布 v${res.skill.version}` : `已保存配置（新版本 v${res.skill.version}），已运行任务不受影响。`);
    } catch (err) {
      if (isAdminUnauthorized(err)) onUnauthorized?.();
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  const modelOptions = models?.modelOptions ?? [];
  const selectedOpt = modelOptions.find((o) => o.providerId === draft?.providerId && o.modelName === draft?.modelId)
    ?? modelOptions.find((o) => o.modelName === draft?.modelId);
  const isNews = draft?.skillId === "news";
  const effortChoices = isNews ? ["off", "low"] : selectedOpt?.supportedEfforts?.length
    ? selectedOpt.supportedEfforts
    : ["low", "medium", "high"];

  if (loading && !draft) {
    return (
      <div className="grid min-w-0 gap-6 lg:grid-cols-[15.5rem_minmax(0,1fr)]" role="status" aria-label="正在加载 Skills 配置">
        <div className="ra-list-pane divide-y divide-border">
          {Array.from({ length: 4 }, (_, idx) => (
            <div key={idx} className="space-y-1.5 p-3.5">
              <span className="ra-skeleton-block h-3.5 w-24" />
              <span className="ra-skeleton-block h-3 w-32" />
            </div>
          ))}
        </div>
        <div className="ra-surface space-y-4 p-6">
          <span className="ra-skeleton-block h-5 w-44" />
          <span className="ra-skeleton-block h-9 w-full" />
          <span className="ra-skeleton-block h-40 w-full" />
        </div>
      </div>
    );
  }

  return (
    <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[15.5rem_minmax(0,1fr)] lg:gap-6">
      <nav className="ra-segmented -mx-4 px-4 lg:hidden" aria-label="选择研究 Skill">
        {skills.map((s) => (
          <button
            key={s.skillId}
            type="button"
            aria-pressed={draft?.skillId === s.skillId}
            onClick={() => selectSkill(s.skillId)}
          >
            {s.displayName}
            <small>v{s.version}</small>
          </button>
        ))}
      </nav>

      <aside className="hidden flex-col gap-3 lg:sticky lg:top-[70px] lg:flex">
        <div className="text-xs font-medium text-muted-foreground">已接入 Skills</div>
        <div className="ra-list-pane">
          {skills.map((s) => (
            <button
              key={s.skillId}
              type="button"
              className="ra-list-item"
              data-selected={draft?.skillId === s.skillId}
              onClick={() => selectSkill(s.skillId)}
            >
              <span className="text-[13px] font-semibold text-foreground">{s.displayName}</span>
              <span className="font-mono text-xs text-muted-foreground">{s.skillId} · v{s.version}</span>
            </button>
          ))}
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground">
          保存后生成新版本。已在运行的任务继续使用创建时的版本配置，工具权限上限由代码限定。
        </p>
      </aside>

      {draft && (
        <section className="ra-surface ra-surface-mobile-bleed flex min-w-0 flex-col gap-5 p-4 sm:gap-6 sm:p-6">
          <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
            <div className="space-y-1">
              <h2 className="text-base font-semibold text-foreground">{draft.displayName}</h2>
              <p className="text-xs text-muted-foreground tabular-nums">
                当前版本 v{draft.version} · 更新人 {draft.updatedBy} · {fmtDateTime(draft.createdAt)}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Button type="button" variant="outline" size="sm" disabled={saving} onClick={() => void save(true)}>
                <Refresh size={14} aria-hidden="true" />
                恢复默认
              </Button>
              <Button type="button" size="sm" disabled={saving} onClick={() => void save(false)}>
                <Check size={14} aria-hidden="true" />
                {saving ? "保存中…" : "保存配置"}
              </Button>
            </div>
          </header>

          {error && <p className="ra-error ra-error-banner mb-0!" role="alert">{error}</p>}
          {notice && <p className="ra-notice mb-0!" role="status">{notice}</p>}

          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            <label className="flex flex-col gap-1.5 text-xs">
              <span className="font-medium text-muted-foreground">使用模型（供应商 / 模型）</span>
              <select
                className="ra-select w-full"
                value={`${draft.providerId ?? ""}::${draft.modelId}`}
                onChange={(e) => {
                  const [providerId, modelId] = e.target.value.split("::");
                  setDraft({ ...draft, providerId: providerId || null, modelId: modelId || draft.modelId });
                }}
              >
                {modelOptions.length === 0 && (
                  <option value={`${draft.providerId ?? ""}::${draft.modelId}`}>{draft.modelId}</option>
                )}
                {modelOptions.map((opt) => (
                  <option key={opt.key} value={opt.key}>
                    {opt.providerName} · {opt.modelName}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex flex-col gap-1.5 text-xs">
              <span className="font-medium text-muted-foreground">推理强度</span>
              <select
                className="ra-select w-full"
                value={draft.reasoningEffort}
                onChange={(e) => setDraft({ ...draft, reasoningEffort: e.target.value })}
              >
                {effortChoices.map((ef) => (
                  <option key={ef} value={ef}>{ef}</option>
                ))}
              </select>
            </label>

            <div className="flex items-center justify-between gap-3 rounded-[var(--sp-radius-sm)] bg-muted/40 px-3.5 py-2">
              <div className="flex flex-col gap-0.5">
                <span className="text-[13px] font-medium text-foreground">联网搜索与正文阅读</span>
                <span className="text-xs text-muted-foreground">允许检索非 SEC 权威资料</span>
              </div>
              <Switch
                checked={draft.webSearchEnabled}
                onCheckedChange={(checked) => setDraft({ ...draft, webSearchEnabled: checked })}
                aria-label="开启联网搜索"
              />
            </div>

            <label className="flex flex-col gap-1.5 text-xs">
              <span className="font-medium text-muted-foreground">最大研究时间（{isNews ? "秒" : "分钟"}）</span>
              <Input
                type="number"
                min={isNews ? 15 : 1}
                max={isNews ? 180 : 60}
                value={Math.round(draft.maxWallMs / (isNews ? 1000 : 60_000))}
                onChange={(e) => setDraft({ ...draft, maxWallMs: Math.max(1, Number(e.target.value) || 1) * (isNews ? 1000 : 60_000) })}
              />
            </label>

            <label className="flex flex-col gap-1.5 text-xs">
              <span className="font-medium text-muted-foreground">最大 Token 预算</span>
              <Input
                type="number"
                min={isNews ? 8000 : 50000}
                max={isNews ? 96000 : 16000000}
                step={isNews ? 1000 : 100000}
                value={draft.maxTokens}
                onChange={(e) => setDraft({ ...draft, maxTokens: Number(e.target.value) || (isNews ? 8000 : 50000) })}
              />
            </label>

            <label className="flex flex-col gap-1.5 text-xs">
              <span className="font-medium text-muted-foreground">最大搜索次数</span>
              <Input
                type="number"
                min={0}
                max={isNews ? 5 : 100}
                value={draft.maxSearches}
                onChange={(e) => setDraft({ ...draft, maxSearches: Number(e.target.value) || 0 })}
              />
            </label>

            {!isNews && <label className="flex flex-col gap-1.5 text-xs">
              <span className="font-medium text-muted-foreground">补充研究轮数（Follow-up）</span>
              <Input
                type="number"
                min={0}
                max={6}
                value={draft.maxFollowupRounds}
                onChange={(e) => setDraft({ ...draft, maxFollowupRounds: Number(e.target.value) || 0 })}
              />
            </label>}
          </div>

          <div className="flex flex-col gap-4 border-t border-border pt-5">
            <label className="flex flex-col gap-1.5 text-xs">
              <span className="font-medium text-muted-foreground">
                默认研究目标模板（支持占位符 {"{{ticker}} {{companyName}}"}{draft.skillId === "earnings" && " {{form}} {{periodEnd}}"}）
              </span>
              {draft.skillId === "valuation" && <span className="text-muted-foreground">独立预测默认不联网。修改研究指令不会取消结构化输入、程序复算和独立审查。</span>}
              {draft.skillId === "expectations" && <span className="text-muted-foreground">市场预期仅由管理员按股票代码手动发起。</span>}
              {isNews && <span className="text-muted-foreground">新闻调研优先核对公司披露和监管资料，信息足够即结束，不另开补充研究。最长 180 秒、96,000 个 Token，最多搜索 5 次并读取 5 个网页。结果保存在研究任务中。</span>}
              <Textarea
                rows={3}
                value={draft.defaultObjective}
                onChange={(e) => setDraft({ ...draft, defaultObjective: e.target.value })}
              />
            </label>

            <label className="flex flex-col gap-1.5 text-xs">
              <span className="font-medium text-muted-foreground">中文研究指令（SKILL.md）</span>
              <Textarea
                rows={16}
                className="font-mono text-xs leading-6"
                value={draft.instructionsMd}
                onChange={(e) => setDraft({ ...draft, instructionsMd: e.target.value })}
              />
              <span className="text-muted-foreground">
                修改指令不会改变工具权限。联网工具受联网开关和搜索额度控制。
                {draft.skillId === "business" && "自定义业务指令仍会核对引文并进行独立反方审查。只有内置报告模板会生成估值假设文件。"}
              </span>
            </label>
          </div>
        </section>
      )}
    </div>
  );
}
