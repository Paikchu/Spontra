import { useState } from "react";

export function CompanyLogo({ symbol }: { symbol: string }) {
  const [loaded, setLoaded] = useState<string | null>(null);
  const src = `https://images.financialmodelingprep.com/symbol/${encodeURIComponent(symbol.trim().toUpperCase())}.png`;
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
