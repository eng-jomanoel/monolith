import katex from "katex";
import "katex/dist/katex.min.css";
import { escapeHtml } from "../utils/html";

function renderMathExpression(expr: string, displayMode: boolean): string {
  const trimmed = expr.trim();
  if (!trimmed) {
    return "";
  }
  try {
    const rendered = katex.renderToString(trimmed, {
      displayMode,
      throwOnError: true,
      trust: false,
      strict: false,
      output: "htmlAndMathml",
    });
    return displayMode
      ? `<div class="latex-display">${rendered}</div>`
      : `<span class="latex-inline">${rendered}</span>`;
  } catch (err) {
    const message = err instanceof Error ? err.message : "Invalid LaTeX expression";
    const cls = displayMode ? "latex-error latex-error-block" : "latex-error";
    return `<span class="${cls}" role="alert"><strong>LaTeX error:</strong> ${escapeHtml(message)} — <code>${escapeHtml(trimmed)}</code></span>`;
  }
}

function hasUnescapedDollar(source: string): boolean {
  for (let i = 0; i < source.length; i += 1) {
    if (source[i] === "\\" && i + 1 < source.length && source[i + 1] === "$") {
      i += 1;
      continue;
    }
    if (source[i] === "$") {
      return true;
    }
  }
  return false;
}

function findClosingDelimiter(source: string, start: number, delimiter: "$$" | "$"): number {
  let i = start;
  while (i < source.length) {
    if (source[i] === "\\" && i + 1 < source.length) {
      i += 2;
      continue;
    }
    if (delimiter === "$$") {
      if (source[i] === "$" && source[i + 1] === "$") {
        return i;
      }
    } else if (source[i] === "$") {
      return i;
    }
    i += 1;
  }
  return -1;
}

export function renderLatexPreview(source: string): string {
  if (!source.trim()) {
    return `<p class="preview-empty">No report content yet.</p>`;
  }

  if (!hasUnescapedDollar(source)) {
    return renderMathExpression(source, true);
  }

  const parts: string[] = [];
  let cursor = 0;

  while (cursor < source.length) {
    if (source[cursor] === "\\" && cursor + 1 < source.length && source[cursor + 1] === "$") {
      parts.push(escapeHtml("$"));
      cursor += 2;
      continue;
    }

    if (source[cursor] === "$" && source[cursor + 1] === "$") {
      const end = findClosingDelimiter(source, cursor + 2, "$$");
      if (end !== -1) {
        parts.push(renderMathExpression(source.slice(cursor + 2, end), true));
        cursor = end + 2;
        continue;
      }
      parts.push(escapeHtml("$$"));
      cursor += 2;
      continue;
    }

    if (source[cursor] === "$") {
      const end = findClosingDelimiter(source, cursor + 1, "$");
      if (end !== -1 && end > cursor + 1) {
        const candidate = source.slice(cursor + 1, end);
        if (!candidate.includes("\n\n")) {
          parts.push(renderMathExpression(candidate, false));
          cursor = end + 1;
          continue;
        }
      }
      parts.push(escapeHtml("$"));
      cursor += 1;
      continue;
    }

    parts.push(escapeHtml(source[cursor]));
    cursor += 1;
  }

  return `<div class="latex-prose">${parts.join("")}</div>`;
}
