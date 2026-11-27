"use client";

import { useEffect } from "react";

const MERMAID = "https://cdn.jsdelivr.net/npm/mermaid@11.17.2/dist/mermaid.esm.min.mjs";

/** Renders ```mermaid blocks on the current page with a pinned Mermaid build from the CDN. */
export function Mermaid() {
  useEffect(() => {
    if (!document.querySelector(".mermaid:not([data-processed])")) return;
    const s = document.createElement("script");
    s.type = "module";
    s.textContent = `import mermaid from "${MERMAID}"; mermaid.initialize({ startOnLoad: false, theme: "neutral", securityLevel: "strict", fontFamily: "Inter, sans-serif" }); await mermaid.run({ querySelector: ".mermaid:not([data-processed])" });`;
    document.body.appendChild(s);
    return () => s.remove();
  }, []);
  return null;
}
