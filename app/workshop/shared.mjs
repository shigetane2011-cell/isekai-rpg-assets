// 世界とシナリオを作る画面で共通の部品。
import { h, twoStepButton, ensureSeen, waitLine } from '../dom.mjs';
import { readyGm } from '../adapters/gm.mjs';
import { thumbImg, wide, focus } from '../art.mjs';
import { MAX_INCIDENTS, incidentsOf } from '../../engine/incident.mjs';

// ---------- 描き直し ----------

/** 欄の高さを、中の文がぜんぶ見える高さに合わせる。 */
export function fit(ta) {
  if (!ta.scrollHeight || ta.classList.contains('json-edit')) return; // 畳んであって測れないとき
  ta.style.height = 'auto';
  ta.style.height = `${ta.scrollHeight + 2}px`;
}

/** 画面を描き直す。触っていた部品（同じid）にフォーカスと文字の位置を戻す。 */
export function repaint(root, ...nodes) {
  const now = document.activeElement;
  const id = root.contains(now) ? now.id : '';
  const caret = id && 'selectionStart' in now ? [now.selectionStart, now.selectionEnd] : null;
  root.replaceChildren(...nodes.filter(Boolean));
  root.querySelectorAll('textarea').forEach(fit);
  if (!id) return;
  const same = root.querySelector(`#${CSS.escape(id)}`);
  same?.focus({ preventScroll: true });
  if (same && caret?.[0] != null) try { same.setSelectionRange(...caret); } catch { /* 文字の位置を持たない欄 */ }
}

// ---------- 読む形 ----------

/** 見出しつきの文。空の欄は出さない。 */
export const readText = (label, text) => (String(text ?? '').trim() ? h('div', { class: 'read' }, h('h4', {}, label), h('p', {}, text)) : null);
export const readPills = (label, names) => (names.length ? h('div', { class: 'read' }, h('h4', {}, label), h('div', { class: 'filters' }, names.map((n) => h('span', { class: 'pill' }, n)))) : null);

/** 名前と説明の札の列。cards は [{ id, name, lines: [文か要素], changed }]。 */
export const readCards = (cards) => h('dl', { class: 'read-list' }, cards.map((c) => h('div', { id: c.id, class: c.changed ? 'changed' : '' }, h('dt', {}, c.name || '（名前なし）'), c.lines.filter(Boolean).map((x) => h('dd', {}, x)))));

/** 画面のいちばん上の表紙。絵の上に名前とひとことを重ねる。tags は印の列の要素。 */
export function coverHead({ art, title, tags, sub }) {
  return h('div', { class: 'cover ws-head', style: art ? `background-image:url("${wide(art)}");background-position:${focus(art)}` : '' },
    tags,
    h('h2', { tabindex: -1 }, title),
    sub ? h('p', {}, sub) : null);
}

/** 1つの項目。読む形で出し、［直す］を押したところだけ記入欄に替える。read / edit は中身を返す関数。 */
export function block({ id, title, count, changed = false, open = false, onEdit = null, busy = false, editLabel = '直す', read, edit, tag = 'h3' }) {
  return h('section', { class: `ws-block${open ? ' editing' : ''}`, id },
    h('div', { class: 'block-head' },
      h(tag, {}, title, count ? h('span', { class: 'count num' }, count) : null),
      changed ? h('span', { class: 'pill warn' }, '変わった所') : null,
      onEdit ? h('button', { type: 'button', class: 'btn small', id: `${id}-edit`, disabled: busy, 'aria-expanded': String(open), 'aria-label': open ? `${title}の記入欄を閉じる` : `${title}を直す`, onclick: onEdit }, open ? '閉じる' : editLabel) : null),
    open ? edit() : read());
}

// ---------- 記入欄 ----------

/** 欄のid。「直す場所」（'factions/2/name' など）から作るので、点検の行や描き直しのあとに同じ欄を探せる。 */
export const fieldId = (ns, at) => `${ns}f-${at.replaceAll('/', '-')}`;

/** 記入欄の部品。obj[key] を直接書き換え、変えるたびに onChange を呼ぶ。at は直す場所の頭（'basic' なら欄は 'basic/title' になる）。 */
export function makeFields(ns, onChange) {
  const wire = (el, obj, key, read = (x) => x.value) => { el.addEventListener(el.tagName === 'SELECT' ? 'change' : 'input', () => { obj[key] = read(el); if (el.tagName === 'TEXTAREA') fit(el); onChange(); }); return el; };
  const wrap = (id, label, el, hint) => h('div', { class: 'field' }, h('label', { for: id }, label), el, hint ? h('p', { class: 'hint' }, hint) : null);
  const F = {
    text(obj, key, label, at, { placeholder = '', max = 200, hint } = {}) {
      const id = fieldId(ns, `${at}/${key}`);
      return wrap(id, label, wire(h('input', { id, value: obj[key] ?? '', placeholder, maxlength: max, autocomplete: 'off' }), obj, key), hint);
    },
    /** 書かなくてもよい欄（rows を渡せば、何行も書ける）。空にしたら、欄ごと消す。 */
    maybe(obj, key, label, at, options = {}) {
      const el = F[options.rows ? 'area' : 'text'](obj, key, label, at, options);
      el.querySelector('input, textarea').addEventListener('input', () => { if (!obj[key].trim()) { delete obj[key]; onChange(); } });
      return el;
    },
    area(obj, key, label, at, { placeholder = '', max = 2000, rows = 2, hint } = {}) {
      const id = fieldId(ns, `${at}/${key}`);
      const ta = h('textarea', { id, placeholder, maxlength: max, rows });
      ta.value = obj[key] ?? '';
      return wrap(id, label, wire(ta, obj, key), hint);
    },
    number(obj, key, label, at, { min, max } = {}) {
      const id = fieldId(ns, `${at}/${key}`);
      return wrap(id, label, wire(h('input', { id, type: 'number', inputmode: 'numeric', min, max, value: obj[key] ?? '' }), obj, key, (x) => { const n = Math.round(Number(x.value)); return Number.isFinite(n) ? Math.min(max ?? n, Math.max(min ?? n, n)) : 0; }));
    },
    /** options は [値, 見せる言葉] の列。 */
    choose(obj, key, label, at, options, read = (x) => x.value) {
      const id = fieldId(ns, `${at}/${key}`);
      return wrap(id, label, wire(h('select', { id }, options.map(([v, text]) => h('option', { value: v, selected: v === (obj[key] ?? '') }, text))), obj, key, read));
    },
    /** 行を足し引きできる一覧。fields は [{ key, label, wide }]。行の数が変わったら onStructure（描き直し）を呼ぶ。 */
    rows(arr, fields, at, { addLabel, onStructure }) {
      const noun = addLabel.replace(/を足す$/, '');
      return h('div', { class: 'list-edit' },
        arr.map((row, i) => h('div', { class: 'row-edit' },
          fields.map((f) => F[f.wide ? 'area' : 'text'](row, f.key, f.label, `${at}/${i}`)),
          h('button', { type: 'button', class: 'btn small', 'aria-label': `${row[fields[0].key] || `${i + 1}番目`}を消す`, onclick: () => { arr.splice(i, 1); onStructure(); document.getElementById(`${fieldId(ns, at)}-add`)?.focus({ preventScroll: true }); } }, `この${noun}を消す`))),
        h('button', { type: 'button', class: 'btn small', id: `${fieldId(ns, at)}-add`, onclick: () => { arr.push({}); onStructure(); document.getElementById(fieldId(ns, `${at}/${arr.length - 1}/${fields[0].key}`))?.focus(); } }, addLabel));
    },
    check(id, label, checked, onSet) {
      const cb = h('input', { type: 'checkbox', id, checked });
      cb.addEventListener('change', () => onSet(cb.checked));
      return h('label', { class: 'check', for: id }, cb, label);
    },
  };
  return F;
}

/** JSONを直接編集する欄（上級者向け）。適用で onApply(obj) を呼ぶ。 */
export function jsonEditor(value, { label, onApply = null }) {
  const id = `js-${Math.random().toString(36).slice(2, 7)}`;
  const ta = h('textarea', { id, rows: 14, spellcheck: false, class: 'json-edit', disabled: !onApply });
  ta.value = JSON.stringify(value, null, 2);
  const msg = h('p', { class: 'hint' });
  return h('details', { class: 'json' },
    h('summary', {}, label),
    h('div', { class: 'field', style: 'margin-top:8px' }, h('label', { for: id }, 'JSON'), ta),
    !onApply ? null : h('div', { class: 'row-actions' },
      h('button', { type: 'button', class: 'btn small', onclick: () => {
        try { onApply(JSON.parse(ta.value)); } catch (e) { msg.textContent = e instanceof SyntaxError ? `JSONの形になっていません（${e.message}）` : `反映できませんでした：${e.message}`; msg.className = 'hint status error'; ensureSeen(msg, true); }
      } }, 'この内容を反映する')),
    msg);
}

// ---------- AIに頼む ----------

/**
 * AIに頼む仕事を1つ走らせる。state は app/workshop/desk.mjs の aiOf() が渡す覚え書き。place は押したボタンのある所（知らせと「中止」を、そのすぐ下に出す）。
 * run(signal, gm) は { message, show } を返す。show() は結果の頭を見せる関数で、いま見せられないとき（ほかを見ているとき）は false を返す。
 */
export async function askAi(state, place, run) {
  if (state.busy) return;
  const ctl = new AbortController();
  Object.assign(state, { busy: true, place, since: Date.now(), ctl, message: '', isError: false });
  state.rerender();
  let done = null;
  try {
    done = await run(ctl.signal, await readyGm(ctl.signal));
    Object.assign(state, { busy: false, ctl: null, message: done.message ?? '', isError: false });
  } catch (e) {
    const stopped = ctl.signal.aborted;
    Object.assign(state, { busy: false, ctl: null, message: stopped ? '中止しました。' : e instanceof TypeError ? '返ってきた内容を読み取れませんでした。もう一度押してください。' : e.message ?? String(e), isError: !stopped });
    if (state.dropped) return; // 捨てられた下書きへの依頼は、何も知らせない
  }
  state.rerender();
  if (!done?.show?.()) ensureSeen(document.getElementById(state.noteId), state.isError, state.message);
}

/** 押したボタンのすぐ下に出す1行。待っている間は秒数と「中止」、終わったら知らせ、何もなければふだんの説明。 */
export function aiNote(state, place, usual = null) {
  if (state.busy) return state.place !== place ? null : h('div', { class: 'ai-wait' }, waitLine(state.since, 'AIが書いています。1〜3分かかることがあります。'), h('button', { type: 'button', class: 'btn small', onclick: () => state.ctl?.abort() }, '中止'));
  if (state.message && state.place === place) return h('p', { id: state.noteId, class: state.isError ? 'status error' : 'hint' }, state.message);
  return usual ? h('p', { class: 'hint' }, usual) : null;
}

/**
 * 「AIに頼む」欄。run(text, signal, gm) は askAi の run と同じものを返す。button は文字か、書いた文から決める関数。
 * check(text) は、頼めない理由があればその文を返す。
 * ボタンは考え中のほかは無効にしない。頼めないときは、押したらすぐ下に理由を出す。
 */
export function aiBox(state, { id, title, placeholder, button, gm, run, before = null, after = null, hint, check = () => '', primary = false }) {
  const label = typeof button === 'function' ? button : () => button;
  const ta = h('textarea', { id, rows: 2, maxlength: 1500, placeholder, disabled: state.busy });
  ta.value = state.text ?? '';
  const slot = h('div', { class: 'ai-note' });
  const paint = () => slot.replaceChildren(aiNote(state, 'box', gm && !gm.available ? gm.reason : hint) ?? '');
  const btn = h('button', { type: 'button', class: `btn${primary ? ' primary' : ''}`, id: `${id}-go`, disabled: state.busy }, state.busy && state.place === 'box' ? '書いています…' : label(ta.value.trim()));
  ta.addEventListener('input', () => {
    state.text = ta.value;
    fit(ta);
    btn.textContent = label(ta.value.trim());
    if (state.lacking) { Object.assign(state, { lacking: false, message: '', isError: false }); paint(); }
  });
  btn.addEventListener('click', () => {
    const text = ta.value.trim();
    const why = check(text);
    if (!why) { state.lacking = false; askAi(state, 'box', (signal, ai) => run(text, signal, ai)); return; }
    Object.assign(state, { lacking: true, place: 'box', message: why, isError: true });
    paint();
    ta.focus();
    ensureSeen(slot, true);
  });
  paint();
  return h('div', { class: 'ai-box' }, before, h('label', { for: id, class: 'act-label' }, title), ta, after && h('div', { class: 'ai-more', inert: state.busy }, after), h('div', { class: 'row-actions' }, btn), slot);
}

// ---------- 見え方・知らせ ----------

/**
 * いまの立場の帯と、GMだけが知ること。はじめは参加者の見え方（秘密は伏せる）で開き、確かめたときだけ制作者の見え方に切り替わる。
 *   id: 切り替えのボタンのid　seen: 前に中身を見たことがあるか（あれば確かめない）　hides: 伏せているものの説明　inside: 制作者の見え方で、帯のすぐ下に出す中身　onSwitch(maker): 切り替え
 */
export function roleBox({ id, maker, seen, hides, inside, onSwitch }) {
  const plain = (label, on) => h('button', { type: 'button', class: 'btn small', onclick: () => onSwitch(on) }, label);
  const btn = maker ? plain('参加者の見え方に戻す', false) : seen ? plain('制作者として中身を見る', true) : twoStepButton('制作者として中身を見る', '本当に見る（ネタバレします）', () => onSwitch(true));
  btn.id = id;
  return h('div', { class: `role-box${maker ? ' maker' : ''}` },
    h('div', { class: `role-bar${maker ? ' maker' : ''}` },
      h('p', {}, h('b', {}, maker ? '制作者として見ています' : '参加者として見ています'),
        maker ? 'GMだけが知ることも、全部見えています。' : seen ? `${hides}は伏せてあります。` : `${hides}は伏せてあります（GMのAIには渡ります）。「制作者として中身を見る」を押すと、ここに全部出ます。自分も参加者として遊ぶなら、見ないほうが楽しめます。`),
      btn),
    maker ? inside : null);
}

/**
 * 点検の結果。items は点検の problems（同じ文は1つにまとめたもの）。
 *   handy(p) 自分で直せる欄があるか。あれば onGo(at) でその欄へ移り、なければ onFix(p) でその1件だけをAIに頼む　fix: 列の下に置く、全部を頼むボタンと知らせ
 */
export function issuesBox(items, { onGo, onFix, handy, busy = false, hidden = false, fix = null }) {
  if (!items.length) return h('p', { class: 'hint' }, '問題は見つかりませんでした。');
  const row = (x) => (handy(x) ? h('button', { type: 'button', class: 'issue', onclick: () => onGo(x.at) }, h('span', {}, x.text), h('span', { class: 'go' }, 'その欄へ'))
    : h('div', { class: 'issue' }, h('span', {}, x.text), h('button', { type: 'button', class: 'btn small', disabled: busy, 'aria-label': `「${x.text}」をAIに直してもらう`, onclick: () => onFix(x) }, 'AIに直してもらう')));
  return h('div', { class: 'issues-box' },
    hidden ? h('p', {}, `直したほうがよい所が${items.length}件あります。どこかを書くと話の中身が分かってしまうので、伏せてあります。`) : h('ul', { class: 'issue-list' }, items.map((x) => h('li', {}, row(x)))),
    fix);
}

const KIND = { add: '増えた', edit: '変わった', cut: 'なくなった' };
/**
 * AIに直してもらった所の一覧。rev は手直しの控え { ask, fix }、undone は元に戻したところか、more はその前に残っている手直しの数、changes は app/workshop/changes.mjs の形（at が null なら、いまはもうない所）。
 * 参加者の見え方では、伏せてある所は「変わった」ことだけを書く。busy の間（AIが書いている間）は、戻せない。
 */
export function changesBox({ id, rev, undone, more, changes, maker, busy, onGo, onUndo, onRedo }) {
  const btn = (key, label, onclick) => h('button', { type: 'button', class: 'btn small', id: `${id}-${key}`, disabled: busy, onclick }, label);
  const asked = rev.ask ? h('p', { class: 'asked' }, `頼んだこと：${rev.ask}`) : null;
  const wait = busy ? h('p', { class: 'hint' }, 'AIが書き終わってから、元に戻せます。') : null;
  if (undone) {
    return h('div', { class: 'redline', id }, h('div', { class: 'block-head' }, h('h3', {}, '手直しの前に戻しました'), btn('redo', '手直しした版に戻す', onRedo)), asked,
      more ? h('div', { class: 'row-actions' }, btn('more', 'その前の手直しも元に戻す', onUndo)) : null, wait);
  }
  const shown = changes.filter((c) => maker || !c.hidden);
  const secret = changes.length - shown.length;
  const side = (label, text) => (text ? h('div', { class: 'side' }, h('b', {}, label), h('p', {}, text)) : null);
  return h('div', { class: 'redline', id },
    h('div', { class: 'block-head' }, h('h3', {}, rev.fix ? '点検で見つかった所を直してもらいました' : '手直しができました'), btn('undo', '元に戻す', onUndo)),
    asked, wait,
    h('ul', { class: 'change-list' }, shown.map((c) => h('li', {}, h('details', { open: shown.length <= 3 },
      h('summary', {}, h('span', { class: 'pill warn' }, KIND[c.kind]), c.label),
      h('div', { class: 'sides' }, c.before === c.after ? h('p', { class: 'hint' }, '条件や数字など、文には出ない部分が変わりました。') : [side('手直しの前', c.before), side('手直しのあと', c.after)]),
      c.kind === 'cut' || !c.at ? null : h('button', { type: 'button', class: 'btn small', onclick: () => onGo(c.at) }, 'その場所へ'))))),
    secret ? h('p', { class: 'hint' }, `${shown.length ? 'ほかに、' : ''}伏せてある所も${secret}か所変わりました。`) : null);
}

/** 画面の下に貼り付けておく、次にすることの帯。text は1行の知らせ、note は aiNote、field は1行の記入欄、buttons はボタンの列。 */
export const nextBar = (id, { text = '', error = false, note = null, field = null, buttons }) => h('div', { class: 'next-bar', id },
  text ? h('p', { class: error ? 'bad' : '', role: 'status' }, text) : null, note, field, h('div', { class: 'row-actions' }, buttons));

/** シナリオで起きている異変を、世界の一覧から1つか2つ選ぶ欄。異変のない世界では出さない。 */
export function incidentPicker(world, ids, { id: box = null, onChange }) {
  const list = incidentsOf(world);
  if (!list.length) return null;
  const full = ids.length >= MAX_INCIDENTS;
  return h('fieldset', { class: 'incident-pick field', id: box, tabindex: box ? -1 : null },
    h('legend', {}, `起きている異変（1つか${MAX_INCIDENTS}つ）`),
    h('div', { class: 'incident-opts' }, list.map((x) => {
      const on = ids.includes(x.id);
      const id = `inc-${x.id}`;
      // 残り1つは外せない。上限まで選んだら、どれかを外すまで足せない
      const cb = h('input', { type: 'checkbox', id, checked: on, disabled: on ? ids.length === 1 : full });
      cb.addEventListener('change', () => onChange(list.map((y) => y.id).filter((y) => (y === x.id ? cb.checked : ids.includes(y)))));
      return h('label', { class: `incident-opt${on ? ' on' : ''}`, for: id }, thumbImg(x.backgrounds?.[0]), h('span', { class: 'incident-name' }, cb, x.name), h('span', { class: 'hint' }, x.summary));
    })));
}

const SOURCE = { builtin: '公式', shared: '卓の世界' };
/** 自作か、公式か、卓で共有されたほかの人の世界かの印。 */
export const sourceTag = (src) => h('span', { class: `pill${SOURCE[src] ? '' : ' good'}` }, SOURCE[src] ?? '自作');
