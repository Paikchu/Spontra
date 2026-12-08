import { useEffect, useState } from "react";

export function AdminPageLoading({ workspace = false, label = "加载中…" }: {
  workspace?: boolean;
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
      <div aria-hidden="true" aria-busy="true">
        {workspace && <div className="ra-loading-toolbar"><span /><span /></div>}
        <div className="ra-loading-body"><span /><span /><span /></div>
      </div>
    </div>
  );
}
