import {
  CHART_CATALOG_ID,
  type ChartSnapshot,
  type ChartSurface,
  CHAT_CATALOG_ID,
  type ChatComponent,
  type ChatSurface,
  type RebalanceSimCard,
  type ReportLinkCard,
} from "./contract.ts";

// The renderer gets only a fixed list of text bindings. Model output and
// evidence never control component names, paths, styles or actions.
function fields(card: RebalanceSimCard | ReportLinkCard): Record<string, string | number> | undefined {
  if (card.kind === "report_link") {
    if (card.target.kind !== "private_research" || card.target.reportId !== card.cardId || !card.impactPreview) return;
    const { target, horizon, metric, unit, base, stress, driver, fixed } = card.impactPreview;
    return {
      title: card.title,
      target,
      horizon,
      metric,
      unit,
      base,
      stress,
      ...(driver
        ? { driverLabel: driver.label, driverUnit: driver.unit, driverBase: driver.base, driverStress: driver.stress }
        : {}),
      ...(driver && fixed ? { fixedLabel: fixed.label, fixedUnit: fixed.unit, fixedValue: fixed.value } : {}),
    };
  }
  const { before, after, stressComparison, actions } = card.simulation;
  if (
    !actions.length ||
    ![before.top1WeightPct, before.cashWeightPct, before.netExposure, before.leverageRatio].every(Number.isFinite)
  )
    return;
  const stress = stressComparison.find((row) => row.scenarioId === "market_pullback_15");
  return {
    title: card.title,
    top1WeightPct: after.top1WeightPct,
    cashWeightPct: after.cashWeightPct,
    netExposure: after.netExposure,
    leverageRatio: after.leverageRatio,
    ...(stress ? { stressBefore: stress.beforeDrawdownPct, stressAfter: stress.afterDrawdownPct } : {}),
  };
}

export function chatSurface(card: RebalanceSimCard | ReportLinkCard): ChatSurface | undefined {
  const values = fields(card);
  if (!values) return;
  const dataModel: Record<string, string> = {};
  const children = Object.keys(values);
  const components: ChatComponent[] = [{ id: "root", component: "Column", children }];
  for (const [id, value] of Object.entries(values)) {
    if (typeof value === "string" ? !value.trim() || value.length > 240 : !Number.isFinite(value)) return;
    dataModel[id] = String(value);
    components.push({ id, component: "Text", text: { "@path": "/" + id } });
  }
  return {
    version: "1.0",
    createSurface: {
      surfaceId: card.cardId,
      catalogId: CHAT_CATALOG_ID,
      sendDataModel: false,
      components,
      dataModel,
    },
  };
}

// Only the chart title and plots cross the UI boundary. Ignore any old
// captions in stored snapshots, including when replaying a previous turn.
export function insightSurface(id: string, snapshot: ChartSnapshot): ChartSurface | undefined {
  const { title, widgets } = snapshot;
  if (!title || title.length > 100 || widgets.length < 1 || widgets.length > 4) return;
  if (widgets.some(w => w.component === "TrendLine" && w.data.points.at(-1)?.date !== snapshot.asOf)) return;
  const children = ["title"];
  const components: ChartSurface["createSurface"]["components"] = [
    { id: "root", component: "Column", children },
    { id: "title", component: "Text", text: { "@path": "/title" } },
  ];
  const dataModel: ChartSurface["createSurface"]["dataModel"] = { title };
  widgets.forEach(({ component, data }, i) => {
    const key = "plot" + i;
    children.push(key);
    components.push({ id: key, component, data: { "@path": "/" + key } });
    dataModel[key] = data;
  });
  const message: ChartSurface = {
    version: "1.0",
    createSurface: {
      surfaceId: id,
      catalogId: CHART_CATALOG_ID,
      sendDataModel: false,
      components,
      dataModel,
    },
  };
  return new TextEncoder().encode(JSON.stringify(message)).length <= 8192 ? message : undefined;
}
