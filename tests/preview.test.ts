import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "..");
const LATEX_PREVIEW_PATH = path.join(ROOT, "src", "preview", "latexPreview.ts");
const TYPST_PREVIEW_PATH = path.join(ROOT, "src", "preview", "typstPreview.ts");

const hasLatexPreview = fs.existsSync(LATEX_PREVIEW_PATH);
const hasTypstPreview = fs.existsSync(TYPST_PREVIEW_PATH);

type PreviewRenderer = (source: string) => string;

async function loadLatexPreview(): Promise<PreviewRenderer> {
  const spec = "../src/preview/" + "latexPreview";
  const mod = (await import(/* @vite-ignore */ spec)) as {
    renderLatexPreview?: PreviewRenderer;
  };
  if (typeof mod.renderLatexPreview !== "function") {
    throw new Error("Expected renderLatexPreview function export in src/preview/latexPreview.ts");
  }
  return mod.renderLatexPreview;
}

async function loadTypstPreview(): Promise<PreviewRenderer> {
  const spec = "../src/preview/" + "typstPreview";
  const mod = (await import(/* @vite-ignore */ spec)) as {
    renderTypstPreviewPlaceholder?: PreviewRenderer;
  };
  if (typeof mod.renderTypstPreviewPlaceholder !== "function") {
    throw new Error(
      "Expected renderTypstPreviewPlaceholder function export in src/preview/typstPreview.ts",
    );
  }
  return mod.renderTypstPreviewPlaceholder;
}

describe.skipIf(!hasLatexPreview)("LaTeX preview renderer (src/preview/latexPreview.ts)", () => {
  it("renders inline $...$ math with surrounding escaped prose", async () => {
    const renderLatexPreview = await loadLatexPreview();
    const html = renderLatexPreview("Normal stress is $\\sigma = F/A$ in MPa.");
    expect(html).toContain("katex");
    expect(html).toContain("Normal stress is");
    expect(html).toContain("in MPa.");
  });

  it("renders block $$...$$ math in display mode", async () => {
    const renderLatexPreview = await loadLatexPreview();
    const html = renderLatexPreview("$$\\int_0^L M(x)\\,dx = 0$$");
    expect(html).toContain("katex");
    expect(html).toMatch(/katex-display|display/);
  });

  it("renders pure LaTeX input without delimiters", async () => {
    const renderLatexPreview = await loadLatexPreview();
    const html = renderLatexPreview("\\frac{F}{A} = \\sigma");
    expect(html).toContain("katex");
  });

  it("escapes raw HTML to prevent XSS in prose and math", async () => {
    const renderLatexPreview = await loadLatexPreview();
    const html = renderLatexPreview(
      `<script>alert("xss")</script> <img src=x onerror=alert(1)> $\\sigma = F/A$`,
    );
    expect(html.toLowerCase()).not.toContain("<script");
    expect(html.toLowerCase()).not.toContain("<img");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("&lt;img");
  });

  it("handles invalid LaTeX gracefully without throwing", async () => {
    const renderLatexPreview = await loadLatexPreview();
    let html = "";
    expect(() => {
      html = renderLatexPreview("$\\frac{1}{$");
    }).not.toThrow();
    expect(html.length).toBeGreaterThan(0);
    expect(html.toLowerCase()).not.toContain("<script");
  });
});

describe.skipIf(!hasTypstPreview)(
  "Typst preview placeholder (src/preview/typstPreview.ts)",
  () => {
    it("escapes raw HTML source and includes a placeholder notice", async () => {
      const renderTypstPreviewPlaceholder = await loadTypstPreview();
      const source = `= Fluid Mechanics\n<script>alert("xss")</script>\n$ Re = (rho v D) / mu $`;
      const html = renderTypstPreviewPlaceholder(source);

      expect(html.toLowerCase()).not.toContain("<script");
      expect(html).toContain("&lt;script&gt;");
      expect(html).toContain("Fluid Mechanics");
      expect(html).toMatch(/typst/i);
      expect(html).toMatch(/placeholder|preview|compiler|deferred|not yet|reserved|later build/i);
    });
  },
);
