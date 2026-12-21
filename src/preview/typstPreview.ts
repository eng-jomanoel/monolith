import { escapeHtml } from "../utils/html";

export function renderTypstPreviewPlaceholder(source: string): string {
  const note = `<div class="typst-note">Typst preview placeholder — native Typst rendering is reserved for a later build.</div>`;
  if (!source.trim()) {
    return `<div class="typst-placeholder">${note}<p class="preview-empty">No Typst source yet.</p></div>`;
  }
  return `<div class="typst-placeholder">${note}<pre class="typst-source"><code>${escapeHtml(source)}</code></pre></div>`;
}
