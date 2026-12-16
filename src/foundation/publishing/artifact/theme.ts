import { compile } from "tailwindcss";
import themeCss from "tailwindcss/theme.css";
import utilitiesCss from "tailwindcss/utilities.css";
import shadcnCss from "shadcn/tailwind.css";
import siteTheme from "../artifact-theme.css";

/**
 * Artifact classes are compiled with the business site's own Tailwind theme:
 * the same `@theme` file the site imports, Tailwind's theme and utilities layers and shadcn's variants, and no
 * preflight, since the frame already loads the site's base styles.
 */
const ENTRY = `@import "tailwindcss/theme.css" layer(theme);
@import "tailwindcss/utilities.css" layer(utilities);
@import "shadcn/tailwind.css";
@import "artifact-theme.css";
@custom-variant dark (&:is(.dark *));
`;
const SHEETS: Record<string, string> = {
  "tailwindcss/theme.css": themeCss,
  "tailwindcss/utilities.css": utilitiesCss,
  "shadcn/tailwind.css": shadcnCss,
  "artifact-theme.css": siteTheme,
};
const options = {
  base: "/",
  loadStylesheet: async (id: string) => {
    const content = SHEETS[id];
    if (content === undefined) throw new Error(`artifact theme: no stylesheet ${id}`);
    return { path: id, base: "/", content };
  },
  loadModule: async (id: string): Promise<never> => { throw new Error(`artifact theme: no module ${id}`); },
};

type CompiledTheme = Awaited<ReturnType<typeof compile>>;
let compiledCompiler: Promise<CompiledTheme> | null = null;
const compiledCssCache = new Map<string, string>();
const MAX_CSS_CACHE_ENTRIES = 32;

const getCompiler = () => (compiledCompiler ??= compile(ENTRY, options as never));

/** The CSS for exactly these classes, cached at module level across renders. */
export async function compileArtifactCss(classes: readonly string[]): Promise<string> {
  const sorted = [...new Set(classes)].sort();
  const key = sorted.join(" ");
  const cached = compiledCssCache.get(key);
  if (cached !== undefined) return cached;
  const compiler = await getCompiler();
  const css = compiler.build(sorted);
  if (compiledCssCache.size >= MAX_CSS_CACHE_ENTRIES) {
    const oldest = compiledCssCache.keys().next().value;
    if (oldest !== undefined) compiledCssCache.delete(oldest);
  }
  compiledCssCache.set(key, css);
  return css;
}
