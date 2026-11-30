// ワールド工房：世界の設定を作る・直す（GM役の画面）。
import { h, $, twoStepButton } from '../dom.mjs';
import { loadRules } from '../rules-loader.mjs';
import { createStore } from '../adapters/store.mjs';
import { createGm } from '../adapters/gm.mjs';
import { buildRules } from '../../engine/points.mjs';
import { checkRuleData, checkWorld, worldExtension } from '../../engine/validate.mjs';
import { listWorlds, getWorld, freeId, stripMeta, backgrounds as loadBackgrounds } from '../catalog.mjs';
import { textField, textArea, listEditor, issuesBox, aiBox, jsonEditor, sourceTag } from './shared.mjs';
import { buildWorldPrompt } from './prompts.mjs';

const st = {
  ready: false, data: null, ctx: null, bgs: null, store: null, gm: null,
  list: [], selected: null, draft: null, dirty: false, msg: '',
  ai: { text: '', busy: false },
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

export async function showWorld() {
  if (!st.ready) {
    root().replaceChildren(h('p', { class: 'hint' }, '読み込み中…'));
    const [{ data }, bgs, store, gm] = await Promise.all([loadRules(), loadBackgrounds(), createStore(), createGm()]);
    Object.assign(st, { data, bgs, store, gm, ctx: checkRuleData(data, bgs).ctx, ready: true });
    st.ai.rerender = render;
  }
  await refreshList();
  if (!st.draft && st.list[0]) await select(st.list[0].id);
  render();
}

async function refreshList() {
  st.list = await listWorlds().catch(() => []);
}

async function select(id) {
  const w = await getWorld(id);
  st.selected = w ? { id: w.id, source: w.source } : null;
  st.draft = w ? stripMeta(w) : null;
  st.dirty = false;
  st.msg = '';
  st.ai = { text: '', busy: false, rerender: render };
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
    onclick: async () => { await select(w.id); render(); },
  }, h('b', {}, w.title || '（無題）'), h('span', { class: 'meta' }, w.genre ?? ''), sourceTag(w.source)));
  return h('section', { class: 'sheet ws-list' }, h('div', { class: 'sec' },
    h('h2', {}, 'ワールド'),
    h('div', { class: 'lib-rows' }, items),
    h('button', { type: 'button', class: 'btn', onclick: () => { st.selected = { id: null, source: 'new' }; st.draft = blankWorld(); st.dirty = false; st.msg = ''; st.ai = { text: '', busy: false, rerender: render }; render(); } }, '新しいワールド')));
}

function renderEditor() {
  const w = st.draft;
  if (!w) return h('section', { class: 'sheet' }, h('div', { class: 'sec' }, h('p', { class: 'hint' }, '左の一覧から選ぶか、新しいワールドを作ってください。')));
  const ro = readonly();
  const isNew = st.selected?.source === 'new';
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
  arrivals.addEventListener('change', () => { re.arrivals = arrivals.checked; if (!arrivals.checked) re.allowedOrigins = ['native']; rerender(); });
  const bgChecks = st.bgs.backgrounds.map((b) => {
    const cb = h('input', { type: 'checkbox', id: `wb-${b.id}`, checked: (w.backgrounds ?? []).includes(b.id), disabled: ro });
    cb.addEventListener('change', () => {
      const set = new Set(w.backgrounds ?? []);
      if (cb.checked) set.add(b.id); else set.delete(b.id);
      w.backgrounds = st.bgs.backgrounds.map((x) => x.id).filter((x) => set.has(x));
      changed();
    });
    return h('label', { class: 'check', for: `wb-${b.id}` }, cb, b.label);
  });

  const rules = buildRules(st.data, worldExtension(w));
  const aiDraft = aiBox(st.ai, {
    title: isNew ? 'AIに下書きを作ってもらう（構想をひとことで）' : 'AIに手直しを頼む（日本語の指示で）',
    placeholder: isNew ? '例：魔法が電気の代わりになっている大正時代風の帝都。異世界から勇者や魔王が転生してくる' : '例：勢力をひとつ増やして、転生者を狩る秘密結社にする',
    buttonLabel: isNew ? '下書きを作る' : '手直しする',
    available: st.gm?.available && !ro,
    hint: isNew ? '書いた構想から、世界の設定一式を下書きします。下書きは保存するまで残りません。' : '指示に関係ない部分は変えずに、手直しした版を作ります。気に入らなければ保存せずに選び直せば元に戻ります。',
    run: async (text, signal) => {
      const v = validation();
      const raw = await st.gm.json(buildWorldPrompt(st.data, rules, st.bgs, { pitch: text, current: isNew ? null : w, errors: isNew ? [] : v.errors }), { tier: 'default', fresh: true, signal });
      if (!raw || typeof raw !== 'object') throw new Error('AIの返答を読めませんでした。もう一度試してください。');
      const keepId = w.id;
      st.draft = { ...blankWorld(), ...raw, reincarnation: { ...blankWorld().reincarnation, ...(raw.reincarnation ?? {}) } };
      if (!isNew && keepId) st.draft.id = keepId;
      st.dirty = true;
      const after = validation();
      return after.errors.length ? `下書きができました。点検で問題が ${after.errors.length}件 見つかりました。直してから保存してください（「手直しを頼む」で「点検の問題を直して」と頼めます）。` : '下書きができました。内容を確かめて保存してください。';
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
      st.msg ? h('p', { class: 'status' }, st.msg) : null,
      h('div', { class: 'row-actions' }, actions),
      ro ? null : aiDraft),
    h('div', { class: 'sec' },
      h('h3', {}, '基本'),
      textField(w, 'title', '世界の名前', { readonly: ro, onChange: changed }),
      textArea(w, 'summary', '紹介（プレイヤーに見せる）', { readonly: ro, rows: 3, onChange: changed }),
      h('div', { class: 'two-col' },
        textField(w, 'genre', 'ジャンル', { readonly: ro, placeholder: '例：剣と魔法の中世風／現代日本', onChange: changed }),
        textField(w, 'currency', '通貨', { readonly: ro, onChange: changed })),
      textArea(w, 'tone', '雰囲気と描写の方針', { readonly: ro, rows: 2, onChange: changed }),
      h('div', { class: 'two-col' },
        textArea(w, 'technology', '技術の水準', { readonly: ro, rows: 3, onChange: changed }),
        textArea(w, 'magic', '魔法・超常', { readonly: ro, rows: 3, onChange: changed }))),
    h('div', { class: 'sec' },
      h('h3', {}, '転生者'),
      h('label', { class: 'check', for: 'w-arrivals' }, arrivals, 'この世界には、別の世界から人が来る（転生・転移・召喚など）'),
      h('p', { class: 'hint' }, 'キャラクター作成で選べる転生の型'),
      h('div', { class: 'filters' }, originChecks),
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
    h('div', { class: 'sec gm-only' },
      h('h3', {}, 'GMだけが知ること（プレイヤーには見せない）'),
      textArea(w, 'gmGuide', 'GMへの指示', { readonly: ro, rows: 3, onChange: changed }),
      textArea(w, 'secrets', '世界の秘密', { readonly: ro, rows: 3, onChange: changed })),
    h('div', { class: 'sec' },
      h('h3', {}, '場面の背景画像'),
      h('div', { class: 'filters' }, bgChecks),
      jsonEditor({ ruleExtensions: w.ruleExtensions ?? {}, ruleRestrictions: w.ruleRestrictions ?? {} }, {
        label: 'ルールの追加・制限（上級者向け）', readonly: ro,
        onApply: (obj) => { w.ruleExtensions = obj.ruleExtensions ?? {}; w.ruleRestrictions = obj.ruleRestrictions ?? {}; rerender(); },
      }),
      h('p', { class: 'hint' }, `この世界だけの技能 ${(w.ruleExtensions?.skills ?? []).length}・装備 ${(w.ruleExtensions?.equipment ?? []).length}、使えなくした装備 ${(w.ruleRestrictions?.equipment ?? []).length}`),
      h('div', { id: 'world-issues' }, issuesBox(validation()))));
}

function render() {
  if (!st.ready) return;
  root().replaceChildren(h('div', { class: 'workshop' }, renderList(), renderEditor()));
}

async function save() {
  const w = st.draft;
  try {
    if (st.selected?.source !== 'mine' || !w.id) w.id = await freeId('world', w.id || w.title || 'world');
    const v = validation();
    const saved = await st.store.worlds.save(stripMeta(w));
    await refreshList();
    await select(saved.id);
    st.msg = v.errors.length ? `保存しました。点検の問題が ${v.errors.length}件 残っています（キャラクター作成やシナリオで不具合が出ることがあります）。` : '保存しました。';
  } catch (e) {
    st.msg = `保存できませんでした：${e.message ?? e.code ?? e}`;
  }
  render();
}

async function duplicate() {
  const w = structuredClone(st.draft);
  w.id = await freeId('world', `${w.id || 'world'}_copy`);
  w.title = `${w.title}（複製）`;
  try {
    const saved = await st.store.worlds.save(stripMeta(w));
    await refreshList();
    await select(saved.id);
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
