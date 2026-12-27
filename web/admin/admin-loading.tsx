import { useEffect, useState } from "react";

export function AdminPageLoading({
  workspace = false,
  split = false,
  label = "加载中…",
}: {
  workspace?: boolean;
  split?: boolean;
  label?: string;
}) {
  const [announcement, setAnnouncement] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(() => setAnnouncement(label), 150);
    return () => window.clearTimeout(timer);
  }, [label]);

  return (
    <div className="ra-page-loading" data-report-layout={workspace || undefined}>
      <span role="status" className="sr-only">{announcement}</span>
      <div aria-hidden="true" aria-busy="true" className="flex flex-col gap-4">
        {workspace && <div className="ra-loading-toolbar"><span /><span /></div>}
        {split ? (
          <div className="ra-loading-split">
            <div className="ra-list-pane divide-y divide-border">
              {Array.from({ length: 5 }, (_, i) => (
                <div key={i} className="space-y-2 p-3.5">
                  <span className="ra-skeleton-block h-3.5 w-28" />
                  <span className="ra-skeleton-block h-3 w-48" />
                </div>
              ))}
            </div>
            <div className="ra-surface space-y-4 p-6">
              <span className="ra-skeleton-block h-5 w-52" />
              <span className="ra-skeleton-block h-3.5 w-full max-w-xl" />
              <span className="ra-skeleton-block h-3.5 w-5/6 max-w-lg" />
              <span className="ra-skeleton-block h-3.5 w-3/4 max-w-md" />
            </div>
          </div>
        ) : (
          <div className="ra-loading-body"><span /><span /><span /></div>
        )}
      </div>
    </div>
  );
}
