/*
 * betaU dashboard: the filter sidebar (1.6.0, like Vollna's filters; it replaces the Filters page).
 * Draws BetaUFilter.SECTIONS as collapsible sections with a count of what is chosen in each,
 * and saves every change a moment later through the background (betaU:filter-save).
 */
'use strict';

(function () {
  const F = globalThis.BetaUFilter;
  const OPEN_KEY = 'betaU.filterOpen';
  const ANY = { featured: 'Show all', attachments: 'Show all', questions: 'Any', jss: 'Any', memberMode: 'Any' };

  let current = F.normalize({});
  let box = null;
  let onChange = () => {};
  let saveTimer = null;

  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (value === undefined || value === null || value === false) continue;
      if (key === 'class') node.className = value;
      else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else if (key === 'checked' || key === 'value' || key === 'hidden') node[key] = value;
      else node.setAttribute(key, value === true ? '' : value);
    }
    for (const child of children.flat()) if (child !== null && child !== undefined && child !== false) node.append(child instanceof Node ? child : document.createTextNode(String(child)));
    return node;
  }

  // ------------------------------------------------------------------ saving

  function set(key, value, { redraw = false } = {}) {
    current = F.normalize({ ...current, [key]: value });
    if (redraw) draw();
    else refresh();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, 500);
  }

  async function save() {
    try {
      const result = await chrome.runtime.sendMessage({ type: 'betaU:filter-save', filter: current });
      if (result?.ok === false) throw new Error(result.error);
      say(result?.changed === false ? '' : 'Saved.');
    } catch (error) {
      say(`Not saved: ${error.message}`, true);
    }
  }

  function say(text, error = false) {
    const node = box?.querySelector('.fp-status');
    if (!node) return;
    node.textContent = text;
    node.classList.toggle('error', error);
    if (text && !error) setTimeout(() => node.textContent === text && (node.textContent = ''), 2500);
  }

  // ------------------------------------------------------------------ one option

  /** A switch (Vollna's toggles); `invert` shows the field the other way round. */
  function yes(field) {
    const on = field.invert ? !current[field.key] : current[field.key];
    const input = el('input', { type: 'checkbox', role: 'switch', checked: on, onchange: (e) => set(field.key, field.invert ? !e.target.checked : e.target.checked, { redraw: !!field.ui }) });
    return el('label', { class: 'fp-switch' }, el('span', { class: 'grow' }, field.label), input, el('span', { class: 'fp-track', 'aria-hidden': 'true' }));
  }

  /** Chips (tags), or one per line (list); a list of names to pick from for countries, categories and languages. */
  function words(field) {
    const list = current[field.key];
    const mode = localStorage.getItem(`betaU.mode.${field.key}`) || 'tags';
    const add = (text) => {
      let more = String(text).split(/[,\n]/).map((w) => w.trim()).filter(Boolean);
      // 2.0.1: a name from the list with a comma of its own ("Web, Mobile & Software Dev") stays whole.
      if (field.list) more = F.joinKnown(more, F.LISTS[field.list]);
      if (more.length) set(field.key, [...current[field.key], ...more], { redraw: true });
    };
    const modeBtn = (name, label) =>
      el('button', { type: 'button', class: `fp-mini${mode === name ? ' on' : ''}`, onclick: () => { localStorage.setItem(`betaU.mode.${field.key}`, name); draw(); } }, label);
    const head = el('div', { class: 'fp-label row' }, el('span', { class: 'grow' }, field.label), modeBtn('tags', 'Tags'), modeBtn('list', 'List'));
    if (mode === 'list') {
      const area = el('textarea', { rows: Math.min(8, Math.max(3, list.length + 1)), placeholder: `${field.hint}\n(one per line)`, onchange: (e) => set(field.key, e.target.value.split('\n'), { redraw: true }) });
      area.value = list.join('\n');
      return el('div', { class: 'fp-field' }, head, area);
    }
    const listId = field.list ? `fp-list-${field.list}` : undefined;
    const input = el('input', {
      type: 'text', placeholder: list.length ? 'Add more…' : field.hint, list: listId,
      onkeydown: (e) => {
        if (e.key === 'Enter' || e.key === ',') {
          e.preventDefault();
          add(e.target.value);
        } else if (e.key === 'Backspace' && !e.target.value && list.length) set(field.key, list.slice(0, -1), { redraw: true });
      },
      // A name picked from the list, or text pasted with commas, is added at once.
      oninput: (e) => {
        const v = e.target.value;
        const picked = e.inputType === 'insertReplacementText' || e.inputType === undefined;
        const names = field.list ? F.LISTS[field.list] : [];
        // Still typing a name that has a comma ("Web, Mob…"): not cut at the comma yet.
        const typingName = names.some((n) => n.toLowerCase().startsWith(v.trim().toLowerCase()) && n.toLowerCase() !== v.trim().toLowerCase());
        if ((picked && names.includes(v)) || (/[,\n]/.test(v) && !typingName)) add(v);
      },
      onblur: (e) => e.target.value.trim() && add(e.target.value),
    });
    const chips = list.map((w) =>
      el('span', { class: `fp-chip${field.bad ? ' bad' : ''}` }, w,
        el('button', { type: 'button', 'aria-label': `Remove ${w}`, onclick: () => set(field.key, current[field.key].filter((x) => x !== w), { redraw: true }) }, '×')));
    return el('div', { class: 'fp-field' }, head, el('div', { class: 'fp-chips', onclick: (e) => e.currentTarget.querySelector('input')?.focus() }, chips, input));
  }

  /** Any of: pill buttons; none picked (or all) = any. */
  function many(field) {
    const pills = field.options.map(([value, label]) => {
      const on = current[field.key].includes(value);
      return el('button', {
        type: 'button', class: `fp-pill${on ? ' on' : ''}`, 'aria-pressed': String(on),
        onclick: () => set(field.key, on ? current[field.key].filter((v) => v !== value) : [...current[field.key], value], { redraw: true }),
      }, label);
    });
    const info = field.info === 'rank'
      ? el('details', { class: 'fp-info' }, el('summary', { title: 'How the rank is counted' }, 'ⓘ How the rank is counted'), el('p', {}, F.RANK_HELP))
      : null;
    return el('div', { class: 'fp-field' }, el('div', { class: 'fp-label' }, field.label), el('div', { class: 'fp-pills' }, pills), info);
  }

  /** One of: segments (Vollna's Include / Exclude / Only), or a list for long ones. */
  function choice(field) {
    const value = current[field.key];
    if (field.seg) {
      const options = field.def ? field.options : [['', ANY[field.key] || 'Any'], ...field.options];
      return el('div', { class: 'fp-field' }, el('div', { class: 'fp-label' }, field.label),
        // Up to 4 fit on one line as segments; more are pills (one of them on).
        el('div', { class: options.length > 4 ? 'fp-pills' : 'fp-seg', role: 'group', 'aria-label': field.label }, options.map(([v, label]) =>
          el('button', { type: 'button', class: `${options.length > 4 ? 'fp-pill' : ''}${v === value ? ' on' : ''}`.trim(), 'aria-pressed': String(v === value), onclick: () => set(field.key, v, { redraw: true }) }, label))));
    }
    return el('label', { class: 'fp-field' }, el('span', { class: 'fp-label' }, field.label),
      el('select', { onchange: (e) => set(field.key, e.target.value) }, el('option', { value: '' }, 'Any'),
        field.options.map(([v, label]) => { const o = el('option', { value: v }, label); o.selected = v === value; return o; })));
  }

  function number(field) {
    return el('input', {
      type: 'number', min: 0, max: field.max, step: field.step ?? 'any', placeholder: field.range === 'max' ? 'Max' : field.range === 'min' ? 'Min' : 'Any',
      value: current[field.key] ?? '', 'aria-label': `${field.label}${field.range ? ` ${field.range}` : ''}`,
      onchange: (e) => set(field.key, e.target.value),
    });
  }

  function text(field) {
    const input = el('input', { type: field.type === 'date' ? 'date' : 'text', placeholder: field.hint, value: current[field.key], 'aria-label': field.label });
    const error = field.key === 'query' ? el('p', { class: 'fp-help error', hidden: true }) : null;
    const check = () => {
      if (!error) return;
      const why = F.queryError(input.value);
      error.textContent = why ? `Not used: ${why}` : '';
      error.hidden = !why;
      input.classList.toggle('bad', !!why);
    };
    input.addEventListener(field.type === 'date' ? 'change' : 'input', () => {
      check();
      set(field.key, input.value);
    });
    check();
    return el('label', { class: 'fp-field' }, el('span', { class: 'fp-label' }, field.label), input, error);
  }

  /** The fields of a section, a min and its max on one line. */
  function fieldsOf(section) {
    const out = [];
    const list = section.fields;
    for (let i = 0; i < list.length; i += 1) {
      const field = list[i];
      let node;
      if (field.range === 'min' && list[i + 1]?.range === 'max' && list[i + 1].label === field.label) {
        node = el('div', { class: 'fp-field' }, el('div', { class: 'fp-label' }, field.label), el('div', { class: 'fp-range' }, number(field), el('span', { class: 'muted' }, '–'), number(list[i + 1])));
        node.dataset.keys = `${field.key} ${list[i + 1].key}`;
        i += 1;
      } else {
        node = field.type === 'yes' ? yes(field)
          : field.type === 'words' ? words(field)
            : field.type === 'many' ? many(field)
              : field.type === 'choice' ? choice(field)
                : field.type === 'number' ? el('label', { class: 'fp-field' }, el('span', { class: 'fp-label' }, field.label), number(field))
                  : text(field);
        node.dataset.keys = field.key;
      }
      const wrap = el('div', { class: 'fp-item' }, node, field.help ? el('p', { class: 'fp-help' }, field.help) : null);
      wrap.dataset.key = field.key;
      out.push(wrap);
    }
    return out;
  }

  // ------------------------------------------------------------------ the sidebar

  const openState = () => {
    try {
      return JSON.parse(localStorage.getItem(OPEN_KEY) || 'null');
    } catch {
      return null;
    }
  };

  function draw() {
    if (!box) return;
    const scroll = box.scrollTop;
    const opened = openState() || {};
    const defaults = F.normalize({});
    const sections = F.SECTIONS.map((section, i) => {
      const count = F.countIn(section, current);
      const open = opened[section.id] ?? (i < 2 || count > 0);
      const reset = el('button', {
        type: 'button', class: 'link small',
        onclick: () => {
          const next = { ...current };
          for (const field of section.fields) next[field.key] = defaults[field.key];
          current = F.normalize(next);
          draw();
          clearTimeout(saveTimer);
          saveTimer = setTimeout(save, 200);
        },
      }, 'Reset');
      const details = el('details', { class: 'fp-sec', open, 'data-id': section.id },
        el('summary', {}, el('span', { class: 'fp-icon', 'aria-hidden': 'true' }, section.icon), el('span', { class: 'grow' }, section.name),
          el('span', { class: 'fp-count', 'data-count': section.id, hidden: !count }, count), el('span', { class: 'fp-chev', 'aria-hidden': 'true' }, '▾')),
        el('div', { class: 'fp-body' }, fieldsOf(section), el('div', { class: 'fp-sec-foot' }, reset)));
      details.addEventListener('toggle', () => {
        localStorage.setItem(OPEN_KEY, JSON.stringify({ ...(openState() || {}), [section.id]: details.open }));
      });
      return details;
    });
    const lists = Object.entries(F.LISTS).map(([id, names]) => el('datalist', { id: `fp-list-${id}` }, names.map((n) => el('option', { value: n }))));
    box.replaceChildren(
      el('div', { class: 'fp-head row' }, el('b', { class: 'grow' }, 'Filters'), el('span', { class: 'fp-status muted small', role: 'status' })),
      el('p', { class: 'muted small fp-intro' }, 'A watch opens and saves only the jobs that match all of these. The rest are skipped before any AI, and nothing about them goes to romva.'),
      ...sections,
      el('div', { class: 'fp-foot' }, el('button', {
        type: 'button', class: 'secondary full',
        onclick: () => {
          if (!confirm('Reset every filter? A watch then saves every new job.')) return;
          current = F.normalize({});
          draw();
          clearTimeout(saveTimer);
          saveTimer = setTimeout(save, 200);
        },
      }, 'Reset all')),
      ...lists,
    );
    box.scrollTop = scroll;
    refresh();
  }

  /** What depends on the other choices: which fields are shown, the counts, the summary. */
  function refresh() {
    for (const item of box.querySelectorAll('.fp-item')) {
      const field = F.SECTIONS.flatMap((s) => s.fields).find((f) => f.key === item.dataset.key);
      item.hidden = !F.shown(field, current);
    }
    for (const section of F.SECTIONS) {
      const n = F.countIn(section, current);
      const badge = box.querySelector(`[data-count="${section.id}"]`);
      if (badge) {
        badge.textContent = n;
        badge.hidden = !n;
      }
    }
    onChange(F.summary(current));
  }

  async function mount(container, { changed } = {}) {
    box = container;
    onChange = changed || (() => {});
    const { filter } = await chrome.storage.local.get({ filter: {} });
    current = F.normalize(filter);
    draw();
  }

  globalThis.BetaUFilterPanel = { mount };
})();
