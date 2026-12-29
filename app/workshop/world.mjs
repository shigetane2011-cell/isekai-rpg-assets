// ワールド工房：世界の設定を作る・直す。はじめは参加者の見え方で開き、制作者に切り替えると世界の秘密が見える。
import { h, $, twoStepButton } from '../dom.mjs';
import { loadRules } from '../rules-loader.mjs';
import { createStore, makerSeen } from '../adapters/store.mjs';
import { createGm } from '../adapters/gm.mjs';
import { buildRules } from '../../engine/points.mjs';
import { checkRuleData, checkWorld, worldExtension } from '../../engine/validate.mjs';
import { listWorlds, getWorld, freeId, stripMeta, worldGacha, backgrounds as loadBackgrounds } from '../catalog.mjs';
import { textField, textArea, listEditor, issuesBox, aiBox, jsonEditor, sourceTag, toEditor, roleBar } from './shared.mjs';
import { buildWorldPrompt } from './prompts.mjs';
import { blankGacha, gachaPanel } from './gacha.mjs';
import { setBackdrop } from '../hero.mjs';
import { thumbImg, PAGE_ART } from '../art.mjs';
import { describeDraw, validDraw } from '../../engine/gacha.mjs';
import { fitIncidents, incidentsOf } from '../../engine/incident.mjs';

const st = {
  ready: false, data: null, ctx: null, bgs: null, store: null, gm: null,
  list: [], selected: null, draft: null, dirty: false, msg: '',
  ai: { text: '', busy: false },
  template: null, gacha: blankGacha(), maker: false, peeked: false, openIncidents: new Set(), // maker：制作者の見え方か　peeked：開いてから一度でも秘密を見たか
};
const root = () => $('#view-world');

function blankWorld() {
  return {
    formatVersion: 1, id: '', version: '0.1.0', title: '', summary: '', genre: '', tone: '', technology: '', magic: '',
    reincarnation: { arrivals: true, allowedOrigins: ['native', 'reborn', 'transferred', 'summoned', 'possessed', 'other'], fromWorlds: '', commonKnowledge: '' },
    currency: '銀貨', regions: [], factions: [], peoples: [], religion: '', history: '', glossary: [],
    gmGuide: '', secrets: '', backgrounds: [], startingPoints: 120, ruleExtensions: {}, ruleRestrictions: {},
  };
}

/** 書きかけの世界と、引いたガチャを引き継ぐ（ページの新しい版が届いたとき）。 */
export const worldState = () => (st.dirty || st.gacha.draw ? { selected: st.selected, draft: st.draft, dirty: st.dirty, gacha: st.gacha, maker: st.maker, peeked: st.peeked } : null);
export function restoreWorld(saved) {
  if (saved) Object.assign(st, saved);
}

export async function showWorld() {
  if (!st.ready) {
    root().replaceChildren(h('p', { class: 'hint' }, '読み込み中…'));
    let loaded;
    try { loaded = await Promise.all([loadRules(), loadBackgrounds(), createStore(), createGm(), worldGacha()]); } catch (e) {
      root().replaceChildren(h('p', { class: 'status error' }, `読み込めませんでした。ページを読み込み直してください。（${e.message ?? e}）`));
      return;
    }
    const [{ data }, bgs, store, gm, template] = loaded;
    Object.assign(st, { data, bgs, store, gm, template, ctx: checkRuleData(data, bgs).ctx, ready: true });
    // 抽選表が変わったら、前の版のページで引いた結果はもう読めない
    if (st.gacha.draw && !validDraw(template, st.gacha.draw)) st.gacha.draw = null;
    if (!template.types.some((t) => t.id === st.gacha.typeId)) st.gacha.typeId = '';
    st.ai.rerender = render;
  }
  await refreshList();
  if (!st.draft && !st.selected && st.list[0]) await select(st.list[0].id);
  render();
}

async function refreshList() {
  st.list = await listWorlds().catch(() => []);
}

/** 考え中のAIを止めて、欄を空に戻す。別のワールドへ移った後に、前の結果で上書きされないようにする。 */
function resetAi() {
  st.ai.dropped = true;
  st.ai.ctl?.abort();
  st.ai = { text: '', busy: false, rerender: render };
  Object.assign(st, { maker: false, peeked: false }); // 別の世界を、うっかり制作者の見え方で開かない
}

function setMaker(maker) {
  st.maker = maker;
  if (maker) { st.peeked = true; makerSeen.add(st.draft?.id); }
  render();
}

/** 新しく作り始める。source は 'new'（構想や白紙から）か 'gacha'（世界ガチャから）。 */
function startNew(source) {
  resetAi();
  Object.assign(st, { selected: { id: null, source }, draft: source === 'new' ? blankWorld() : null, dirty: false, msg: '' });
  render();
  toEditor('view-world');
}

/** ほかの画面から「世界を作る」で来たとき。世界ガチャの欄を開く。go('world') のあとに呼ぶ。 */
export const newWorld = () => startNew('gacha');

async function select(id) {
  const w = await getWorld(id);
  st.selected = w ? { id: w.id, source: w.source } : null;
  st.draft = w ? stripMeta(w) : null;
  st.dirty = false;
  st.msg = '';
  resetAi();
}

const readonly = () => st.selected?.source === 'builtin';

function validation() {
  if (!st.draft) return null;
  return checkWorld(st.ctx, st.draft);
}

function changed() {
  st.dirty = true;
  const box = $('#world-issues');
  if (box) box.replaceChildren(issuesBox(validation()) ?? '');
}

function renderList() {
  const items = st.list.map((w) => h('button', {
    type: 'button', class: `lib-row${st.selected?.id === w.id ? ' selected' : ''}`,
    onclick: async () => { await select(w.id); render(); toEditor('view-world'); },
  }, thumbImg(w.cover), h('span', { class: 'lib-text' }, h('b', {}, w.title || '（無題）'), h('span', { class: 'meta' }, w.genre ?? ''), sourceTag(w.source))));
  return h('section', { class: 'sheet ws-list' }, h('div', { class: 'sec' },
    h('h2', {}, 'ワールド'),
    h('div', { class: 'lib-rows' }, items),
    h('button', { type: 'button', class: 'btn primary', id: 'btn-gacha', onclick: () => startNew('gacha') }, '世界ガチャで作る'),
    h('button', { type: 'button', class: 'btn', onclick: () => startNew('new') }, '構想や白紙から作る')));
}

/** AIが返したワールドを、抜けた欄を補って編集用の形にする。 */
function adopt(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('AIの返答を読めませんでした。もう一度試してください。');
  const blank = blankWorld();
  const w = { ...blank, ...raw, reincarnation: { ...blank.reincarnation, ...(raw.reincarnation ?? {}) } };
  // 異変のない世界なら、空の欄は持たせない
  if (Array.isArray(w.incidents) && !w.incidents.length) delete w.incidents;
  if (w.defaultIncident && !incidentsOf(w).some((x) => x.id === w.defaultIncident)) delete w.defaultIncident;
  return w;
}

function draftMessage() {
  const n = validation().errors.length;
  return n ? `下書きができました。点検で問題が ${n}件 見つかりました。直してから保存してください（「手直しを頼む」で「点検の問題を直して」と頼めます）。` : '下書きができました。内容を確かめて保存してください。';
}

function renderGacha() {
  const g = st.gacha;
  const ai = aiBox(st.ai, {
    title: '足したい希望があれば（なくてもよい）',
    placeholder: '例：海の上の町を舞台にしたい。暗すぎないように',
    buttonLabel: 'この設定で世界を書いてもらう',
    gm: st.gm,
    optional: true,
    hint: '名前・地域・勢力・歴史・秘密まで、AIがまとめて書きます。同じ設定でも、文章は毎回変わります。',
    run: async (text, signal, gm) => {
      const draw = structuredClone(g.draw);
      const { type, items, incidents } = describeDraw(st.template, draw);
      const rules = buildRules(st.data);
      const raw = await gm.json(buildWorldPrompt(st.data, rules, st.bgs, { pitch: text, gacha: { template: st.template, draw } }), { tier: 'default', signal });
      signal.throwIfAborted();
      const w = adopt(raw);
      delete w.incidents;
      if (incidents.length) w.incidents = fitIncidents(raw.incidents, incidents);
      // 選べる転生の型は抽選表で決まっているので、AIの返答ではなく表の値を使う
      Object.assign(w.reincarnation, { arrivals: type.arrivals, allowedOrigins: st.data.origins.origins.map((o) => o.id).filter((id) => type.allowedOrigins.includes(id)) });
      w.gacha = { seed: draw.seed, type: type.name, items: items.map((i) => ({ label: i.label, name: i.name, secret: i.secret })), hidden: g.hide };
      Object.assign(st, { draft: w, selected: { id: null, source: 'new' }, dirty: true });
      st.ai.text = '';
      st.maker = st.peeked = !g.hide; // 秘密の要素を見ながら引いたなら、もう制作者の立場
      return draftMessage();
    },
  });
  return gachaPanel(st.template, g, { render, ai, busy: st.ai.busy });
}

function renderEditor() {
  if (st.selected?.source === 'gacha') return renderGacha();
  const w = st.draft;
  if (!w) return h('section', { class: 'sheet' }, h('div', { class: 'sec' }, h('p', { class: 'hint' }, '左の一覧から選ぶか、新しいワールドを作ってください。')));
  const ro = readonly();
  const isNew = st.selected?.source === 'new' && !w.title;
  const re = w.reincarnation ??= {};
  const rerender = () => { st.dirty = true; render(); };

  const originChecks = st.data.origins.origins.map((o) => {
    const cb = h('input', { type: 'checkbox', id: `wo-${o.id}`, checked: (re.allowedOrigins ?? []).includes(o.id), disabled: ro });
    cb.addEventListener('change', () => {
      const set = new Set(re.allowedOrigins ?? []);
      if (cb.checked) set.add(o.id); else set.delete(o.id);
      re.allowedOrigins = st.data.origins.origins.map((x) => x.id).filter((x) => set.has(x));
      changed();
    });
    return h('label', { class: 'check', for: `wo-${o.id}` }, cb, o.name);
  });
  const arrivals = h('input', { type: 'checkbox', id: 'w-arrivals', checked: re.arrivals !== false, disabled: ro });
  arrivals.addEventListener('change', () => { re.arrivals = arrivals.checked; if (!arrivals.checked) re.allowedOrigins = (re.allowedOrigins ?? []).filter((x) => !st.ctx.arrivalIds.has(x)); if (!re.allowedOrigins?.length) re.allowedOrigins = ['native']; rerender(); });
  const bgChecks = st.bgs.backgrounds.map((b) => {
    const cb = h('input', { type: 'checkbox', id: `wb-${b.id}`, checked: (w.backgrounds ?? []).includes(b.id), disabled: ro });
    cb.addEventListener('change', () => {
      // 先頭は世界の表紙になるので、いまの並びは崩さない
      w.backgrounds = (w.backgrounds ?? []).filter((x) => x !== b.id);
      if (cb.checked) w.backgrounds.push(b.id);
      cb.closest('.art-pick').classList.toggle('on', cb.checked);
      changed();
    });
    return h('label', { class: `art-pick${cb.checked ? ' on' : ''}`, for: `wb-${b.id}` }, thumbImg(b.id), h('span', {}, cb, b.label));
  });

  const rules = buildRules(st.data, worldExtension(w));
  const aiDraft = aiBox(st.ai, {
    title: isNew ? 'AIに下書きを作ってもらう（構想をひとことで）' : 'AIに手直しを頼む（日本語の指示で）',
    placeholder: isNew ? '例：魔法が電気の代わりになっている大正時代風の帝都。異世界から勇者や魔王が転生してくる' : '例：勢力をひとつ増やして、転生者を狩る秘密結社にする',
    buttonLabel: isNew ? '下書きを作る' : '手直しする',
    gm: st.gm,
    hint: isNew ? '書いた構想から、世界の設定一式を下書きします。下書きは保存するまで残りません。' : '指示に関係ない部分は変えずに、手直しした版を作ります。気に入らなければ保存せずに選び直せば元に戻ります。',
    run: async (text, signal, gm) => {
      const v = validation();
      const raw = await gm.json(buildWorldPrompt(st.data, rules, st.bgs, { pitch: text, current: isNew ? null : w, errors: isNew ? [] : v.errors }), { tier: 'default', signal });
      signal.throwIfAborted();
      const next = adopt(raw);
      if (!isNew && w.id) next.id = w.id;
      // 手直しの返答から異変の欄がまるごと抜けていたら、消したのではなく書き漏らしとみなす
      if (!isNew && raw.incidents === undefined && w.incidents) next.incidents = w.incidents;
      if (w.gacha) next.gacha = w.gacha;
      st.draft = next;
      st.dirty = true;
      st.ai.text = '';
      return draftMessage();
    },
  });

  const actions = ro
    ? [h('button', { type: 'button', class: 'btn primary', onclick: duplicate }, '複製して編集する'),
      h('span', { class: 'hint' }, '組み込みのワールドは直接は変えられません。複製すると自作として編集できます。')]
    : [h('button', { type: 'button', class: 'btn primary', onclick: save }, '保存'),
      st.selected?.source === 'mine' ? h('button', { type: 'button', class: 'btn', onclick: duplicate }, '複製') : null,
      st.selected?.source === 'mine' ? twoStepButton('削除', '本当に削除', remove, 'btn') : null,
      st.dirty ? h('span', { class: 'hint' }, '未保存の変更があります') : null];

  return h('section', { class: 'sheet ws-editor' },
    h('div', { class: 'sec' },
      h('div', { class: 'ws-head' }, h('h2', {}, w.title || '（無題のワールド）'), sourceTag(st.selected?.source === 'builtin' ? 'builtin' : 'mine')),
      roleBar(st.maker, '世界の秘密とGMへの指示', setMaker),
      w.gacha ? h('p', { class: 'hint' }, `世界ガチャのシード値「${w.gacha.seed}」から（${w.gacha.type}）`) : null,
      st.msg ? h('p', { class: 'status' }, st.msg) : null,
      h('div', { class: 'row-actions' }, actions),
      ro ? null : aiDraft),
    h('div', { class: 'sec' },
      h('h3', {}, '基本'),
      textField(w, 'title', '世界の名前', { readonly: ro, onChange: changed }),
      textArea(w, 'summary', '紹介（参加者に見せる）', { readonly: ro, rows: 3, onChange: changed }),
      h('div', { class: 'two-col' },
        textField(w, 'genre', 'ジャンル', { readonly: ro, placeholder: '例：剣と魔法の中世風／現代日本', onChange: changed }),
        textField(w, 'currency', '通貨', { readonly: ro, onChange: changed })),
      textArea(w, 'tone', '雰囲気と描写の方針', { readonly: ro, rows: 2, onChange: changed }),
      h('div', { class: 'two-col' },
        textArea(w, 'technology', '技術の水準', { readonly: ro, rows: 3, onChange: changed }),
        textArea(w, 'magic', '魔法・超常', { readonly: ro, rows: 3, onChange: changed }))),
    h('div', { class: 'sec' },
      h('h3', {}, '転生者'),
      ro ? null : h('label', { class: 'check', for: 'w-arrivals' }, arrivals, 'この世界には、別の世界から人が来る（転生・転移・召喚など）'),
      ro ? readChips('キャラクター作成で選べる転生の型', st.data.origins.origins.filter((o) => re.allowedOrigins?.includes(o.id)).map((o) => o.name))
        : [h('p', { class: 'hint' }, 'キャラクター作成で選べる転生の型'), h('div', { class: 'filters' }, originChecks)],
      textArea(re, 'fromWorlds', '転生者はどこから来るか', { readonly: ro, rows: 2, placeholder: '例：地球の現代日本から／剣と魔法の異世界から', onChange: changed }),
      textArea(re, 'commonKnowledge', 'この世界で転生者はどう見られているか', { readonly: ro, rows: 2, onChange: changed })),
    h('div', { class: 'sec' },
      h('h3', {}, '地域'),
      listEditor(w.regions ??= [], [{ key: 'name', label: '名前' }, { key: 'description', label: '説明', wide: true }], { readonly: ro, addLabel: '地域を足す', onChange: changed, onStructure: rerender }),
      h('h3', {}, '勢力'),
      listEditor(w.factions ??= [], [{ key: 'name', label: '名前' }, { key: 'description', label: '説明', wide: true }, { key: 'stance', label: '転生者への態度' }], { readonly: ro, addLabel: '勢力を足す', onChange: changed, onStructure: rerender }),
      h('h3', {}, '種族・民'),
      listEditor(w.peoples ??= [], [{ key: 'name', label: '名前' }, { key: 'description', label: '説明', wide: true }], { readonly: ro, addLabel: '種族を足す', onChange: changed, onStructure: rerender }),
      h('h3', {}, '用語集'),
      listEditor(w.glossary ??= [], [{ key: 'term', label: '用語' }, { key: 'meaning', label: '意味', wide: true }], { readonly: ro, addLabel: '用語を足す', onChange: changed, onStructure: rerender }),
      h('div', { class: 'two-col' },
        textArea(w, 'religion', '信仰', { readonly: ro, rows: 3, onChange: changed }),
        textArea(w, 'history', '歴史', { readonly: ro, rows: 3, onChange: changed }))),
    incidentSection(w, ro, rerender),
    !st.maker ? null
      : h('div', { class: 'sec gm-only' },
        h('h3', {}, 'GMだけが知ること（参加者には見せない）'),
        w.gacha ? h('p', { class: 'hint' }, `世界ガチャで引いた設定：${w.gacha.type}／${w.gacha.items.map((i) => `${i.label}「${i.name}」`).join('、')}`) : null,
        textArea(w, 'gmGuide', 'GMへの指示', { readonly: ro, rows: 3, onChange: changed }),
        textArea(w, 'secrets', '世界の秘密', { readonly: ro, rows: 3, onChange: changed })),
    h('div', { class: 'sec' },
      h('h3', {}, '場面の絵'),
      h('div', { class: 'art-picks' }, bgChecks),
      jsonEditor({ ruleExtensions: w.ruleExtensions ?? {}, ruleRestrictions: w.ruleRestrictions ?? {} }, {
        label: 'ルールの追加・制限（上級者向け）', readonly: ro,
        onApply: (obj) => { w.ruleExtensions = obj.ruleExtensions ?? {}; w.ruleRestrictions = obj.ruleRestrictions ?? {}; rerender(); },
      }),
      h('p', { class: 'hint' }, `この世界だけの技能 ${(w.ruleExtensions?.skills ?? []).length}・装備 ${(w.ruleExtensions?.equipment ?? []).length}、使えなくした装備 ${(w.ruleRestrictions?.equipment ?? []).length}`),
      h('div', { id: 'world-issues' }, ro ? null : issuesBox(validation()))));
}

/** 異変の欄。異変のない組み込みの世界では出さない。 */
function incidentSection(w, ro, rerender) {
  const list = incidentsOf(w);
  if (ro && !list.length) return null;
  const names = (ids) => st.data.origins.origins.filter((o) => ids?.includes(o.id)).map((o) => o.name);
  const cards = list.map((x) => {
    const open = h('details', { class: 'incident-more', open: st.openIncidents.has(x) },
      h('summary', {}, ro ? 'くわしく' : '中身を直す'),
      h('div', { class: 'incident-body' },
        ro ? null : textField(x, 'name', '異変の名前', { onChange: changed }),
        ro ? null : textArea(x, 'summary', '何が起きたか（参加者に見せる）', { rows: 2, onChange: changed }),
        textArea(x, 'magic', '力の現れ方', { readonly: ro, rows: 2, onChange: changed }),
        textArea(x, 'fromWorlds', '別の世界から来る者', { readonly: ro, rows: 2, onChange: changed }),
        textArea(x, 'commonKnowledge', '世間の受け止め方', { readonly: ro, rows: 2, onChange: changed }),
        ro ? readChips('主役になりやすい転生の型', names(x.origins))
          : [h('p', { class: 'hint' }, '主役になりやすい転生の型（ほかの型でも遊べます）'), h('div', { class: 'filters' }, originToggles(w, x))],
        ro && !x.factions?.length ? null : [h('h4', {}, 'この異変で動く勢力'),
          listEditor(ro ? x.factions : x.factions ??= [], [{ key: 'name', label: '名前' }, { key: 'description', label: '説明', wide: true }, { key: 'stance', label: '異変に関わった者への態度' }], { readonly: ro, addLabel: '勢力を足す', onChange: changed, onStructure: rerender })],
        ro && !x.glossary?.length ? null : [h('h4', {}, '用語'),
          listEditor(ro ? x.glossary : x.glossary ??= [], [{ key: 'term', label: '用語' }, { key: 'meaning', label: '意味', wide: true }], { readonly: ro, addLabel: '用語を足す', onChange: changed, onStructure: rerender })],
        !st.maker ? null : h('div', { class: 'incident-gm' },
          textArea(x, 'gmGuide', 'GMへの指示（参加者には見せない）', { readonly: ro, rows: 2, onChange: changed }),
          textArea(x, 'secrets', 'この異変の真相（参加者には見せない）', { readonly: ro, rows: 2, onChange: changed })),
        ro ? null : h('button', { type: 'button', class: 'btn small', onclick: () => { w.incidents = list.filter((y) => y !== x); if (w.defaultIncident === x.id) delete w.defaultIncident; if (!w.incidents.length) delete w.incidents; rerender(); } }, 'この異変を消す')));
    open.addEventListener('toggle', () => { if (open.open) st.openIncidents.add(x); else st.openIncidents.delete(x); });
    return h('div', { class: 'incident-card' }, thumbImg(x.backgrounds?.[0]),
      h('div', { class: 'incident-text' }, h('b', {}, x.name || '（名前なし）'), h('p', {}, x.summary)), open);
  });
  return h('div', { class: 'sec' },
    h('h3', {}, '異変'),
    h('p', { class: 'hint' }, list.length ? 'この世界の日常に入り込む出来事です。どれが起きているかは、シナリオごとに1つか2つ選びます。'
      : '見慣れた日常に非日常が入り込む世界なら、起こりうる出来事をここに分けて書いておくと、シナリオごとに選べます。もとから不思議な世界なら、空のままで構いません。'),
    list.length ? h('div', { class: 'incidents' }, cards) : null,
    ro ? null : h('button', { type: 'button', class: 'btn small', onclick: () => {
      let n = list.length + 1;
      while (list.some((x) => x.id === `incident_${n}`)) n++;
      const x = { id: `incident_${n}`, name: '', summary: '', magic: '', fromWorlds: '', commonKnowledge: '', origins: [], factions: [], glossary: [], gmGuide: '', secrets: '' };
      w.incidents = [...list, x];
      st.openIncidents.add(x);
      rerender();
    } }, '異変を足す'));
}

function originToggles(w, x) {
  return st.data.origins.origins.filter((o) => w.reincarnation?.allowedOrigins?.includes(o.id)).map((o) => {
    const id = `wi-${x.id}-${o.id}`;
    const cb = h('input', { type: 'checkbox', id, checked: (x.origins ?? []).includes(o.id) });
    cb.addEventListener('change', () => { x.origins = cb.checked ? [...(x.origins ?? []), o.id] : x.origins.filter((y) => y !== o.id); changed(); });
    return h('label', { class: 'check', for: id }, cb, o.name);
  });
}

const readChips = (label, names) => h('div', { class: 'read' }, h('h4', {}, label), h('div', { class: 'filters' }, names.map((n) => h('span', { class: 'pill' }, n))));

function render() {
  if (!st.ready) return;
  setBackdrop('world', st.selected?.source === 'gacha' ? PAGE_ART.fate ?? PAGE_ART.world : PAGE_ART.world);
  root().replaceChildren(h('div', { class: 'workshop' }, renderList(), renderEditor()));
}

async function save() {
  const w = st.draft;
  try {
    if (st.selected?.source !== 'mine' || !w.id) w.id = await freeId('world', w.id || w.title || 'world');
    const v = validation();
    const { maker, peeked } = st;
    const saved = await st.store.worlds.save(stripMeta(w));
    await refreshList();
    await select(saved.id);
    if (peeked) makerSeen.add(saved.id);
    if (maker) setMaker(true);
    st.msg = v.errors.length ? `保存しました。点検の問題が ${v.errors.length}件 残っています（キャラクター作成やシナリオで不具合が出ることがあります）。` : '保存しました。';
  } catch (e) {
    st.msg = `保存できませんでした：${e.message ?? e.code ?? e}`;
  }
  render();
}

async function duplicate() {
  const w = structuredClone(st.draft);
  const { maker } = st;
  const seen = st.peeked || makerSeen.has(w.id);
  w.id = await freeId('world', `${w.id || 'world'}_copy`);
  w.title = `${w.title}（複製）`;
  try {
    const saved = await st.store.worlds.save(stripMeta(w));
    await refreshList();
    await select(saved.id);
    if (seen) makerSeen.add(saved.id);
    if (maker) setMaker(true);
    st.msg = '複製しました。自作として編集できます。';
  } catch (e) {
    st.msg = `複製できませんでした：${e.message ?? e.code ?? e}`;
  }
  render();
}

async function remove() {
  try {
    await st.store.worlds.remove(st.selected.id);
    st.draft = null;
    await refreshList();
    if (st.list[0]) await select(st.list[0].id);
    st.msg = '削除しました。';
  } catch (e) {
    st.msg = `削除できませんでした：${e.message ?? e.code ?? e}`;
  }
  render();
}
