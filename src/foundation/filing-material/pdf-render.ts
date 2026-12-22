import type { BrowserWorker, Page } from "@cloudflare/puppeteer";

export type PdfRenderHandle = {
  totalPages: number;
  renderPage: (
    pageNumber: number,
    options: { scale: number; includeTextAndCoords?: boolean },
  ) => Promise<{
    image: string;
    text?: string;
    viewport?: Record<string, unknown>;
    textContent?: Record<string, unknown>;
  }>;
};

/**
 * Opens a PDF inside headless Chromium + pdf.js once and yields a typed page-rendering handle.
 * Shared by `formats.ts` (full material extraction) and `attachment.ts` (lazy exhibit vision).
 */
export async function withPdfDocument<T>(
  browserBinding: BrowserWorker,
  bytes: Uint8Array,
  fn: (handle: PdfRenderHandle) => Promise<T>,
): Promise<T> {
  const [{ default: puppeteer }, { default: runtime }] = await Promise.all([
    import("@cloudflare/puppeteer"),
    import("../../../.generated/pdfjs-source.txt"),
  ]);
  const browser = await puppeteer.launch(browserBinding);
  let page: Page | null = null;
  try {
    page = await browser.newPage();
    await page.setContent("<!doctype html><html><body></body></html>");
    await page.addScriptTag({ type: "module", content: runtime });
    await page.waitForFunction("typeof globalThis.pdfjsLib?.getDocument === 'function'");
    const totalPages = await page.evaluate(async ({ encoded }) => {
      const pdfjs = Reflect.get(globalThis, "pdfjsLib");
      const data = Uint8Array.from(atob(encoded), (ch) => ch.charCodeAt(0));
      const pdf = await pdfjs.getDocument({ data, useSystemFonts: true }).promise;
      Reflect.set(globalThis, "__spontraPdfDoc", pdf);
      return Number(pdf.numPages);
    }, { encoded: Buffer.from(bytes).toString("base64") });

    const activePage = page;
    return await fn({
      totalPages,
      renderPage: (pageNumber, options) =>
        activePage.evaluate(
          async ({ n, scale, includeTextAndCoords }) => {
            const pdf = Reflect.get(globalThis, "__spontraPdfDoc");
            const p = await pdf.getPage(n);
            try {
              const viewport = p.getViewport({ scale });
              const canvas = document.createElement("canvas");
              canvas.width = Math.ceil(viewport.width);
              canvas.height = Math.ceil(viewport.height);
              const ctx = canvas.getContext("2d");
              if (!ctx) throw new Error("Failed to acquire 2D canvas context");
              await p.render({ canvasContext: ctx, viewport }).promise;
              const image = canvas.toDataURL("image/png");
              if (!includeTextAndCoords) return { image };
              const content = await p.getTextContent();
              const text = content.items
                .map((item: { str?: unknown; hasEOL?: boolean }) =>
                  typeof item.str === "string" ? item.str + (item.hasEOL ? "\n" : " ") : "",
                )
                .join("");
              return {
                image,
                text,
                viewport: {
                  width: viewport.width,
                  height: viewport.height,
                  scale: viewport.scale,
                  rotation: viewport.rotation,
                  offsetX: viewport.offsetX,
                  offsetY: viewport.offsetY,
                  transform: viewport.transform,
                  viewBox: p.view,
                  userUnit: p.userUnit,
                },
                textContent: { items: content.items, styles: content.styles, lang: content.lang },
              };
            } finally {
              p.cleanup?.();
            }
          },
          { n: pageNumber, scale: options.scale, includeTextAndCoords: Boolean(options.includeTextAndCoords) },
        ),
    });
  } finally {
    if (page) {
      await page.evaluate(() => Reflect.get(globalThis, "__spontraPdfDoc")?.destroy?.()).catch(() => undefined);
      await page.close().catch(() => undefined);
    }
    await browser.close().catch(() => undefined);
  }
}
