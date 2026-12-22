(() => {
  const root = document.body;
  const within = (el, name) => [...el.querySelectorAll('[data-slot="' + name + '"]')];

  // 1. 表格外层自动包裹横向滚动容器 + 表头排序
  for (const table of [...root.querySelectorAll('table')]) {
    if (!table.closest('[data-slot="table-container"]')) {
      const box = document.createElement('div');
      box.setAttribute('data-slot', 'table-container');
      table.replaceWith(box);
      box.appendChild(table);
    }
  }
  for (const th of [...root.querySelectorAll('th[data-sort]')]) {
    th.tabIndex = 0;
    th.addEventListener('click', () => {
      const table = th.closest('table'), body = table && table.tBodies[0];
      if (!body) return;
      const index = [...th.parentElement.children].indexOf(th);
      const dir = th.getAttribute('aria-sort') === 'ascending' ? -1 : 1;
      table.querySelectorAll('th[data-sort]').forEach(h => h.removeAttribute('aria-sort'));
      th.setAttribute('aria-sort', dir === 1 ? 'ascending' : 'descending');
      const key = (row) => {
        const cell = row.cells[index];
        const v = (cell && (cell.dataset.sortValue || cell.textContent)) || '';
        const n = Number(v.replace(/[^0-9.-]/g, ''));
        return th.dataset.sort === 'text' || Number.isNaN(n) || !/\d/.test(v) ? v.trim().toLowerCase() : n;
      };
      [...body.rows].sort((a, b) => {
        const x = key(a), y = key(b);
        return (x < y ? -1 : x > y ? 1 : 0) * dir;
      }).forEach(r => body.appendChild(r));
    });
  }

  // 2. Tabs
  for (const group of within(root, 'tabs')) {
    const triggers = within(group, 'tabs-trigger').filter(t => t.closest('[data-slot="tabs"]') === group);
    const panels = within(group, 'tabs-content').filter(p => p.closest('[data-slot="tabs"]') === group);
    const select = (value) => {
      triggers.forEach(t => {
        const on = t.dataset.value === value;
        t.setAttribute('aria-selected', String(on));
        t.dataset.state = on ? 'active' : 'inactive';
      });
      panels.forEach(p => {
        const on = p.dataset.value === value;
        p.hidden = !on;
        p.dataset.state = on ? 'active' : 'inactive';
      });
    };
    triggers.forEach(t => t.addEventListener('click', () => select(t.dataset.value || '')));
    select(group.dataset.default || (triggers[0] && triggers[0].dataset.value) || '');
  }

  // 3. Accordion & Collapsible
  for (const [itemSlot, triggerSlot, contentSlot] of [
    ['accordion-item', 'accordion-trigger', 'accordion-content'],
    ['collapsible', 'collapsible-trigger', 'collapsible-content']
  ]) {
    for (const item of within(root, itemSlot)) {
      const trigger = within(item, triggerSlot)[0];
      const content = within(item, contentSlot)[0];
      if (!trigger || !content) continue;
      const accordion = item.closest('[data-slot="accordion"]');
      const set = (open) => {
        trigger.setAttribute('aria-expanded', String(open));
        content.hidden = !open;
        item.setAttribute('data-state', open ? 'open' : 'closed');
      };
      trigger.addEventListener('click', () => {
        const open = trigger.getAttribute('aria-expanded') !== 'true';
        if (open && accordion && accordion.dataset.type !== 'multiple') {
          within(accordion, triggerSlot).forEach(other => {
            if (other !== trigger && other.getAttribute('aria-expanded') === 'true') other.click();
          });
        }
        set(open);
      });
      set(item.getAttribute('data-default') === 'open' || (accordion && accordion.dataset.default === item.dataset.value));
    }
  }

  // 4. Progress bars
  for (const bar of within(root, 'progress')) {
    const value = Number(bar.dataset.value), max = Number(bar.dataset.max || 100) || 100;
    if (!Number.isFinite(value)) continue;
    const fill = within(bar, 'progress-indicator')[0] || bar.appendChild(document.createElement('div'));
    fill.setAttribute('data-artifact-progress', '');
    fill.style.width = Math.max(0, Math.min(100, (value / max) * 100)) + '%';
  }
})();
