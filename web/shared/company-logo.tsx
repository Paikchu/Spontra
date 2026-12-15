import { useState } from "react";
import { bundledCompanyLogo } from "@/web/shared/company-logo-assets";

export function CompanyLogo({ symbol }: { symbol: string }) {
  const [loaded, setLoaded] = useState<string | null>(null);
  const bundled = bundledCompanyLogo(symbol);
  // A native image works under Admin's img-src without allowing third-party fetch or blob URLs.
  const src = bundled ?? `https://images.financialmodelingprep.com/symbol/${encodeURIComponent(symbol.toUpperCase())}.png`;
  const fallback = symbol.replace(/[^A-Z0-9]/gi, "").slice(0, 2).toUpperCase() || "·";

  return (
    <span className="company-logo" aria-hidden="true" data-failed={loaded !== src || undefined}>
      <span className="company-logo-fallback">{fallback}</span>
      <img
        key={src}
        alt=""
        decoding="async"
        loading="lazy"
        onLoad={() => setLoaded(src)}
        onError={(event) => {
          event.currentTarget.style.display = "none";
          setLoaded(null);
        }}
        referrerPolicy="no-referrer"
        src={src}
      />
    </span>
  );
}
