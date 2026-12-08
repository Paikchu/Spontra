export type ModelVendorId =
  | "deepseek"
  | "inclusionai"
  | "openai"
  | "anthropic"
  | "google"
  | "qwen"
  | "meta"
  | "openrouter"
  | "unknown";

export type ModelVendorMeta = {
  id: ModelVendorId;
  label: string;
  namespace: string | null;
  name: string;
  raw: string;
};

/**
 * Resolves a model identifier into its vendor identity and split namespace/model parts
 * so pickers can render crisp vendor marks alongside standardized brand colors.
 */
export function resolveModelVendor(model?: string | null): ModelVendorMeta {
  const raw = (model ?? "").trim();
  if (!raw) {
    return {
      id: "unknown",
      label: "未知模型",
      namespace: null,
      name: "未记录模型",
      raw: "",
    };
  }

  const slashIdx = raw.indexOf("/");
  const namespace = slashIdx > 0 ? raw.slice(0, slashIdx) : null;
  const name = slashIdx > 0 ? raw.slice(slashIdx + 1) : raw;
  const lowerRaw = raw.toLowerCase();
  const lowerName = name.toLowerCase();

  let id: ModelVendorId;
  let label: string;

  if (lowerRaw.startsWith("deepseek") || lowerRaw.includes("/deepseek")) {
    id = "deepseek";
    label = "DeepSeek";
  } else if (lowerRaw.startsWith("inclusionai/") || lowerName.includes("ling-") || lowerName.includes("ming-")) {
    id = "inclusionai";
    label = "InclusionAI";
  } else if (lowerRaw.startsWith("openai/") || /^(?:gpt|o[134])(?:-|$)/.test(lowerName)) {
    id = "openai";
    label = "OpenAI";
  } else if (lowerRaw.startsWith("anthropic/") || lowerName.startsWith("claude")) {
    id = "anthropic";
    label = "Anthropic";
  } else if (lowerRaw.startsWith("google/") || lowerName.startsWith("gemini")) {
    id = "google";
    label = "Google";
  } else if (lowerRaw.startsWith("qwen/") || lowerRaw.startsWith("alibaba/") || lowerName.startsWith("qwen")) {
    id = "qwen";
    label = "Qwen";
  } else if (lowerRaw.startsWith("meta-llama/") || lowerRaw.startsWith("meta/") || lowerName.startsWith("llama")) {
    id = "meta";
    label = "Meta";
  } else if (raw.includes("/")) {
    id = "openrouter";
    label = "OpenRouter";
  } else {
    id = "unknown";
    label = "未知模型";
  }

  return { id, label, namespace, name, raw };
}

/** Monochrome `currentColor` vendor marks sized for 12-16px UI chrome. */
export function ModelVendorIcon({
  vendor,
  size = 14,
  className,
}: {
  vendor: ModelVendorId;
  size?: number;
  className?: string;
}) {
  const props = {
    viewBox: "0 0 16 16",
    width: size,
    height: size,
    fill: "none",
    className,
    "aria-hidden": true as const,
    focusable: false,
  };

  switch (vendor) {
    case "deepseek":
      // Sleek geometric whale silhouette
      return (
        <svg {...props}>
          <path
            d="M2.2 9.4C2.2 6.3 4.8 4 8.3 4c2.1 0 3.7.8 4.4 2.1.4.8.3 1.8-.2 2.4l1.3.7c.4.2.5.7.2 1.1-.6.8-1.5 1.1-2.5.9-1.1 1.4-2.8 2.1-4.8 2.1-2.8 0-4.5-1.5-4.5-3.9Z"
            fill="currentColor"
            fillOpacity="0.18"
            stroke="currentColor"
            strokeWidth="1.35"
            strokeLinejoin="round"
          />
          <circle cx="9.6" cy="7.2" r="0.85" fill="currentColor" />
        </svg>
      );

    case "inclusionai":
      // Sharp 4-point diamond prism with central facet
      return (
        <svg {...props}>
          <path
            d="M8 1.6 10.2 5.8 14.4 8 10.2 10.2 8 14.4 5.8 10.2 1.6 8 5.8 5.8Z"
            fill="currentColor"
            fillOpacity="0.16"
            stroke="currentColor"
            strokeWidth="1.3"
            strokeLinejoin="round"
          />
          <path d="M8 5.4 9.7 8 8 10.6 6.3 8Z" fill="currentColor" />
        </svg>
      );

    case "openai":
      // Geometric hexagonal orbital knot
      return (
        <svg {...props}>
          <circle cx="8" cy="8" r="2.1" stroke="currentColor" strokeWidth="1.3" />
          <path
            d="M8 1.9v3M13.3 5l-2.6 1.5M13.3 11l-2.6-1.5M8 14.1v-3M2.7 11l2.6-1.5M2.7 5l2.6 1.5"
            stroke="currentColor"
            strokeWidth="1.35"
            strokeLinecap="round"
          />
        </svg>
      );

    case "anthropic":
      // Slanted A architectural bars
      return (
        <svg {...props}>
          <path
            d="M3.2 13 6.9 3h1.9l3.7 10M4.8 9.6h5.8"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );

    case "google":
      // Four-point curved Gemini star
      return (
        <svg {...props}>
          <path
            d="M8 1.6c.4 3.4 3 6 6.4 6.4-3.4.4-6 3-6.4 6.4-.4-3.4-3-6-6.4-6.4C5 7.6 7.6 5 8 1.6Z"
            fill="currentColor"
            fillOpacity="0.2"
            stroke="currentColor"
            strokeWidth="1.3"
            strokeLinejoin="round"
          />
        </svg>
      );

    case "qwen":
      // Isometric faceted hexagon
      return (
        <svg {...props}>
          <path
            d="M8 1.8 13.4 4.9v6.2L8 14.2 2.6 11.1V4.9Z"
            fill="currentColor"
            fillOpacity="0.16"
            stroke="currentColor"
            strokeWidth="1.35"
            strokeLinejoin="round"
          />
          <path
            d="M8 1.8v6.2m0 0 5.4 3.1M8 8 2.6 11.1"
            stroke="currentColor"
            strokeWidth="1.2"
            strokeLinecap="round"
          />
        </svg>
      );

    case "meta":
      // Smooth geometric infinity loop
      return (
        <svg {...props}>
          <path
            d="M4.8 11.2c-1.5 0-2.5-1.3-2.5-3.2s1-3.2 2.5-3.2c1.6 0 2.5 2 3.2 3.2.7 1.2 1.6 3.2 3.2 3.2 1.5 0 2.5-1.3 2.5-3.2s-1-3.2-2.5-3.2c-1.6 0-2.5 2-3.2 3.2-.7 1.2-1.6 3.2-3.2 3.2Z"
            stroke="currentColor"
            strokeWidth="1.45"
            strokeLinejoin="round"
          />
        </svg>
      );

    case "openrouter":
      // Branching router nodes
      return (
        <svg {...props}>
          <circle cx="3.2" cy="8" r="1.4" fill="currentColor" />
          <circle cx="12.6" cy="4" r="1.4" fill="currentColor" />
          <circle cx="12.6" cy="12" r="1.4" fill="currentColor" />
          <path
            d="M4.6 8h2.6c1.2 0 1.8-4 4-4M7.2 8c1.2 0 1.8 4 4 4"
            stroke="currentColor"
            strokeWidth="1.35"
            strokeLinecap="round"
          />
        </svg>
      );

    case "unknown":
    default:
      return (
        <svg {...props}>
          <circle cx="8" cy="8" r="5.2" stroke="currentColor" strokeWidth="1.3" />
          <circle cx="8" cy="8" r="1.4" fill="currentColor" />
        </svg>
      );
  }
}
