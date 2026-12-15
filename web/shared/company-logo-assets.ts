// The Admin also uses these assets for its denser company directory rows.
const logos = import.meta.glob<string>("../admin/logos/*.png", { eager: true, import: "default" });

export function bundledCompanyLogo(symbol: string): string | undefined {
  return logos[`../admin/logos/${symbol.toUpperCase()}.png`];
}
