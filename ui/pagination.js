'use strict';

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.mciiPagination = api;
})(typeof globalThis !== 'undefined' ? globalThis : null, () => {
  /**
   * Computes pagination items matching docs/pagination-reference.png:
   * - Order: prev, page 1, left jump/gap, [current-2 .. current+2], right jump/gap, last page, next.
   * - Single page (total <= 1): returns only a single current page item without prev/next arrows.
   * - A 1-page gap (e.g., between 1 and 3) fills in page 2 directly instead of an ellipsis.
   * - Left ellipsis jumps to max(1, current - 5); right ellipsis jumps to min(total, current + 5).
   */
  function computePagination(currentRaw, totalRaw) {
    const total = Math.max(1, Math.floor(Number(totalRaw) || 1));
    const current = Math.min(total, Math.max(1, Math.floor(Number(currentRaw) || 1)));

    if (total === 1) {
      return {
        current: 1,
        total: 1,
        singlePage: true,
        items: [{ type: 'page', page: 1, current: true }]
      };
    }

    const items = [];
    items.push({ type: 'prev', page: Math.max(1, current - 1), disabled: current <= 1 });
    items.push({ type: 'page', page: 1, current: current === 1 });

    const windowStart = Math.max(2, current - 2);
    const windowEnd = Math.min(total - 1, current + 2);

    if (windowStart === 3) {
      items.push({ type: 'page', page: 2, current: current === 2 });
    } else if (windowStart > 3) {
      items.push({
        type: 'jump-prev',
        page: Math.max(1, current - 5),
        label: '向前 5 页'
      });
    }

    for (let p = windowStart; p <= windowEnd; p++) {
      items.push({ type: 'page', page: p, current: p === current });
    }

    if (windowEnd === total - 2) {
      items.push({ type: 'page', page: total - 1, current: current === total - 1 });
    } else if (windowEnd < total - 2) {
      items.push({
        type: 'jump-next',
        page: Math.min(total, current + 5),
        label: '向后 5 页'
      });
    }

    items.push({ type: 'page', page: total, current: current === total });
    items.push({ type: 'next', page: Math.min(total, current + 1), disabled: current >= total });

    return { current, total, singlePage: false, items };
  }

  function renderPagination(container, { current, total, onPageChange, busy = false, ariaLabel = '分页导航' }) {
    if (!container) return;
    const model = computePagination(current, total);
    const createIcon = typeof window !== 'undefined' && window.mciiIcons ? window.mciiIcons.createIcon : null;

    container.replaceChildren();
    container.hidden = model.singlePage;
    if (model.singlePage) return;
    const nav = document.createElement('nav');
    nav.className = model.singlePage ? 'pager pager-single' : 'pager';
    nav.setAttribute('aria-label', ariaLabel);

    for (const item of model.items) {
      const btn = document.createElement('button');
      btn.type = 'button';

      if (item.type === 'prev' || item.type === 'next') {
        btn.className = 'pager-btn pager-arrow';
        btn.disabled = Boolean(item.disabled || busy);
        const label = item.type === 'prev' ? '上一页' : '下一页';
        btn.setAttribute('aria-label', label);
        btn.dataset.tip = label;
        btn.dataset.page = String(item.page);
        if (createIcon) btn.append(createIcon(item.type === 'prev' ? 'chevronLeft' : 'chevronRight'));
        else btn.textContent = item.type === 'prev' ? '‹' : '›';
      } else if (item.type === 'jump-prev' || item.type === 'jump-next') {
        btn.className = 'pager-btn pager-jump';
        btn.disabled = Boolean(busy);
        btn.setAttribute('aria-label', `${item.label}（跳转到第 ${item.page} 页）`);
        btn.dataset.tip = `${item.label}（第 ${item.page} 页）`;
        btn.dataset.page = String(item.page);

        const dots = document.createElement('span');
        dots.className = 'jump-dots';
        if (createIcon) dots.append(createIcon('ellipsis'));
        else dots.textContent = '…';

        const arrows = document.createElement('span');
        arrows.className = 'jump-arrows';
        if (createIcon) arrows.append(createIcon(item.type === 'jump-prev' ? 'chevronsLeft' : 'chevronsRight'));
        else arrows.textContent = item.type === 'jump-prev' ? '«' : '»';

        btn.append(dots, arrows);
      } else {
        btn.className = item.current ? 'pager-btn pager-page is-current' : 'pager-btn pager-page';
        btn.textContent = String(item.page);
        btn.dataset.page = String(item.page);
        btn.setAttribute('aria-label', `第 ${item.page} 页`);
        if (item.current) btn.setAttribute('aria-current', 'page');
        btn.disabled = Boolean(busy && !item.current);
      }

      btn.addEventListener('click', () => {
        if (btn.disabled) return;
        if (item.current && item.type === 'page') return;
        onPageChange?.(item.page);
      });
      nav.append(btn);
    }

    container.append(nav);
  }

  return { computePagination, renderPagination };
});
