// Small symbol picker used by the order ticket and the alert dialog:
// type-ahead over /api/search, Enter picks the first match (or the text as typed).

import { searchSymbols } from '../api.js';
import { escapeHtml } from '../format.js';

export function attachSymbolSearch(input, list, { onPick, filter = () => true, emptyText = 'No match. Press Enter to use the symbol as typed.', normalize = (v) => v }) {
  let t = null;
  const pick = (symbol) => { list.hidden = true; onPick(symbol); };
  input.addEventListener('input', () => {
    clearTimeout(t);
    const q = input.value.trim();
    if (!q) { list.hidden = true; return; }
    t = setTimeout(async () => {
      const items = (await searchSymbols(q)).filter(filter).slice(0, 8);
      if (input.value.trim() !== q) return;
      list.innerHTML = items.length
        ? items.map((r) => `<li role="option" data-symbol="${escapeHtml(r.symbol)}"><span class="sym">${escapeHtml(r.symbol)}</span><span class="nm">${escapeHtml(r.name)}</span><span class="ex">${escapeHtml(r.exchange || '')}</span></li>`).join('')
        : `<li class="muted" aria-disabled="true">${escapeHtml(emptyText)}</li>`;
      list.hidden = false;
    }, 250);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const first = list.querySelector('li[data-symbol]');
      const v = !list.hidden && first ? first.dataset.symbol : input.value.trim().toUpperCase();
      if (v) pick(normalize(v));
    } else if (e.key === 'Escape' && !list.hidden) {
      e.stopPropagation();
      e.preventDefault();
      list.hidden = true;
    }
  });
  list.addEventListener('mousedown', (e) => {
    const li = e.target.closest('li[data-symbol]');
    if (!li) return;
    e.preventDefault();
    pick(li.dataset.symbol);
  });
  input.addEventListener('blur', () => setTimeout(() => { list.hidden = true; }, 150));
}
