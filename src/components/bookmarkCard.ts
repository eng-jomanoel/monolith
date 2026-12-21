import type { TodayContext } from "../types/contract";
import { escapeHtml } from "../utils/html";

export class BookmarkCardComponent {
  private readonly el: HTMLElement;

  constructor() {
    this.el = document.createElement("section");
    this.el.className = "panel bookmark-card";
    this.el.setAttribute("aria-label", "Last bookmark");
  }

  getElement(): HTMLElement {
    return this.el;
  }

  render(ctx: TodayContext): void {
    const bookmark = ctx.last_bookmark;
    const course = ctx.session.course;

    if (!bookmark) {
      this.el.innerHTML = `
        <div class="panel-header">
          <h2 class="panel-title">Last Bookmark</h2>
          <span class="bookmark-meta">${escapeHtml(course)}</span>
        </div>
        <p class="bookmark-empty">No prior bookmark for ${escapeHtml(course)}.</p>
      `;
      return;
    }

    this.el.innerHTML = `
      <div class="panel-header">
        <h2 class="panel-title">Last Bookmark</h2>
        <span class="bookmark-meta">${escapeHtml(bookmark.course)} · ${escapeHtml(bookmark.date)}</span>
      </div>
      <p class="bookmark-pointer">${escapeHtml(bookmark.next_problem_pointer)}</p>
      <div class="bookmark-meta">Resume directly from this pointer.</div>
    `;
  }
}
