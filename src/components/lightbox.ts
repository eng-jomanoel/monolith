import { escapeHtml } from "../utils/html";

export function openImageLightbox(dataUrl: string, filename: string): void {
  const existing = document.querySelector(".lightbox-backdrop");
  existing?.remove();

  const backdrop = document.createElement("div");
  backdrop.className = "lightbox-backdrop";
  backdrop.setAttribute("role", "dialog");
  backdrop.setAttribute("aria-modal", "true");
  backdrop.setAttribute("aria-label", filename);

  backdrop.innerHTML = `
    <div class="lightbox-dialog">
      <div class="lightbox-header">
        <span class="lightbox-title">${escapeHtml(filename)}</span>
        <button type="button" class="btn btn-sm" data-action="close">Close</button>
      </div>
      <img class="lightbox-img" src="${escapeHtml(dataUrl)}" alt="${escapeHtml(filename)}" />
    </div>
  `;

  const close = (): void => {
    window.removeEventListener("keydown", onKeyDown);
    backdrop.remove();
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") {
      close();
    }
  };

  backdrop.addEventListener("click", (event) => {
    if (event.target === backdrop) {
      close();
    } else if (
      event.target instanceof HTMLElement &&
      event.target.closest("button[data-action='close']")
    ) {
      close();
    }
  });

  window.addEventListener("keydown", onKeyDown);
  document.body.appendChild(backdrop);
}
