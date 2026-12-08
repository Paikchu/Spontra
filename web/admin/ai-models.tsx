import { Button } from "@/web/shared/ui/button";
import { Input } from "@/web/shared/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/web/shared/ui/select";
import { Table, TableHeader, TableRow, TableHead, TableBody, TableCell } from "@/web/shared/ui/table";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Refresh as RefreshCw } from "reicon-react";
import type {
  AiEffort,
  AiEndpointInput,
  AiModel,
  AiModelSettings,
  AiProviderView,
  AiToolModelRow,
  AiToolModelUpdate,
  LlmProviderId,
  ProviderVerifyResult,
} from "@/src/api/admin/types/ai-models-admin";
import { AdminDisclosure } from "./admin-disclosure";
import { adminApi, AdminApiError } from "./admin-api";
import { financialDate } from "./financial-update-history";

const MODEL_LABEL: Record<AiModel, string> = {
  "deepseek-flash": "DeepSeek Flash",
  "deepseek-v4-pro": "DeepSeek V4 Pro",
};
const EFFORT_LABEL: Record<AiEffort, string> = { low: "低", medium: "中", high: "高", xhigh: "很高", max: "最高" };
const KEY_SOURCE_LABEL: Record<AiProviderView["keySource"], string> = {
  admin: "后台配置",
  env: "环境变量",
  none: "未配置",
};
const modelName = (model: string) => MODEL_LABEL[model as AiModel] ?? model;

type ProviderFormState = {
  provider: LlmProviderId;
  baseUrl: string;
  apiKey: string;
  defaultAnalysisModel: string;
  defaultReasoningModel: string;
};

function formFromProvider(p: AiProviderView): ProviderFormState {
  return {
    provider: p.id,
    baseUrl: p.baseUrl,
    apiKey: "",
    defaultAnalysisModel: p.defaultAnalysisModel,
    defaultReasoningModel: p.defaultReasoningModel,
  };
}

/** Underlying LLM provider switching, credential verification, custom endpoints, and per-tool model assignment. */
export function AiModels({ onUnauthorized, onAuthenticated }: { onUnauthorized: () => void; onAuthenticated: () => void }) {
  const thinkingId = useId();
  const providerHeadingId = useId();
  const baseUrlId = useId();
  const apiKeyId = useId();
  const apiKeyHelpId = useId();
  const analysisModelId = useId();
  const reasoningModelId = useId();
  const modelListId = useId();

  const [data, setData] = useState<AiModelSettings | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [showKey, setShowKey] = useState(false);
  const [verifyResult, setVerifyResult] = useState<ProviderVerifyResult | null>(null);
  const [providerForm, setProviderForm] = useState<ProviderFormState>({
    provider: "deepseek",
    baseUrl: "https://api.deepseek.com",
    apiKey: "",
    defaultAnalysisModel: "deepseek-flash",
    defaultReasoningModel: "deepseek-flash",
  });
  const [draft, setDraft] = useState<AiEndpointInput>({ name: "", url: "", apiKey: "", thinkingLevel: "high" });

  const callbacks = useRef({ onUnauthorized, onAuthenticated });
  useEffect(() => {
    callbacks.current = { onUnauthorized, onAuthenticated };
  }, [onUnauthorized, onAuthenticated]);

  const fail = (e: unknown) => {
    if (e instanceof AdminApiError && e.status === 401) callbacks.current.onUnauthorized();
    else setError((e as Error).message);
  };

  useEffect(() => {
    const c = new AbortController();
    void adminApi<AiModelSettings>("ai/models", { signal: c.signal })
      .then((r) => {
        setData(r);
        const current = r.providers.find((p) => p.id === r.activeProvider) ?? r.providers[0];
        if (current) setProviderForm(formFromProvider(current));
        setError("");
        callbacks.current.onAuthenticated();
      })
      .catch((e) => {
        if (!c.signal.aborted) fail(e);
      });
    return () => c.abort();
  }, [refresh]);

  function selectProviderToEdit(id: LlmProviderId) {
    setVerifyResult(null);
    setNotice("");
    setError("");
    const target = data?.providers.find((p) => p.id === id);
    if (target) setProviderForm(formFromProvider(target));
  }

  async function saveProviderConfig(options: { activate?: boolean; clearApiKey?: boolean } = {}) {
    setBusy("provider");
    setError("");
    setNotice("");
    try {
      const next = await adminApi<AiModelSettings>("ai/providers", {
        method: "POST",
        body: JSON.stringify({
          provider: providerForm.provider,
          baseUrl: providerForm.baseUrl,
          ...(providerForm.apiKey.trim() ? { apiKey: providerForm.apiKey.trim() } : {}),
          ...(options.clearApiKey ? { clearApiKey: true } : {}),
          defaultAnalysisModel: providerForm.defaultAnalysisModel.trim(),
          defaultReasoningModel: providerForm.defaultReasoningModel.trim(),
          ...(options.activate !== undefined ? { activate: options.activate } : {}),
        }),
      });
      setData(next);
      const updated = next.providers.find((p) => p.id === providerForm.provider);
      if (updated) setProviderForm(formFromProvider(updated));
      setShowKey(false);
      setNotice(
        options.clearApiKey
          ? `已清除 ${updated?.label ?? providerForm.provider} 的后台保存密钥。`
          : options.activate
            ? `已保存并切换默认供应商为 ${updated?.label ?? providerForm.provider}。`
            : `已保存 ${updated?.label ?? providerForm.provider} 配置。`,
      );
    } catch (e) {
      fail(e);
    } finally {
      setBusy("");
    }
  }

  async function activateProvider(id: LlmProviderId) {
    setBusy(`activate:${id}`);
    setError("");
    setNotice("");
    try {
      const next = await adminApi<AiModelSettings>("ai/providers/activate", {
        method: "POST",
        body: JSON.stringify({ provider: id }),
      });
      setData(next);
      const active = next.providers.find((p) => p.id === next.activeProvider);
      if (active) setProviderForm(formFromProvider(active));
      setNotice(`默认模型供应商已切换为 ${active?.label ?? id}。`);
    } catch (e) {
      fail(e);
    } finally {
      setBusy("");
    }
  }

  async function verifyProvider() {
    setBusy("verify");
    setError("");
    setNotice("");
    setVerifyResult(null);
    try {
      const res = await adminApi<ProviderVerifyResult>("ai/providers/verify", {
        method: "POST",
        body: JSON.stringify({
          provider: providerForm.provider,
          baseUrl: providerForm.baseUrl,
          ...(providerForm.apiKey.trim() ? { apiKey: providerForm.apiKey.trim() } : {}),
          model: providerForm.defaultAnalysisModel.trim(),
        }),
      });
      setVerifyResult(res);
    } catch (e) {
      fail(e);
    } finally {
      setBusy("");
    }
  }

  async function save(row: AiToolModelRow, update: AiToolModelUpdate) {
    setBusy(row.tool);
    setError("");
    try {
      setData(await adminApi<AiModelSettings>(`ai/models/${row.tool}`, { method: "POST", body: JSON.stringify(update) }));
    } catch (e) {
      fail(e);
    } finally {
      setBusy("");
    }
  }

  async function connect(event: FormEvent) {
    event.preventDefault();
    setBusy("endpoint");
    setError("");
    try {
      setData(await adminApi<AiModelSettings>("ai/endpoints", { method: "POST", body: JSON.stringify(draft) }));
      setDraft((d) => ({ ...d, apiKey: "" }));
    } catch (e) {
      fail(e);
    } finally {
      setBusy("");
    }
  }

  async function disconnect(name: string) {
    setBusy(name);
    setError("");
    try {
      setData(await adminApi<AiModelSettings>("ai/endpoints", { method: "POST", body: JSON.stringify({ name, remove: true }) }));
    } catch (e) {
      fail(e);
    } finally {
      setBusy("");
    }
  }

  const editingProvider = data?.providers.find((p) => p.id === providerForm.provider);
  const choices = data ? [...new Set<string>([...data.models, ...data.endpoints.map((endpoint) => endpoint.name)])] : [];
  const editingEndpoint = data?.endpoints.some((endpoint) => endpoint.name === draft.name);

  return (
    <section className="flex min-w-0 flex-col gap-8" aria-label="模型与供应商配置">
      <header className="flex items-center justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h2 className="text-lg! font-semibold" id={providerHeadingId}>底层模型供应商</h2>
          <p className="text-xs text-muted-foreground">
            在不删除现有 DeepSeek 接口的前提下，随时切换全局默认大模型供应商并配置对应 API Key 与默认模型。
          </p>
        </div>
        <Button
          variant="ghost"
          size="icon"
          type="button"
          onClick={() => setRefresh((n) => n + 1)}
          disabled={!!busy}
          aria-label="刷新模型配置"
          title="刷新模型配置"
        >
          <RefreshCw size={18} strokeWidth={1.5} aria-hidden="true" />
        </Button>
      </header>

      {data && (
        <div className="grid gap-4 md:grid-cols-2" role="region" aria-label="已支持的底层供应商状态">
          {data.providers.map((p) => (
            <div
              key={p.id}
              className="flex flex-col justify-between gap-3 rounded-md border p-4"
              style={{
                borderColor: p.isActive ? "var(--primary)" : "var(--border)",
                background: p.isActive ? "color-mix(in oklab, var(--muted) 45%, transparent)" : "transparent",
              }}
            >
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <strong className="text-sm font-semibold">{p.label}</strong>
                    <span className="text-xs text-muted-foreground font-mono">{p.id}</span>
                  </div>
                  <span className="ra-badge" data-status={p.isActive ? "reviewed" : p.hasKey ? "unreviewed" : "caution"}>
                    {p.isActive ? "当前启用" : p.hasKey ? "已就绪" : "未配置密钥"}
                  </span>
                </div>
                <dl className="grid grid-cols-[5.5rem_1fr] gap-x-3 gap-y-1 text-xs">
                  <dt className="text-muted-foreground">API 地址</dt>
                  <dd className="truncate font-mono" title={p.baseUrl}>{p.baseUrl}</dd>
                  <dt className="text-muted-foreground">密钥状态</dt>
                  <dd>
                    {p.hasKey ? `${KEY_SOURCE_LABEL[p.keySource]}（…${p.keyHint || "已配置"}）` : "尚未配置"}
                  </dd>
                  <dt className="text-muted-foreground">默认分析</dt>
                  <dd className="truncate font-mono" title={p.defaultAnalysisModel}>{p.defaultAnalysisModel}</dd>
                  <dt className="text-muted-foreground">默认推理</dt>
                  <dd className="truncate font-mono" title={p.defaultReasoningModel}>{p.defaultReasoningModel}</dd>
                </dl>
              </div>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <Button
                  type="button"
                  size="sm"
                  variant={providerForm.provider === p.id ? "secondary" : "outline"}
                  disabled={!!busy}
                  onClick={() => selectProviderToEdit(p.id)}
                >
                  {providerForm.provider === p.id ? "正在编辑" : "编辑配置"}
                </Button>
                {!p.isActive && (
                  <Button
                    type="button"
                    size="sm"
                    variant="default"
                    disabled={!!busy || !p.hasKey}
                    onClick={() => void activateProvider(p.id)}
                  >
                    {busy === `activate:${p.id}` ? "切换中…" : "设为默认供应商"}
                  </Button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      <form
        method="POST"
        aria-labelledby={providerHeadingId}
        aria-busy={busy === "provider" || busy === "verify"}
        className="flex flex-col gap-4 rounded-md border border-border p-4"
        onSubmit={(e) => {
          e.preventDefault();
          void saveProviderConfig();
        }}
      >
        <fieldset className="flex flex-wrap items-center gap-6">
          <legend className="mb-2 text-sm font-medium">选择要配置的供应商</legend>
          {(data?.providers ?? [
            { id: "deepseek" as const, label: "DeepSeek" },
            { id: "openrouter" as const, label: "OpenRouter" },
          ]).map((p) => (
            <label key={p.id} className="inline-flex cursor-pointer items-center gap-2 text-sm">
              <input
                type="radio"
                name="provider"
                value={p.id}
                checked={providerForm.provider === p.id}
                onChange={() => selectProviderToEdit(p.id)}
              />
              <span>{p.label}</span>
            </label>
          ))}
        </fieldset>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-1.5 text-sm">
            <label htmlFor={baseUrlId} className="font-medium">
              API 地址 <span aria-hidden="true">*</span>
            </label>
            <Input
              id={baseUrlId}
              name="baseUrl"
              type="url"
              value={providerForm.baseUrl}
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              required
              onChange={(e) => setProviderForm((f) => ({ ...f, baseUrl: e.target.value }))}
            />
          </div>

          <div className="flex min-w-0 flex-col gap-1.5 text-sm">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor={apiKeyId} className="font-medium">API 密钥</label>
              <button
                type="button"
                aria-pressed={showKey}
                className="text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                onClick={() => setShowKey((v) => !v)}
              >
                {showKey ? "隐藏密钥" : "显示密钥"}
              </button>
            </div>
            <Input
              id={apiKeyId}
              name="apiKey"
              type={showKey ? "text" : "password"}
              value={providerForm.apiKey}
              autoComplete="new-password"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              aria-describedby={apiKeyHelpId}
              placeholder={
                editingProvider?.hasKey
                  ? `留空保留当前${KEY_SOURCE_LABEL[editingProvider.keySource]}密钥（…${editingProvider.keyHint || "已保存"}）`
                  : "输入对应供应商的 API Key"
              }
              onChange={(e) => setProviderForm((f) => ({ ...f, apiKey: e.target.value }))}
            />
            <span id={apiKeyHelpId} className="text-xs text-muted-foreground">
              密钥仅保存在服务端 D1，页面只显示末 4 位。
            </span>
          </div>

          <div className="flex min-w-0 flex-col gap-1.5 text-sm">
            <label htmlFor={analysisModelId} className="font-medium">
              默认分析模型 <span aria-hidden="true">*</span>
            </label>
            <Input
              id={analysisModelId}
              name="defaultAnalysisModel"
              list={modelListId}
              value={providerForm.defaultAnalysisModel}
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              required
              onChange={(e) => setProviderForm((f) => ({ ...f, defaultAnalysisModel: e.target.value }))}
            />
          </div>

          <div className="flex min-w-0 flex-col gap-1.5 text-sm">
            <label htmlFor={reasoningModelId} className="font-medium">
              默认推理模型 <span aria-hidden="true">*</span>
            </label>
            <Input
              id={reasoningModelId}
              name="defaultReasoningModel"
              list={modelListId}
              value={providerForm.defaultReasoningModel}
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              required
              onChange={(e) => setProviderForm((f) => ({ ...f, defaultReasoningModel: e.target.value }))}
            />
          </div>
          <datalist id={modelListId}>
            {(editingProvider?.suggestedModels ?? []).map((id) => (
              <option key={id} value={id} />
            ))}
          </datalist>
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <Button type="button" variant="outline" disabled={!!busy} onClick={() => void verifyProvider()}>
            {busy === "verify" ? "验证中…" : "验证 Key 与模型"}
          </Button>
          <Button type="submit" variant="outline" disabled={!!busy}>
            {busy === "provider" ? "保存中…" : "保存配置"}
          </Button>
          <Button type="button" disabled={!!busy} onClick={() => void saveProviderConfig({ activate: true })}>
            {busy === "provider" ? "保存中…" : "保存并设为默认"}
          </Button>
          {editingProvider?.keySource === "admin" && (
            <Button
              type="button"
              variant="ghost"
              disabled={!!busy}
              onClick={() => void saveProviderConfig({ clearApiKey: true })}
            >
              清除后台密钥
            </Button>
          )}
        </div>

        {verifyResult && (
          <div
            role="status"
            aria-live="polite"
            className={verifyResult.ok ? "ra-notice mb-0!" : "ra-error ra-error-banner mb-0!"}
          >
            <div className="flex flex-col gap-1 text-sm">
              <span>{verifyResult.message}</span>
              {verifyResult.warning && (
                <span className="text-xs" style={{ color: "var(--caution)" }}>
                  提示：{verifyResult.warning}
                </span>
              )}
            </div>
          </div>
        )}
      </form>

      {notice && <p className="ra-notice mb-0!" role="status">{notice}</p>}
      {error && <p className="ra-error ra-error-banner am-state mb-0!" role="alert">{error}</p>}

      <div className="flex flex-col gap-3">
        <h2 className="text-lg! font-semibold" id="am-tool-heading">各功能的模型配置</h2>
        {!data && !error && <p className="text-sm text-muted-foreground" role="status">正在加载模型配置…</p>}
        {data && (
          <div className="min-w-0 overflow-x-auto" role="region" aria-labelledby="am-tool-heading" tabIndex={0}>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">功能</TableHead>
                  <TableHead scope="col">模型</TableHead>
                  <TableHead scope="col">推理强度</TableHead>
                  <TableHead scope="col">更新时间</TableHead>
                  <TableHead scope="col">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.tools.map((row) => (
                  <TableRow key={row.tool} aria-busy={busy === row.tool}>
                    <TableHead scope="row"><strong>{row.label}</strong></TableHead>
                    <TableCell>
                      <Select
                        value={row.model ?? "__default__"}
                        disabled={busy === row.tool}
                        onValueChange={(value) => void save(row, { model: value === "__default__" ? null : value, effort: row.effort })}
                      >
                        <SelectTrigger aria-label={`${row.label}的模型`} className="w-64 max-w-full">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="__default__">默认 · {modelName(row.defaultModel)}</SelectItem>
                          {choices.map((m) => (
                            <SelectItem key={m} value={m}>{modelName(m)}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </TableCell>
                    <TableCell>
                      <Select
                        value={row.effort ?? "__default__"}
                        disabled={busy === row.tool}
                        onValueChange={(value) => void save(row, { model: row.model, effort: value === "__default__" ? null : (value as AiEffort) })}
                      >
                        <SelectTrigger aria-label={`${row.label}的推理强度`} className="w-40 max-w-full">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="__default__">默认 · {EFFORT_LABEL[row.defaultEffort]}</SelectItem>
                          {data.efforts.map((effort) => (
                            <SelectItem key={effort} value={effort}>{EFFORT_LABEL[effort]}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </TableCell>
                    <TableCell className="am-date">{row.updatedAt ? financialDate(row.updatedAt) : "—"}</TableCell>
                    <TableCell>
                      {(row.model || row.effort) && (
                        <Button
                          variant="outline"
                          type="button"
                          disabled={busy === row.tool}
                          onClick={() => void save(row, { model: null, effort: null })}
                          aria-label={`恢复默认（${row.label}）`}
                        >
                          恢复默认
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </div>

      <AdminDisclosure
        label="自定义 OpenAI 兼容模型接入（高级）"
        badge={data && data.endpoints.length > 0 ? `${data.endpoints.length} 项` : undefined}
      >
        <div className="flex flex-col gap-4 pt-2">
          <form
            className="grid items-end gap-4 sm:grid-cols-2 xl:grid-cols-5"
            aria-label="自定义模型接入"
            aria-busy={busy === "endpoint"}
            onSubmit={(e) => void connect(e)}
          >
            <label className="flex min-w-0 flex-col gap-2 text-sm font-medium">
              模型名称
              <Input
                name="name"
                value={draft.name}
                autoComplete="off"
                required
                onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
              />
            </label>
            <label className="flex min-w-0 flex-col gap-2 text-sm font-medium">
              API 地址
              <Input
                name="url"
                type="url"
                value={draft.url}
                placeholder="https://"
                required
                onChange={(e) => setDraft((d) => ({ ...d, url: e.target.value }))}
              />
            </label>
            <label className="flex min-w-0 flex-col gap-2 text-sm font-medium">
              API 密钥
              <Input
                name="apiKey"
                type="password"
                value={draft.apiKey}
                autoComplete="off"
                placeholder={editingEndpoint ? "留空则保留已保存密钥" : undefined}
                required={editingEndpoint === false}
                onChange={(e) => setDraft((d) => ({ ...d, apiKey: e.target.value }))}
              />
            </label>
            <div className="flex min-w-0 flex-col gap-2 text-sm font-medium">
              <label htmlFor={thinkingId}>推理强度</label>
              <Select value={draft.thinkingLevel} onValueChange={(value) => setDraft((d) => ({ ...d, thinkingLevel: value as AiEffort }))}>
                <SelectTrigger id={thinkingId} className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {(data?.efforts ?? ["low", "medium", "high", "xhigh", "max"]).map((effort) => (
                    <SelectItem key={effort} value={effort}>{EFFORT_LABEL[effort]}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <Button variant="outline" type="submit" disabled={busy === "endpoint"}>
              {busy === "endpoint" ? "保存中" : "保存接入配置"}
            </Button>
          </form>
          {data && data.endpoints.length > 0 && (
            <ul className="flex flex-col gap-2" aria-label="已接入的自定义模型">
              {data.endpoints.map((endpoint) => (
                <li className="flex flex-wrap items-center gap-3 py-2 text-sm" key={endpoint.name}>
                  <strong>{endpoint.name}</strong>
                  <span className="break-all text-muted-foreground">{endpoint.url}</span>
                  <span>推理强度 {EFFORT_LABEL[endpoint.thinkingLevel]}</span>
                  <span>{endpoint.keyHint ? `密钥 …${endpoint.keyHint}` : "已保存密钥"}</span>
                  <Button
                    variant="outline"
                    type="button"
                    disabled={busy === endpoint.name}
                    aria-label={`移除 ${endpoint.name} 接入配置`}
                    onClick={() => void disconnect(endpoint.name)}
                  >
                    移除
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </AdminDisclosure>
    </section>
  );
}
