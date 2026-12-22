import { useState, type Dispatch, type SetStateAction } from "react";
import { Button } from "@/web/shared/ui/button";
import { Input } from "@/web/shared/ui/input";
import { Switch } from "@/web/shared/ui/switch";
import type { MacroHarnessConfig } from "@/src/agents/market/macro/contract";
import { TabsContent } from "@/web/shared/ui/tabs";

const DECIMAL_INPUT_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;
const PARTIAL_DECIMAL_RE = /^[+-]?\.?$/;

function parseDecimalInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (!DECIMAL_INPUT_RE.test(trimmed)) return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return null;
  return Object.is(parsed, -0) ? 0 : parsed;
}

function SignedNumberInput({
  value,
  onValueChange,
  min,
  max,
  revision = 0,
}: {
  value: number;
  onValueChange: (next: number) => void;
  min?: number;
  max?: number;
  revision?: number;
}) {
  const [draft, setDraft] = useState<{ text: string; syncedValue: number; revision: number } | null>(null);
  const activeDraft = draft && draft.revision === revision && Object.is(draft.syncedValue, value) ? draft : null;
  const displayValue = activeDraft ? activeDraft.text : String(value);

  const parsedDisplay = parseDecimalInput(displayValue);
  const isOutOfRange =
    parsedDisplay !== null
    && ((min !== undefined && parsedDisplay < min) || (max !== undefined && parsedDisplay > max));
  const isInvalid = activeDraft !== null
    ? (!PARTIAL_DECIMAL_RE.test(activeDraft.text.trim()) && parsedDisplay === null) || isOutOfRange
    : isOutOfRange;

  return (
    <Input
      type="text"
      inputMode="decimal"
      aria-invalid={isInvalid || undefined}
      value={displayValue}
      onKeyDown={e => {
        if (e.key === "Escape" && activeDraft !== null) {
          e.preventDefault();
          setDraft(null);
        }
      }}
      onBlur={() => {
        if (activeDraft !== null) {
          const parsed = parseDecimalInput(activeDraft.text);
          if (parsed !== null && !Object.is(parsed, value)) {
            onValueChange(parsed);
          }
          setDraft(null);
        }
      }}
      onChange={e => {
        const nextRaw = e.target.value;
        const parsed = parseDecimalInput(nextRaw);
        if (parsed !== null) {
          setDraft({ text: nextRaw, syncedValue: parsed, revision });
          if (!Object.is(parsed, value)) onValueChange(parsed);
        } else {
          setDraft({ text: nextRaw, syncedValue: value, revision });
        }
      }}
    />
  );
}

export function MacroGateTab({
  draftConfig,
  setDraftConfig,
  configRevision,
  savingConfig,
  onSave,
}: {
  draftConfig: MacroHarnessConfig | null;
  setDraftConfig: Dispatch<SetStateAction<MacroHarnessConfig | null>>;
  configRevision: number;
  savingConfig: boolean;
  onSave: () => void;
}) {
  return (
        <TabsContent value="gate" className="space-y-4 pt-3">
          <p className="text-xs text-[var(--bbg-muted)]">
            说明：以下参数仅用于后台 Agent 信号评估与估值缓存重要度重算触发，不影响「数据终端」中原始点位和图表的原生展示。
          </p>
          {draftConfig ? (
            <div className="grid gap-8 md:grid-cols-2">
              <div className="space-y-3">
                <h3 className="text-sm font-semibold">调度与冷却</h3>
                <div className="flex items-center justify-between">
                  <span className="text-sm">启用宏观自动同步与调度</span>
                  <Switch
                    checked={draftConfig.enabled}
                    onCheckedChange={v => setDraftConfig(prev => prev ? { ...prev, enabled: v } : prev)}
                  />
                </div>
                <label className="block space-y-1 text-sm">
                  <span>遥测同步间隔（分钟）</span>
                  <SignedNumberInput
                    value={draftConfig.telemetrySyncIntervalMinutes}
                    min={30}
                    max={1440}
                    revision={configRevision}
                    onValueChange={v => setDraftConfig(prev => prev ? { ...prev, telemetrySyncIntervalMinutes: Math.round(v) } : prev)}
                  />
                </label>
                <label className="block space-y-1 text-sm">
                  <span>周度研判周期（小时）</span>
                  <SignedNumberInput
                    value={draftConfig.researchCadenceHours}
                    min={24}
                    max={720}
                    revision={configRevision}
                    onValueChange={v => setDraftConfig(prev => prev ? { ...prev, researchCadenceHours: Math.round(v) } : prev)}
                  />
                </label>
                <label className="block space-y-1 text-sm">
                  <span>最小冷却时间（小时）</span>
                  <SignedNumberInput
                    value={draftConfig.researchCooldownHours}
                    min={24}
                    max={720}
                    revision={configRevision}
                    onValueChange={v => setDraftConfig(prev => prev ? { ...prev, researchCooldownHours: Math.round(v) } : prev)}
                  />
                </label>
              </div>

              <div className="space-y-3">
                <h3 className="text-sm font-semibold">后台重要度阈值</h3>
                <div className="flex items-center justify-between">
                  <span className="text-sm">启用重要度过滤</span>
                  <Switch
                    checked={draftConfig.materialityGate.enabled}
                    onCheckedChange={v => setDraftConfig(prev => prev ? { ...prev, materialityGate: { ...prev.materialityGate, enabled: v } } : prev)}
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <label className="block space-y-1 text-sm">
                    <span>10Y 无风险阈值 (bps)</span>
                    <SignedNumberInput
                      value={draftConfig.materialityGate.riskFree10yBps}
                      min={10}
                      max={200}
                      revision={configRevision}
                      onValueChange={v => setDraftConfig(prev => prev ? { ...prev, materialityGate: { ...prev.materialityGate, riskFree10yBps: v } } : prev)}
                    />
                  </label>
                  <label className="block space-y-1 text-sm">
                    <span>隐含 ERP 阈值 (bps)</span>
                    <SignedNumberInput
                      value={draftConfig.materialityGate.impliedErpBps}
                      min={10}
                      max={200}
                      revision={configRevision}
                      onValueChange={v => setDraftConfig(prev => prev ? { ...prev, materialityGate: { ...prev.materialityGate, impliedErpBps: v } } : prev)}
                    />
                  </label>
                  <label className="block space-y-1 text-sm">
                    <span>HY OAS 阈值 (bps)</span>
                    <SignedNumberInput
                      value={draftConfig.materialityGate.hyOasBps}
                      min={20}
                      max={500}
                      revision={configRevision}
                      onValueChange={v => setDraftConfig(prev => prev ? { ...prev, materialityGate: { ...prev.materialityGate, hyOasBps: v } } : prev)}
                    />
                  </label>
                  <label className="block space-y-1 text-sm">
                    <span>长期名义增长阈值 (bps)</span>
                    <SignedNumberInput
                      value={draftConfig.materialityGate.longRunNominalGrowthBps}
                      min={10}
                      max={200}
                      revision={configRevision}
                      onValueChange={v => setDraftConfig(prev => prev ? { ...prev, materialityGate: { ...prev.materialityGate, longRunNominalGrowthBps: v } } : prev)}
                    />
                  </label>
                  <label className="block space-y-1 text-sm">
                    <span>10Y-2Y 利差变动阈值 (bps)</span>
                    <SignedNumberInput
                      value={draftConfig.materialityGate.curveSlopeBps}
                      min={10}
                      max={150}
                      revision={configRevision}
                      onValueChange={v => setDraftConfig(prev => prev ? { ...prev, materialityGate: { ...prev.materialityGate, curveSlopeBps: v } } : prev)}
                    />
                  </label>
                  <div className="flex items-center justify-between pt-5">
                    <span className="text-sm">曲线倒挂翻转触发失效</span>
                    <Switch
                      checked={draftConfig.materialityGate.invalidateOnCurveInversionFlip}
                      onCheckedChange={v => setDraftConfig(prev => prev ? { ...prev, materialityGate: { ...prev.materialityGate, invalidateOnCurveInversionFlip: v } } : prev)}
                    />
                  </div>
                </div>
                <h3 className="pt-2 text-sm font-semibold">Agent 后台信号触发阈值</h3>
                <div className="grid grid-cols-3 gap-3">
                  <label className="block space-y-1 text-sm">
                    <span>10Y-2Y 倒挂线 (bps)</span>
                    <SignedNumberInput
                      value={draftConfig.anomalyTrigger.curve10y2yInversionBpsThreshold}
                      min={-100}
                      max={50}
                      revision={configRevision}
                      onValueChange={v => setDraftConfig(prev => prev ? { ...prev, anomalyTrigger: { ...prev.anomalyTrigger, curve10y2yInversionBpsThreshold: v } } : prev)}
                    />
                  </label>
                  <label className="block space-y-1 text-sm">
                    <span>10Y-3M 倒挂线 (bps)</span>
                    <SignedNumberInput
                      value={draftConfig.anomalyTrigger.curve10y3mInversionBpsThreshold}
                      min={-100}
                      max={50}
                      revision={configRevision}
                      onValueChange={v => setDraftConfig(prev => prev ? { ...prev, anomalyTrigger: { ...prev.anomalyTrigger, curve10y3mInversionBpsThreshold: v } } : prev)}
                    />
                  </label>
                  <label className="block space-y-1 text-sm">
                    <span>深度倒挂线 (bps)</span>
                    <SignedNumberInput
                      value={draftConfig.anomalyTrigger.curveDeepInversionBpsThreshold}
                      min={-200}
                      max={0}
                      revision={configRevision}
                      onValueChange={v => setDraftConfig(prev => prev ? { ...prev, anomalyTrigger: { ...prev.anomalyTrigger, curveDeepInversionBpsThreshold: v } } : prev)}
                    />
                  </label>
                  <label className="block space-y-1 text-sm">
                    <span>萨姆规则阈值 (pp)</span>
                    <SignedNumberInput
                      value={draftConfig.anomalyTrigger.sahmRuleThresholdPp}
                      min={0.2}
                      max={1.5}
                      revision={configRevision}
                      onValueChange={v => setDraftConfig(prev => prev ? { ...prev, anomalyTrigger: { ...prev.anomalyTrigger, sahmRuleThresholdPp: v } } : prev)}
                    />
                  </label>
                  <label className="block space-y-1 text-sm">
                    <span>10Y 实际利率预警 (%)</span>
                    <SignedNumberInput
                      value={draftConfig.anomalyTrigger.realRate10yThresholdPct}
                      min={1}
                      max={5}
                      revision={configRevision}
                      onValueChange={v => setDraftConfig(prev => prev ? { ...prev, anomalyTrigger: { ...prev.anomalyTrigger, realRate10yThresholdPct: v } } : prev)}
                    />
                  </label>
                  <label className="block space-y-1 text-sm">
                    <span>核心 PCE 预警 (%)</span>
                    <SignedNumberInput
                      value={draftConfig.anomalyTrigger.corePceAlertPct}
                      min={2}
                      max={6}
                      revision={configRevision}
                      onValueChange={v => setDraftConfig(prev => prev ? { ...prev, anomalyTrigger: { ...prev.anomalyTrigger, corePceAlertPct: v } } : prev)}
                    />
                  </label>
                </div>
                <h3 className="pt-2 text-sm font-semibold">流动性与波动异常触发</h3>
                <div className="grid grid-cols-3 gap-3">
                  <label className="block space-y-1 text-sm">
                    <span>净流动性 4W 变化 (Bn)</span>
                    <SignedNumberInput
                      value={draftConfig.anomalyTrigger.netLiquidity4wChangeBnThreshold}
                      min={20}
                      max={500}
                      revision={configRevision}
                      onValueChange={v => setDraftConfig(prev => prev ? { ...prev, anomalyTrigger: { ...prev.anomalyTrigger, netLiquidity4wChangeBnThreshold: v } } : prev)}
                    />
                  </label>
                  <label className="block space-y-1 text-sm">
                    <span>SOFR-IORB 利差 (bps)</span>
                    <SignedNumberInput
                      value={draftConfig.anomalyTrigger.sofrIorbSpreadBpsThreshold}
                      min={2}
                      max={50}
                      revision={configRevision}
                      onValueChange={v => setDraftConfig(prev => prev ? { ...prev, anomalyTrigger: { ...prev.anomalyTrigger, sofrIorbSpreadBpsThreshold: v } } : prev)}
                    />
                  </label>
                  <label className="block space-y-1 text-sm">
                    <span>VIX 期限倒挂比</span>
                    <SignedNumberInput
                      value={draftConfig.anomalyTrigger.vixTermRatioThreshold}
                      min={0.95}
                      max={1.5}
                      revision={configRevision}
                      onValueChange={v => setDraftConfig(prev => prev ? { ...prev, anomalyTrigger: { ...prev.anomalyTrigger, vixTermRatioThreshold: v } } : prev)}
                    />
                  </label>
                </div>
                <h3 className="pt-2 text-sm font-semibold">数据源开关 (8 Providers)</h3>
                <div className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm">
                  {([
                    ["fredEnabled", "FRED (含 WTI 原油)"],
                    ["nyfedEnabled", "NY Fed (SOFR/ON RRP/PD Repo)"],
                    ["treasuryCurveEnabled", "US Treasury Yields"],
                    ["treasuryFiscalEnabled", "Treasury TGA"],
                    ["ofrEnabled", "OFR FSI & SCOOS"],
                    ["cftcEnabled", "CFTC COT"],
                    ["defillamaEnabled", "DefiLlama 稳定币"],
                    ["yahooFallbackEnabled", "Yahoo 市场指标"],
                  ] as const).map(([key, label]) => (
                    <div key={key} className="flex items-center justify-between">
                      <span>{label}</span>
                      <Switch
                        checked={draftConfig.providers[key]}
                        onCheckedChange={v => setDraftConfig(prev => prev ? { ...prev, providers: { ...prev.providers, [key]: v } } : prev)}
                      />
                    </div>
                  ))}
                </div>
                <Button onClick={onSave} disabled={savingConfig}>
                  {savingConfig ? "保存中..." : "保存配置"}
                </Button>
              </div>
            </div>
          ) : null}
        </TabsContent>
  );
}
