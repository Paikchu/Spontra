import { PUBLIC_SITE_ORIGIN } from "../../../lib/site.ts";

// The Worker and the offline React renderer share this closed, read-only vocabulary.
// A model can reference data, never supply values, labels, arbitrary paths or styles.
export const VISUAL_CATALOG = PUBLIC_SITE_ORIGIN + "/a2ui/readonly/v1.json";
export const MAX_SURFACE_BYTES = 8192;
export const WIDGETS = [
  "LineChart",
  "AreaChart",
  "BarChart",
  "DonutChart",
  "Table",
  "MetricPair",
  "Progress",
] as const;
export type VisualWidget = (typeof WIDGETS)[number];
export type VisualRow = { label: string; values: (number | null)[] };
export type VisualData = {
  title: string;
  axis: "time" | "ordered" | "category";
  key: string;
  columns: { name: string; unit: string }[];
  rows: VisualRow[];
  partition?: true;
};

export type VisualBlock = { component: VisualWidget; data: VisualData };
export type VisualSnapshot = {
  requiresPortfolio: boolean;
  blocks: VisualBlock[];
};
export type VisualSurface = {
  version: "1.0";
  createSurface: {
    surfaceId: string;
    catalogId: string;
    sendDataModel: false;
    components: [
      { id: "root"; component: "Card"; children: string[] },
      ...{ id: string; component: VisualWidget; data: { "@path": string } }[],
    ];
    dataModel: Record<string, VisualData>;
  };
};

function fields(value: unknown, keys: string[]): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((k) => Object.hasOwn(value, k))
  );
}

export function plainLabel(text: unknown, maxLength: number): text is string {
  return (
    typeof text === "string" &&
    !!text.trim() &&
    text.length <= maxLength &&
    !/[\p{Cc}\p{Cf}<>]|https?:|javascript:|data:|\$\{/iu.test(text)
  );
}

export function validData(data: VisualData): boolean {
  if (
    !data ||
    !fields(data, ["title", "axis", "key", "columns", "rows", ...(data.partition ? ["partition"] : [])]) ||
    !plainLabel(data.title, 64) ||
    !plainLabel(data.key, 20) ||
    !["time", "ordered", "category"].includes(data.axis) ||
    !Array.isArray(data.columns) ||
    !Array.isArray(data.rows)
  )
    return false;
  const n = data.columns.length;
  if (
    n < 1 ||
    n > 4 ||
    data.rows.length < 2 ||
    data.rows.length > 48 ||
    data.columns.some(
      (c) =>
        !fields(c, ["name", "unit"]) || !plainLabel(c.name, 32) || !(c.unit === "" || plainLabel(c.unit, 16)),
    ) ||
    new Set(data.columns.map((c) => c.name)).size !== n
  )
    return false;
  if (
    data.rows.some(
      (row) =>
        !fields(row, ["label", "values"]) ||
        !plainLabel(row.label, 38) ||
        !Array.isArray(row.values) ||
        row.values.length !== n ||
        row.values.some(
          (v) => v !== null && (typeof v !== "number" || !Number.isFinite(v) || Math.abs(v) > 1e18),
        ),
    )
  )
    return false;
  if (
    new Set(data.rows.map((row) => row.label)).size !== data.rows.length ||
    data.rows.filter((r) => r.values.some((v) => v != null)).length < 2 ||
    data.columns.some((_, i) => data.rows.every((r) => r.values[i] == null))
  )
    return false;
  if (data.partition !== undefined) {
    return (
      data.partition === true &&
      n === 1 &&
      data.columns[0]!.unit === "%" &&
      data.rows.every((r) => r.values[0] != null && r.values[0] >= 0) &&
      Math.abs(data.rows.reduce((s, r) => s + r.values[0]!, 0) - 100) < 0.02
    );
  }
  return true;
}

export function compatible(widget: VisualWidget, data: VisualData): boolean {
  const cols = data.columns.length,
    count = data.rows.length;
  if (widget === "Table") return cols <= 3 && count <= 8;
  if (data.columns.some((c) => c.unit !== data.columns[0]!.unit)) return false;
  if (widget === "LineChart" || widget === "AreaChart") {
    return (
      cols <= (widget === "AreaChart" ? 1 : 3) &&
      data.axis !== "category" &&
      count >= 3 &&
      data.columns.every((_, i) => data.rows.filter((r) => r.values[i] != null).length >= 3)
    );
  }
  if (data.rows.some((r) => r.values.includes(null))) return false;
  if (widget === "MetricPair") return cols === 1 && (count === 2 || data.axis === "time");
  if (widget === "DonutChart") return !!data.partition && count <= 6 && cols === 1;
  if (widget === "Progress")
    return (
      cols === 1 &&
      count <= 6 &&
      data.columns[0]!.unit === "%" &&
      data.rows.every((r) => r.values[0]! >= 0 && r.values[0]! <= 100)
    );
  return widget === "BarChart" && cols <= 2 && count <= (data.axis === "category" ? 6 : 12);
}

export function validBlocks(blocks: VisualBlock[]): boolean {
  if (!Array.isArray(blocks) || blocks.length < 1 || blocks.length > 2) return false;
  if (
    blocks.some(
      (b) => !b || !WIDGETS.includes(b.component) || !validData(b.data) || !compatible(b.component, b.data),
    )
  )
    return false;
  const [a, b] = blocks;
  if (!a || !b) return true;
  if (a.component === b.component && a.data.title === b.data.title) return false;
  const detail = (block: VisualBlock) => block.component === "Table" || block.component === "MetricPair";
  return (
    (detail(a) || detail(b) || a.data.title !== b.data.title) &&
    blocks.reduce((n, block) => n + (block.component === "Table" ? block.data.rows.length : 0), 0) <= 10
  );
}

export function visualSurface(id: string, snapshot: VisualSnapshot): VisualSurface | undefined {
  if (
    !/^viz_[a-zA-Z0-9_-]{1,86}$/.test(id) ||
    !snapshot ||
    typeof snapshot.requiresPortfolio !== "boolean" ||
    !validBlocks(snapshot.blocks)
  )
    return;
  const children = snapshot.blocks.map((_, i) => "plot" + i);
  const surface: VisualSurface = {
    version: "1.0",
    createSurface: {
      surfaceId: id,
      catalogId: VISUAL_CATALOG,
      sendDataModel: false,
      components: [{ id: "root", component: "Card", children }],
      dataModel: {},
    },
  };
  snapshot.blocks.forEach((block, i) => {
    const key = children[i]!;
    surface.createSurface.components.push({
      id: key,
      component: block.component,
      data: { "@path": "/" + key },
    });
    surface.createSurface.dataModel[key] = block.data;
  });
  if (new TextEncoder().encode(JSON.stringify(surface)).length <= MAX_SURFACE_BYTES) return surface;
}

// Validate before giving the SDK an envelope, including when loading an older disk cache.
// Passing the canonical reconstruction also removes any non-catalog properties.
export function checkedSurface(envelope: unknown): VisualSurface | undefined {
  if (!fields(envelope, ["version", "createSurface"]) || envelope.version !== "1.0") return;
  const s = envelope.createSurface;
  if (
    !fields(s, ["surfaceId", "catalogId", "sendDataModel", "components", "dataModel"]) ||
    s.catalogId !== VISUAL_CATALOG ||
    s.sendDataModel !== false ||
    typeof s.surfaceId !== "string" ||
    !Array.isArray(s.components) ||
    s.components.length < 2 ||
    s.components.length > 3
  )
    return;
  const [root, ...plots] = s.components;
  const keys = plots.map((_, i) => "plot" + i);
  if (
    !fields(root, ["id", "component", "children"]) ||
    root.id !== "root" ||
    root.component !== "Card" ||
    JSON.stringify(root.children) !== JSON.stringify(keys) ||
    !fields(s.dataModel, keys)
  )
    return;
  const blocks: VisualBlock[] = [];
  for (const [i, p] of plots.entries()) {
    const key = keys[i]!;
    if (
      !fields(p, ["id", "component", "data"]) ||
      p.id !== key ||
      !fields(p.data, ["@path"]) ||
      p.data["@path"] !== "/" + key
    )
      return;
    blocks.push({ component: p.component as VisualWidget, data: s.dataModel[key] as VisualData });
  }
  return visualSurface(s.surfaceId, { requiresPortfolio: false, blocks });
}
