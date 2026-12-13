import { useEffect, useState } from "react";
import { Copy, Download } from "reicon-react";

export function ExportTools({ text, name }: { text: string; name: string }) {
  const [message, setMessage] = useState("");
  useEffect(() => {
    if (!message) return;
    const id = setTimeout(() => setMessage(""), 1800);
    return () => clearTimeout(id);
  }, [message]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setMessage("已复制");
    } catch {
      setMessage("无法复制，请下载文件");
    }
  }
  function download() {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  return <>
    <button aria-label="复制" title={`复制 ${name}`} onClick={copy}><Copy size={15}/></button>
    <button aria-label="下载" title={`下载 ${name}`} onClick={download}><Download size={15}/></button>
    {message && <span className="l1-toast" role="status">{message}</span>}
  </>;
}
