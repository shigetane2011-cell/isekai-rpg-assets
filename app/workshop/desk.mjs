// 世界とシナリオの画面に共通の動き：一覧、いま開いているもの、下書き、AIの手直しと元に戻す、点検、保存。
//   開いているもの（item）: { key, base, source, data, dirty, past, ahead, stamp, print, peeked, named, renamed }
//     key: 一覧での目印（保存済みならそのid、新しい下書きなら 'draft_…'）　base: 保存済みの自作のid（まだなら null）
//     source: 'draft' | 'mine' | 'builtin' | 'shared'（卓で共有された、ほかの人の世界）。後の2つは読むだけ
//     dirty: 保存した中身と違うか（違うものは下書きの置き場に入っている）　stamp・print: 元にした保存の時刻と、その中身の指紋
//     past: AIの手直しの控え [{ ask, fix, before, after }]（新しいものが後ろ。before と after は変わった欄だけ）
//     ahead: 元に戻した手直し [{ rev, was, now }]（was は戻す前、now は戻したあとの、違う欄だけ）
//     peeked: 制作者として中身を見たか　named: 下書きを作ったときの名前の一覧　renamed: 前の名前がまだほかに残っているもの [[前, 新]]
import { $, h, askChoice, bringTo, notify, twoStepButton } from '../dom.mjs';
import { currentView } from '../nav.mjs';
import { makerSeen } from '../adapters/store.mjs';
import { thumbImg } from '../art.mjs';
import { freeId, stripMeta } from '../catalog.mjs';
import { draftShelf, makerView } from './drafts.mjs';
import { carry, differing, pair, printOf, same } from './merge.mjs';
import { allNames, renamed, renamer, rewrite } from './names.mjs';
import { askAi, aiNote, aiBox, block, changesBox, fieldId, issuesBox, nextBar, sourceTag } from './shared.mjs';

/** 点検で見つかった所を直してもらうときの頼み方。 */
const FIX = '「直すべき問題」に挙げた所だけを直す。ほかは変えない。';
/** 続けて元に戻せる手直しの数。 */
const STEPS = 5;
/** 同じ文の問題は1つにまとめる。 */
const once = (problems) => problems.filter((p, i) => problems.findIndex((q) => q.text === p.text) === i);

/**
 * cfg:
 *   kind 'world' | 'scenario'　ns 欄のidの頭文字　noun 画面での呼び名　fallback 題名がないときの呼び名　render() 描き直し
 *   list() 保存済みと公式の一覧　one(id) 1つ読む　lib() 保存先の保管庫　visible(下書き) いまの一覧に出すか
 *   check(item) 点検　adopt(返答, item) 編集用の形にする　revise(item, 頼みごと, 問題の列) 依頼文　changes(前, 後) 違いの列
 *   making() 作る欄 [[欄の名前, 作っているものの呼び名]]　emptyMode() 一覧が空のときに開く作る欄　wanted() はじめに開きたいもの　next(item) 保存したあとにできることのボタン
 *   cover(中身) 表紙の絵　meta(中身) 一覧の1行　picked(key) 一覧で選んだとき　tags() 表紙に足す印
 *   blockOf(at) 「直す場所」から項目の名前　readable(at) 参加者の見え方でも開ける場所か　handy(at, 制作者か) 自分で直せる欄があるか　lacking(空欄の列) 保存できないときの文　saved(保存したもの)
 *   named(中身) 名前の付いたものの一覧（names.mjs）　openNames 名前を参加者に見せてよいか　others その名前を使っているほかのもの { find(item, 置き換え) → 呼び名の列, fix(item, 置き換え) }
 */
export function makeDesk(cfg) {
  const shelf = draftShelf(cfg.kind);
  const running = new Map(); // key → AIが手直ししているもの
  const rest = new Map(); // key → 保存した中身と同じだが、手直しの控えが残っているもの
  const saving = new Set(); // いま保存しているもの
  const jobs = new Map(); // key（'gacha' などの作りかけの欄も）→ AIに頼んでいる仕事の覚え書き
  const d = { rows: [], mode: null, item: null, maker: false, edit: new Set(), fresh: false, error: '', asked: 0, flag: null, stale: '' };
  const { ns } = cfg;

  const nameOf = (data) => data?.title || cfg.fallback;
  const aiOf = (key) => {
    if (!jobs.has(key)) jobs.set(key, { key, text: '', busy: false, noteId: `${ns}-note-${key}`, rerender: render });
    return jobs.get(key);
  };
  const busy = (key) => !!jobs.get(key)?.busy;
  /** いま画面に出ているか（ほかの画面や、ほかのものを見ているなら false）。 */
  const here = (item) => currentView() === cfg.kind && d.mode === 'item' && d.item === item;
  /** 読むだけのもの（公式と、ほかの人の世界）か。 */
  const locked = (item = d.item) => !['mine', 'draft'].includes(item.source);
  const rowOf = (key) => d.rows.find((x) => x.id === key);

  function render() { shown = null; cfg.render(); paintFlag(); }
  function clear() { Object.assign(d, { maker: false, fresh: false, error: '', flag: null, stale: '' }); d.edit.clear(); }

  // ---------- 一覧 ----------

  async function refresh() { d.rows = await cfg.list(); }

  /** 一覧に出す行：下書き → 保存した自作 → 卓で共有された、ほかの人の世界 → 公式。 */
  function entries() {
    const own = new Set(d.rows.map((x) => x.id));
    const row = (key, x, extra) => ({ key, title: nameOf(x), cover: x.cover ?? cfg.cover(x), meta: cfg.meta(x), ...extra, busy: busy(key) });
    const from = (source) => d.rows.filter((x) => x.source === source);
    return [
      ...shelf.list().filter((x) => !own.has(x.key) && cfg.visible(x)).map((x) => row(x.key, x.data, { source: 'draft' })),
      ...from('mine').map((x) => { const kept = shelf.get(x.id); return row(x.id, kept?.data ?? x, { source: 'mine', changed: !!kept }); }),
      ...from('shared').map((x) => row(x.id, x, { source: 'shared' })),
      ...(d.mode === 'item' && d.item.source === 'shared' && !own.has(d.item.key) ? [row(d.item.key, d.item.data, { source: 'shared' })] : []),
      ...from('builtin').map((x) => row(x.id, x, { source: 'builtin' })),
    ];
  }

  /** 一覧の行。狭い画面では4つまで出し、残りは「すべて見る」で開く。 */
  function rowsView(list = entries()) {
    const on = (x) => d.mode === 'item' && d.item?.key === x.key;
    const making = cfg.making().filter(([mode]) => busy(mode) && d.mode !== mode);
    return h('div', { class: 'lib', id: `${ns}-lib` }, making.map(([mode, label]) => h('button', { type: 'button', class: 'btn making', onclick: () => goMode(mode) }, `${label}をAIが書いています`)),
      h('div', { class: `lib-rows${d.allRows ? ' all' : ''}` }, list.map((x, i) => h('button', {
      type: 'button', id: `${ns}-row-${x.key}`, class: `lib-row${on(x) ? ' selected' : ''}${i > 3 && !on(x) ? ' rest' : ''}`, 'aria-current': on(x) ? 'true' : null,
      onclick: async () => { if (await open(x.key)) { cfg.picked?.(x.key); render(); toEditor(); } },
    }, thumbImg(x.cover) ?? h('span', { class: 'thumb' }), h('span', { class: 'lib-text' }, h('b', {}, x.title), x.meta ? h('span', { class: 'meta' }, x.meta) : null,
      h('span', { class: 'lib-tags' }, x.source === 'draft' ? null : sourceTag(x.source), x.source === 'draft' || x.changed ? h('span', { class: 'pill warn' }, x.changed ? '未保存の変更' : '未保存') : null, x.busy ? h('span', { class: 'pill' }, 'AIが書いています') : null))))),
      list.length > 4 && !d.allRows ? h('button', { type: 'button', class: 'btn small rows-more', onclick: () => { d.allRows = true; render(); document.getElementById(`${ns}-row-${list[4].key}`)?.focus({ preventScroll: true }); } }, `すべて見る（${list.length}）`) : null);
  }

  /** 狭い画面では一覧の下に中身が出るので、そこまで送る。 */
  function toEditor() { if (matchMedia('(max-width: 960px)').matches) bringTo($(`#view-${cfg.kind} .ws-editor`)); }

  // ---------- 開く ----------

  const opened = (x) => { const data = stripMeta(x); return { key: x.id, base: x.source === 'mine' ? x.id : null, source: x.source, data, dirty: false, past: [], ahead: [], stamp: x.updatedAt, print: printOf(data) }; };
  /** 手直しの控えが残っているもの。別の端末で直されていたら使わない。 */
  function rested(key) {
    const x = rest.get(key);
    if (x && x.stamp === rowOf(key)?.updatedAt) return x;
    rest.delete(key);
    return null;
  }

  /** 保存済み・公式・下書きのどれかを開く。開けたら true。続けて別のものを開いたら、先のものは捨てる。 */
  async function open(key) {
    const n = ++d.asked;
    let item = running.get(key) ?? shelf.get(key) ?? rested(key);
    if (!item) {
      const x = await cfg.one(key);
      if (n !== d.asked || !x) return false;
      item = opened(x);
    }
    // 元にした版の時刻を持たない、前の版からの下書き。保存先のほうが新しければ、違う版から書いたものとみなす
    const at = rowOf(key)?.updatedAt;
    if (item.base && !item.stamp && at) item.stamp = at > (item.at ?? '') ? 'before' : at;
    if (d.mode === 'item' && d.item?.key === key) Object.assign(d, { fresh: false, stale: '' });
    else { clear(); d.maker = !locked(item) && makerView.has(key); }
    Object.assign(d, { mode: 'item', item });
    return true;
  }
  /** 画面を開いたとき、まだ何も選んでいなければ開くもの：書きかけ → wanted → 一覧の先頭。 */
  async function openFirst(wanted = null) {
    const list = entries();
    const first = list.find((x) => x.source === 'draft' || x.changed) ?? list.find((x) => x.key === wanted) ?? list[0];
    if (!first || !await open(first.key)) Object.assign(d, { mode: cfg.emptyMode?.() ?? null, item: null });
  }
  /** 作る欄（世界ガチャ・思いつき・新しいシナリオ）へ移る。 */
  function goMode(mode) { d.asked += 1; clear(); Object.assign(d, { mode, item: null }); render(); toEditor(); }

  /** 新しい下書きを作って置き場に入れる。 */
  function newDraft(data, extra = {}) {
    const item = { key: `draft_${Math.random().toString(36).slice(2, 10)}`, base: null, source: 'draft', data, dirty: true, past: [], ahead: [], named: structuredClone(cfg.named(data)), ...extra };
    shelf.put(item);
    return item;
  }
  /** 下書きを開いて、表紙から見せる。at を渡すと、その欄を開いて書き始められるようにする。 */
  function show(item, { maker = false, at = null } = {}) {
    d.asked += 1;
    clear();
    Object.assign(d, { mode: 'item', item, maker });
    makerView.set(item.key, maker);
    if (at) { reach(at); return; }
    render();
    const head = $(`#view-${cfg.kind} .ws-head`);
    bringTo(head);
    $('h2', head)?.focus({ preventScroll: true });
  }

  /** 作る欄からAIに書いてもらった下書き。まだその欄を見ていれば開き、離れていれば一覧に入れて知らせる。mode が null なら、いつも知らせるだけ。 */
  function deliver(item, mode, { where = `「${cfg.noun}」の一覧に`, maker = false } = {}) {
    return { message: '', show() {
      if (mode) aiOf(mode).text = '';
      const looking = !!mode && d.mode === mode;
      if (looking) show(item, { maker }); else { makerView.set(item.key, maker); render(); }
      if (!looking || currentView() !== cfg.kind) notify(`「${nameOf(item.data)}」の下書きができました。${where}、未保存の印つきで入れてあります。`);
      return true;
    } };
  }

  // ---------- 直す ----------

  /** 保存した中身と違うかを見て、下書きの置き場に入れるか外すかを決める。 */
  function settle(item = d.item) {
    const was = item.dirty;
    item.dirty = !item.base || printOf(item.data) !== item.print;
    rest.delete(item.key);
    if (item.dirty) shelf.put(item);
    else { shelf.remove(item.key); if (item.past.length || item.ahead.length) rest.set(item.key, item); }
    if (item === d.item) Object.assign(d, { fresh: false, error: '', stale: '' });
    return was !== item.dirty;
  }
  /** 書いている途中の描き直し：下の帯・点検・未保存の印だけを新しくする（記入欄には触らない）。 */
  function typed() {
    const turned = settle();
    $(`#${ns}-bar`)?.replaceWith(bar());
    $(`#${ns}-check`)?.replaceWith(checkBlock());
    if (turned) { $(`#${ns}-lib`)?.replaceWith(rowsView()); $(`#${ns}-tags`)?.replaceWith(tags()); $(`#${ns}-next`)?.replaceWith(nextRow()); }
    paintFlag();
  }
  /** 行の数が変わったなど、全体の描き直しが要る変更。 */
  function changed() { settle(); render(); }

  const problems = (item = d.item) => once(cfg.check(item).problems);
  const editing = (key) => !locked() && d.edit.has(key) && !busy(d.item.key);
  function toggle(key) { if (d.edit.has(key)) d.edit.delete(key); else d.edit.add(key); render(); }
  function setMaker(maker) {
    d.maker = maker;
    if (!locked()) makerView.set(d.item.key, maker);
    if (maker) {
      d.item.peeked = true; // まだ保存していないものは、保存したときに覚える
      if (d.item.source !== 'draft') makerSeen.add(d.item.data.id);
      if (d.item.dirty) shelf.put(d.item);
    }
    render();
  }
  /** 中身を一度でも見たことがあるか。 */
  const peeked = () => !!d.item.peeked || makerSeen.has(d.item.base ?? d.item.data.id);

  /** 直す場所を開いて、そこから書けるようにする。 */
  function reach(at) {
    if (!locked()) d.edit.add(cfg.blockOf(at));
    render();
    const field = document.getElementById(fieldId(ns, at));
    bringTo(field ?? document.getElementById(blockId(cfg.blockOf(at))), field ? 'center' : 'start');
    field?.focus({ preventScroll: true });
  }
  /** 点検で見つかった場所へ。直すまで、その欄に枠と、何が足りないかの文を付けておく。 */
  function goTo(at) { d.flag = at; reach(at); }
  function paintFlag() {
    const root = $(`#view-${cfg.kind}`);
    root.querySelectorAll('.flag-text').forEach((x) => x.remove());
    root.querySelectorAll('.flagged').forEach((x) => x.classList.remove('flagged'));
    root.querySelectorAll('[aria-invalid]').forEach((x) => { x.removeAttribute('aria-invalid'); x.removeAttribute('aria-describedby'); });
    const p = d.mode === 'item' && d.flag ? problems().find((x) => x.at === d.flag) : null;
    if (!p) return;
    const field = document.getElementById(fieldId(ns, p.at));
    const box = field?.closest('.field') ?? document.getElementById(blockId(cfg.blockOf(p.at)));
    if (!box) return;
    box.classList.add('flagged');
    const text = h('p', { class: 'flag-text', id: `${ns}-flag` }, `${p.text}。`);
    if (field) { box.prepend(text); field.setAttribute('aria-invalid', 'true'); field.setAttribute('aria-describedby', text.id); } else $('.block-head', box).after(text);
  }
  /** 手直しで変わった場所を、読む形のまま見せる。 */
  function look(at) {
    const card = document.getElementById(`${ns}c-${at.split('/').slice(0, 2).join('-')}`);
    bringTo(card ?? document.getElementById(blockId(cfg.blockOf(at))), card ? 'center' : 'start');
  }
  const blockId = (key) => `${ns}b-${key.replaceAll('/', '-')}`;

  /** 1つの項目（読む形と記入欄）。marks は手直しで変わった項目の名前の集まり。 */
  const part = (key, title, read, edit, extra = {}) => block({
    id: blockId(key), title, read, edit, open: editing(key), busy: busy(d.item.key), changed: marks().has(key), onEdit: locked() ? null : () => toggle(key), ...extra,
  });
  const tags = () => h('div', { class: 'cover-tags', id: `${ns}-tags` }, sourceTag(d.item.source), d.item.dirty ? h('span', { class: 'pill warn' }, d.item.base ? '未保存の変更' : '未保存') : null, cfg.tags?.());
  /** 次にできることのボタン。保存していないものがある間と、下の帯に同じものが出ている間は出さない。 */
  const nextRow = () => h('div', { class: 'row-actions', id: `${ns}-next`, hidden: d.item.dirty || d.fresh }, d.item.dirty || d.fresh ? null : cfg.next(d.item));

  // ---------- AIの手直し ----------

  let shown = null; // いま見せている違いの列 { of: どの手直しの, list }。描き直すたびに作り直す
  /** いちばん新しい手直しで変わった所。あとで行が増えたり減ったりしていても、いまの場所を指すようにする。 */
  function lastChanges() {
    const r = d.item?.ahead.length ? null : d.item?.past.at(-1);
    if (!r) return [];
    const now = (at) => {
      if (!at) return null; // はじめから、行き先の欄がない変更
      const [key, i, ...more] = at.split('/');
      const [a, b] = [r.after[key], d.item.data[key]];
      if (!/^\d+$/.test(i ?? '') || !Array.isArray(a) || !Array.isArray(b)) return at;
      const k = pair(a, b).get(Number(i));
      return k === undefined ? null : [key, k, ...more].join('/');
    };
    if (shown?.of !== r) shown = { of: r, list: cfg.changes(r.before, r.after).map((c) => ({ ...c, at: now(c.at) })) };
    return shown.list;
  }
  const marks = () => new Set(lastChanges().filter((c) => c.at && (d.maker || !c.hidden)).map((c) => cfg.blockOf(c.at)));
  /** 手直しで変わった1件ごとの印（'factions/2' など）。 */
  const changedAt = () => new Set(lastChanges().filter((c) => c.at).map((c) => c.at.split('/').slice(0, 2).join('/')));

  /** 点検で見つかった所を直してもらう。only を渡すと、その1件だけ。 */
  function fix(place, only = null) {
    const { item } = d;
    const ai = aiOf(item.key);
    const found = cfg.check(item).problems.filter((p) => !only || p.text === only.text).map((p) => p.raw);
    return askAi(ai, place, (signal, gm) => reviseRun(item, ai, FIX, found, true, signal, gm));
  }
  async function reviseRun(item, ai, text, found, fixing, signal, gm) {
    running.set(item.key, item);
    try {
      const raw = await gm.json(cfg.revise(item, text, found), { tier: 'default', signal });
      signal.throwIfAborted();
      const next = cfg.adopt(raw, item);
      if (!cfg.changes(item.data, next).length) return { message: '返ってきたものは、いまと同じでした。どこをどうしたいかを、もう少し具体的に書いて試してください。' };
      const [before, after] = differing(item.data, next);
      Object.assign(item, { data: next, past: [...item.past, { ask: fixing ? '' : text, fix: fixing, before, after }].slice(-STEPS), ahead: [] });
      ai.text = '';
      settle(item);
      if (item === d.item) d.edit.clear(); // まず読む形で、変わった所の印を見せる
      return { message: '', show() {
        if (!here(item)) { notify(`「${nameOf(next)}」の手直しができました。`); return true; }
        bringTo($(`#${ns}-changes`));
        return true;
      } };
    } finally { running.delete(item.key); }
  }

  /** from から to への違いを、いまの中身に重ねる。同じ所を手でも直していたら、どちらにするかを聞く。やめたら null。 */
  async function reapply(from, to, other) {
    const { data } = d.item;
    const [mine, all] = [carry(from, to, data, true), carry(from, to, data, false)];
    const hit = same(mine, all) ? [] : cfg.changes(mine, all);
    if (!hit.length) return mine;
    const names = hit.filter((c) => d.maker || !c.hidden).map((c) => c.label);
    const secret = hit.length - names.length;
    const pick = await askChoice({
      title: '同じ所を、自分でも直しています',
      body: ['手直しのあとに、次の所を自分でも書き換えています。', h('ul', { class: 'lost' }, [...names, secret ? `伏せてある所が${secret}か所` : null].filter(Boolean).map((x) => h('li', {}, x)))],
      options: [{ id: 'keep', label: '自分で直した所は残す', primary: true }, { id: 'all', label: other }],
    });
    return pick === 'keep' ? mine : pick === 'all' ? all : null;
  }
  async function undo() {
    const { item } = d;
    const rev = item.past.at(-1);
    const next = await reapply(rev.after, rev.before, 'その所も、手直しの前に戻す');
    if (!next) return;
    const [was, now] = differing(item.data, next);
    Object.assign(item, { data: next, past: item.past.slice(0, -1), ahead: [...item.ahead, { rev, was, now }] });
    changed();
  }
  async function redo() {
    const { item } = d;
    const step = item.ahead.at(-1);
    const next = await reapply(step.now, step.was, 'その所も、手直しした版にする');
    if (!next) return;
    Object.assign(item, { data: next, ahead: item.ahead.slice(0, -1), past: [...item.past, step.rev] });
    changed();
  }
  function changesView() {
    const { past, ahead, key } = d.item;
    const undone = ahead.at(-1)?.rev ?? null;
    if (!undone && !past.length) return null;
    return changesBox({ id: `${ns}-changes`, rev: undone ?? past.at(-1), undone: !!undone, more: undone ? past.length : past.length - 1, changes: lastChanges(), maker: d.maker, busy: busy(key), onGo: look, onUndo: undo, onRedo: redo });
  }

  const fixButton = (n, primary = false) => h('button', { type: 'button', class: `btn${primary ? ' primary' : ''}`, id: `${ns}-fix-${primary ? 'bar' : 'check'}`, onclick: () => fix(primary ? 'bar' : 'check') }, `AIに直してもらう（${n}件）`);

  /** 「AIに手直しを頼む」欄。 */
  function reviseBox(gm, placeholder) {
    const { item } = d;
    const ai = aiOf(item.key);
    return aiBox(ai, { id: `${ns}-revise`, title: 'AIに手直しを頼む', placeholder, button: '手直しする', gm,
      hint: '頼んだ所だけを直します。変わった所には印を付けます。気に入らなければ元に戻せて、自分で書いた分は残ります。',
      check: (text) => (text ? '' : '直したい所がまだ書かれていません。一言書いてから、もう一度押してください。'),
      run: (text, signal, writer) => reviseRun(item, ai, text, cfg.check(item).errors, false, signal, writer),
    });
  }

  /** 点検の欄。書き始めたばかりで空の欄は、問題として数えない。 */
  function checkBlock() {
    const list = problems().filter((p) => !p.blank);
    const ai = aiOf(d.item.key);
    return h('section', { class: 'ws-block', id: `${ns}-check` },
      h('div', { class: 'block-head' }, h('h3', {}, '点検', list.length ? h('span', { class: 'count num' }, `${list.length}件`) : null)),
      issuesBox(list, { onGo: goTo, onFix: (p) => fix('check', p), handy: (p) => cfg.handy(p.at, d.maker), busy: ai.busy, hidden: !d.maker && list.some((p) => !cfg.readable(p.at)),
        // まとめて頼むボタンは、保存していないものがある間は、下の帯に出ている
        fix: !list.length ? null : ai.busy ? aiNote(ai, 'check') : [d.item.dirty ? null : h('div', { class: 'row-actions' }, fixButton(list.length)), aiNote(ai, 'check')] }));
  }

  // ---------- 保存 ----------

  /** 画面の下の帯。保存していないもの・保存したばかりのもの・AIが直している間だけ出す。 */
  function bar() {
    const { item } = d;
    const ai = aiOf(item.key);
    const id = `${ns}-bar`;
    if (ai.busy) return ai.place === 'bar' ? nextBar(id, { note: aiNote(ai, 'bar'), buttons: [] }) : h('div', { id, hidden: true });
    const all = problems();
    const [blank, list] = [all.filter((p) => p.blank), all.filter((p) => !p.blank)];
    const note = aiNote(ai, 'bar');
    if (saving.has(item)) return nextBar(id, { text: '保存しています…', buttons: [] });
    if (item.dirty) {
      const last = item.ahead.length ? null : item.past.at(-1);
      const said = [blank.length ? cfg.lacking(blank) : item.base ? '保存していない変更があります。' : 'まだ保存していません。', list.length ? `直したほうがよい所が${list.length}件あります。` : last?.fix ? '見つかっていた問題はなくなりました。' : '', shelf.kept ? '' : 'この端末には取っておけないので、ページを閉じる前に保存してください。'].join('');
      return nextBar(id, { text: d.error || said, error: !!d.error, note, buttons: [
        list.length ? fixButton(list.length, true) : null, h('button', { type: 'button', class: `btn${list.length ? '' : ' primary'}`, id: `${ns}-save`, onclick: save }, list.length ? 'このまま保存する' : '保存する'),
        twoStepButton(item.base ? '変更を捨てる' : '下書きを捨てる', '本当に捨てる', discard, 'btn')] });
    }
    if (d.fresh && d.stale) {
      return nextBar(id, { text: d.error || `保存しました。${d.stale}`, error: !!d.error, buttons: [
        h('button', { type: 'button', class: 'btn primary', id: `${ns}-rename`, onclick: fixNames }, '新しい名前に置き換える'),
        h('button', { type: 'button', class: 'btn', onclick: () => { item.renamed = []; d.stale = ''; render(); } }, 'そのままにする')] });
    }
    if (d.fresh) return nextBar(id, { text: '保存しました。', buttons: cfg.next(item) });
    return d.error || note ? nextBar(id, { text: d.error, error: !!d.error, note, buttons: [] }) : h('div', { id, hidden: true });
  }
  const paintBar = () => $(`#${ns}-bar`)?.replaceWith(bar());

  /** 元にした版のあとに、別の端末などで保存し直されているか。at は保存先にある版の時刻。 */
  const behind = (item, at) => !!item.base && !!at && at !== item.stamp;
  /** 下書きを開いたとき、保存先のほうが新しければ、どちらを使うかを選んでもらう。 */
  function behindBox() {
    const { item } = d;
    const at = rowOf(item.key)?.updatedAt;
    if (!item.dirty || busy(item.key) || !behind(item, at)) return null;
    const btn = (act, label, onclick) => h('button', { type: 'button', class: 'btn small', 'data-do': act, onclick }, label);
    return h('div', { class: 'redline', id: `${ns}-behind` }, h('h3', {}, '別の端末で、あとから保存し直されています'),
      h('p', {}, 'いま開いているのは、その前に書き始めた下書きです。保存されているほうを開いても、この下書きは写しとして一覧に残ります。'),
      h('div', { class: 'row-actions' }, btn('theirs', '保存されているほうを開く', () => takeSaved(item)), btn('mine', 'この下書きを使う', () => { item.stamp = at; settle(item); render(); })));
  }
  /** 下書きを写しとして残し、保存されているほうを開く。 */
  async function takeSaved(item) {
    shelf.remove(item.key);
    newDraft({ ...item.data, id: `${item.data.id}_copy`, title: `${nameOf(item.data)}（書きかけ）` }, { peeked: item.peeked });
    await open(item.base);
    render();
    toTop();
  }

  async function save() {
    const { item } = d;
    if (saving.has(item)) return;
    const blank = problems().filter((p) => p.blank);
    if (blank.length) { goTo(blank[0].at); d.error = cfg.lacking(blank); paintBar(); return; }
    saving.add(item);
    d.error = '';
    paintBar();
    try {
      const old = item.base ? await cfg.one(item.base) : null;
      const pick = !behind(item, old?.updatedAt) ? 'mine' : await askChoice({
        title: `「${nameOf(item.data)}」は、別の端末で変更されています`,
        body: ['この下書きを書き始めたあとに、保存し直されています。上書きすると、別の端末で書いた分は消えます。', '保存されているほうを開いても、この下書きは写しとして一覧に残ります。'],
        options: [{ id: 'theirs', label: '保存されているほうを開く', primary: true }, { id: 'mine', label: 'この内容で上書きする', danger: true }],
      });
      if (pick === 'mine') await store(item, old ? cfg.named(old) : item.named);
      else if (pick) { await refresh(); await takeSaved(item); }
    } catch (e) {
      const why = `保存できませんでした：${e.message ?? e.code ?? e}`;
      if (d.item === item) d.error = why; else notify(`「${nameOf(item.data)}」を${why}`, true);
    }
    saving.delete(item);
    render();
  }

  /** 保存先に書き、開いているものを保存済みの形にする。待つ間に書いた分は、未保存の変更として残す。names は、前の名前の一覧。 */
  async function store(item, names = null) {
    const sent = JSON.stringify(item.data);
    const data = JSON.parse(sent);
    data.id = item.base ?? await freeId(cfg.kind, data.id || cfg.kind);
    const saved = await cfg.lib().save(data);
    const { key } = item;
    const more = JSON.stringify(item.data) !== sent;
    const kept = stripMeta(saved);
    shelf.remove(key);
    if (key !== saved.id) { // 下書きの目印から、保存したものの目印へ
      for (const m of [jobs, running]) if (m.has(key)) { m.set(saved.id, m.get(key)); m.delete(key); }
      makerView.set(saved.id, makerView.has(key));
      makerView.set(key, false);
    }
    Object.assign(item, { key: saved.id, base: saved.id, source: 'mine', stamp: saved.updatedAt, print: printOf(kept), named: null });
    if (more) item.data.id = saved.id; else Object.assign(item, { data: kept, past: [], ahead: [] });
    if (!busy(item.key)) aiOf(item.key).message = '';
    if (item.peeked) makerSeen.add(saved.id);
    const step = new Map(names ? renamed(names, cfg.named(item.data)) : []);
    item.renamed = [...(item.renamed ?? []).map(([a, b]) => [a, step.get(b) ?? b]), ...step].filter(([a, b], i, all) => a !== b && all.findIndex(([x]) => x === a) === i);
    await refresh();
    settle(item);
    if (d.item !== item) { notify(`「${nameOf(item.data)}」を保存しました。`); return; }
    if (item.dirty) notify('保存しました。待つ間に書いた分は、まだ保存していません。');
    else Object.assign(d, { fresh: true, stale: await leftover(item) });
    await cfg.saved?.(item);
  }

  const renamerOf = (item) => renamer(item.renamed, allNames(cfg.named(item.data)));
  /** 名前を変えたあと、前の名前がほかの文に残っていれば、それを知らせる文。なければ空。 */
  async function leftover(item) {
    if (!item.renamed.length) return '';
    const change = renamerOf(item);
    const places = [rewrite(item.data, change) !== item.data ? `この${cfg.noun}のほかの文` : null, ...await cfg.others?.find(item, change) ?? []].filter(Boolean);
    if (!places.length) { item.renamed = []; return ''; }
    return cfg.openNames || d.maker ? `前の名前${item.renamed.map(([a]) => `「${a}」`).join('')}が、${places.join('と、')}に残っています。` : '人物や場所の名前が変わりましたが、前の名前のままの文が残っています。';
  }
  async function fixNames() {
    const { item } = d;
    const change = renamerOf(item);
    saving.add(item);
    paintBar();
    try {
      await cfg.others?.fix(item, change);
      item.renamed = [];
      item.data = rewrite(item.data, change);
      await store(item);
    } catch (e) { d.error = `置き換えられませんでした：${e.message ?? e.code ?? e}`; }
    saving.delete(item);
    render();
  }

  /** 保存していない変更を捨てる。保存済みのものは保存した中身に戻り、新しい下書きは消える。 */
  async function discard() {
    const { item } = d;
    shelf.remove(item.key);
    drop(item.key);
    if (item.base && await open(item.base)) notify('保存してある中身に戻しました。'); else { makerView.set(item.key, false); d.item = null; d.mode = null; await openFirst(cfg.wanted()); notify('下書きを捨てました。'); }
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
    data.title = `${nameOf(data)}（写し）`;
    show(newDraft(data, { peeked: peeked() }), { maker });
  }
  /** 写しを作るボタン。読むだけのものでは、直すための入口になる。 */
  const copyButton = () => h('button', { type: 'button', class: 'btn small', id: `${ns}-copy`, disabled: busy(d.item.key), onclick: duplicate }, locked() ? '写しを作って直す' : '写しを作る');

  async function remove() {
    const { item } = d;
    try {
      await cfg.lib().remove(item.base);
      shelf.remove(item.key);
      rest.delete(item.key);
      makerView.set(item.key, false);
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

  const dump = () => ({ drafts: shelf.dump(), rest: [...rest.values()], mode: d.mode, key: d.item?.key ?? null, maker: d.maker, edit: [...d.edit], asks: [...jobs].filter(([, ai]) => ai.text).map(([key, ai]) => [key, ai.text]) });
  let kept = null;
  function restore(saved) {
    if (saved?.draft && saved.dirty && !saved.mode) { // 下書きを1つだけ持っていた、もっと前の版から
      const base = saved.selected?.source === 'mine' ? saved.selected.id : null;
      const item = newDraft(stripMeta(saved.draft), { peeked: saved.peeked, ...(base ? { key: base, base, source: 'mine' } : {}) });
      kept = { mode: 'item', key: item.key, maker: saved.maker, edit: [] };
    }
    if (!saved?.mode) return;
    shelf.absorb(saved.drafts);
    for (const x of saved.rest ?? []) rest.set(x.key, x);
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

  return { d, shelf, aiOf, busy, locked, peeked, refresh, entries, rowsView, open, openFirst, goMode, newDraft, show, reach, deliver, typed, changed, setMaker, part, tags, nextRow, changedAt, changesView, behindBox, reviseBox, checkBlock, bar, copyButton, remove, nameOf, render, dump, restore, resume };
}
