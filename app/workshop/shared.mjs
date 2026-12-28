// ワールド工房・シナリオ工房で共通の部品。
import { h, twoStepButton, ensureSeen, waitLine } from '../dom.mjs';
import { readyGm } from '../adapters/gm.mjs';
import { thumbImg } from '../art.mjs';
import { MAX_INCIDENTS, incidentsOf } from '../../engine/incident.mjs';

/**
 * いまの立場の帯。工房は、はじめは「参加者として」の見え方（秘密は伏せる）で開き、確かめたときだけ「制作者として」に切り替わる。
 * what は伏せているものの名前、onSwitch(maker) は切り替え。
 */
export function roleBar(maker, what, onSwitch) {
  return h('div', { class: `role-bar${maker ? ' maker' : ''}` },
    h('p', {}, h('b', {}, maker ? '制作者として見ています' : '参加者として見ています'),
      maker ? `${what}がすべて見えています。自分も参加者として遊ぶなら、読まずに戻してください。` : `${what}は伏せてあります。GMのAIには渡るので、このまま遊べます。`),
    maker ? h('button', { type: 'button', class: 'btn small', onclick: () => onSwitch(false) }, '参加者の見え方に戻す')
      : twoStepButton('制作者として中身を見る', '本当に見る（ネタバレします）', () => onSwitch(true), 'btn small'));
}

/** 読むだけのときの表示。空の欄は出さない。 */
const readText = (label, text) => (String(text ?? '').trim() ? h('div', { class: 'read' }, h('h4', {}, label), h('p', {}, text)) : null);

/** 狭い画面では一覧の下に編集欄が出るので、そこまで送る。 */
export function toEditor(viewId) {
  if (matchMedia('(max-width: 960px)').matches) document.querySelector(`#${viewId} .ws-editor`)?.scrollIntoView({ block: 'start' });
}

/** 1行の記入欄。obj[key] を直接書き換え、変更のたびに onChange を呼ぶ。 */
export function textField(obj, key, label, { readonly = false, placeholder = '', max = 200, onChange, hint } = {}) {
  if (readonly) return readText(label, obj[key]);
  const id = `wf-${key}-${Math.random().toString(36).slice(2, 7)}`;
  const input = h('input', { id, value: obj[key] ?? '', placeholder, maxlength: max, disabled: readonly, autocomplete: 'off' });
  input.addEventListener('input', () => { obj[key] = input.value; onChange?.(); });
  return h('div', { class: 'field' }, h('label', { for: id }, label), input, hint ? h('p', { class: 'hint' }, hint) : null);
}

/** 複数行の記入欄。 */
export function textArea(obj, key, label, { readonly = false, placeholder = '', max = 2000, rows = 3, onChange, hint } = {}) {
  if (readonly) return readText(label, obj[key]);
  const id = `wa-${key}-${Math.random().toString(36).slice(2, 7)}`;
  const ta = h('textarea', { id, placeholder, maxlength: max, disabled: readonly, rows });
  ta.value = obj[key] ?? '';
  ta.addEventListener('input', () => { obj[key] = ta.value; onChange?.(); });
  return h('div', { class: 'field' }, h('label', { for: id }, label), ta, hint ? h('p', { class: 'hint' }, hint) : null);
}

/**
 * 行を足し引きできる一覧。fields は [{ key, label, wide? }]。行の追加・削除の後は onStructure（描き直し）を呼ぶ。
 */
export function listEditor(arr, fields, { readonly = false, addLabel = '行を足す', onChange, onStructure, makeRow = () => ({}) } = {}) {
  if (readonly) {
    return h('dl', { class: 'read-list' }, arr.map((row) => h('div', {}, h('dt', {}, row[fields[0].key]),
      ...fields.slice(1).filter((f) => row[f.key]).map((f) => h('dd', {}, f.wide ? row[f.key] : [h('span', { class: 'meta' }, `${f.label}：`), row[f.key]])))));
  }
  const rows = arr.map((row, i) => h('div', { class: 'row-edit' },
    ...fields.map((f) => {
      const input = h(f.wide ? 'textarea' : 'input', { 'aria-label': f.label, placeholder: f.label, disabled: readonly, rows: f.wide ? 2 : undefined, class: f.wide ? 'wide' : '' });
      input.value = row[f.key] ?? '';
      input.addEventListener('input', () => { row[f.key] = input.value; onChange?.(); });
      return input;
    }),
    readonly ? null : h('button', { type: 'button', class: 'btn small', 'aria-label': 'この行を消す', onclick: () => { arr.splice(i, 1); onStructure?.(); } }, '消す')));
  return h('div', { class: 'list-edit' },
    rows.length ? rows : h('p', { class: 'hint' }, 'まだありません。'),
    readonly ? null : h('button', { type: 'button', class: 'btn small', onclick: () => { arr.push(makeRow()); onStructure?.(); } }, addLabel));
}

/** 点検結果の表示。 */
export function issuesBox(result) {
  if (!result) return null;
  const items = result.errors.length
    ? result.errors.map((e) => h('li', { class: 'error' }, e))
    : [h('li', { class: 'ok' }, '形式上の問題はありません')];
  return h('div', { class: 'issues-box' },
    h('h3', {}, `点検（${result.errors.length ? `問題 ${result.errors.length}件` : '問題なし'}）`),
    ...(result.notes ?? []).map((n) => h('p', { class: 'hint' }, n)),
    h('ul', { class: 'issues' }, items));
}

/**
 * 「AIに頼む」欄。mode は 'draft'（構想から下書き）か 'revise'（指示で手直し）。
 * run(text, signal, gm) は Promise を返す。結果の反映は呼び出し側が行う。optional なら、何も書かなくても頼める。
 * ボタンは考え中のほかは無効にしない。空欄のときやAIを使えないときは、押したらすぐ下に理由を出す。
 */
export function aiBox(state, { title, placeholder, buttonLabel, gm, run, extra = null, hint, optional = false }) {
  const id = `ai-${Math.random().toString(36).slice(2, 7)}`;
  const noteId = state.noteId ??= `${id}-note`;
  const ta = h('textarea', { id, rows: 3, maxlength: 1500, placeholder, disabled: state.busy });
  ta.value = state.text ?? '';
  const usual = gm && !gm.available ? gm.reason : hint;
  const note = h('p', { id: noteId, class: `hint${state.message && state.isError ? ' status error' : ''}` }, state.message || usual);
  ta.addEventListener('input', () => {
    state.text = ta.value;
    if (state.empty) { Object.assign(state, { empty: false, message: '', isError: false }); note.className = 'hint'; note.textContent = usual; }
  });
  const go = async () => {
    if (state.busy) return;
    if (!optional && !ta.value.trim()) {
      Object.assign(state, { empty: true, message: '上の欄が空です。作りたいものや直したいところを一言書いてから、もう一度押してください。', isError: true });
      note.className = 'hint status error';
      note.textContent = state.message;
      ta.focus();
      ensureSeen(note, true);
      return;
    }
    const ctl = new AbortController();
    Object.assign(state, { busy: true, since: Date.now(), ctl, message: '', isError: false, empty: false });
    state.rerender?.();
    try {
      const msg = await run(ta.value.trim(), ctl.signal, await readyGm(ctl.signal));
      Object.assign(state, { busy: false, ctl: null, message: msg ?? '', isError: false });
    } catch (e) {
      const stopped = ctl.signal.aborted;
      Object.assign(state, { busy: false, ctl: null, message: stopped ? '中止しました。' : e instanceof TypeError ? '返ってきた内容を読み取れませんでした。もう一度押してください。' : e.message ?? String(e), isError: !stopped });
      if (state.dropped) return; // 別のものへ移って捨てられた依頼は、何も知らせない
    }
    state.rerender?.();
    ensureSeen(document.getElementById(noteId), state.isError, state.message);
  };
  return h('div', { class: 'ai-box' },
    h('label', { for: id, class: 'act-label' }, title),
    ta,
    extra,
    h('div', { class: 'row-actions' },
      h('button', { type: 'button', class: 'btn primary', disabled: state.busy, onclick: go }, state.busy ? '考えています…' : buttonLabel),
      state.busy ? h('button', { type: 'button', class: 'btn', onclick: () => state.ctl?.abort() }, '中止') : null),
    state.busy ? waitLine(state.since ?? Date.now(), '考えています…1〜3分かかることがあります。') : note);
}

/** JSONを直接編集する欄（上級者向け）。適用で onApply(obj) を呼ぶ。 */
export function jsonEditor(value, { label, readonly = false, onApply }) {
  const id = `js-${Math.random().toString(36).slice(2, 7)}`;
  const ta = h('textarea', { id, rows: 14, spellcheck: false, class: 'json-edit', disabled: readonly });
  ta.value = JSON.stringify(value, null, 2);
  const msg = h('p', { class: 'hint' });
  return h('details', { class: 'json' },
    h('summary', {}, label),
    h('div', { class: 'field', style: 'margin-top:8px' }, h('label', { for: id }, 'JSON'), ta),
    readonly ? null : h('div', { class: 'row-actions' },
      h('button', { type: 'button', class: 'btn small', onclick: () => {
        try { onApply(JSON.parse(ta.value)); } catch (e) { msg.textContent = e instanceof SyntaxError ? `JSONの形になっていません（${e.message}）` : `反映できませんでした：${e.message}`; msg.className = 'hint status error'; ensureSeen(msg, true); }
      } }, 'この内容を反映する')),
    msg);
}

/** シナリオで起きている異変を、世界の一覧から1つか2つ選ぶ欄。異変のない世界では出さない。 */
export function incidentPicker(world, ids, { readonly = false, onChange } = {}) {
  const list = incidentsOf(world);
  if (!list.length) return null;
  if (readonly) return h('div', { class: 'read' }, h('h4', {}, '起きている異変'), h('div', { class: 'filters' }, list.filter((x) => ids.includes(x.id)).map((x) => h('span', { class: 'pill' }, x.name))));
  const full = ids.length >= MAX_INCIDENTS;
  return h('fieldset', { class: 'incident-pick' },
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

/** 自作か組み込みかの印。 */
export const sourceTag = (src) => h('span', { class: `pill ${src === 'mine' ? 'good' : ''}` }, src === 'mine' ? '自作' : '組み込み');
