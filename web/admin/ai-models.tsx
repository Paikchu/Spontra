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
  AiModelOption,
  AiModelSettings,
  AiProviderView,
  AiToolModelRow,
  AiToolModelUpdate,
  EffortSource,
  ProviderVerifyResult,
} from "@/src/api/admin/types/ai-models-admin";
import { AdminDisclosure } from "./admin-disclosure";
import { adminApi, AdminApiError } from "./admin-api";
import { financialDate } from "./financial-update-history";
import { ModelVendorIcon, resolveModelVendor } from "./model-vendor";
import "./ai-models.css";

const MODEL_LABEL: Record<AiModel, string> = {
  "deepseek-flash": "DeepSeek Flash",
  "deepseek-v4-pro": "DeepSeek V4 Pro",
};
const KEY_SOURCE_LABEL: Record<AiProviderView["keySource"], string> = {
  admin: "后台配置",
  env: "环境变量",
  none: "未配置",
};
const EFFORT_SOURCE_LABEL: Record<EffortSource, string> = {
  api: "接口拉取",
  catalog: "模型目录",
  inferred: "协议推断",
  none: "未检测",
};
const modelNameLabel = (model: string) => MODEL_LABEL[model as AiModel] ?? model;
const effortsText = (efforts: readonly AiEffort[]) =>
  efforts.length > 0 ? efforts.join(" / ") : "不支持推理";

type ProviderFormState = {
  mode: "add" | "edit";
  provider: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  modelName: string;
  routingOnly: string;
  allowFallbacks: boolean;
};

function editFormFromProvider(p: AiProviderView): ProviderFormState {
  return {
    mode: "edit",
    provider: p.id,
    name: p.name,
    baseUrl: p.baseUrl,
    apiKey: "",
    modelName: p.modelName,
    routingOnly: p.providerRouting?.only?.join(", ") ?? "",
    allowFallbacks: p.providerRouting?.allow_fallbacks ?? true,
  };
}

function blankAddForm(): ProviderFormState {
  return {
    mode: "add",
    provider: "",
    name: "",
    baseUrl: "",
    apiKey: "",
    modelName: "",
    routingOnly: "",
    allowFallbacks: true,
  };
}

export type AiModelsTab = "providers" | "tools";

/** Custom LLM providers (unlimited), automatic model reasoning capability discovery, and per-tool assignments. */
export function AiModels({
  onUnauthorized,
  onAuthenticated,
  activeTab = "providers",
}: {
  onUnauthorized: () => void;
  onAuthenticated: () => void;
  activeTab?: AiModelsTab;
}) {
  const thinkingId = useId();
  const providerFormTitleId = useId();
  const formNameId = useId();
  const formModelId = useId();
  const formBaseUrlId = useId();
  const formApiKeyId = useId();
  const formApiKeyHelpId = useId();
  const formRoutingOnlyId = useId();

  const [data, setData] = useState<AiModelSettings | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [showKey, setShowKey] = useState(false);
  const [verifyResult, setVerifyResult] = useState<ProviderVerifyResult | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [providerForm, setProviderForm] = useState<ProviderFormState>(blankAddForm);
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
        setError("");
        callbacks.current.onAuthenticated();
      })
      .catch((e) => {
        if (!c.signal.aborted) fail(e);
      });
    return () => c.abort();
  }, [refresh]);

  function openAddForm() {
    setVerifyResult(null);
    setError("");
    setNotice("");
    setShowKey(false);
    setProviderForm(blankAddForm());
    setFormOpen(true);
  }

  function openEditForm(p: AiProviderView) {
    setVerifyResult(null);
    setError("");
    setNotice("");
    setShowKey(false);
    setProviderForm(editFormFromProvider(p));
    setFormOpen(true);
  }

  function closeForm() {
    setFormOpen(false);
    setVerifyResult(null);
    setShowKey(false);
  }

  async function saveProviderConfig(options: { activate?: boolean; clearApiKey?: boolean } = {}) {
    setBusy("provider");
    setError("");
    setNotice("");
    try {
      const isOpenRouter = providerForm.baseUrl.trim().toLowerCase().includes("openrouter.ai");
      const onlyList = providerForm.routingOnly
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const providerRouting = isOpenRouter && (onlyList.length > 0 || !providerForm.allowFallbacks)
        ? {
            ...(onlyList.length > 0 ? { only: onlyList } : {}),
            ...(!providerForm.allowFallbacks ? { allow_fallbacks: false } : {}),
          }
        : null;
      const next = await adminApi<AiModelSettings>("ai/providers", {
        method: "POST",
        body: JSON.stringify({
          ...(providerForm.mode === "edit" ? { provider: providerForm.provider } : {}),
          name: providerForm.name.trim(),
          baseUrl: providerForm.baseUrl.trim(),
          modelName: providerForm.modelName.trim(),
          ...(isOpenRouter ? { providerRouting } : {}),
          ...(providerForm.apiKey.trim() ? { apiKey: providerForm.apiKey.trim() } : {}),
          ...(options.clearApiKey ? { clearApiKey: true } : {}),
          ...(options.activate !== undefined ? { activate: options.activate } : {}),
        }),
      });
      setData(next);
      setShowKey(false);
      setVerifyResult(null);
      setFormOpen(false);
      setNotice(
        options.clearApiKey
          ? `已清除 ${providerForm.name.trim()} 的后台保存密钥。`
          : options.activate
            ? `已保存 ${providerForm.name.trim()} 并设为默认供应商（已同步模型推理等级）。`
            : `已保存 ${providerForm.name.trim()} 并拉取模型推理等级。`,
      );
    } catch (e) {
      fail(e);
    } finally {
      setBusy("");
    }
  }

  async function activateProvider(id: string) {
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
      setNotice(`默认供应商已切换为 ${active?.name ?? id}。`);
    } catch (e) {
      fail(e);
    } finally {
      setBusy("");
    }
  }

  async function refreshProviderCapabilities(p: AiProviderView) {
    setBusy(`refresh:${p.id}`);
    setError("");
    setNotice("");
    try {
      const next = await adminApi<AiModelSettings>("ai/providers/refresh", {
        method: "POST",
        body: JSON.stringify({ provider: p.id }),
      });
      setData(next);
      const updated = next.providers.find((item) => item.id === p.id);
      setNotice(
        updated
          ? `已刷新 ${updated.name}（${updated.modelName}）推理等级：${effortsText(updated.supportedEfforts)}。`
          : "已刷新推理等级。",
      );
    } catch (e) {
      fail(e);
    } finally {
      setBusy("");
    }
  }

  async function removeProvider(p: AiProviderView) {
    setBusy(`delete:${p.id}`);
    setError("");
    setNotice("");
    try {
      const next = await adminApi<AiModelSettings>("ai/providers/delete", {
        method: "POST",
        body: JSON.stringify({ provider: p.id }),
      });
      setData(next);
      if (formOpen && providerForm.mode === "edit" && providerForm.provider === p.id) {
        setFormOpen(false);
      }
      setNotice(`已删除供应商 ${p.name}。`);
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
          ...(providerForm.mode === "edit" ? { provider: providerForm.provider } : {}),
          baseUrl: providerForm.baseUrl.trim(),
          modelName: providerForm.modelName.trim(),
          ...(providerForm.apiKey.trim() ? { apiKey: providerForm.apiKey.trim() } : {}),
        }),
      });
      setVerifyResult(res);
    } catch (e) {
      fail(e);
    } finally {
      setBusy("");
    }
  }

  async function saveTool(row: AiToolModelRow, update: AiToolModelUpdate) {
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

  const optionsForRow = (row: AiToolModelRow): AiModelOption[] =>
    row.allowedModelOptions ?? data?.modelOptions ?? [];

  async function onToolModelChange(row: AiToolModelRow, value: string) {
    if (value === "__default__") {
      const defOption = optionsForRow(row).find(
        (opt) => opt.providerId === row.defaultProviderId && opt.modelName === row.defaultModel,
      );
      const supported = defOption?.supportedEfforts ?? row.supportedEfforts;
      const keepEffort = row.effort && supported.includes(row.effort) ? row.effort : null;
      await saveTool(row, { providerId: null, model: null, effort: keepEffort });
      return;
    }

    const option = optionsForRow(row).find((opt) => opt.key === value);
    if (option) {
      const keepEffort = row.effort && option.supportedEfforts.includes(row.effort) ? row.effort : null;
      const isDefaultChoice = option.providerId === row.defaultProviderId && option.modelName === row.defaultModel;
      await saveTool(
        row,
        isDefaultChoice
          ? { providerId: null, model: null, effort: keepEffort }
          : { providerId: option.providerId, model: option.modelName, effort: keepEffort },
      );
      return;
    }

    if (value.startsWith("endpoint::")) {
      const endpointName = value.slice("endpoint::".length);
      await saveTool(row, { providerId: null, model: endpointName, effort: null });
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

  const maxProviders = data?.maxProviders ?? null;
  const providerCount = data?.providers.length ?? 0;
  const canAddProvider = maxProviders === null || providerCount < maxProviders;
  const editingProvider =
    providerForm.mode === "edit" ? data?.providers.find((p) => p.id === providerForm.provider) : undefined;

  const toolModelValue = (row: AiToolModelRow): string => {
    const options = optionsForRow(row);
    if (!row.model && !row.providerId) {
      return options.find((opt) => opt.providerId === row.defaultProviderId && opt.modelName === row.defaultModel)?.key
        ?? options.find((opt) => opt.providerId === row.defaultProviderId)?.key
        ?? "__default__";
    }
    if (row.providerId) {
      const exact = options.find((opt) => opt.providerId === row.providerId && (!row.model || opt.modelName === row.model))
        ?? options.find((opt) => opt.providerId === row.providerId);
      if (exact) return exact.key;
    }
    if (row.model && data?.endpoints.some((ep) => ep.name === row.model)) {
      return `endpoint::${row.model}`;
    }
    return options.find((opt) => opt.providerId === row.defaultProviderId && opt.modelName === row.defaultModel)?.key
      ?? options.find((opt) => opt.providerId === row.defaultProviderId)?.key
      ?? "__default__";
  };

  const refreshButton = (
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
  );

  if (activeTab === "tools") {
    return (
      <section className="flex min-w-0 flex-col gap-3" role="tabpanel" aria-label="各功能模型与推理配置">
        <div className="flex items-center justify-between gap-3">
          <div className="text-xs tabular-nums text-muted-foreground">{data && `${data.tools.length} 项功能`}</div>
          {refreshButton}
        </div>

        {error && <p className="ra-error ra-error-banner am-state mb-0!" role="alert">{error}</p>}
        {!data && !error && <p className="text-sm text-muted-foreground" role="status">正在加载模型配置…</p>}

        {data && (
          <div className="min-w-0 overflow-x-auto" role="region" aria-label="各功能的模型与推理配置" tabIndex={0}>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">功能</TableHead>
                  <TableHead scope="col">模型 / 供应商</TableHead>
                  <TableHead scope="col">推理强度</TableHead>
                  <TableHead scope="col" className="hidden lg:table-cell">更新时间</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.tools.map((row) => {
                  const supportsReasoning = row.supportedEfforts.length > 0;
                  const effectiveEffortValue = row.effort ?? row.effectiveDefaultEffort ?? row.supportedEfforts[0] ?? "";
                  const options = optionsForRow(row);
                  const hasDefaultInOptions = options.some(
                    (opt) => opt.providerId === row.defaultProviderId && opt.modelName === row.defaultModel,
                  );
                  return (
                    <TableRow key={row.tool} aria-busy={busy === row.tool}>
                      <TableHead scope="row" className="whitespace-normal!"><strong>{row.label}</strong></TableHead>
                      <TableCell>
                        <Select
                          value={toolModelValue(row)}
                          disabled={busy === row.tool}
                          onValueChange={(value) => void onToolModelChange(row, value)}
                        >
                          <SelectTrigger aria-label={`${row.label}的模型`} className="w-52 lg:w-64 max-w-full">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {!hasDefaultInOptions && (
                              <SelectItem value="__default__">
                                {modelNameLabel(row.defaultModel)} · {row.defaultProviderName}
                              </SelectItem>
                            )}
                            {options.map((option: AiModelOption) => (
                              <SelectItem key={option.key} value={option.key}>
                                {modelNameLabel(option.modelName)} · {option.providerName}
                              </SelectItem>
                            ))}
                            {data.endpoints
                              .filter((ep) => !row.requiresVision || row.model === ep.name)
                              .map((ep) => (
                                <SelectItem key={`ep:${ep.name}`} value={`endpoint::${ep.name}`}>
                                  {ep.name} · 旧接入
                                </SelectItem>
                              ))}
                          </SelectContent>
                        </Select>
                      </TableCell>
                      <TableCell>
                        {supportsReasoning ? (
                          <Select
                            value={effectiveEffortValue}
                            disabled={busy === row.tool}
                            onValueChange={(value) =>
                              void saveTool(row, {
                                providerId: row.providerId,
                                model: row.model,
                                effort: value === row.effectiveDefaultEffort ? null : (value as AiEffort),
                              })
                            }
                          >
                            <SelectTrigger aria-label={`${row.label}的推理强度`} className="w-28 lg:w-32 max-w-full">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {row.supportedEfforts.map((effort) => (
                                <SelectItem key={effort} value={effort}>{effort}</SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        ) : (
                          <Select value="__none__" disabled>
                            <SelectTrigger aria-label={`${row.label}的推理强度`} className="w-28 lg:w-32 max-w-full">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="__none__">不支持推理</SelectItem>
                            </SelectContent>
                          </Select>
                        )}
                      </TableCell>
                      <TableCell className="am-date hidden lg:table-cell">{row.updatedAt ? financialDate(row.updatedAt) : "—"}</TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </section>
    );
  }

  const providerFormPanel = formOpen ? (
    <form
      method="POST"
      aria-labelledby={providerFormTitleId}
      aria-busy={busy === "provider" || busy === "verify"}
      className="am-inline-form flex flex-col gap-4 rounded-md border border-border p-4"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        void saveProviderConfig();
      }}
    >
      <div className="flex items-center justify-between gap-3">
        <strong className="text-sm font-semibold" id={providerFormTitleId}>
          {providerForm.mode === "add" ? "添加模型供应商" : `编辑供应商：${editingProvider?.name ?? providerForm.name}`}
        </strong>
        <button
          type="button"
          className="text-xs text-muted-foreground hover:text-foreground"
          onClick={closeForm}
        >
          收起
        </button>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-1.5 text-sm">
          <label htmlFor={formNameId} className="font-medium">
            供应商名称 <span aria-hidden="true">*</span>
          </label>
          <Input
            id={formNameId}
            name="name"
            value={providerForm.name}
            placeholder="例如：DeepSeek 主力 / OpenRouter Ling"
            maxLength={48}
            required
            onChange={(e) => setProviderForm((f) => ({ ...f, name: e.target.value }))}
          />
        </div>

        <div className="flex min-w-0 flex-col gap-1.5 text-sm">
          <label htmlFor={formModelId} className="font-medium">
            Model Name <span aria-hidden="true">*</span>
          </label>
          <Input
            id={formModelId}
            name="modelName"
            value={providerForm.modelName}
            placeholder="例如：deepseek-flash / inclusionai/ling-3.2-flash / openai/gpt-5"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            required
            onChange={(e) => setProviderForm((f) => ({ ...f, modelName: e.target.value }))}
          />
        </div>

        <div className="flex min-w-0 flex-col gap-1.5 text-sm">
          <label htmlFor={formBaseUrlId} className="font-medium">
            Base URL <span aria-hidden="true">*</span>
          </label>
          <Input
            id={formBaseUrlId}
            name="baseUrl"
            type="url"
            value={providerForm.baseUrl}
            placeholder="https://openrouter.ai/api/v1"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            required
            onChange={(e) => setProviderForm((f) => ({ ...f, baseUrl: e.target.value }))}
          />
        </div>

        <div className="flex min-w-0 flex-col gap-1.5 text-sm">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor={formApiKeyId} className="font-medium">
              API Key {providerForm.mode === "add" && <span aria-hidden="true">*</span>}
            </label>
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
            id={formApiKeyId}
            name="apiKey"
            type={showKey ? "text" : "password"}
            value={providerForm.apiKey}
            autoComplete="new-password"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            aria-describedby={formApiKeyHelpId}
            required={providerForm.mode === "add"}
            placeholder={
              editingProvider?.hasKey
                ? `留空保留当前${KEY_SOURCE_LABEL[editingProvider.keySource]}密钥（…${editingProvider.keyHint || "已保存"}）`
                : "输入对应供应商的 API Key"
            }
            onChange={(e) => setProviderForm((f) => ({ ...f, apiKey: e.target.value }))}
          />
          <span id={formApiKeyHelpId} className="text-xs text-muted-foreground">
            密钥仅保存在服务端 D1，页面只显示末 4 位。
          </span>
        </div>

        {providerForm.baseUrl.toLowerCase().includes("openrouter.ai") && (
          <div className="sm:col-span-2 grid gap-3 rounded-md border border-border/70 p-3 sm:grid-cols-2">
            <div className="flex min-w-0 flex-col gap-1.5 text-sm">
              <label htmlFor={formRoutingOnlyId} className="font-medium">
                上游路由（only，逗号分隔，可选）
              </label>
              <Input
                id={formRoutingOnlyId}
                name="routingOnly"
                value={providerForm.routingOnly}
                placeholder="例如：wafer/us"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                onChange={(e) => setProviderForm((f) => ({ ...f, routingOnly: e.target.value }))}
              />
            </div>
            <div className="flex items-end pb-1.5 text-sm">
              <label className="inline-flex cursor-pointer items-center gap-2 font-medium">
                <input
                  type="checkbox"
                  checked={!providerForm.allowFallbacks}
                  onChange={(e) => setProviderForm((f) => ({ ...f, allowFallbacks: !e.target.checked }))}
                />
                禁止上游回退（allow_fallbacks: false）
              </label>
            </div>
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2 pt-1">
        <Button type="button" variant="outline" disabled={!!busy} onClick={() => void verifyProvider()}>
          {busy === "verify" ? "检测中…" : "检测连接并拉取推理等级"}
        </Button>
        <Button type="submit" variant="outline" disabled={!!busy}>
          {busy === "provider" ? "保存中…" : "保存供应商"}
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
        <Button type="button" variant="ghost" disabled={!!busy} onClick={closeForm}>
          取消
        </Button>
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
  ) : null;

  const showTopProviderForm =
    formOpen && (providerForm.mode === "add" || !editingProvider);

  return (
    <section className="flex min-w-0 flex-col gap-3" role="tabpanel" aria-label="模型供应商配置">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-xs tabular-nums text-muted-foreground">
          {data && (maxProviders === null ? `已配置 ${providerCount} 个供应商` : `已配置 ${providerCount} / ${maxProviders}`)}
        </div>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="default"
            disabled={!!busy || !canAddProvider}
            onClick={openAddForm}
          >
            {canAddProvider ? "+ 添加供应商" : `已达上限 (${maxProviders}/${maxProviders})`}
          </Button>
          {refreshButton}
        </div>
      </div>

      {notice && <p className="ra-notice mb-0!" role="status">{notice}</p>}
      {error && <p className="ra-error ra-error-banner am-state mb-0!" role="alert">{error}</p>}
      {showTopProviderForm && providerFormPanel}

      {!data && !error && <p className="text-sm text-muted-foreground" role="status">正在加载模型配置…</p>}

      {data && (
        <div className="am-providers-wrap" role="region" aria-label="已配置的模型供应商列表">
          {data.providers.length === 0 ? (
            <p className="rounded-md border border-border px-4 py-6 text-center text-sm text-muted-foreground">
              尚未配置模型供应商，点击右上角「+ 添加供应商」开始配置。
            </p>
          ) : (
            <div className="am-providers-grid">
              <div className="am-provider-head" aria-hidden="true">
                <span>供应商</span>
                <span>模型与地址</span>
                <span>推理等级</span>
                <span>密钥</span>
                <span className="am-provider-head-actions">操作</span>
              </div>
              <ul className="am-provider-list">
                {data.providers.map((p) => {
                  const vendor = resolveModelVendor(p.modelName);
                  const isEditingCard = formOpen && providerForm.mode === "edit" && providerForm.provider === p.id;
                  const routingSummary = p.providerRouting
                    ? `${p.providerRouting.only?.join(", ") || "自动"}${p.providerRouting.allow_fallbacks === false ? " · 禁回退" : ""}`
                    : "";
                  return (
                    <li key={p.id} className="am-provider-item">
                      <div
                        className="am-provider-row"
                        data-active={p.isActive ? "true" : undefined}
                        data-editing={isEditingCard ? "true" : undefined}
                      >
                        <div className="am-col am-col-provider">
                          <span className="am-vendor-mark" aria-hidden="true">
                            <ModelVendorIcon vendor={vendor.id} size={15} />
                          </span>
                          <div className="am-provider-identity">
                            <strong className="truncate text-sm font-semibold leading-snug" title={p.name}>
                              {p.name}
                            </strong>
                            <span
                              className="ra-badge leading-tight"
                              data-status={p.isActive ? "reviewed" : p.hasKey ? "unreviewed" : "caution"}
                            >
                              {p.isActive ? "当前默认" : p.hasKey ? "已就绪" : "未配置密钥"}
                            </span>
                          </div>
                        </div>

                        <div className="am-col am-col-model">
                          <span className="am-field-label">模型与地址</span>
                          <span className="truncate font-mono text-xs font-medium text-foreground" title={p.modelName}>
                            {p.modelName}
                          </span>
                          <div className="am-model-sub">
                            <span className="truncate font-mono text-xs text-muted-foreground" title={p.baseUrl}>
                              {p.baseUrl}
                            </span>
                            {routingSummary && (
                              <span
                                className="am-routing-tag font-mono"
                                title={`上游路由：${routingSummary}`}
                              >
                                路由 {routingSummary}
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="am-col am-col-efforts">
                          <span className="am-field-label">推理等级</span>
                          <span className="text-xs leading-snug text-foreground">
                            {effortsText(p.supportedEfforts)}
                          </span>
                          <span className="text-[11px] leading-tight text-muted-foreground">
                            {EFFORT_SOURCE_LABEL[p.effortSource]}
                          </span>
                        </div>

                        <div className="am-col am-col-key">
                          <span className="am-field-label">密钥</span>
                          {p.hasKey ? (
                            <>
                              <span className="text-xs leading-snug text-foreground">
                                {KEY_SOURCE_LABEL[p.keySource]}
                              </span>
                              <span className="truncate font-mono text-[11px] leading-tight text-muted-foreground">
                                …{p.keyHint || "已配置"}
                              </span>
                            </>
                          ) : (
                            <span className="text-xs leading-snug" style={{ color: "var(--caution)" }}>
                              尚未配置
                            </span>
                          )}
                        </div>

                        <div className="am-col am-col-actions">
                          <Button
                            type="button"
                            size="sm"
                            variant={isEditingCard ? "secondary" : "outline"}
                            disabled={!!busy}
                            aria-label={`${isEditingCard ? "正在编辑" : "编辑"} ${p.name}`}
                            onClick={() => openEditForm(p)}
                          >
                            {isEditingCard ? "正在编辑" : "编辑"}
                          </Button>
                          {!p.isActive && (
                            <Button
                              type="button"
                              size="sm"
                              variant="secondary"
                              disabled={!!busy || !p.hasKey}
                              aria-label={`设为默认：${p.name}`}
                              onClick={() => void activateProvider(p.id)}
                            >
                              {busy === `activate:${p.id}` ? "切换中…" : "设为默认"}
                            </Button>
                          )}
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={!!busy || !p.hasKey}
                            aria-label={`刷新推理等级：${p.name}`}
                            onClick={() => void refreshProviderCapabilities(p)}
                          >
                            {busy === `refresh:${p.id}` ? "拉取中…" : "刷新推理等级"}
                          </Button>
                          {data.providers.length > 1 && (
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              className="hover:text-destructive"
                              disabled={!!busy}
                              aria-label={`删除 ${p.name}`}
                              onClick={() => void removeProvider(p)}
                            >
                              {busy === `delete:${p.id}` ? "删除中…" : "删除"}
                            </Button>
                          )}
                        </div>
                      </div>
                      {isEditingCard && providerFormPanel}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </div>
      )}

      {data && data.endpoints.length > 0 && (
        <AdminDisclosure
          label="遗留单模型接入（建议迁移至上方自定义供应商）"
          badge={`${data.endpoints.length} 项`}
        >
          <div className="flex flex-col gap-4 pt-2">
            <form
              className="grid items-end gap-4 sm:grid-cols-2 xl:grid-cols-5"
              aria-label="遗留单模型接入"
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
                  required
                  onChange={(e) => setDraft((d) => ({ ...d, apiKey: e.target.value }))}
                />
              </label>
              <div className="flex min-w-0 flex-col gap-2 text-sm font-medium">
                <label htmlFor={thinkingId}>推理强度</label>
                <Select value={draft.thinkingLevel} onValueChange={(value) => setDraft((d) => ({ ...d, thinkingLevel: value as AiEffort }))}>
                  <SelectTrigger id={thinkingId} className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {data.efforts.map((effort) => (
                      <SelectItem key={effort} value={effort}>{effort}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <Button variant="outline" type="submit" disabled={busy === "endpoint"}>
                {busy === "endpoint" ? "保存中" : "保存接入配置"}
              </Button>
            </form>
            <ul className="flex flex-col gap-2" aria-label="已接入的自定义模型">
              {data.endpoints.map((endpoint) => (
                <li className="flex flex-wrap items-center gap-3 py-2 text-sm" key={endpoint.name}>
                  <strong>{endpoint.name}</strong>
                  <span className="break-all text-muted-foreground">{endpoint.url}</span>
                  <span>推理强度 {endpoint.thinkingLevel}</span>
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
          </div>
        </AdminDisclosure>
      )}

      {data && data.platformModels.length > 0 && (
        <div className="flex flex-col gap-3 pt-2" role="region" aria-label="平台内置模型（Cloudflare Workers AI）">
          <div className="flex flex-col gap-0.5">
            <h3 className="text-sm font-semibold">平台内置模型（Cloudflare Workers AI）</h3>
            <p className="text-xs text-muted-foreground">
              由 Worker 环境绑定与向量索引维度直接决定，无需在此填写外部密钥。
            </p>
          </div>
          <div className="am-platform-wrap">
            <ul className="am-platform-list">
              {data.platformModels.map((item) => (
                <li key={item.id} className="am-platform-row">
                  <div className="am-platform-title">
                    <strong className="text-sm font-semibold leading-snug">{item.label}</strong>
                    <span className="ra-badge leading-tight" data-status={item.available ? "reviewed" : "caution"}>
                      {item.available ? "已绑定" : "未绑定"}
                    </span>
                  </div>
                  <div className="am-platform-meta">
                    <span className="text-[11px] leading-tight text-muted-foreground">提供方</span>
                    <span className="text-xs leading-snug text-foreground">{item.provider}</span>
                  </div>
                  <div className="am-platform-meta">
                    <span className="text-[11px] leading-tight text-muted-foreground">模型名</span>
                    <span className="truncate font-mono text-xs font-medium text-foreground" title={item.modelName}>
                      {item.modelName}
                    </span>
                  </div>
                  <div className="am-platform-meta">
                    <span className="text-[11px] leading-tight text-muted-foreground">用途</span>
                    <span className="text-xs leading-snug text-muted-foreground">{item.purpose}</span>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </section>
  );
}
