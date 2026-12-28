// 冒険の画面（1人用セッション）。
// 流れ：行動文 → ①裁定（AI）→ 検証 → ②解決（engine/resolve.mjs）→ ③描写（AI）→ 効果の検証と適用 → 記録。
// 数値はすべてエンジンが決め、保存とAI呼び出しは app/adapters を通す。
import { h, $, twoStepButton } from '../dom.mjs';
import { loadRules } from '../rules-loader.mjs';
import { createStore } from '../adapters/store.mjs';
import { createGm } from '../adapters/gm.mjs';
import { listScenarios, getScenario, getWorld } from '../catalog.mjs';
import { setHero } from '../hero.mjs';
import { looksModern } from '../../engine/fate.mjs';
import { thumbImg, ORIGIN_ART, PAGE_ART } from '../art.mjs';
import { validateCharacter, derivedValues } from '../../engine/points.mjs';
import {
  rulesFor, initSession, sanitizeAdjudication, resolveAction, runEvents, applyNarrationEffects,
  currentLocation, presentNpcs, exitsOf, rerollFrom,
} from '../../engine/resolve.mjs';
import { powersOf, ownedEffect, usesLeft, costLine, markLine, rerollChoices } from '../../engine/powers.mjs';
import {
  buildAdjudicationPrompt, buildNarrationPrompt, splitNarration, parseEffects, resultLines,
  buildSummaryPrompt, buildGrowthPrompt, growthBonus,
} from './prompts.mjs';

const DEFAULT_WORLD = 'astra';
const SAMPLE_CHAR = new URL('../../docs/examples/character-sample.json', import.meta.url);
const SUMMARY_EVERY = 12;
const ATTITUDE = { hostile: ['敵対', 'bad'], unfriendly: ['威嚇', 'warn'], neutral: ['中立', ''], favorable: ['好意的', 'good'], friendly: ['友好的', 'good'] };

const st = {
  ready: false,
  data: null,
  store: null,
  gm: null,
  scenarios: [],
  worlds: new Map(),   // id → ワールド（一覧の検証用）
  issues: new Map(),   // キャラクターの添字 → 作成ルール上の問題
  // 一覧
  sessions: [],
  characters: [],
  pickChar: null,
  pickScenario: null,
  lobbyMsg: '',
  // 進行中
  sid: null,
  s: null,
  rules: null,
  log: [],
  busy: false,
  ctl: null,
  live: null, // 処理中の表示 { action, phase, adj, rolls, narration }
  error: '',
  growth: null,
  follow: false, // 行動した後は、最後の記録を画面の上端に寄せて読ませる
  resume: null,
};

const root = () => $('#view-play');

// ---------- 起動・一覧 ----------

export async function showPlay() {
  if (!st.ready) {
    root().replaceChildren(h('p', { class: 'hint' }, '読み込み中…'));
    try {
      const [{ data }, store, gm] = await Promise.all([loadRules(), createStore(), createGm()]);
      Object.assign(st, { data, store, gm, ready: true });
    } catch (e) {
      root().replaceChildren(h('p', { class: 'status error' }, `読み込めませんでした：${e.message ?? e}`));
      return;
    }
  }
  if (st.resume) {
    const { sid, act } = st.resume;
    st.resume = null;
    await openSession(sid);
    if (st.s) { const a = $('#act'); if (a && act) a.value = act; return; }
  }
  if (st.s) render(); else await openLobby();
}

/** 開いている冒険と書きかけの行動文を引き継ぐ（ページの新しい版が届いたとき）。 */
export const playState = () => (st.sid ? { sid: st.sid, act: $('#act')?.value ?? '' } : null);
export function restorePlay(saved) {
  if (saved?.sid) st.resume = saved;
}

async function openLobby(msg = '') {
  st.sid = null; st.s = null; st.log = []; st.growth = null; st.error = '';
  st.lobbyMsg = msg;
  const [sessions, chars, sample] = await Promise.all([
    st.store.sessions.list().catch(() => []),
    st.store.characters.list().catch(() => []),
    fetch(SAMPLE_CHAR).then((r) => r.json()).catch(() => null),
  ]);
  st.sessions = sessions;
  st.characters = [...chars, ...(sample ? [{ ...sample, id: null, _sample: true }] : [])];
  st.pickChar = Math.min(st.pickChar ?? 0, st.characters.length - 1);
  // キャラクターごとの世界を読み、その世界のルールで作成ルール上の問題を数える
  st.issues = new Map();
  for (const [i, ch] of st.characters.entries()) {
    const wid = ch.worldId ?? DEFAULT_WORLD;
    if (!st.worlds.has(wid)) st.worlds.set(wid, await getWorld(wid));
    const world = st.worlds.get(wid);
    if (!world) { st.issues.set(i, [`世界「${wid}」が見つかりません`]); continue; }
    const phase = ch.history?.length ? 'play' : 'creation';
    st.issues.set(i, validateCharacter(rulesFor(st.data, world, null), ch, { phase }).errors);
  }
  await pickCharacter(st.pickChar);
}

async function pickCharacter(i) {
  st.pickChar = i;
  const ch = st.characters[i];
  st.scenarios = ch ? await listScenarios(ch.worldId ?? DEFAULT_WORLD) : [];
  if (!st.scenarios.some((x) => x.id === st.pickScenario)) st.pickScenario = st.scenarios[0]?.id ?? null;
  render();
}

const charIssues = (i) => st.issues.get(i) ?? [];

function renderLobby() {
  const resume = st.sessions.length
    ? st.sessions.map((x) => h('div', { class: 'lib-item' },
      h('div', { class: 'who' }, h('b', {}, `${x.pcName || '名前なし'} ／ ${x.scenarioTitle}`),
        h('span', {}, `${x.status === 'ended' ? `終了：${x.ending ?? ''}` : x.status === 'down' ? '倒れたまま' : '進行中'} ／ ${x.updatedAt ? new Date(x.updatedAt).toLocaleString('ja-JP', { dateStyle: 'short', timeStyle: 'short' }) : ''}`)),
      h('div', { class: 'row-actions' },
        h('button', { type: 'button', class: 'btn small', onclick: () => openSession(x.id) }, '開く'),
        twoStepButton('削除', '本当に削除', async () => { await st.store.sessions.remove(x.id); openLobby('削除しました。'); }))))
    : [h('p', { class: 'empty' }, 'まだ冒険の記録はありません。')];

  const chars = st.characters.map((ch, i) => {
    const issues = charIssues(i);
    const radio = h('input', { type: 'radio', name: 'pick-char', id: `pc-${i}`, checked: st.pickChar === i });
    radio.addEventListener('change', () => pickCharacter(i));
    const world = st.worlds.get(ch.worldId ?? DEFAULT_WORLD);
    return h('label', { class: `pick${st.pickChar === i ? ' selected' : ''}`, for: `pc-${i}` },
      thumbImg(ORIGIN_ART[ch.origin?.type]),
      h('span', { class: 'pick-title' }, radio, ch.name || '名前なし', ch._sample ? h('span', { class: 'meta' }, '見本') : null),
      h('span', { class: 'meta' }, `世界：${world?.title ?? ch.worldId ?? '不明'}${ch.worldId ? '' : '（未設定のためアストラとして扱う）'}`),
      h('span', { class: 'pick-desc' }, (ch.concept || '').slice(0, 60)),
      issues.length ? h('span', { class: 'pick-warn' }, `作成ルール上の問題 ${issues.length}件（登録票で直してください）`) : null);
  });

  const scenarios = st.scenarios.map((sc) => {
    const radio = h('input', { type: 'radio', name: 'pick-sc', id: `sc-${sc.id}`, checked: st.pickScenario === sc.id });
    radio.addEventListener('change', () => { st.pickScenario = sc.id; render(); });
    return h('label', { class: `pick wide-pick${st.pickScenario === sc.id ? ' selected' : ''}`, for: `sc-${sc.id}` },
      thumbImg(sc.cover),
      h('span', { class: 'pick-title' }, radio, sc.title, h('span', { class: 'meta' }, `${sc.players.min}〜${sc.players.max}人`)),
      h('span', { class: 'pick-desc' }, sc.summary));
  });

  const chosen = st.characters[st.pickChar];
  const blocked = !chosen || charIssues(st.pickChar).length > 0 || !st.pickScenario;
  const chosenWorld = chosen ? st.worlds.get(chosen.worldId ?? DEFAULT_WORLD) : null;
  return [
    st.lobbyMsg ? h('p', { class: 'status' }, st.lobbyMsg) : null,
    h('div', { class: 'lobby' },
      h('section', { class: 'sheet' }, h('div', { class: 'sec' },
        h('h2', {}, '新しい冒険'),
        h('h3', {}, 'キャラクター'),
        h('p', { class: 'hint' }, '登録票で保存したキャラクターから選びます。冒険中の変化（HPや持ち物）は冒険の記録の中だけに残り、登録票は変わりません。'),
        h('div', { class: 'picks' }, chars),
        h('h3', {}, `シナリオ（${chosenWorld?.title ?? ''}）`),
        scenarios.length ? h('div', { class: 'picks' }, scenarios)
          : h('p', { class: 'hint' }, 'この世界のシナリオはまだありません。「シナリオ工房」で作れます。'),
        h('div', { class: 'row-actions' },
          h('button', { type: 'button', class: 'btn primary', disabled: blocked, onclick: startSession }, '冒険を始める')),
        !st.gm?.available ? h('p', { class: 'hint' }, 'GMのAIは claude.ai 上でこのページを開いたときに動きます。ここでは冒険を始めて画面を確かめることだけができます。') : null,
      )),
      h('section', { class: 'sheet' }, h('div', { class: 'sec' },
        h('h2', {}, '続きから'),
        h('div', { class: 'library' }, resume))),
    ),
  ];
}

async function startSession() {
  const ch = st.characters[st.pickChar];
  try {
    const world = await getWorld(ch.worldId ?? DEFAULT_WORLD);
    const loaded = await getScenario(st.pickScenario);
    if (!world || !loaded) throw new Error('世界かシナリオが見つかりません');
    const { source: _s, updatedAt: _u, ...scenario } = loaded;
    const { source: _ws, updatedAt: _wu, ...w } = world;
    const rules = rulesFor(st.data, w, scenario);
    const { _sample, ...pc } = ch;
    pc.worldId ??= w.id;
    const s = initSession(rules, w, scenario, pc);
    const loc = currentLocation(s);
    const log = [{ i: 0, type: 'intro', at: new Date().toISOString(), narration: `${scenario.start.introduction}\n\n${loc.public}`, location: loc.id }];
    s.logCount = log.length;
    const sid = await st.store.sessions.create(s);
    await st.store.sessions.saveLog(sid, log, 0);
    Object.assign(st, { sid, s, rules, log, error: '', growth: null, follow: false });
    render();
    window.scrollTo({ top: 0 });
  } catch (e) {
    st.lobbyMsg = `始められませんでした：${e.message ?? e.code ?? e}`;
    render();
  }
}

async function openSession(id) {
  try {
    const { state, log } = await st.store.sessions.load(id);
    if (!state.world) {
      // ワールドの層を入れる前に始めたセッション：シナリオの舞台のワールドを写す
      const { source: _s, updatedAt: _u, ...w } = (await getWorld(state.scenario.worldId ?? DEFAULT_WORLD)) ?? {};
      state.world = w.id ? w : null;
    }
    Object.assign(st, { sid: id, s: state, rules: rulesFor(st.data, state.world, state.scenario), log, error: '', growth: null, follow: false });
    render();
    if (log.length > 1) showLast(); else window.scrollTo({ top: 0 });
  } catch (e) {
    st.lobbyMsg = `開けませんでした：${e.message ?? e.code ?? e}`;
    render();
  }
}

// ---------- 描画 ----------

function render() {
  const el = root();
  if (!st.s) {
    const world = st.worlds?.get(st.characters?.[st.pickChar]?.worldId ?? DEFAULT_WORLD);
    setHero('play', { art: looksModern(world) ? PAGE_ART.lobbyModern : PAGE_ART.lobby, title: '冒険', lead: 'キャラクターとシナリオを選んで、GMと物語を始める。' });
    el.replaceChildren(...renderLobby().filter(Boolean));
    return;
  }
  const loc = currentLocation(st.s);
  const art = (st.s.status === 'down' && PAGE_ART.down) || (st.s.status === 'ended' && PAGE_ART.ending) || loc.background || PAGE_ART.road;
  setHero('play', { art, title: loc.name, lead: [st.s.scenario.title, st.s.time].filter(Boolean).join('　'), scene: true });
  const keepInput = $('#act')?.value ?? '';
  const typing = document.activeElement?.id === 'act';
  el.replaceChildren(h('div', { class: 'play' }, renderMain(), renderSide()));
  const input = $('#act');
  if (input && !input.value) input.value = keepInput;
  if (input && typing && !st.busy) input.focus({ preventScroll: true });
}

/** 最後の記録の頭を、画面の上に寄せる。 */
function showLast() {
  const last = $('#log')?.lastElementChild;
  last?.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

/** サイコロの目。1〜6を点の並びで描く。 */
const PIPS = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };
const die = (n) => h('span', { class: 'die' }, Array.from({ length: 9 }, (_, i) => h('i', { class: PIPS[n]?.includes(i) ? 'on' : '' })));

const OUT = { success: '成功', failure: '失敗', hit: '命中', miss: '外れ', defended: '防がれた', fumble: '大失敗', resisted: '抵抗された', urge: '衝動に負けた' };

function rollChips(rolls) {
  return h('ul', { class: 'rolls' }, rolls.map((r) => h('li', { class: `roll ${r.success ? 'ok' : 'ng'}${r.critical ? ` crit-${r.critical}` : ''}` },
    h('span', { class: 'dice', role: 'img', 'aria-label': `出目 ${r.dice.join('、')}` }, r.dice.map(die)),
    h('span', { class: 'roll-label' }, r.label),
    h('span', { class: 'roll-num' }, h('b', { class: 'num' }, r.total), ' ／ 目標 ', h('span', { class: 'num' }, r.effective), ' 以下'),
    h('b', { class: 'roll-out' }, r.forced ? '成功に変えた' : r.critical === 'success' ? '決定的成功' : r.critical === 'failure' ? '致命的失敗' : r.success ? '成功' : '失敗'))));
}

function adjLine(adj) {
  if (!adj) return null;
  const parts = [];
  const name = (id) => st.rules.skills.get(id)?.name ?? { st: '筋力', dx: '敏捷', iq: '知力', ht: '体力', will: '意志', per: '知覚' }[id] ?? id;
  if (adj.check) parts.push(`${name(adj.check.skill)}で判定`, adj.check.modifier ? `修正 ${adj.check.modifier > 0 ? '+' : ''}${adj.check.modifier}` : '修正なし', adj.check.modifierReason);
  if (adj.attack) parts.push(`${st.rules.equipment.get(adj.attack.weapon)?.name}で攻撃`, adj.attack.modifier ? `修正 ${adj.attack.modifier}` : null, adj.attack.modifierReason);
  if (adj.spell) parts.push(`${name(adj.spell.school)}（${st.rules.core.magic.scales.find((x) => x.id === adj.spell.scale)?.name}）`, adj.spell.modifierReason);
  if (adj.kind === 'no_roll') parts.push('判定なし');
  if (adj.power) {
    const def = st.rules.reincarnation.get(adj.power.id);
    parts.unshift(`「${def?.name}」を使う`);
    if (adj.power.modifier) parts.push(`修正 ${adj.power.modifier > 0 ? '+' : ''}${adj.power.modifier}`, adj.power.modifierReason);
  }
  if (adj.kind === 'move') parts.push('移動');
  if (adj.kind === 'rest') parts.push(adj.rest?.kind === 'night' ? '一晩休む' : '少し休む');
  if (adj.kind === 'use_item') parts.push(`${st.rules.equipment.get(adj.item?.id)?.name}を使う`);
  return h('p', { class: 'adj' }, `GMの裁定：${parts.filter(Boolean).join('・')}`);
}

function paragraphs(text) {
  return String(text ?? '').split(/\n{2,}|\n/).filter((p) => p.trim()).map((p) => h('p', {}, p));
}

function renderEntry(e) {
  if (e.type === 'intro') return h('article', { class: 'entry intro' }, paragraphs(e.narration));
  if (e.type === 'system') return h('article', { class: 'entry system' }, paragraphs(e.narration));
  if (e.type === 'ending') {
    return h('article', { class: 'entry ending' }, h('h3', {}, `結末：${e.title}`), paragraphs(e.narration));
  }
  const you = h('p', { class: 'you' }, h('span', { class: 'who-tag' }, 'あなた'), e.action);
  if (e.type === 'ooc') return h('article', { class: 'entry' }, you, h('p', { class: 'gm-ask' }, h('span', { class: 'who-tag' }, 'GM'), e.question || 'もう少し詳しく教えてください。'));
  if (e.type === 'refuse') return h('article', { class: 'entry' }, you, h('p', { class: 'gm-ask' }, h('span', { class: 'who-tag' }, 'GM'), e.reason || 'それはできません。'));
  return h('article', { class: 'entry' },
    you,
    adjLine(e.adj),
    e.rolls?.length ? rollChips(e.rolls) : null,
    h('div', { class: 'narration' }, paragraphs(e.narration)),
    h('details', { class: 'record' }, h('summary', {}, '判定の記録'),
      h('p', {}, e.resultText ?? ''),
      e.effects?.applied?.length ? h('p', {}, `状態の変化：${e.effects.applied.map(effectText).join('、')}`) : null,
      e.effects?.dropped?.length ? h('p', {}, `採用しなかった提案：${e.effects.dropped.map((d) => `${effectText(d.effect)}（${d.why}）`).join('、')}`) : null));
}

function effectText(e) {
  if (!e || typeof e !== 'object') return String(e);
  if ('setFlag' in e) return `${st.s.scenario.flags.find((f) => f.id === e.setFlag)?.description ?? e.setFlag}`;
  if ('revealClue' in e) return '手がかりを得た';
  if ('giveItem' in e) return `${st.rules.equipment.get(e.giveItem)?.name ?? e.giveItem}を得た`;
  if ('takeItem' in e) return `${st.rules.equipment.get(e.takeItem)?.name ?? e.takeItem}を失った`;
  if ('npcAttitude' in e) return `${st.s.scenario.npcs.find((n) => n.id === e.npcAttitude)?.name}の態度：${ATTITUDE[e.value]?.[0] ?? e.value}`;
  if ('npcLeaves' in e) return `${st.s.scenario.npcs.find((n) => n.id === e.npcLeaves)?.name}が去った`;
  if ('money' in e) return `所持金 ${e.money > 0 ? '+' : ''}${e.money}`;
  if ('moveParty' in e) return '移動';
  return JSON.stringify(e);
}

function renderLive() {
  const L = st.live;
  if (!L) return null;
  return h('article', { class: 'entry live', 'aria-live': 'polite' },
    h('p', { class: 'you' }, h('span', { class: 'who-tag' }, 'あなた'), L.action),
    L.adj ? adjLine(L.adj) : null,
    L.rolls?.length ? rollChips(L.rolls) : null,
    L.narration ? h('div', { class: 'narration' }, paragraphs(L.narration)) : null,
    L.choice ? h('div', { class: 'fate-choice' },
      h('p', {}, '判定に失敗した。運命を変えるか？'),
      h('div', { class: 'row-actions' },
        L.choice.options.map((o) => h('button', { type: 'button', class: 'btn primary', onclick: () => L.choice.done(o) }, `${o.name}で${o.force ? '成功に変える' : '振り直す'}（残り${o.left}回）`)),
        h('button', { type: 'button', class: 'btn', onclick: () => L.choice.done(null) }, 'このまま受け入れる'))) : null,
    L.phase ? h('p', { class: 'phase' }, L.phase) : null);
}

/** 失敗した判定を変えるかをプレイヤーに選んでもらう。中止は「受け入れる」と同じ。 */
function askReroll(options, rolls, signal) {
  return new Promise((resolve) => {
    const done = (o) => { st.live.choice = null; signal.removeEventListener('abort', quit); resolve(o); };
    const quit = () => done(null);
    signal.addEventListener('abort', quit);
    Object.assign(st.live, { rolls, phase: '', choice: { options, done } });
    render();
    $('.fate-choice .btn')?.focus({ preventScroll: true });
    $('.fate-choice')?.scrollIntoView({ block: 'center' }); // 選ばないと先へ進まないので、必ず見える位置に出す
  });
}

/** 転生技能の残り回数と、いま残っている反動。 */
function powerRows() {
  const pc = st.s.pc;
  const rows = (pc.reincarnation ?? []).map((e) => {
    const def = st.rules.reincarnation.get(e.id);
    if (!def) return null;
    const limited = ['power', 'reroll', 'evade', 'rewind'].flatMap((t) => ownedEffect(st.rules, { reincarnation: [e] }, t))[0]?.eff;
    const left = limited ? usesLeft(pc, e.id, limited) : null;
    const cost = limited ? costLine({ ...limited, uses: null }) : '';
    return h('li', { class: left === 0 ? 'closed' : '' }, h('details', {},
      h('summary', {}, def.name, left !== null ? h('span', { class: `pill ${left ? 'good' : ''}` }, `残り${left}回`) : null, cost ? h('span', { class: 'meta' }, cost) : null),
      h('p', { class: 'hint' }, def.description)));
  }).filter(Boolean);
  const luck = ownedEffect(st.rules, { traits: pc.traits }, 'reroll').map(({ def, eff }) => h('li', {}, def.name, ' ', h('span', { class: `pill ${usesLeft(pc, def.id, eff) ? 'good' : ''}` }, `残り${usesLeft(pc, def.id, eff)}回`)));
  return [...rows, ...luck];
}

function renderMain() {
  const s = st.s;
  const entries = st.log.map(renderEntry);
  let input = null;
  if (s.status === 'active') {
    const d = derivedValues(st.rules, s.pc);
    const ta = h('textarea', { id: 'act', rows: 2, maxlength: 600, placeholder: 'あなたの行動を書く（例：老婆に、森の星のことを尋ねる）', disabled: st.busy });
    ta.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) { ev.preventDefault(); submit(); } });
    const hints = [
      ...presentNpcs(s).filter((n) => n.def.kind === 'npc').map((n) => `${n.def.name}に話しかける`),
      '周りをよく調べる',
      ...powersOf(st.rules, s.pc).filter((p) => p.left !== 0 && p.eff.target !== 'defeated').slice(0, 2).map((p) => `「${p.name}」を使って、`),
      ...exitsOf(s).filter((x) => x.open).map((x) => x.label),
    ].slice(0, 7);
    input = h('div', { class: 'act-box' },
      h('div', { class: 'act-top' }, h('label', { for: 'act', class: 'act-label' }, `${s.pc.name || 'あなた'}の行動`),
        h('span', { class: 'mini-status num' }, `HP ${s.pc.state.hp}/${d.hp}　MP ${s.pc.state.mp}/${d.mp}`)),
      ta,
      h('div', { class: 'filters quick' }, hints.map((t) => h('button', { type: 'button', class: 'filter', disabled: st.busy, onclick: () => { const a = $('#act'); a.value = t; a.focus(); } }, t))),
      h('div', { class: 'row-actions' },
        h('button', { type: 'button', class: 'btn primary', id: 'btn-act', disabled: st.busy || !st.gm?.available, onclick: submit }, st.busy ? '進行中…' : '行動する'),
        st.busy ? h('button', { type: 'button', class: 'btn', onclick: () => st.ctl?.abort() }, '中止') : null,
        h('span', { class: 'hint keys' }, 'Ctrl+Enter でも送れます')),
      !st.gm?.available ? h('p', { class: 'hint' }, 'GMのAIは claude.ai 上でこのページを開いたときに動きます。') : null,
      st.error ? h('p', { class: 'status error' }, st.error) : null);
  } else if (s.status === 'down') {
    input = h('div', { class: 'act-box down' },
      h('p', {}, s.pc.state.conditions?.includes('dead') ? 'あなたは命を落とした。' : 'あなたは気を失って倒れた。'),
      h('div', { class: 'row-actions' },
        h('button', { type: 'button', class: 'btn primary', onclick: wakeUp }, s.pc.state.conditions?.includes('dead') ? '運命をやり直す（HP1で蘇る）' : 'HP1で目を覚ます'),
        h('button', { type: 'button', class: 'btn', onclick: () => openLobby() }, '一覧に戻る')));
  } else if (s.status === 'ended') {
    input = renderEnd();
  }
  return h('main', { class: 'sheet play-main' },
    h('div', { class: `log${st.follow ? ' follow' : ''}`, id: 'log' }, entries, renderLive()),
    input);
}

function bar(label, cur, max, cls) {
  const pct = Math.max(0, Math.min(100, Math.round((Math.max(0, cur) / Math.max(1, max)) * 100)));
  return h('div', { class: 'gauge' },
    h('div', { class: 'gauge-top' }, h('span', {}, label), h('span', { class: 'num' }, `${cur} / ${max}`)),
    h('div', { class: 'bar' }, h('span', { class: cls, style: `width:${pct}%` })));
}

function hurt(rt, def) {
  const max = def.statblock?.hp ?? 10;
  if (rt.status === 'defeated' || rt.hp <= 0) return '倒れている';
  const r = rt.hp / max;
  return r >= 1 ? '無傷' : r > 0.5 ? '軽傷' : '深手';
}

function renderSide() {
  const s = st.s;
  const pc = s.pc;
  const d = derivedValues(st.rules, pc);
  const npcs = presentNpcs(s);
  const allClues = s.scenario.locations.flatMap((l) => l.clues ?? []);
  const powers = powerRows();
  const special = st.rules.origins.get(pc.origin?.type)?.reincarnated === false ? '覚醒スキル' : '転生技能';
  const states = [...(pc.state.conditions ?? []), ...(pc.state.marks ?? []).map(markLine), ...(pc.state.borrowed ? [`${pc.state.borrowed.from}から得た「${pc.state.borrowed.name}」`] : [])];
  return h('aside', { class: 'window play-side', 'aria-label': 'ステータス' },
    h('div', { class: 'sec' },
      h('h2', {}, pc.name || '名前なし'),
      bar('HP', pc.state.hp, d.hp, pc.state.hp <= d.hp / 3 ? 'over' : ''),
      bar('MP', pc.state.mp, d.mp, 'mp'),
      states.length ? h('p', { class: 'hint' }, `状態：${states.join('、')}`) : null,
      powers.length ? [h('h3', {}, special), h('ul', { class: 'plain powers' }, powers)] : null,
      h('h3', {}, '持ち物'),
      h('ul', { class: 'plain' }, (pc.equipment ?? []).map((e) => h('li', {}, `${st.rules.equipment.get(e.id)?.name ?? e.id}${(e.qty ?? 1) > 1 ? ` ×${e.qty}` : ''}${e.equipped ? '（装備中）' : ''}`)),
        h('li', { class: 'hint' }, `所持金 ${pc.money ?? 0} 銀貨`))),
    h('div', { class: 'sec' },
      h('h3', {}, 'この場にいる者'),
      npcs.length ? h('ul', { class: 'plain' }, npcs.map(({ def, rt }) => h('li', {}, def.name, ' ',
        rt.tamed ? h('span', { class: 'pill good' }, '配下') : h('span', { class: `pill ${ATTITUDE[rt.attitude]?.[1] ?? ''}` }, ATTITUDE[rt.attitude]?.[0] ?? rt.attitude),
        rt.hp < (def.statblock?.hp ?? 10) ? h('span', { class: 'meta' }, ` ${hurt(rt, def)}`) : null)))
        : h('p', { class: 'hint' }, '誰もいない'),
      h('h3', {}, '行ける場所'),
      h('ul', { class: 'plain' }, exitsOf(s).map((x) => h('li', { class: x.open ? '' : 'closed' }, x.label, x.open ? '' : '（まだ通れない）'))),
      s.revealedClues.length ? [h('h3', {}, '見つけた手がかり'), h('ul', { class: 'plain clues' }, s.revealedClues.map((id) => h('li', {}, allClues.find((c) => c.id === id)?.text ?? id)))] : null),
    h('div', { class: 'sec' },
      h('h3', {}, 'あらすじ'),
      h('p', { class: 'hint' }, s.summary || `行動が${SUMMARY_EVERY}回に達すると、GMがここにあらすじをまとめます。`),
      h('div', { class: 'row-actions' },
        h('button', { type: 'button', class: 'btn small', disabled: st.busy, onclick: () => openLobby() }, '冒険の一覧に戻る'))));
}

function renderEnd() {
  const s = st.s;
  const g = st.growth;
  const max = st.rules.core.growth.perSessionMax;
  return h('div', { class: 'act-box end' },
    h('p', {}, `冒険は終わった。結末「${s.ending?.title ?? ''}」`),
    s.growthApplied ? h('p', { class: 'hint' }, `成長ポイント ${s.growthApplied} を登録票のキャラクターに反映済みです。`)
      : g?.points !== undefined ? h('div', {},
        h('p', {}, `GMの提案：成長ポイント ${g.points}（${g.bonus ? `経験加速の+${g.bonus}を含む。` : ''}GMが付けられるのは${max}まで）`),
        h('p', { class: 'hint' }, g.reason),
        h('div', { class: 'row-actions' },
          h('button', { type: 'button', class: 'btn primary', onclick: applyGrowth, disabled: !s.pc.id }, '登録票のキャラクターに反映する'),
          !s.pc.id ? h('span', { class: 'hint' }, '見本キャラクターは保存されていないため反映できません。') : null))
        : h('div', { class: 'row-actions' },
          h('button', { type: 'button', class: 'btn primary', disabled: !!g?.busy || !st.gm?.available, onclick: suggestGrowth }, g?.busy ? '考えています…' : '成長ポイントを提案してもらう')),
    g?.error ? h('p', { class: 'status error' }, g.error) : null,
    h('div', { class: 'row-actions' }, h('button', { type: 'button', class: 'btn', onclick: () => openLobby() }, '冒険の一覧に戻る')));
}

// ---------- 進行 ----------

async function persist(fromIndex) {
  st.s.logCount = st.log.length;
  try {
    await st.store.sessions.save(st.sid, st.s);
    await st.store.sessions.saveLog(st.sid, st.log, fromIndex);
  } catch (e) {
    st.error = `記録を保存できませんでした：${e.message ?? e.code ?? e}`;
  }
}

function pushLog(entry) {
  const i = st.log.length;
  st.log.push({ i, at: new Date().toISOString(), ...entry });
  return i;
}

async function submit() {
  const input = $('#act');
  const text = input?.value.trim();
  if (!text || st.busy) return;
  let s = st.s;
  const rules = st.rules;
  const ctl = new AbortController();
  Object.assign(st, { busy: true, ctl, error: '', follow: true, live: { action: text, phase: 'GMが裁定しています…' } });
  if (input) input.value = '';
  render();
  showLast();

  // ① 裁定（差し戻しは1回まで）
  let adj;
  try {
    let raw = await st.gm.json(buildAdjudicationPrompt(rules, st.data, s, st.log, text), { tier: 'default', effort: 'low', fresh: true, signal: ctl.signal });
    let san = sanitizeAdjudication(rules, s, raw);
    if (san.problems.length) {
      st.live.phase = 'GMが裁定を見直しています…';
      render();
      raw = await st.gm.json(buildAdjudicationPrompt(rules, st.data, s, st.log, text, san.problems), { tier: 'default', effort: 'low', fresh: true, signal: ctl.signal });
      const again = sanitizeAdjudication(rules, s, raw);
      san = again.problems.length ? { adj: { kind: 'refuse', reason: `今はその行動はとれません（${again.problems.join('、')}）` }, problems: [] } : again;
    }
    adj = san.adj;
  } catch (e) {
    Object.assign(st, { busy: false, ctl: null, live: null, error: e.code === 'cancelled' ? '' : e.message });
    render();
    $('#act').value = text;
    return;
  }

  const start = st.log.length;
  if (adj.kind === 'ooc' || adj.kind === 'refuse') {
    pushLog({ type: adj.kind, action: text, question: adj.question, reason: adj.reason });
    Object.assign(st, { busy: false, ctl: null, live: null });
    await persist(start);
    render();
    return;
  }

  // ② 解決（ここから先は状態が変わる。中止しても結果は残す）
  // 失敗を変えられる力が残っていれば選んでもらうため、写しの上で解決し、決まってから本物と入れ替える
  let trial = structuredClone(s);
  let res = resolveAction(rules, trial, adj);
  for (;;) {
    const used = res.reroll?.ids ?? [];
    const options = ctl.signal.aborted ? [] : rerollChoices(rules, s.pc, res)
      .map((o) => ({ ...o, left: o.left - used.filter((id) => id === o.id).length })).filter((o) => o.left > 0);
    if (!options.length) break;
    st.live = { action: text, adj };
    const choice = await askReroll(options, [res.mainRoll, res.opposedRoll].filter(Boolean), ctl.signal);
    if (!choice) break;
    trial = structuredClone(s);
    res = resolveAction(rules, trial, adj, undefined, rerollFrom(res, choice));
  }
  st.s = trial;
  s = trial;
  const gmTexts = [...(s.pendingGmTexts ?? []), ...runEvents(rules, s, res)];
  s.pendingGmTexts = [];
  st.live = { action: text, adj, rolls: res.rolls, phase: 'GMが結果を描写しています…', narration: '' };
  render();

  // ③ 描写
  let narration = '';
  let effects = [];
  try {
    const full = await st.gm.text(buildNarrationPrompt(rules, st.data, s, st.log, text, adj, res, gmTexts), {
      tier: 'default', fresh: true, signal: ctl.signal,
      onText: ({ text: t }) => { st.live.narration = splitNarration(t).narration; render(); },
    });
    const sp = splitNarration(full);
    narration = sp.narration;
    effects = parseEffects(sp.effectsText);
  } catch (e) {
    narration = `（描写を用意できませんでした：${e.message}）\n${resultLines(rules, s, adj, res).join('\n')}${gmTexts.length ? `\n${gmTexts.join('\n')}` : ''}`;
  }

  const eff = s.status === 'active' && !res.rewound ? applyNarrationEffects(rules, s, effects)
    : { applied: [], dropped: effects.map((x) => ({ effect: x, why: res.rewound ? '時が巻き戻った' : 'PCが倒れている' })) };
  const after = { ...res, moved: null, defeated: [], tamed: [], ending: null };
  const later = runEvents(rules, s, after);
  if (after.rewound && !res.rewound) later.push(`PCは倒れたが「${after.rewound}」が起き、この行動の前まで時が巻き戻った。覚えているのはPCだけ`);
  if (later.length) s.pendingGmTexts = later;

  pushLog({
    type: 'action', action: text, adj, rolls: res.rolls,
    resultText: resultLines(rules, s, adj, res).join(' ／ '),
    narration, effects: eff, location: s.location,
  });
  if (s.ending && !st.log.some((e) => e.type === 'ending')) {
    pushLog({ type: 'ending', title: s.ending.title, narration: s.ending.text });
  }
  Object.assign(st, { busy: false, ctl: null, live: null });
  await persist(start);
  render();
  maybeSummarize();
}

async function maybeSummarize() {
  const s = st.s;
  const actions = st.log.filter((e) => e.type === 'action');
  if (actions.length - (s.summaryUpTo ?? 0) < SUMMARY_EVERY) return;
  const fresh = actions.slice(s.summaryUpTo ?? 0);
  try {
    const text = await st.gm.text(buildSummaryPrompt(s, fresh), { tier: 'quick', fresh: true });
    s.summary = text.trim().slice(0, 1200);
    s.summaryUpTo = actions.length;
    await persist(st.log.length);
    render();
  } catch { /* 次の機会にまとめる */ }
}

async function wakeUp() {
  const s = st.s;
  s.status = 'active';
  s.pc.state.hp = 1;
  s.pc.state.conditions = [];
  for (const n of presentNpcs(s)) if (n.rt.attitude === 'hostile') n.rt.status = 'gone';
  const start = st.log.length;
  pushLog({ type: 'system', narration: 'どれほど時間が経ったのか。あなたは冷たい地面の上で目を覚ました。襲ってきた者の姿はもうない。体じゅうが痛むが、まだ生きている。' });
  await persist(start);
  render();
}

async function suggestGrowth() {
  st.growth = { busy: true };
  render();
  try {
    const raw = await st.gm.json(buildGrowthPrompt(st.rules, st.s, st.log), { tier: 'default', effort: 'low', fresh: true });
    const bonus = growthBonus(st.rules, st.s.pc);
    const max = st.rules.core.growth.perSessionMax;
    st.growth = { points: Math.max(0, Math.min(max, Math.round(Number(raw?.points) || 0))) + bonus, bonus, reason: String(raw?.reason ?? '').slice(0, 300) };
  } catch (e) {
    st.growth = { error: e.message };
  }
  render();
}

async function applyGrowth() {
  const s = st.s;
  const pts = st.growth.points;
  try {
    const lib = await st.store.characters.list();
    const ch = lib.find((c) => c.id === s.pc.id);
    if (!ch) throw new Error('登録票に元のキャラクターが見つかりません');
    ch.pointsTotal = (ch.pointsTotal ?? 0) + pts;
    ch.history = [...(ch.history ?? []), { scenario: s.scenario.title, ending: s.ending?.title, points: pts, at: new Date().toISOString() }];
    await st.store.characters.save(ch);
    s.growthApplied = pts;
    await persist(st.log.length);
  } catch (e) {
    st.growth.error = `反映できませんでした：${e.message ?? e.code}`;
  }
  render();
}
