/* The Filters page: draws BetaUFilter.SECTIONS, and saves the choice through the background. */
'use strict';

const F = globalThis.BetaUFilter;
const $ = (id) => document.getElementById(id);
const form = $('form');

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === true) node.setAttribute(key, '');
    else if (value !== false && value !== undefined) node.setAttribute(key === 'cls' ? 'class' : key, value);
  }
  node.append(...children);
  return node;
}

function control(field, value) {
  const { key, type, label } = field;
  if (type === 'yes') {
    return el('label', { cls: 'check wide' }, el('input', { type: 'checkbox', name: key, checked: value }), label);
  }
  if (type === 'many') {
    return el('fieldset', { cls: 'wide' }, el('legend', {}, label), ...field.options.map(([v, name]) =>
      el('label', { cls: 'check' }, el('input', { type: 'checkbox', name: key, value: v, checked: value.includes(v) }), name)));
  }
  if (type === 'choice') {
    return el('label', {}, label, el('select', { name: key }, el('option', { value: '' }, 'Any'),
      ...field.options.map(([v, name]) => el('option', { value: v, selected: v === value }, name))));
  }
  const input = type === 'number'
    ? el('input', { type: 'number', name: key, min: 0, max: field.max, step: field.step ?? 'any', value: value ?? '', placeholder: 'Any' })
    : el('input', { type: 'text', name: key, value: type === 'words' ? value.join(', ') : value, placeholder: field.hint });
  const node = el('label', { cls: type === 'words' ? 'wide' : undefined }, type === 'words' ? `${label} (commas between)` : label, input);
  if (field.help) node.append(el('span', { cls: 'small' }, field.help));
  return node;
}

function draw(filter) {
  const f = F.normalize(filter);
  form.replaceChildren(...F.SECTIONS.map((section, i) =>
    el('details', { cls: 'section', open: i < 2 || F.countIn(section, f) > 0 },
      el('summary', {}, section.name, el('span', { cls: 'count', id: `count-${section.id}` })),
      el('div', { cls: 'fields' }, ...section.fields.map((field) => control(field, f[field.key]))))));
  paint();
}

function read() {
  const data = new FormData(form);
  const out = {};
  for (const field of F.SECTIONS.flatMap((s) => s.fields)) {
    out[field.key] = field.type === 'yes' ? data.has(field.key) : field.type === 'many' ? data.getAll(field.key) : data.get(field.key);
  }
  return F.normalize(out);
}

function paint() {
  const f = read();
  const words = F.summary(f);
  $('chosen').replaceChildren(...(words.length ? words.map((w) => el('span', { cls: 'chip' }, w)) : ['No filters: a watch saves every new job.']));
  for (const section of F.SECTIONS) {
    const n = F.countIn(section, f);
    $(`count-${section.id}`).textContent = n;
    $(`count-${section.id}`).hidden = !n;
  }
}

function say(text, error = false) {
  $('message').textContent = text;
  $('message').className = error ? 'error' : 'muted';
}

async function save(watch) {
  if (!form.reportValidity()) return;
  try {
    const result = await chrome.runtime.sendMessage({ type: 'betaU:filter-save', filter: read(), watch });
    if (result?.ok === false) throw new Error(result.error);
    say(watch ? 'Saved. Watching the new Upwork tab.' : 'Saved.');
  } catch (error) {
    say(error.message, true);
  }
}

form.addEventListener('input', () => {
  paint();
  say('Not saved yet.');
});
form.addEventListener('submit', (e) => {
  e.preventDefault();
  void save(false);
});
$('watch').addEventListener('click', () => void save(true));
$('clear').addEventListener('click', () => {
  draw({});
  say('Cleared. Click Save filters to keep it.');
});

chrome.storage.local.get({ filter: {} }).then(({ filter }) => draw(filter));
