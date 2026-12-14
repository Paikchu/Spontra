/** Keep the same string coordinate system for extraction and subsequent original reads. */
export function decodeSourceText(bytes: Uint8Array): string {
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes)
    .replace(/^\s*<(?:XML|JSON)>\s*([\s\S]*?)\s*<\/(?:XML|JSON)>\s*$/i, "$1");
}

export const sourceMimeType = (filename: string): string => {
  const ext = filename.split(".").at(-1)?.toLowerCase() ?? "";
  return ({
    htm: "text/html", html: "text/html", txt: "text/plain", xml: "application/xml", xsd: "application/xml", json: "application/json", zip: "application/zip",
    pdf: "application/pdf", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", svg: "image/svg+xml", webp: "image/webp", bmp: "image/bmp",
    csv: "text/csv", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  }[ext]) ?? "application/octet-stream";
};

export function decodeUuencoded(bytes: Uint8Array): Uint8Array {
  const text = new TextDecoder().decode(bytes);
  const opening = /^begin [0-7]{3} .+\r?$/m.exec(text);
  if (!opening) return bytes;
  const out: number[] = [];
  for (const line of text.slice(opening.index + opening[0].length).split(/\r?\n/)) {
    if (line === "end") break;
    if (!line.length) continue;
    const length = (line.charCodeAt(0) - 32) & 63;
    let produced = 0;
    for (let i = 1; produced < length; i += 4) {
      const a = ((line.charCodeAt(i) - 32) & 63), b = ((line.charCodeAt(i + 1) - 32) & 63);
      const c = ((line.charCodeAt(i + 2) - 32) & 63), d = ((line.charCodeAt(i + 3) - 32) & 63);
      for (const value of [(a << 2) | (b >> 4), ((b << 4) | (c >> 2)) & 255, ((c << 6) | d) & 255]) {
        if (produced++ < length) out.push(value);
      }
    }
  }
  return new Uint8Array(out);
}
