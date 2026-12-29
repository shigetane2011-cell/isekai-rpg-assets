// 登録票の選ぶ欄（技能・特徴・転生技能・店の品）で共用する部品：貼り付く探す欄、畳んだ見出し、1つ1つの行。
import { h } from '../dom.mjs';
import { nearby } from './words.mjs';

const opened = new Set(); // 開いてある見出しと行。描き直しても開いたままにする

// ---------- 押した所に残る ----------

/**
 * el を操作した結果の描き直し（change）で、同じ部品を同じ高さに残し、続けて操作できるようにする。
 * 行ごとなくなったら（取っているものから外したときなど）、次の行を選ぶ。
 */
export function keep(el, change) {
  const { id } = el;
  const y = el.getBoundingClientRect().top;
  const row = el.closest('.item');
  const next = [row?.nextElementSibling, row?.previousElementSibling].map((x) => x?.querySelector('[data-main]')?.id).find(Boolean);
  change();
  const find = (x) => (x ? document.getElementById(x) : null);
  const same = find(id);
  const to = same ?? find(next);
  if (!to) return;
  window.scrollBy({ top: to.getBoundingClientRect().top - y, behavior: 'instant' });
  // 上限まで来て押せなくなったボタンは、となりのボタンに移る
  const live = to.disabled ? to.parentElement.querySelector('button:not(:disabled), select:not(:disabled), input:not(:disabled)') : to;
  live?.focus({ preventScroll: true });
}

/** 登録票の stepper に、描き直しても同じボタンを選び直せるように名前を付けたもの。 */
export function counter(stepper, id, value, min, max, onChange, label) {
  let pressed = null;
  const el = stepper(id, value, min, max, (v) => keep(pressed, () => onChange(v)), label);
  const [down, up] = el.querySelectorAll('button');
  down.id = `${id}-down`;
  up.id = `${id}-up`;
  el.addEventListener('click', (ev) => { pressed = ev.target.closest('button'); }, true);
  return el;
}

// ---------- 探す欄 ----------

/**
 * 探す欄と分類を上に貼り付け、その下に一覧を出す。
 *   query, placeholder, id: 探す欄　group: いまの分類　groups: [[値, 名前]] か [見出し, [[値, 名前]…]] の列
 *   set({ query, group }): 選んだものを覚える　fill(): 一覧の中身（要素の列）を作る
 */
export function picker({ id, label, query, placeholder, group, groups, set, fill }) {
  const list = h('div', { class: 'pick-list', id: `${id}-list` });
  const draw = () => list.replaceChildren(...[fill()].flat(Infinity).filter(Boolean));
  const input = h('input', { class: 'inline-input', id, type: 'search', placeholder, value: query, 'aria-label': placeholder, autocomplete: 'off', enterkeyhint: 'search' });
  const option = ([value, name]) => h('option', { value, selected: value === group }, name);
  const select = h('select', { id: `${id}-group`, 'aria-label': label }, groups.map((g) => (Array.isArray(g[1]) ? h('optgroup', { label: g[0] }, g[1].map(option)) : option(g))));
  const bar = h('div', { class: 'pick-bar' }, input, select);
  const box = h('div', { class: 'picker' }, bar, list);
  /** 一覧の途中まで下りていたら、頭が貼り付いた欄のすぐ下に来る所まで戻す。 */
  const top = () => {
    const gap = box.getBoundingClientRect().top - parseFloat(getComputedStyle(bar).top);
    if (gap < 0) window.scrollBy({ top: gap, behavior: 'instant' });
  };
  const turn = (change) => { set(change); draw(); top(); };
  input.addEventListener('input', () => turn({ query: input.value }));
  input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && !ev.isComposing) input.blur(); }); // 携帯のキーボードを閉じる
  select.addEventListener('change', () => { input.value = ''; turn({ query: '', group: select.value }); });
  draw();
  return box;
}

/** 描き直さずに、探す言葉だけを替える（「似た言葉」の札など）。 */
export function searchFor(from, text) {
  const input = from.closest('.picker').querySelector('.pick-bar input');
  input.value = text;
  input.dispatchEvent(new Event('input'));
  input.focus({ preventScroll: true });
}

/**
 * 探した結果。found は見つかった物、rows(found) はその行。elsewhere は、ほかの欄で見つかった数 [{ name, count, go }]。
 * 1つもなければ、近い物と言い換えを勧める。near は、近い物を探すもとの一覧（words.mjs の search に渡すのと同じ形）。
 */
export function results({ query, found, rows, near, elsewhere, tip = null }) {
  const q = query.trim();
  const others = elsewhere.filter((x) => x.count).map((x) => h('button', { type: 'button', class: 'filter', onclick: x.go }, `${x.name} ${x.count}件`));
  const other = others.length ? h('div', { class: 'filters' }, h('span', { class: 'hint' }, 'ほかの欄：'), others) : null;
  const stop = h('button', { type: 'button', class: 'btn small', id: 'btn-search-end', onclick: (ev) => searchFor(ev.currentTarget, '') }, '一覧に戻る');
  const head = (text) => h('div', { class: 'pick-head' }, h('h3', {}, text), stop);
  if (found.length) return [head(`「${q}」で見つかった${found.length}件`), rows(found), other];
  const close = nearby(near, q);
  return [
    head(`「${q}」は見つかりません`),
    close.items.length ? [h('p', { class: 'hint' }, '近いものは、こちらです。'), rows(close.items)] : null,
    close.words.length ? h('div', { class: 'filters' }, h('span', { class: 'hint' }, '似た言葉で探す：'),
      close.words.map((w) => h('button', { type: 'button', class: 'filter', onclick: (ev) => searchFor(ev.currentTarget, w) }, w))) : null,
    other,
    !close.items.length && !close.words.length && !other ? h('p', { class: 'hint' }, '短い言葉や、別の言い方で試してください。') : null,
    tip ? h('p', { class: 'hint' }, tip) : null,
  ];
}

// ---------- 見出しと行 ----------

/** いつも開いている見出し。 */
export const block = (id, title, note, rows) => h('section', { class: 'pick-block', id }, h('div', { class: 'pick-head' }, h('h3', {}, title), note ? h('p', { class: 'hint' }, note) : null), rows);

/** 畳んだ見出し。count は中の数、mine は取っている数（word はその言い方）、eg は中身の例。body() は開いたときに作る。 */
export function fold({ key, title, count, mine = 0, word = '取っている', eg = '', body }) {
  const inner = h('div', { class: 'fold-body', hidden: !opened.has(key) }, opened.has(key) ? body() : null);
  const head = h('button', { type: 'button', class: 'fold-head', id: `fold-${key}`, 'aria-expanded': String(opened.has(key)) },
    h('span', { class: 'fold-name' }, title), h('span', { class: 'fold-count num' }, count),
    mine ? h('span', { class: 'pill good' }, `${mine}つ${word}`) : null, h('span', { class: 'fold-eg' }, eg));
  head.addEventListener('click', () => {
    const on = !opened.has(key);
    if (on) opened.add(key); else opened.delete(key);
    head.setAttribute('aria-expanded', String(on));
    inner.hidden = !on;
    inner.replaceChildren(...(on ? [body()].flat(Infinity).filter(Boolean) : []));
  });
  return h('section', { class: 'fold' }, head, inner);
}

/**
 * 1行。名前・値・操作・説明1行を並べ、行を押すと、説明の全文と detail が開く。
 *   id: 行の名前（場所ごとに違うもの）　value: 右の数字　controls: 操作　sub: 名前のすぐ下に出す操作　why: 取れない訳など、いつも見せる文
 */
export function itemRow({ id, cls = '', name, meta = [], value = null, controls = null, sub = [], desc, why = [], detail = [], data = {} }) {
  const open = opened.has(id);
  const body = h('div', { class: 'detail', id: `more-${id}`, hidden: !open }, detail);
  const head = h('button', { type: 'button', class: 'item-name', id: `name-${id}`, 'aria-expanded': String(open), 'aria-controls': `more-${id}` }, name);
  const el = h('div', { class: `item${open ? ' open' : ''}${sub.length ? ' has-sub' : ''} ${cls}`.trim(), ...data },
    h('div', { class: 'title' }, head, meta),
    value ?? h('span', { class: 'value' }),
    h('div', { class: 'controls' }, controls),
    sub.length ? h('div', { class: 'sub-controls' }, sub) : null,
    h('p', { class: 'desc' }, desc),
    why.length ? h('div', { class: 'why' }, why) : null,
    body);
  head.addEventListener('click', () => {
    const on = !opened.has(id);
    if (on) opened.add(id); else opened.delete(id);
    head.setAttribute('aria-expanded', String(on));
    el.classList.toggle('open', on);
    body.hidden = !on;
  });
  return el;
}

/** 足し引きする数（「+2」「−1」）。 */
export const signed = (n) => (n < 0 ? `−${-n}` : `+${n}`);
