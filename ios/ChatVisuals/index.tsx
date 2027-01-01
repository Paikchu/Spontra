import { createContext, Fragment, useContext } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { A2uiSurface, createComponentImplementation, type ReactCatalogComponent } from "@a2ui/react";
import { Catalog, MessageProcessor, STRICT_VALIDATION } from "@a2ui/web_core";
import { ChildListSchema, CommonSchemas } from "@a2ui/web_core/v1_0";
import { z } from "zod";
import { Card, CardContent, CardHeader, CardTitle } from "../../web/shared/ui/card";
import {
  checkedSurface,
  VISUAL_CATALOG,
  WIDGETS,
  type VisualData,
} from "../../src/agents/user/chat/visual-spec";
import { Plot } from "./plots";

const Heading = createContext("");
const card = createComponentImplementation(
  {
    name: "Card",
    schema: z.object({ children: ChildListSchema }),
    allowedChildren: [...WIDGETS],
  },
  ({ props, buildChild }) => {
    const heading = useContext(Heading);
    if (!Array.isArray(props.children)) return null;
    return (
      <Card>
        <CardHeader>
          <CardTitle>{heading}</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="blocks">
            {props.children.map((id) =>
              typeof id === "string" ? <Fragment key={id}>{buildChild(id)}</Fragment> : null,
            )}
          </div>
        </CardContent>
      </Card>
    );
  },
);
const widgets = WIDGETS.map((name) =>
  createComponentImplementation(
    {
      name,
      schema: z.object({ data: CommonSchemas.DynamicValue }),
      allowedParents: ["Card"],
    },
    ({ props }) => {
      const heading = useContext(Heading);
      const data = props.data as VisualData;
      return (
        <section data-visual={name}>
          {data.title !== heading && <h3>{data.title}</h3>}
          <Plot data={data} kind={name} />
        </section>
      );
    },
  ),
);
const catalog = new Catalog<ReactCatalogComponent>(VISUAL_CATALOG, "1.0", [card, ...widgets], []);
const processor = new MessageProcessor([catalog], undefined, { validationConfig: STRICT_VALIDATION });
const container = document.getElementById("root")!;
const root = createRoot(container);
const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
let active: string | undefined;
let previous = "";
let revision = 0;

// Swift supplies data via the structured WebKit argument API. This page has
// no URL loader, event dispatcher, account credentials, or native action bridge.
async function renderSpontra(payload: string, dark: boolean, scale: number, contrast: boolean) {
  const envelope = checkedSurface(JSON.parse(payload));
  if (!envelope) return 0;
  const { surfaceId, components, dataModel } = envelope.createSurface;
  if (active && active !== surfaceId) return 0;
  const rev = ++revision;
  document.documentElement.classList.toggle("dark", dark);
  document.documentElement.classList.toggle("contrast", contrast);
  document.documentElement.style.fontSize = String(Math.max(13, Math.min(23, scale))) + "px";
  if (!active) {
    processor.processMessages([envelope]);
    active = surfaceId;
  } else if (previous !== payload) {
    // Reuse the first plot and append complete, validated nodes in place.
    processor.processMessages([
      { version: "1.0", updateDataModel: { surfaceId, path: "/", value: dataModel } },
      { version: "1.0", updateComponents: { surfaceId, components } },
    ]);
  }
  previous = payload;
  const surface = processor.model.getSurface(surfaceId);
  if (!surface) return 0;
  // Commit the validated card before the first measurement. This runs in
  // WebKit's content process and does not block SwiftUI on a synchronous call.
  flushSync(() => {
    root.render(
      <Heading.Provider value={dataModel.plot0!.title}>
        <A2uiSurface surface={surface} />
      </Heading.Provider>,
    );
  });
  const measure = () => {
    const plots = Array.from(container.querySelectorAll<HTMLElement>("[data-visual]"));
    if (
      plots.length !== components.length - 1 ||
      plots.some(
        (el) =>
          el.offsetHeight < 10 ||
          (el.querySelector("[data-slot=chart]") && !el.querySelector("svg.recharts-surface")),
      )
    )
      return 0;
    return Math.ceil(container.getBoundingClientRect().height);
  };
  // An off-screen WebKit page can throttle consecutive animation frames.
  // Measure at commit, then confirm across one paint instead of waiting for
  // several redundant frames after reattaching the page.
  let last = measure();
  for (let i = 0; i < 36; i++) {
    await frame();
    if (rev !== revision) return 0;
    const height = measure();
    if (height > 0 && height === last) return height;
    last = height;
  }
  return 0;
}
Object.assign(window, { renderSpontra });
