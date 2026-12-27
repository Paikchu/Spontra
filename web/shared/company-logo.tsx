import { useState } from "react";

function logoCandidates(symbol: string): string[] {
  let key = symbol.trim().toUpperCase();
  if (!key) return [];
  if ((key.endsWith(":US") || key.endsWith(".US")) && key.length > 3) {
    key = key.slice(0, -3);
  }
  if (/^[A-Z0-9]{1,5}[/ ][A-Z]$/.test(key)) {
    key = key.replace(/[/ ]/, ".");
  }
  const variants = [key];
  if (/^[A-Z0-9]{1,5}\.[A-Z]$/.test(key)) {
    variants.push(key.replace(".", "-"));
  } else if (/^[A-Z0-9]{1,5}-[A-Z]$/.test(key)) {
    variants.push(key.replace("-", "."));
  }

  const urls: string[] = [];
  const push = (url: string) => {
    if (!urls.includes(url)) urls.push(url);
  };
  push(`/api/business/v1/companies/${encodeURIComponent(key)}/logo`);
  for (const variant of variants) {
    push(`https://images.financialmodelingprep.com/symbol/${encodeURIComponent(variant)}.png`);
  }
  const parqetVariants = [...variants].sort((a, b) => Number(b.includes("-")) - Number(a.includes("-")));
  for (const variant of parqetVariants) {
    push(`https://assets.parqet.com/logos/symbol/${encodeURIComponent(variant)}?format=png&size=256`);
  }
  return urls;
}

export function CompanyLogo({ symbol }: { symbol: string }) {
  const candidates = logoCandidates(symbol);
  const key = candidates[0] ?? "";
  const [state, setState] = useState<{ key: string; attempt: number; loadedSrc: string | null }>({
    key,
    attempt: 0,
    loadedSrc: null,
  });

  const attempt = state.key === key ? state.attempt : 0;
  const loadedSrc = state.key === key ? state.loadedSrc : null;
  const src = candidates[attempt] ?? null;
  const fallback = symbol.replace(/[^A-Z0-9]/gi, "").slice(0, 2).toUpperCase() || "·";

  return (
    <span className="company-logo" aria-hidden="true" data-failed={(!src || loadedSrc !== src) || undefined}>
      <span className="company-logo-fallback">{fallback}</span>
      {src ? (
        <img
          key={src}
          alt=""
          decoding="async"
          loading="lazy"
          onLoad={(event) => {
            if (event.currentTarget.naturalWidth < 16 || event.currentTarget.naturalHeight < 16) {
              setState({ key, attempt: attempt + 1, loadedSrc: null });
              return;
            }
            setState({ key, attempt, loadedSrc: src });
          }}
          onError={() => setState({ key, attempt: attempt + 1, loadedSrc: null })}
          referrerPolicy="no-referrer"
          src={src}
        />
      ) : null}
    </span>
  );
}
