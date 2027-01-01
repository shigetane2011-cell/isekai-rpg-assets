// 登録票のいちばん上に出す案内：はじめ方、見本の説明、手順の札（1 名前と経緯 → 2 能力と持ち物 → 3 保存）、できた人の紹介。
// 済んだかどうかは、押したかどうかではなく登録票の中身から決める。
import { skillDef, hasPastLife, canTakeSpecial } from '../../engine/points.mjs';
import { thumbImg, characterArt } from '../art.mjs';
import { h, $, bringTo } from '../dom.mjs';
import { playWith } from '../session/main.mjs';
import { gearLine } from './gear.mjs';
import { originDefOf } from './suggest.mjs';
import { state, hold, goPanel, isPlayed, dirty, isBlank, openBlank, openSample, toggleFate, save, specialWord, ATTR_NAME } from './main.mjs';
import { evaluate, goIssue, onward, renderSave, floorOf } from './summary.mjs';
import { PLENTY, aiBusy, deciding, waiting, fillOrigin, canRetell, suggest, makeAll, hasOwnWork, traitNames } from './propose.mjs';

const btn = (label, onclick, { id = null, primary = false, small = false, disabled = false } = {}) => h('button', { type: 'button', class: `btn${primary && !deciding() ? ' primary' : ''}${small ? ' small' : ''}`, id, disabled, onclick }, label);
const link = (label, onclick, id = null) => h('button', { type: 'button', class: 'text-link', id, onclick }, label);

// ---------- 描き直すきっかけ ----------

let late = false; // 書いている途中や、押している途中に来た描き直しは、終わってから行う
let pressing = false;
const typing = () => !!document.activeElement?.matches('#view-create :is(textarea, input:not([type="checkbox"], [type="radio"]))');

/** 案内を描き直す。欄に書いている間は札の高さを変えず、書き終えてから描き直す（force なら、すぐ）。 */
export function renderGuide(force = false) {
  if (!force && (typing() || pressing)) { late = true; return; }
  late = false;
  hold(() => {
    drawStart();
    drawSteps();
  });
  renderSave();
}

export function wireGuide() {
  const flush = () => setTimeout(() => { if (late && !pressing) renderGuide(true); });
  $('#view-create').addEventListener('pointerdown', () => { pressing = true; }, true);
  for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, () => { pressing = false; flush(); }, true);
  $('#view-create').addEventListener('focusout', flush);
}

// ---------- はじめ方と、見本の説明 ----------

function drawStart() {
  const box = $('#start');
  if (state.start && !isBlank()) state.start = null; // 書き始めたら、もう案内は要らない
  box.hidden = state.fate.open || !(state.start || state.isSample);
  if (box.hidden) { box.replaceChildren(); return; }
  if (state.isSample) {
    box.replaceChildren(h('div', { class: 'sec' },
      h('h2', {}, `見本の「${state.ch.name}」です`),
      h('p', {}, 'このまま冒険に出られます。書き換えて保存すると、自分のキャラクターになります。'),
      h('div', { class: 'row-actions' },
        btn(`${state.ch.name}で冒険に出る`, () => playWith({ sample: state.ch.worldId }), { id: 'btn-sample-go', primary: true }),
        btn('転生ガチャで作る', () => startGacha(), { id: 'btn-fate-2' }),
        btn('白紙から自分で作る', () => startBlank(), { id: 'btn-sheet-blank' }))));
    return;
  }
  const { world } = state.start;
  box.replaceChildren(h('div', { class: 'sec' },
    h('h2', {}, world ? `「${world}」で遊ぶ人を作る` : '主人公を1人作りましょう'),
    h('p', {}, `生まれと力をガチャで引くか、白紙から自分で決めます。${noAi() ?? '名前や能力は、あとからAIに考えてもらえます。'}`),
    h('div', { class: 'row-actions' },
      btn('転生ガチャで作る（おすすめ）', () => startGacha(), { id: 'btn-fate-2', primary: true }),
      btn('白紙から自分で作る', () => startBlank(), { id: 'btn-sheet-blank' }),
      world ? null : btn('見本の主人公を見る', () => openSample(), { id: 'btn-sample' }))));
}

const startGacha = async () => { if (state.isSample) await openBlank(); await toggleFate(true); };
async function startBlank() {
  if (state.isSample) await openBlank({ byHand: true }); else { state.start = null; state.byHand = true; renderGuide(true); }
  showNameFields();
}

/** 白紙から書く人に、手順の札と、名前と人物像の欄を見せる。両方が入らない画面では、欄が下の帯に隠れない所まで送る。 */
export function showNameFields() {
  const top = $('#steps').getBoundingClientRect().top - $('.bar').getBoundingClientRect().bottom - 12;
  const hidden = $('#f-concept').getBoundingClientRect().bottom - floorOf() + 16;
  scrollBy({ top: Math.max(top, hidden), behavior: 'instant' });
  $('#f-name').focus({ preventScroll: true });
}

// ---------- 手順の札 ----------

/** いまの番。1：名前と経緯、2：能力と持ち物、3：保存。 */
function stepOf(r) {
  const ch = state.ch;
  if (!ch.name.trim() || !ch.origin?.type) return 1;
  return r.errors.length || r.breakdown.unspent >= PLENTY ? 2 : 3;
}

const STEPS = [[1, '名前と経緯'], [2, '能力と持ち物'], [3, '保存']];

function drawSteps() {
  const box = $('#steps');
  box.hidden = isPlayed() || !!state.start || state.fate.open || state.isSample;
  if (box.hidden) { box.replaceChildren(); return; }
  const r = evaluate();
  const now = stepOf(r);
  const saved = !!state.ch.id && !dirty();
  // 番が進んだら、自分で開いていた札は閉じて、いまの番を見せる
  if (state.step?.now !== now || (state.step.saved && !saved)) state.step = null;
  const all = now === 3 && saved;
  const open = state.ai.origin.busy ? 1 : state.ai.plan.busy ? 2 : state.step?.open ?? (all ? 0 : now); // 頼んでいる間は、頼んだものの札で待つ
  const done = (n) => n < now || all;
  const openStep = (n) => { state.step = { now, saved, open: n }; renderGuide(true); };
  box.replaceChildren(
    h('ol', { class: 'steps-head' }, STEPS.map(([n, name]) => h('li', {}, h('button', {
      type: 'button', id: `step-${n}`, class: `step${open === n ? ' open' : ''}${done(n) ? ' done' : ''}${n === now && !all ? ' now' : ''}`, 'aria-expanded': String(open === n), 'aria-current': n === now && !all ? 'step' : null,
      onclick: () => openStep(open === n && all ? 0 : n),
    }, h('span', { class: 'step-no' }, done(n) ? '✓' : n), h('span', {}, n === 3 && saved ? '保存済み' : name), done(n) && !(n === 3) ? h('span', { class: 'sr' }, '（済み）') : null)))),
    open ? h('div', { class: 'step-body' }, [null, stepName, stepPower, stepSave][open](r, now, openStep)) : '',
  );
}

const noAi = () => (state.gm && !state.gm.available ? state.gm.reason : null);

/** 1 名前と経緯 */
function stepName(r, now, openStep) {
  const og = state.ch.origin;
  const fate = og.fate;
  const cheats = (fate?.cheats ?? []).map((id) => state.rules.reincarnation.get(id)?.name).filter(Boolean);
  const drawn = fate ? h('p', { class: 'step-fate' }, h('b', {}, '引いた運命　'), [fate.method.name, fate.race.name, fate.job.name, ...cheats].join('／')) : null;
  const byHand = h('p', { class: 'hint' }, '自分で書くときは、', link('名前と人物像の欄', () => { bringTo($('#basics')); $('#f-name').focus({ preventScroll: true }); }), 'と', link('「経緯」のタブ', () => goPanel({ tab: 'origin' })), 'へ。');
  const { origin } = state.ai;
  if (aiBusy()) return [drawn, waiting()];
  const why = noAi();
  if (why) return [drawn, h('p', {}, why), byHand, fate ? null : h('div', { class: 'row-actions' }, btn('転生ガチャを引く', () => toggleFate(true), { id: 'btn-fate' }))];
  const again = now > 1;
  const said = origin.from === 'steps' && origin.message ? h('p', { class: origin.isError ? 'status error' : 'hint' }, origin.message) : null;
  // 白紙から自分で書く人には、書く欄と次の手順をすすめ、AIは思いつかないときの助けに回す
  if (state.byHand && !again) return [
    h('p', {}, '名前と人物像を書き、', link('「経緯」のタブ', () => goPanel({ tab: 'origin' })), 'で転生のしかたを選びます。'),
    h('div', { class: 'row-actions' }, btn('次へ（能力と持ち物）', () => { openStep(2); bringTo($('#steps')); }, { id: 'btn-next', primary: true })),
    said,
    h('div', { class: 'row-actions step-ideas' }, h('span', { class: 'hint' }, '思いつかないときは'),
      btn('名前と経緯を考えてもらう', () => fillOrigin('steps'), { id: 'btn-name-ai', small: true }),
      btn('おまかせで最後まで作る', () => makeAll(), { id: 'btn-auto', small: true }),
      fate ? null : btn('転生ガチャを引く', () => toggleFate(true), { id: 'btn-fate', small: true })),
  ];
  return [
    drawn,
    h('p', {}, again ? '名前と転生のしかたは決まっています。ほかに空いている欄があれば、人物像と経緯に合わせてAIが考えます。' : 'AIが、名前と人物像、この世界に来るまでの経緯を考えます。書いてある欄はそのまま残します。'),
    h('div', { class: 'row-actions' },
      btn(again ? '空欄を考えてもらう' : '名前と経緯を考えてもらう', () => fillOrigin('steps'), { id: 'btn-name-ai', primary: !again }),
      again ? null : btn('おまかせで最後まで作る', () => makeAll(), { id: 'btn-auto' }),
      fate ? null : btn('転生ガチャを引く', () => toggleFate(true), { id: 'btn-fate' })),
    again ? null : h('p', { class: 'hint' }, '「おまかせで最後まで作る」は、能力と持ち物まで続けて決めます。どれも、あとから書き換えられます。'),
    said,
    byHand,
  ];
}

/** 2 能力と持ち物 */
function stepPower(r, now) {
  const left = r.breakdown.unspent;
  const { origin } = state.ai;
  const special = canTakeSpecial(originDefOf(state.data, state.ch.origin)) ? [[`「${specialWord()}」`, 'reinc']] : [];
  const byHand = h('p', { class: 'hint' }, '自分で決めるときは、', [['「能力値」', 'attrs'], ['「技能」', 'skills'], ['「特徴・欠点」', 'traits'], ...special, ['「持ち物」', 'gear']].flatMap(([label, tab], i) => [i ? '、' : null, link(label, () => goPanel({ tab }))]), 'のタブへ。');
  const who = state.ch.name.trim() ? intro(r) : null;
  const filled = origin.from === 'steps' && origin.message && !state.ai.plan.result ? h('p', { class: origin.isError ? 'status error' : 'hint' }, origin.message) : null;
  if (aiBusy()) return [who, waiting()];
  const own = hasOwnWork();
  const errors = r.issues.filter((x) => x.level === 'error');
  const why = noAi();
  const use = left > 0 && own && !errors.length;
  return [
    who, filled,
    errors.length ? h('p', {}, `直す所が${errors.length}件あります：${errors.slice(0, 2).map((x) => x.text).join('。')}${errors.length > 2 ? `。ほか${errors.length - 2}件` : ''}`)
      : h('p', {}, why ?? (!own ? `${left}ptを使って、AIが人物像と経緯に合う能力と持ち物を決めます。気に入らなければ、元に戻せます。`
        : use ? `あと${left}pt使えます。いまの配分はそのままで残りだけを使ってもらうか、最初から決め直してもらえます。`
          : 'ポイントは使い切っています。気に入らなければ、最初から決め直してもらえます。')),
    h('div', { class: 'row-actions' },
      errors.length ? btn('直す所へ移る', () => goIssue(errors[0]), { id: 'btn-to-issue', primary: true }) : null,
      !why && use ? btn(`残りの${left}ptを使ってもらう`, () => suggest({ rest: true }), { id: 'btn-rest', primary: now === 2 }) : null,
      why ? null : btn(own ? '最初から決め直してもらう' : '能力と持ち物を決めてもらう', () => suggest(), { id: 'btn-suggest', primary: !own && now <= 2 && !errors.length })),
    !why && own && !state.ch.id ? h('p', { class: 'hint' }, '決め直しても、「反映する前に戻す」でいまの配分に戻せます。') : null,
    byHand,
  ];
}

/** 3 保存 */
function stepSave(r, now) {
  const saved = !!state.ch.id && !dirty();
  const next = onward(r);
  return [intro(r, [
    h('p', {}, !saved ? (now < 3 ? '途中でも保存できます。続きは、いつでもここから書けます。' : '保存すると、「冒険」でこの人を選べるようになります。')
      : next ? next.text : '保存してあります。冒険に出るには、直す所が残っています。'),
    !saved ? btn('保存する', () => save(), { id: 'btn-save-3', primary: true, disabled: state.saving || isBlank() })
      : next ? btn(next.label, next.run, { id: 'btn-depart-3', primary: true }) : null,
  ])];
}

// ---------- 人物紹介 ----------

/** どんな人生を送って、何のためにここにいるのか。AIが考えた話も、ここで読める。 */
function storyOf(og, type) {
  const line = (...parts) => parts.map((x) => x?.trim().replace(/。$/, '')).filter(Boolean).join('。');
  const { name, age, occupation, trigger } = og.past;
  return [
    ...(hasPastLife(type) ? [['前世', line([name, age, occupation].filter((x) => x?.trim()).join('、'), trigger)], ['言われたこと', og.encounter.words?.trim()]] : []),
    ...(type?.id === 'awakened' ? [['覚醒', og.awakening?.trim()]] : []),
    ['目的', og.goal?.trim()],
    ['許せない相手', og.rival?.trim()],
    ['手放せない人', og.dear?.trim()],
  ];
}

/** 名前と人となりの短い紹介。next（次にすることの文とボタン）を渡すと、それを人物像のすぐ下に置き、能力と持ち物も書く。 */
function intro(r, next = null) {
  const ch = state.ch;
  const og = ch.origin;
  const type = originDefOf(state.data, og);
  const attrs = ['st', 'dx', 'iq', 'ht'].map((k) => [ATTR_NAME[k], ch.attributes[k]]).filter(([, v]) => v > 10).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}${v}`);
  const skills = Object.entries(r.skillValues).filter(([id, v]) => v !== null && ch.skills[id] > 0).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([id, v]) => `${skillDef(state.rules, ch, id)?.name ?? id} ${v}`);
  const row = (k, v) => (v ? h('div', {}, h('dt', {}, k), h('dd', {}, v)) : null);
  return h('div', { class: `intro-card${next ? ' full' : ''}` },
    thumbImg(characterArt(ch, state.world)),
    h('div', { class: 'intro-text' },
      h('p', { class: 'intro-name' }, ch.name.trim() || '名前がまだです'),
      h('p', { class: 'meta' }, [type?.name, og?.present?.race, og?.present?.standing, state.world?.title].filter(Boolean).join('／')),
      ch.concept.trim() ? h('p', { class: 'intro-concept' }, ch.concept.trim()) : null,
      next ? h('div', { class: 'intro-next' }, next) : null),
    h('div', { class: 'intro-more' },
      h('dl', { class: 'intro-list' },
        storyOf(og, type).map(([k, v]) => row(k, v)),
        next ? [
          row('能力', attrs.join('、') || 'どれもふつう'),
          row('得意な技能', skills.join('、') || 'まだありません'),
          row('特徴・欠点', traitNames(ch.traits, state.rules.traits).join('、')),
          row(specialWord(), traitNames(ch.reincarnation, state.rules.reincarnation).join('、')),
          row('持ち物', gearLine(state.rules, ch))] : null),
      canRetell() && !aiBusy() && !noAi() && (!ch.id || dirty()) ? h('p', {}, link('名前と経緯を別の案にする', () => fillOrigin('steps', { again: true }), 'btn-retell')) : null));
}
