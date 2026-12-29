// 世界とシナリオの画面に共通の動き：一覧、いま開いているもの、下書き、AIの手直しと元に戻す、保存。
//   開いているもの（item）: { key, base, source, data, dirty, rev, peeked }
//     key: 一覧での目印（保存済みならそのid、新しい下書きなら 'draft_…'）　base: 保存済みの自作のid（まだなら null）　source: 'draft' | 'mine' | 'builtin'
//     dirty: 保存していない変更があるか（あるものは下書きの置き場に入っている）　rev: 直前のAIの手直し { ask, fix, before, clean, undone, later }　peeked: 制作者として中身を見たか
import { $, h, bringTo, notify, twoStepButton } from '../dom.mjs';
import { currentView } from '../nav.mjs';
import { makerSeen } from '../adapters/store.mjs';
import { thumbImg } from '../art.mjs';
import { freeId, stripMeta } from '../catalog.mjs';
import { draftShelf } from './drafts.mjs';
import { askAi, aiNote, aiBox, block, changesBox, fieldId, issuesBox, nextBar, sourceTag } from './shared.mjs';

/** 点検で見つかった所を直してもらうときの頼み方。 */
const FIX = '「直すべき問題」に挙げた所だけを直す。ほかは変えない。';
/** 同じ文の問題は1つにまとめる。 */
const once = (problems) => problems.filter((p, i) => problems.findIndex((q) => q.text === p.text) === i);

/**
 * cfg:
 *   kind 'world' | 'scenario'　ns 欄のidの頭文字　noun 画面での呼び名　fallback 題名がないときの呼び名　render() 描き直し
 *   list() 保存済みと公式の一覧　one(id) 1つ読む　lib() 保存先の保管庫　visible(下書き) いまの一覧に出すか
 *   check(item) 点検　adopt(返答, item) 編集用の形にする　revise(item, 頼みごと, 問題の列) 依頼文　changes(前, 後) 違いの列
 *   modes { 作る欄の名前: 作っているものの呼び名 }　emptyMode 一覧が空のときに開く作る欄　wanted() はじめに開きたいもの　next(item) 保存したあとにできることのボタン
 *   cover(中身) 表紙の絵　meta(中身) 一覧の1行　picked(key) 一覧で選んだとき　carry(item) 写しに引き継ぐもの
 *   blockOf(at) 「直す場所」から項目の名前　readable(at) 参加者の見え方でも開ける場所か　lacking(空欄の列) 保存できないときの文　saved(保存したもの)
 */
export function makeDesk(cfg) {
  const shelf = draftShelf(cfg.kind);
  const running = new Map(); // key → AIが手直ししているもの
  const jobs = new Map(); // key（'gacha' などの作りかけの欄も）→ AIに頼んでいる仕事の覚え書き
  const d = { rows: [], mode: null, item: null, maker: false, edit: new Set(), fresh: false, error: '', asked: 0, saving: false };
  const { ns, render } = cfg;

  const nameOf = (data) => data?.title || cfg.fallback;
  const aiOf = (key) => {
    if (!jobs.has(key)) jobs.set(key, { key, text: '', busy: false, noteId: `${ns}-note-${key}`, rerender: render });
    return jobs.get(key);
  };
  const busy = (key) => !!jobs.get(key)?.busy;
  /** いま画面に出ているか（ほかの画面や、ほかのものを見ているなら false）。 */
  const here = (item) => currentView() === cfg.kind && d.mode === 'item' && d.item === item;

  function clear() { Object.assign(d, { maker: false, fresh: false, error: '' }); d.edit.clear(); }

  // ---------- 一覧 ----------

  async function refresh() { d.rows = await cfg.list(); }

  /** 一覧に出す行：下書き → 保存した自作 → 公式。 */
  function entries() {
    const mine = d.rows.filter((x) => x.source !== 'builtin');
    const own = new Set(mine.map((x) => x.id));
    const row = (key, x, extra) => ({ key, title: nameOf(x), cover: x.cover ?? cfg.cover(x), meta: cfg.meta(x), ...extra, busy: busy(key) });
    return [
      ...shelf.list().filter((x) => !own.has(x.key) && cfg.visible(x)).map((x) => row(x.key, x.data, { source: 'draft' })),
      ...mine.map((x) => { const kept = shelf.get(x.id); return row(x.id, kept?.data ?? x, { source: 'mine', changed: !!kept }); }),
      ...d.rows.filter((x) => x.source === 'builtin').map((x) => row(x.id, x, { source: 'builtin' })),
    ];
  }

  /** 一覧の行。狭い画面では4つまで出し、残りは「すべて見る」で開く。 */
  function rowsView(list = entries()) {
    const on = (x) => d.mode === 'item' && d.item?.key === x.key;
    const making = Object.entries(cfg.modes).filter(([mode]) => busy(mode) && d.mode !== mode);
    return [making.map(([mode, label]) => h('button', { type: 'button', class: 'btn making', onclick: () => goMode(mode) }, `${label}をAIが書いています`)),
      h('div', { class: `lib-rows${d.allRows ? ' all' : ''}` }, list.map((x, i) => h('button', {
      type: 'button', id: `${ns}-row-${x.key}`, class: `lib-row${on(x) ? ' selected' : ''}${i > 3 && !on(x) ? ' rest' : ''}`, 'aria-current': on(x) ? 'true' : null,
      onclick: async () => { if (await open(x.key)) { cfg.picked?.(x.key); render(); toEditor(); } },
    }, thumbImg(x.cover) ?? h('span', { class: 'thumb' }), h('span', { class: 'lib-text' }, h('b', {}, x.title), x.meta ? h('span', { class: 'meta' }, x.meta) : null,
      h('span', { class: 'lib-tags' }, x.source === 'draft' ? null : sourceTag(x.source), x.source === 'draft' || x.changed ? h('span', { class: 'pill warn' }, x.changed ? '未保存の変更' : '未保存') : null, x.busy ? h('span', { class: 'pill' }, 'AIが書いています') : null))))),
      list.length > 4 && !d.allRows ? h('button', { type: 'button', class: 'btn small rows-more', onclick: () => { d.allRows = true; render(); document.getElementById(`${ns}-row-${list[4].key}`)?.focus({ preventScroll: true }); } }, `すべて見る（${list.length}）`) : null];
  }

  /** 狭い画面では一覧の下に中身が出るので、そこまで送る。 */
  function toEditor() { if (matchMedia('(max-width: 960px)').matches) bringTo($(`#view-${cfg.kind} .ws-editor`)); }

  // ---------- 開く ----------

  /** 保存済み・公式・下書きのどれかを開く。開けたら true。続けて別のものを開いたら、先のものは捨てる。 */
  async function open(key) {
    const n = ++d.asked;
    let item = running.get(key) ?? shelf.get(key);
    if (!item) {
      const x = await cfg.one(key);
      if (n !== d.asked) return false;
      if (!x) return false;
      item = { key, base: x.source === 'builtin' ? null : x.id, source: x.source === 'builtin' ? 'builtin' : 'mine', data: stripMeta(x), dirty: false, rev: null };
    }
    const again = d.mode === 'item' && d.item?.key === key;
    if (again) d.fresh = false; else clear();
    Object.assign(d, { mode: 'item', item });
    return true;
  }
  /** 画面を開いたとき、まだ何も選んでいなければ開くもの：書きかけ → wanted → 一覧の先頭。 */
  async function openFirst(wanted = null) {
    const list = entries();
    const first = list.find((x) => x.source === 'draft' || x.changed) ?? list.find((x) => x.key === wanted) ?? list[0];
    if (!first || !await open(first.key)) Object.assign(d, { mode: cfg.emptyMode ?? null, item: null });
  }
  /** 作る欄（世界ガチャ・思いつき・新しいシナリオ）へ移る。 */
  function goMode(mode) { d.asked += 1; clear(); Object.assign(d, { mode, item: null }); render(); toEditor(); }

  /** 新しい下書きを作って置き場に入れる。show なら開いて、表紙から見せる。 */
  function newDraft(data, extra = {}) {
    const item = { key: `draft_${Math.random().toString(36).slice(2, 10)}`, base: null, source: 'draft', data, dirty: true, rev: null, ...extra };
    shelf.put(item);
    return item;
  }
  function show(item, { maker = false, edit = [] } = {}) {
    d.asked += 1;
    clear();
    Object.assign(d, { mode: 'item', item, maker });
    edit.forEach((k) => d.edit.add(k));
    render();
    const head = $(`#view-${cfg.kind} .ws-head`);
    bringTo(head);
    $('h2', head)?.focus({ preventScroll: true });
  }

  /** 作る欄からAIに書いてもらった下書き。まだその欄を見ていれば開き、離れていれば一覧に入れて知らせる。 */
  function deliver(item, mode, { where = `「${cfg.noun}」の一覧に`, ...opts } = {}) {
    return { message: '', show() {
      aiOf(mode).text = '';
      const looking = d.mode === mode;
      if (looking) show(item, opts); else render();
      if (!looking || currentView() !== cfg.kind) notify(`「${nameOf(item.data)}」の下書きができました。${where}、未保存の印つきで入れてあります。`);
      return true;
    } };
  }

  // ---------- 直す ----------

  function touch(item = d.item) {
    Object.assign(item, { dirty: true });
    if (item === d.item) Object.assign(d, { fresh: false, error: '' });
    shelf.put(item);
  }
  /** 書いている途中の描き直し：下の帯と点検だけを新しくする（記入欄には触らない）。 */
  function typed() {
    touch();
    $(`#${ns}-bar`)?.replaceWith(bar());
    $(`#${ns}-check`)?.replaceWith(checkBlock());
  }
  /** 行の数が変わったなど、全体の描き直しが要る変更。 */
  function changed() { touch(); render(); }

  const problems = (item = d.item) => once(cfg.check(item).problems);
  const editing = (key) => d.item.source !== 'builtin' && d.edit.has(key) && !busy(d.item.key);
  function toggle(key) { if (d.edit.has(key)) d.edit.delete(key); else d.edit.add(key); render(); }
  function setMaker(maker) {
    d.maker = maker;
    if (maker) {
      d.item.peeked = true; // まだ保存していないものは、保存したときに覚える
      if (d.item.source !== 'draft') makerSeen.add(d.item.data.id);
      if (d.item.dirty) shelf.put(d.item);
    }
    render();
  }

  /** 直す場所を開いて、そこへ移る。 */
  function goTo(at) {
    if (d.item.source !== 'builtin') d.edit.add(cfg.blockOf(at));
    render();
    const field = document.getElementById(fieldId(ns, at));
    bringTo(field ?? document.getElementById(blockId(cfg.blockOf(at))), field ? 'center' : 'start');
    field?.focus({ preventScroll: true });
  }
  /** 手直しで変わった場所を、読む形のまま見せる。 */
  function look(at) {
    const card = document.getElementById(`${ns}c-${at.split('/').slice(0, 2).join('-')}`);
    bringTo(card ?? document.getElementById(blockId(cfg.blockOf(at))), card ? 'center' : 'start');
  }
  const blockId = (key) => `${ns}b-${key.replaceAll('/', '-')}`;

  /** 1つの項目（読む形と記入欄）。marks は手直しで変わった項目の名前の集まり。 */
  const part = (key, title, read, edit, extra = {}) => block({
    id: blockId(key), title, read, edit, open: editing(key), busy: busy(d.item.key), changed: marks().has(key), onEdit: d.item.source === 'builtin' ? null : () => toggle(key), ...extra,
  });

  // ---------- AIの手直し ----------

  let memo = {};
  function lastChanges() {
    const r = d.item?.rev;
    if (!r || r.undone) return [];
    if (memo.of !== r.after) memo = { of: r.after, list: cfg.changes(r.before, r.after) };
    return memo.list;
  }
  const marks = () => new Set(lastChanges().filter((c) => d.maker || !c.hidden).map((c) => cfg.blockOf(c.at)));
  /** 手直しで変わった1件ごとの印（'factions/2' など）。 */
  const changedAt = () => new Set(lastChanges().map((c) => c.at.split('/').slice(0, 2).join('/')));

  function revise(text, place, fix = false) {
    const item = d.item;
    const ai = aiOf(item.key);
    return askAi(ai, place, (signal, gm) => reviseRun(item, ai, text, fix, signal, gm));
  }
  async function reviseRun(item, ai, text, fix, signal, gm) {
    running.set(item.key, item);
    try {
      const before = structuredClone(item.data);
      const raw = await gm.json(cfg.revise(item, fix ? FIX : text, cfg.check(item).errors), { tier: 'default', signal });
      signal.throwIfAborted();
      const next = cfg.adopt(raw, item);
      if (!cfg.changes(before, next).length) return { message: '返ってきたものは、いまと同じでした。どこをどうしたいかを、もう少し具体的に書いて試してください。' };
      Object.assign(item, { data: next, rev: { ask: fix ? '' : text, fix, before, after: structuredClone(next), clean: !item.dirty } });
      ai.text = '';
      touch(item);
      if (item === d.item) d.edit.clear(); // まず読む形で、変わった所の印を見せる
      return { message: '', show() {
        if (!here(item)) { notify(`「${nameOf(next)}」の手直しができました。`); return true; }
        bringTo($(`#${ns}-changes`));
        return true;
      } };
    } finally { running.delete(item.key); }
  }
  function undo() {
    const { item } = d;
    const r = item.rev;
    Object.assign(r, { later: item.data, undone: true });
    item.data = structuredClone(r.before);
    if (r.clean) { item.dirty = false; shelf.remove(item.key); } else touch();
    render();
  }
  function redo() {
    const { item } = d;
    item.data = item.rev.later;
    Object.assign(item.rev, { undone: false, after: structuredClone(item.data), later: null });
    changed();
  }
  const changesView = () => (d.item.rev ? changesBox({ id: `${ns}-changes`, rev: d.item.rev, changes: lastChanges(), maker: d.maker, onGo: look, onUndo: undo, onRedo: redo }) : null);

  const fixButton = (n, primary = false) => h('button', { type: 'button', class: `btn${primary ? ' primary' : ''}`, id: `${ns}-fix-${primary ? 'bar' : 'check'}`, onclick: () => revise('', primary ? 'bar' : 'check', true) }, `AIに直してもらう（${n}件）`);

  /** 「AIに手直しを頼む」欄。 */
  function reviseBox(gm, placeholder) {
    const { item } = d;
    const ai = aiOf(item.key);
    return aiBox(ai, { id: `${ns}-revise`, title: 'AIに手直しを頼む', placeholder, button: '手直しする', gm,
      hint: '頼んだ所だけを直します。変わった所は印を付けて見せるので、気に入らなければ元に戻せます。',
      check: (text) => (text ? '' : '直したい所がまだ書かれていません。一言書いてから、もう一度押してください。'),
      run: (text, signal, writer) => reviseRun(item, ai, text, false, signal, writer),
    });
  }

  /** 点検の欄。書き始めたばかりで空の欄は、問題として数えない。 */
  function checkBlock() {
    const list = problems().filter((p) => !p.blank);
    const ai = aiOf(d.item.key);
    return h('section', { class: 'ws-block', id: `${ns}-check` },
      h('div', { class: 'block-head' }, h('h3', {}, '点検', list.length ? h('span', { class: 'count num' }, `${list.length}件`) : null)),
      issuesBox(list, { onGo: goTo, hidden: !d.maker && list.some((p) => !cfg.readable(p.at)), fix: !list.length ? null : ai.busy ? aiNote(ai, 'check') : [h('div', { class: 'row-actions' }, fixButton(list.length)), aiNote(ai, 'check')] }));
  }

  // ---------- 保存 ----------

  /** 画面の下の帯。保存していないもの・保存したばかりのもの・AIが直している間だけ出す。 */
  function bar() {
    const { item } = d;
    const ai = aiOf(item.key);
    const id = `${ns}-bar`;
    if (ai.busy) return ai.place === 'bar' ? nextBar(id, { note: aiNote(ai, 'bar'), buttons: [] }) : h('div', { id, hidden: true });
    const list = problems().filter((p) => !p.blank);
    const note = aiNote(ai, 'bar');
    const save_ = (label, primary) => h('button', { type: 'button', class: `btn${primary ? ' primary' : ''}`, id: `${ns}-save`, disabled: d.saving, onclick: save }, label);
    if (item.dirty) {
      const said = [item.base ? '保存していない変更があります。' : 'まだ保存していません。', list.length ? `直したほうがよい所が${list.length}件あります。` : item.rev?.fix && !item.rev.undone ? '見つかっていた問題はなくなりました。' : '', shelf.kept ? '' : 'この端末には取っておけないので、ページを閉じる前に保存してください。'].join('');
      return nextBar(id, { text: d.error || said, error: !!d.error, note, buttons: [
        list.length ? fixButton(list.length, true) : null, save_(list.length ? 'このまま保存する' : '保存する', !list.length),
        twoStepButton(item.base ? '変更を捨てる' : '下書きを捨てる', '本当に捨てる', discard, 'btn')] });
    }
    if (d.fresh) return nextBar(id, { text: '保存しました。', buttons: cfg.next(item, true) });
    return d.error || note ? nextBar(id, { text: d.error, error: !!d.error, note, buttons: [] }) : h('div', { id, hidden: true });
  }

  async function save() {
    const { item } = d;
    if (d.saving) return;
    const blank = problems().filter((p) => p.blank);
    if (blank.length) { goTo(blank[0].at); d.error = cfg.lacking(blank); $(`#${ns}-bar`).replaceWith(bar()); return; }
    d.saving = true;
    try {
      const data = stripMeta(item.data);
      data.id = item.base ?? await freeId(cfg.kind, data.id || cfg.kind);
      const saved = await cfg.lib().save(data);
      shelf.remove(item.key);
      jobs.delete(item.key);
      if (item.peeked) makerSeen.add(saved.id);
      await refresh();
      Object.assign(d, { mode: 'item', error: '', fresh: true, item: { ...item, key: saved.id, base: saved.id, source: 'mine', data: stripMeta(saved), dirty: false, rev: null } });
      await cfg.saved?.(d.item);
    } catch (e) {
      d.error = `保存できませんでした：${e.message ?? e.code ?? e}`;
    }
    d.saving = false;
    render();
  }

  /** 保存していない変更を捨てる。保存済みのものは保存した中身に戻り、新しい下書きは消える。 */
  async function discard() {
    const { item } = d;
    shelf.remove(item.key);
    drop(item.key);
    if (item.base && await open(item.base)) notify('保存してある中身に戻しました。'); else { d.item = null; d.mode = null; await openFirst(cfg.wanted()); notify('下書きを捨てました。'); }
    render();
    toTop();
  }
  /** その仕事をAIに頼んでいたら、止めて忘れる。 */
  function drop(key) {
    const ai = jobs.get(key);
    if (ai) { ai.dropped = true; ai.ctl?.abort(); jobs.delete(key); }
  }
  const toTop = () => bringTo($(`#view-${cfg.kind} .ws-editor`));

  /** 写しを下書きとして作り、開く。 */
  function duplicate() {
    const { item, maker } = d;
    const data = structuredClone(item.data);
    data.id = `${data.id || cfg.kind}_copy`;
    data.title = `${nameOf(data)}（複製）`;
    show(newDraft(data, { peeked: item.peeked || makerSeen.has(item.base ?? item.data.id), ...(cfg.carry?.(item) ?? {}) }), { maker });
  }

  async function remove() {
    const { item } = d;
    try {
      await cfg.lib().remove(item.base);
      shelf.remove(item.key);
      drop(item.key);
      await refresh();
      Object.assign(d, { mode: null, item: null });
      await openFirst(cfg.wanted());
      notify(`「${nameOf(item.data)}」を削除しました。`);
    } catch (e) {
      d.error = `削除できませんでした：${e.message ?? e.code ?? e}`;
    }
    render();
    toTop();
  }

  // ---------- 新しい版のページへの引き継ぎ ----------

  const dump = () => ({ drafts: shelf.dump(), mode: d.mode, key: d.item?.key ?? null, maker: d.maker, edit: [...d.edit], asks: [...jobs].filter(([, ai]) => ai.text).map(([key, ai]) => [key, ai.text]) });
  let kept = null;
  function restore(saved) {
    if (!saved?.mode) return;
    shelf.absorb(saved.drafts);
    for (const [key, text] of saved.asks ?? []) aiOf(key).text = text;
    kept = saved;
  }
  /** 引き継いだものがあれば、それを開いて true。 */
  async function resume() {
    if (!kept) return false;
    const { mode, key, maker, edit } = kept;
    kept = null;
    if (mode !== 'item') { d.mode = mode; return true; }
    if (!await open(key)) return false;
    d.maker = maker;
    edit.forEach((k) => d.edit.add(k));
    return true;
  }

  return { d, shelf, aiOf, busy, refresh, entries, rowsView, open, openFirst, goMode, newDraft, show, deliver, typed, changed, setMaker, part, changedAt, changesView, reviseBox, checkBlock, bar, duplicate, remove, nameOf, dump, restore, resume };
}
