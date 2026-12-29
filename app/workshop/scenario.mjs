// シナリオ工房：ワールドの上で遊ぶ1回分の冒険を作る・直す。はじめは参加者の見え方で開き、制作者に切り替えると秘密と結末が見える。
import { h, $, twoStepButton } from '../dom.mjs';
import { loadRules } from '../rules-loader.mjs';
import { createStore, makerSeen } from '../adapters/store.mjs';
import { createGm } from '../adapters/gm.mjs';
import { checkRuleData, checkScenario } from '../../engine/validate.mjs';
import { rulesFor } from '../../engine/resolve.mjs';
import { listWorlds, getWorld, listScenarios, getScenario, freeId, stripMeta, backgrounds as loadBackgrounds } from '../catalog.mjs';
import { textField, textArea, issuesBox, aiBox, jsonEditor, sourceTag, toEditor, roleBar, incidentPicker } from './shared.mjs';
import { MAX_INCIDENTS, incidentsOf, incidentIdsOf, withIncidents } from '../../engine/incident.mjs';
import { buildScenarioPrompt } from './prompts.mjs';
import { thumbImg } from '../art.mjs';
import { go } from '../nav.mjs';

const EXAMPLE = new URL('../../docs/examples/scenario-minimal.json', import.meta.url);
const ATT = { hostile: '敵対', unfriendly: '冷たい', neutral: '中立', favorable: '好意的', friendly: '友好的' };

const st = {
  ready: false, data: null, ctx: null, bgs: null, store: null, gm: null, example: null,
  worlds: [], worldId: null, world: null, list: [], selected: null, draft: null, dirty: false, msg: '',
  maker: false, peeked: false, // maker：制作者の見え方か　peeked：開いてから一度でも中身を見たか
  ai: { text: '', busy: false }, opts: { players: '1-4', size: 'normal', pvp: 'off', incidents: [] },
};
const root = () => $('#view-scenario');

/** 書きかけのシナリオを引き継ぐ（ページの新しい版が届いたとき）。 */
export const scenarioState = () => (st.dirty ? { worldId: st.worldId, selected: st.selected, draft: st.draft, dirty: true, maker: st.maker, peeked: st.peeked } : null);
export function restoreScenario(saved) {
  if (saved) Object.assign(st, saved);
}

/** まだ保存していない下書きを開いているか。 */
const unsaved = () => ['new', 'draft'].includes(st.selected?.source);

export async function showScenario() {
  if (!st.ready) {
    root().replaceChildren(h('p', { class: 'hint' }, '読み込み中…'));
    let loaded;
    try { loaded = await Promise.all([loadRules(), loadBackgrounds(), createStore(), createGm(), fetch(EXAMPLE).then((r) => r.json())]); } catch (e) {
      root().replaceChildren(h('p', { class: 'status error' }, `読み込めませんでした。ページを読み込み直してください。（${e.message ?? e}）`));
      return;
    }
    const [{ data }, bgs, store, gm, example] = loaded;
    Object.assign(st, { data, bgs, store, gm, example, ctx: checkRuleData(data, bgs).ctx, ready: true });
    st.ai.rerender = render;
  }
  st.worlds = await listWorlds().catch(() => []);
  if (!st.worldId || !st.worlds.some((w) => w.id === st.worldId)) st.worldId = st.worlds[0]?.id ?? null;
  await setWorld(st.worldId, { keepSelection: true });
}

/**
 * ほかの画面から「この世界のシナリオを作る」「この続きの話を作る」で来たとき。
 *   character: 続きの話の主人公（登録票のキャラクター）　after: 前の冒険の記録（engine/chronicle.mjs の記録1つ）
 */
export async function newScenarioFor({ worldId, character = null, after = null }) {
  await go('scenario');
  await setWorld(worldId);
  st.from = character || after ? { character, after } : null;
  startNew();
}

/** 白紙の、これから作る欄を開く。 */
function startNew() {
  Object.assign(st, { selected: { id: null, source: 'new' }, draft: null, msg: '', maker: false, peeked: false });
  resetAi();
  render();
  toEditor('view-scenario');
}

async function setWorld(id, { keepSelection = false } = {}) {
  st.worldId = id;
  st.world = id ? stripMeta(await getWorld(id)) : null;
  st.list = id ? await listScenarios(id) : [];
  st.opts.incidents = startIncidents(st.world);
  if (!keepSelection || (!unsaved() && !st.list.some((s) => s.id === st.selected?.id))) {
    if (st.list[0]) await select(st.list[0].id); else { st.selected = null; st.draft = null; }
  }
  render();
}

/** 新しいシナリオで、はじめに選んでおく異変。世界ガチャで2つ同時に起きた世界なら、両方。 */
const startIncidents = (world) => (world?.gacha && incidentsOf(world).length <= MAX_INCIDENTS ? incidentsOf(world).map((x) => x.id) : incidentIdsOf(world, null));

async function select(id) {
  const s = await getScenario(id);
  st.selected = s ? { id: s.id, source: s.source } : null;
  st.draft = s ? stripMeta(s) : null;
  st.dirty = false;
  st.msg = '';
  Object.assign(st, { maker: false, peeked: false }); // 別のシナリオを、うっかり制作者の見え方で開かない
  resetAi();
}

function setMaker(maker) {
  st.maker = maker;
  if (maker) { st.peeked = true; makerSeen.add(st.draft?.id); }
  render();
}

/** 考え中のAIを止めて、欄を空に戻す。別のシナリオへ移った後に、前の結果で上書きされないようにする。 */
function resetAi() {
  st.ai.dropped = true;
  st.ai.ctl?.abort();
  st.ai = { text: '', busy: false, rerender: render };
}

const readonly = () => st.selected?.source === 'builtin';
const validation = () => (st.draft ? checkScenario(st.ctx, st.draft, st.world) : null);

function renderList() {
  const worldSel = h('select', { id: 'sc-world' }, st.worlds.map((w) => h('option', { value: w.id, selected: w.id === st.worldId }, `${w.title}${w.source === 'mine' ? '（自作）' : ''}`)));
  worldSel.addEventListener('change', () => setWorld(worldSel.value));
  const items = st.list.map((s) => h('button', {
    type: 'button', class: `lib-row${st.selected?.id === s.id ? ' selected' : ''}`,
    onclick: async () => { await select(s.id); render(); toEditor('view-scenario'); },
  }, thumbImg(s.cover), h('span', { class: 'lib-text' }, h('b', {}, s.title || '（無題）'), h('span', { class: 'meta' }, s.players ? `${s.players.min}〜${s.players.max}人` : ''), sourceTag(s.source))));
  return h('section', { class: 'sheet ws-list' }, h('div', { class: 'sec' },
    h('h2', {}, 'シナリオ'),
    h('div', { class: 'field' }, h('label', { for: 'sc-world' }, '舞台の世界'), worldSel),
    h('div', { class: 'lib-rows' }, items.length ? items : h('p', { class: 'hint' }, 'この世界のシナリオはまだありません。')),
    h('button', { type: 'button', class: 'btn', disabled: !st.world, onclick: startNew }, '新しいシナリオ')));
}

function condText(c) {
  if (!c) return '';
  if (c.all) return c.all.map(condText).join(' かつ ');
  if (c.any) return `（${c.any.map(condText).join(' または ')}）`;
  if (c.not) return `${condText(c.not)} でない`;
  if (c.flag) return `${c.flag}${c.eq === false ? ' が偽' : ''}`;
  return '';
}

const PVP = { off: 'PC同士の争いなし', zones: '決まった場所でだけ、PC同士で争える', always: 'いつでもPC同士で争える' };
/** 参加者にも見せてよい部分だけ。 */
function publicPreview(sc) {
  const start = sc.locations?.find((l) => l.id === sc.start?.locationId);
  return h('div', { class: 'sc-preview' },
    h('h3', {}, '導入'),
    h('p', {}, sc.start?.introduction ?? ''),
    h('p', { class: 'hint' }, [start ? `始まりの場所：${start.name}` : null, sc.start?.time, `${sc.players?.min ?? '?'}〜${sc.players?.max ?? '?'}人`, PVP[sc.pvp?.mode]].filter(Boolean).join(' ／ ')));
}

/** シナリオの中身を読みやすく並べる（制作者向け。秘密も見える）。 */
function preview(sc) {
  const npc = (id) => sc.npcs?.find((n) => n.id === id)?.name ?? id;
  const loc = (id) => sc.locations?.find((l) => l.id === id)?.name ?? id;
  return h('div', { class: 'sc-preview' },
    h('h3', {}, '導入'),
    h('p', {}, sc.start?.introduction ?? ''),
    h('p', { class: 'hint' }, `開始：${loc(sc.start?.locationId)}・${sc.start?.time ?? ''} ／ ${sc.players?.min ?? '?'}〜${sc.players?.max ?? '?'}人 ／ PVP：${sc.pvp?.mode ?? '?'}${sc.pvp?.zones?.length ? `（${sc.pvp.zones.map(loc).join('、')}）` : ''}`),
    sc.gmGuide ? h('p', { class: 'gm-note' }, `GMへの指示：${sc.gmGuide}`) : null,
    h('h3', {}, `場所（${sc.locations?.length ?? 0}）`),
    ...(sc.locations ?? []).map((l) => h('div', { class: 'pv-card' },
      h('b', {}, l.name), h('span', { class: 'meta' }, ` ${l.id}・背景 ${l.background ?? 'なし'}`),
      h('p', {}, l.public),
      l.secret ? h('p', { class: 'gm-note' }, `秘密：${l.secret}`) : null,
      (l.clues ?? []).length ? h('ul', { class: 'plain' }, l.clues.map((c) => h('li', {}, `手がかり：${c.text}（${c.discover ? `${c.discover.skill} ${c.discover.modifier ?? 0}` : '判定なし'}${c.setsFlag ? ` → ${c.setsFlag}` : ''}）`))) : null,
      (l.hazards ?? []).length ? h('ul', { class: 'plain' }, l.hazards.map((x) => h('li', {}, `危険：${x.text}（${x.check?.skill} ${x.check?.modifier ?? 0}）`))) : null,
      h('p', { class: 'hint' }, `いる者：${(l.npcs ?? []).map(npc).join('、') || 'なし'} ／ 出口：${(l.exits ?? []).map((x) => `${x.label}→${loc(x.to)}${x.condition ? `［${condText(x.condition)}］` : ''}`).join('、') || 'なし'}`))),
    h('h3', {}, `人物・魔物（${sc.npcs?.length ?? 0}）`),
    ...(sc.npcs ?? []).map((n) => h('div', { class: 'pv-card' },
      h('b', {}, n.name), h('span', { class: 'meta' }, ` ${n.kind === 'monster' ? '魔物' : '人物'}・${ATT[n.attitude] ?? n.attitude ?? '中立'}${n.statblock ? `・HP${n.statblock.hp} 回避${n.statblock.dodge}${n.statblock.attacks?.length ? `・${n.statblock.attacks.map((a) => `${a.name}${a.skill}/${a.damage}`).join('、')}` : ''}` : ''}`),
      h('p', {}, n.public ?? ''),
      h('p', { class: 'gm-note' }, `秘密：${n.secret ?? '—'} ／ 動機：${n.motivation ?? '—'}`))),
    h('h3', {}, `フラグ（${sc.flags?.length ?? 0}）`),
    h('ul', { class: 'plain' }, (sc.flags ?? []).map((f) => h('li', {}, `${f.id}：${f.description}${f.eventOnly ? '（出来事でのみ変わる）' : ''}`))),
    h('h3', {}, `出来事（${sc.events?.length ?? 0}）`),
    h('ul', { class: 'plain' }, (sc.events ?? []).map((e) => h('li', {}, `${e.trigger?.type === 'enterLocation' ? `${loc(e.trigger.location)}に入ったとき` : e.trigger?.type === 'npcDefeated' ? `${npc(e.trigger.npc)}を倒したとき` : `${condText(e.trigger?.condition)}のとき`}：${e.gmText ?? ''}`))),
    h('h3', {}, `結末（${sc.endings?.length ?? 0}）`),
    ...(sc.endings ?? []).map((e) => h('div', { class: 'pv-card ending' }, h('b', {}, e.title), h('span', { class: 'meta' }, ` 条件：${condText(e.condition)}`), h('p', {}, e.text))));
}

function renderEditor() {
  const isNew = st.selected?.source === 'new';
  if (!st.draft && !isNew) return h('section', { class: 'sheet' }, h('div', { class: 'sec' }, h('p', { class: 'hint' }, st.world ? '左の一覧から選ぶか、新しいシナリオを作ってください。' : '先にワールド工房で世界を用意してください。')));
  const ro = readonly();
  const rules = rulesFor(st.data, st.world, st.draft);
  const sel = (key, options) => {
    const s = h('select', { 'aria-label': key }, options.map(([v, label]) => h('option', { value: v, selected: st.opts[key] === v }, label)));
    s.addEventListener('change', () => { st.opts[key] = s.value; });
    return s;
  };
  const ai = aiBox(st.ai, {
    title: !st.draft ? 'AIに下書きを作ってもらう（構想をひとことで）' : 'AIに手直しを頼む（日本語の指示で）',
    placeholder: !st.draft ? incidentsOf(st.world).length ? '例：異変が起きた最初の朝。いつもの通学路で足止めされた人たちと、日が暮れるまでに家へ帰る' : '例：王都の地下水路で、行方不明の星の子たちを追う。犯人は教会の一派' : '例：最後の場所にもう一人、交渉で味方にできる人物を足して',
    buttonLabel: !st.draft ? '下書きを作る' : '手直しする',
    gm: st.gm,
    extra: !st.draft ? [incidentPicker(st.world, st.opts.incidents, { onChange: (ids) => { st.opts.incidents = ids; render(); } }), h('div', { class: 'filters' },
      h('span', { class: 'hint' }, '人数'), sel('players', [['1-1', '1人'], ['1-4', '1〜4人'], ['2-4', '2〜4人']]),
      h('span', { class: 'hint' }, '長さ'), sel('size', [['short', '短め（3〜4か所）'], ['normal', '普通（4〜6か所）']]),
      h('span', { class: 'hint' }, 'PVP'), sel('pvp', [['off', 'なし'], ['zones', '特定の場所だけ'], ['always', '常時']]))] : null,
    hint: !st.draft ? `「${st.world?.title}」を舞台に、場所・人物・手がかり・出来事・結末をひとそろい下書きします。` : '指示に関係ない部分は変えずに、手直しした版を作ります。点検の問題を直したいときは「点検の問題を直して」と頼めます。',
    run: async (text, signal, gm) => {
      const [min, max] = st.opts.players.split('-').map(Number);
      const v = validation();
      const incidents = st.draft ? incidentIdsOf(st.world, st.draft) : st.opts.incidents;
      const raw = await gm.json(buildScenarioPrompt(st.data, rules, withIncidents(st.world, incidents), st.bgs, st.example, {
        pitch: text, players: { min, max }, size: st.opts.size, pvp: st.opts.pvp,
        current: st.draft, errors: st.draft ? v.errors : [],
      }), { tier: 'default', signal });
      signal.throwIfAborted();
      if (!raw || typeof raw !== 'object' || !Array.isArray(raw.locations)) throw new Error('AIの返答をシナリオとして読めませんでした。もう一度試してください。');
      const keepId = st.draft?.id;
      st.draft = { ...raw, worldId: st.world.id };
      // どの異変が起きているかは、選んだとおりにする
      if (incidents.length) st.draft.incidents = incidents; else delete st.draft.incidents;
      if (keepId) st.draft.id = keepId;
      if (isNew) st.selected = { id: null, source: 'draft' };
      st.dirty = true;
      const after = validation();
      if (after.errors.length) return `できました。点検で問題が ${after.errors.length}件 見つかりました。「点検の問題を直して」と頼んでから保存してください。`;
      return st.maker ? 'できました。中身を確かめて保存してください。' : 'できました。中身は伏せてあります。このまま保存すれば、結末を知らずに冒険できます。';
    },
  });

  if (!st.draft) {
    return h('section', { class: 'sheet ws-editor' }, h('div', { class: 'sec' },
      h('h2', {}, '新しいシナリオ'),
      h('p', { class: 'hint' }, `舞台：${st.world?.title ?? ''}`),
      ai));
  }

  const sc = st.draft;
  const v = validation();
  const actions = ro
    ? [h('button', { type: 'button', class: 'btn primary', onclick: duplicate }, '複製して編集する'),
      h('span', { class: 'hint' }, '組み込みのシナリオは直接は変えられません。')]
    : [h('button', { type: 'button', class: 'btn primary', onclick: save }, '保存'),
      st.selected?.source === 'mine' ? h('button', { type: 'button', class: 'btn', onclick: duplicate }, '複製') : null,
      st.selected?.source === 'mine' ? twoStepButton('削除', '本当に削除', remove, 'btn') : null,
      st.dirty ? h('span', { class: 'hint' }, '未保存の変更があります') : null];

  return h('section', { class: 'sheet ws-editor' },
    h('div', { class: 'sec' },
      h('div', { class: 'ws-head' }, h('h2', {}, sc.title || '（無題のシナリオ）'), sourceTag(ro ? 'builtin' : 'mine')),
      roleBar(st.maker, '秘密・人物の裏側・出来事・結末', setMaker),
      st.msg ? h('p', { class: 'status' }, st.msg) : null,
      h('div', { class: 'row-actions' }, actions),
      ro ? null : ai),
    h('div', { class: 'sec' },
      textField(sc, 'title', '題名', { readonly: ro, onChange: () => { st.dirty = true; } }),
      textArea(sc, 'summary', '紹介（参加者に見せる）', { readonly: ro, rows: 2, onChange: () => { st.dirty = true; } }),
      incidentPicker(st.world, incidentIdsOf(st.world, sc), { readonly: ro, onChange: (ids) => { sc.incidents = ids; st.dirty = true; render(); } }),
      st.maker ? issuesBox(v) : h('p', { class: 'hint' }, v.errors.length ? `点検：問題 ${v.errors.length}件（どこの問題かは、制作者の見え方で分かります）` : '点検：問題なし')),
    h('div', { class: 'sec' }, st.maker ? preview(sc) : publicPreview(sc)),
    !st.maker ? null : h('div', { class: 'sec' }, jsonEditor(sc, {
      label: 'JSONを直接編集する（上級者向け）', readonly: ro,
      onApply: (obj) => { const keepId = sc.id; st.draft = { ...obj, worldId: st.world.id }; if (keepId) st.draft.id = keepId; st.dirty = true; render(); },
    })));
}

function render() {
  if (!st.ready) return;
  root().replaceChildren(h('div', { class: 'workshop' }, renderList(), renderEditor()));
}

async function save() {
  const sc = st.draft;
  try {
    if (st.selected?.source !== 'mine' || !sc.id) sc.id = await freeId('scenario', sc.id || 'scenario');
    sc.worldId = st.world.id;
    const v = validation();
    const { maker, peeked } = st;
    const saved = await st.store.scenarios.save(stripMeta(sc));
    st.list = await listScenarios(st.worldId);
    await select(saved.id);
    if (peeked) makerSeen.add(saved.id);
    if (maker) setMaker(true);
    st.msg = v.errors.length ? `保存しました。点検の問題が ${v.errors.length}件 残っています（冒険で不具合が出ることがあります）。` : '保存しました。「冒険」の画面で、この世界のキャラクターを選ぶと遊べます。';
  } catch (e) {
    st.msg = `保存できませんでした：${e.message ?? e.code ?? e}`;
  }
  render();
}

async function duplicate() {
  const sc = structuredClone(st.draft);
  const { maker } = st;
  const seen = st.peeked || makerSeen.has(sc.id);
  sc.id = await freeId('scenario', `${sc.id || 'scenario'}_copy`);
  sc.title = `${sc.title}（複製）`;
  try {
    const saved = await st.store.scenarios.save(stripMeta(sc));
    st.list = await listScenarios(st.worldId);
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
    await st.store.scenarios.remove(st.selected.id);
    st.list = await listScenarios(st.worldId);
    if (st.list[0]) await select(st.list[0].id); else { st.selected = null; st.draft = null; }
    st.msg = '削除しました。';
  } catch (e) {
    st.msg = `削除できませんでした：${e.message ?? e.code ?? e}`;
  }
  render();
}
