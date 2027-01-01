// 登録票の、AIに頼む所：経緯の空欄、能力と持ち物の配分、その2つを続ける「おまかせ」。
import { validateCharacter, skillValue, skillDef, detailText, pointBreakdown } from '../../engine/points.mjs';
import { ledger, coins, kitsFor, takeKit, isAutoGear } from '../../engine/gear.mjs';
import { readyGm } from '../adapters/gm.mjs';
import { h, $, askChoice, bringTo, ensureSeen, waitLine } from '../dom.mjs';
import { gearLine } from './gear.mjs';
import { buildSuggestPrompt, sanitizeProposal, addToAllocation, buildOriginPrompt, mergeOrigin, ORIGIN_FIELDS, getField, setField } from './suggest.mjs';
import { state, commit, renderPanel, isPlayed, sceneWorld, jobKit, specialWord, ATTR_NAME } from './main.mjs';
import { renderGuide } from './guide.mjs';
import { renderSummary } from './summary.mjs';

/** 使い残しがこれ以上あれば、まだ配分の途中と見なす。 */
export const PLENTY = 10;

const NO_ORIGIN = { busy: false, ctl: null, message: '', isError: false, from: '' };
const NO_PLAN = { busy: false, ctl: null, result: null, error: null };
/** story：AIが考えた名前と経緯 { 欄の道: 文 }　hand：最後に反映した配分 given と、そのうち自分で決めてあった分 own */
export const blankAi = () => ({ origin: { ...NO_ORIGIN }, plan: { ...NO_PLAN }, all: false, story: {}, hand: null });

/** 返ってきた案について、どうするかを聞いている途中か（その間は、ほかの青いボタンを白にする）。 */
export const deciding = () => { const { result: r, busy } = state.ai.plan; return !!r && !busy && !state.ai.all && !r.before && (r.asking || r.validation.errors.length > 0); };
/** AIに何か頼んでいる途中か。 */
export const aiBusy = () => state.ai.origin.busy || state.ai.plan.busy;
/** 頼んだものを止める。 */
export const stopAi = () => { state.ai.all = false; state.ai.origin.ctl?.abort(); state.ai.plan.ctl?.abort(); };

/** AIに頼んで失敗したときの文。code があるのは app/adapters/gm.mjs からのもので、そのまま出せる。 */
const aiErrorText = (e) => (typeof e?.code === 'string' && e.message ? e.message : '返ってきた内容を読み取れませんでした。もう一度押してください。');

// ---------- 名前と経緯 ----------

const WHO = 'encounter.who';
/** AIが考えたままで、まだ自分で書き換えていない名前と経緯の欄。 */
const storyLeft = (ch) => Object.entries(state.ai.story).filter(([key, v]) => v && readAt(ch, key) === v).map(([key]) => key);
const readAt = (ch, key) => (key in ch ? ch[key] : getField(ch.origin, key.split('.')));
/** 「名前と経緯を別の案にする」を出してよいか。 */
export const canRetell = () => !isPlayed() && storyLeft(state.ch).length > 0;

/**
 * 空いている欄だけを考えてもらう。from は押した場所（'steps'：手順の札、'panel'：経緯のタブ）。待ちの表示と結果をそこに出す。できたら true。
 * again なら、前にAIが考えた欄だけを、違う案に入れ替える（自分で書いた欄は残す）。
 */
export async function fillOrigin(from, { again = false } = {}) {
  if (aiBusy()) return false;
  const ctl = new AbortController();
  const ch = state.ch;
  // 能力を決めたあとで転生のしかたが変わると、取った技能が合わなくなるので、そのまま使う
  const old = () => (again ? storyLeft(ch).filter((key) => key !== 'type' || !hasOwnWork()) : []);
  const without = (keys) => { const og = structuredClone(ch.origin); for (const k of keys) if (!(k in ch)) setField(og, k.split('.'), ''); return { name: keys.includes('name') ? '' : ch.name, concept: keys.includes('concept') ? '' : ch.concept, origin: og }; };
  state.ai.origin = { busy: true, since: Date.now(), ctl, message: '', isError: false, from };
  redrawAi();
  if (from === 'steps') seeWaiting();
  let done;
  try {
    const gm = state.gm = await readyGm(ctl.signal);
    const ask = without(old());
    const another = again ? Object.fromEntries(old().map((k) => [k, readAt(ch, k)])) : null;
    const raw = await gm.json(buildOriginPrompt(state.data, sceneWorld(), { ...ask, concept: ask.concept.trim(), another }), { tier: 'complex', signal: ctl.signal });
    if (state.ch !== ch) return false; // 待っている間に、別のキャラクターを開いた
    const next = without(old());
    let filled = mergeOrigin(state.data, state.world, next.origin, raw).length;
    for (const [key, max] of [['concept', 300], ['name', 40]]) {
      if (next[key].trim() || typeof raw?.[key] !== 'string' || !raw[key].trim()) continue;
      next[key] = raw[key].trim().slice(0, max);
      filled++;
    }
    if (filled) {
      // 別の案に書かれていなくても、名前と人物像と転生のしかたは空にしない
      next.name ||= ch.name;
      next.concept ||= ch.concept;
      next.origin.type ||= ch.origin.type;
      const was = structuredClone({ name: ch.name, concept: ch.concept, origin: ch.origin });
      Object.assign(ch, next);
      $('#f-name').value = ch.name;
      $('#f-concept').value = ch.concept;
      for (const key of ['name', 'concept', 'type', WHO, ...ORIGIN_FIELDS.map((f) => f.path.join('.'))]) if (readAt(ch, key) !== readAt(was, key)) state.ai.story[key] = readAt(ch, key);
    }
    done = { isError: false, message: !filled ? (again ? '別の案が返ってきませんでした。もう一度押してください。' : '埋める欄がありませんでした。書き直したい欄は、空にしてから押してください。')
      : from === 'panel' ? `${filled}つの欄を埋めました。自由に書き換えてください。` : '' };
  } catch (e) {
    if (state.ch !== ch) return false;
    done = { isError: !ctl.signal.aborted, message: aiErrorText(e), failed: true };
  }
  state.ai.origin = { ...NO_ORIGIN, ...done, from };
  commit();
  renderGuide(true);
  if (from === 'steps') bringTo($('#steps')); else ensureSeen($('#origin-note'), done.isError, done.message);
  return !done.failed;
}

// ---------- 能力と持ち物 ----------

/** ガチャで選んだ転生技能。配分を決め直してもらうときも外さない。 */
const keptCheats = () => state.ch.reincarnation.filter((e) => state.ch.origin?.fate?.cheats?.includes(e.id) && state.rules.reincarnation.has(e.id));

/** 自分で（またはAIが）もう配分を始めているか。ガチャで選んだ転生技能と、その前提の特徴だけなら、まだ始めていない。 */
export function hasOwnWork() {
  const ch = state.ch;
  const kept = keptCheats();
  const needed = kept.map((e) => state.rules.reincarnation.get(e.id).requiresTrait);
  return state.data.core.attributes.some((a) => ch.attributes[a.id] !== a.base) || Object.values(ch.derivedBought).some(Boolean) || Object.values(ch.skills).some((p) => p > 0)
    || ch.traits.some((e) => !needed.includes(e.id)) || ch.reincarnation.some((e) => !kept.includes(e));
}

/** 配分で入れ替わる項目。反映する前の値を取っておき、戻せるようにする。 */
const ALLOCATION = ['attributes', 'derivedBought', 'skills', 'traits', 'reincarnation', 'customSkills', 'equipment', 'autoGear', 'kit'];
const allocationOf = (ch) => structuredClone(Object.fromEntries(ALLOCATION.map((k) => [k, ch[k]])));

// ---------- 自分で決めた分 ----------

const NUMBERS = ['attributes', 'derivedBought', 'skills'];
const entryKey = (e) => `${e.id}/${e.level ?? ''}/${e.option ?? ''}`;

/** now のうち、given のままの所を was に戻す。given のあとで自分で変えた所だけが、いまの値で残る。 */
function takeBack(now, given, was) {
  const out = structuredClone(now);
  for (const k of NUMBERS) {
    for (const id of Object.keys(now[k])) if ((now[k][id] ?? 0) === (given[k][id] ?? 0)) { if (was[k][id] === undefined) delete out[k][id]; else out[k][id] = was[k][id]; }
  }
  for (const k of ['traits', 'reincarnation']) out[k] = now[k].flatMap((e) => (given[k].some((x) => entryKey(x) === entryKey(e)) ? was[k].filter((x) => x.id === e.id) : [e]));
  // 残した技能のもとになる力（前世の知識）と、残した技能や力の前提になる特徴は、AIが足したものでも残す
  out.reincarnation.push(...now.reincarnation.filter((e) => out.skills[e.customSkillId] > 0 && !out.reincarnation.some((x) => x.id === e.id)));
  const needs = [...Object.keys(out.skills).filter((id) => out.skills[id] > 0).map((id) => skillDef(state.rules, now, id)?.requires), ...out.reincarnation.map((e) => state.rules.reincarnation.get(e.id)?.requiresTrait)];
  out.traits.push(...now.traits.filter((e) => needs.includes(e.id) && !out.traits.some((x) => x.id === e.id)));
  out.customSkills = now.customSkills.filter((x) => out.reincarnation.some((e) => e.customSkillId === x.id));
  return out;
}

/** いまの配分のうち、自分で決めた分。AIに頼んだことがなければ、全部。 */
const ownPart = () => { const now = allocationOf(state.ch); const { hand } = state.ai; return hand ? takeBack(now, hand.given, hand.own) : now; };

/** 反映したあとも、自分で決めた分として残るもの。減らしてよいと決めた分は、もう数えない。 */
function keptOwn(own, given) {
  const out = structuredClone(own);
  for (const a of state.data.core.attributes) if (given.attributes[a.id] < own.attributes[a.id]) out.attributes[a.id] = a.base;
  for (const k of ['derivedBought', 'skills']) for (const id of Object.keys(own[k])) if ((given[k][id] ?? 0) < own[k][id]) delete out[k][id];
  for (const k of ['traits', 'reincarnation']) out[k] = own[k].filter((e) => given[k].some((x) => x.id === e.id));
  return out;
}

/** その案を反映すると、自分で決めた分から減るもの。 */
function lossesOf(next) {
  const own = ownPart();
  const { rules, data, ch } = state;
  return [
    ...data.core.attributes.filter((a) => own.attributes[a.id] > a.base && next.attributes[a.id] < own.attributes[a.id]).map((a) => `${a.name} ${own.attributes[a.id]}→${next.attributes[a.id]}`),
    ...data.core.derived.filter((d) => (own.derivedBought[d.id] ?? 0) > (next.derivedBought[d.id] ?? 0)).map((d) => `${d.name} +${own.derivedBought[d.id]}→+${next.derivedBought[d.id] ?? 0}`),
    ...Object.keys(own.skills).filter((id) => own.skills[id] > (next.skills[id] ?? 0)).map((id) => `${skillDef(rules, ch, id)?.name ?? id} ${own.skills[id]}→${next.skills[id] ?? 0}pt`),
    ...['traits', 'reincarnation'].flatMap((k) => own[k].flatMap((e) => {
      const name = rules[k].get(e.id)?.name;
      const now = next[k].find((x) => x.id === e.id);
      return !name || (now && (now.level ?? 0) >= (e.level ?? 0)) ? [] : [now ? `${name} Lv${e.level}→${now.level}` : `「${name}」`];
    })),
  ];
}

// ---------- 配分を頼む ----------

/**
 * 配分を頼み、できたらそのまま登録票に反映する。できたら true。自分で決めた分が減る案なら、反映せずに、減るものを見せて選んでもらう。
 *   rest：いまの配分は減らさず、残りのポイントだけを使ってもらう　prev：その結果の代わりに別の案を頼むとき、前の結果
 *   mine：自分で決めた分だけを残し、残りのポイントを使い直してもらう（rest と一緒に使う）
 *   fixFrom：ルールに合わなかった案を直してもらうとき { raw, errors }　from：押した場所（'sum'：集計。そこにも待ちの表示を出す）
 */
export async function suggest({ rest = false, prev = null, mine = false, fixFrom = null, from = '' } = {}) {
  if (aiBusy() || isPlayed()) return false;
  const ch = state.ch;
  const concept = ch.concept.trim();
  if (!concept && !ch.origin?.type) {
    state.ai.plan = { ...NO_PLAN, error: { code: 'empty', message: '「人物像」が空です。どんな人かを一言書くか、「経緯」のタブで転生のしかたを選んでから、もう一度押してください。' } };
    redrawAi();
    $('#f-concept').focus();
    ensureSeen($('#proposal'), true);
    return false;
  }
  const ctl = new AbortController();
  // 足す元の配分。待っている間に自分で足した分も入るように、頼むときと、返ってきたときの2回取る
  const start = () => ({ ...ch, ...(prev?.before ? takeBack(allocationOf(ch), allocationOf(prev.character), prev.base) : mine ? ownPart() : allocationOf(ch)) });
  const asked = allocationOf(ch);
  // 同じ頼み方で押し直したら、前に見せた案を渡して違う案を頼む
  const about = JSON.stringify([ch.worldId, ch.incident, concept, ch.origin, rest, mine]);
  const { shown, result: old } = state.ai.plan;
  const another = !fixFrom && shown?.about === about ? shown.raw : null;
  state.ai.plan = { ...NO_PLAN, busy: true, since: Date.now(), ctl, result: old, shown, rest, from };
  redrawAi();
  seeWaiting();
  let next;
  try {
    const gm = state.gm = await readyGm(ctl.signal);
    const kits = isAutoGear(ch) && !(rest && ch.kit);
    const prompt = buildSuggestPrompt(state.data, state.rules, sceneWorld(), {
      name: ch.name, concept, origin: ch.origin, pointsTotal: ch.pointsTotal, keep: keptCheats(), kits,
      previous: fixFrom?.raw ?? null, errors: fixFrom?.errors ?? null, another, rest: rest ? start() : null,
    });
    const raw = await gm.json(prompt, { tier: 'default', signal: ctl.signal });
    if (state.ch !== ch) return false; // 待っている間に、別のキャラクターを開いた
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('配分の形になっていない');
    let s = sanitizeProposal(state.rules, state.data, raw, { ...ch }, keptCheats());
    const base = rest ? start() : null;
    if (rest) {
      // 返ってきた案がいまの配分を減らしていても、足した分だけを取り込む
      const sum = addToAllocation(state.rules, state.data, base, s.character);
      s = { ...s, character: sum.character, added: sum.added, dropped: [...s.dropped, ...sum.dropped], adjusted: [] };
    }
    // 持ち物を自分で選んでいなければ、案の人物に合う初期セットを持たせる
    if (kits) {
      const kit = state.rules.kits?.find((k) => k.id === s.kit) ?? kitsFor(state.rules, s.character, jobKit())[0]?.kit;
      if (kit) { takeKit(state.rules, s.character, kit); s.character.kit = kit.id; }
    }
    s.character.money = ledger(state.rules, s.character).money;
    const v = validateCharacter(state.rules, s.character, { phase: 'creation' });
    // 自分で決めた分が減るときや、待っている間に自分で変えていたときは、断りなく入れ替えない
    const asking = !v.errors.length && !rest && (lossesOf(s.character).length > 0 || !sameAllocation(asked, allocationOf(ch)));
    next = { result: { ...s, raw, validation: v, before: null, same: false, asking, rest, mine, base: base && allocationOf(base) }, shown: { about, raw } };
  } catch (e) {
    if (state.ch !== ch) return false;
    next = { result: old, error: { code: e?.code, message: aiErrorText(e), soft: ctl.signal.aborted } };
  }
  state.ai.plan = { ...NO_PLAN, shown, ...next };
  // ルールに合う案は、そのまま登録票に入れる。合わない案は、直してもらうか選んでもらう
  const good = !next.error && !next.result.asking && !next.result.validation.errors.length;
  if (good) applyPlan(); else redrawAi();
  if (!state.ai.all) bringTo($('#proposal'));
  return good;
}

/** 名前と経緯、能力と持ち物を続けて考えてもらう。終わったら、できた人の紹介を見せる。 */
export async function makeAll() {
  if (aiBusy() || isPlayed()) return;
  const ch = state.ch;
  const named = () => !!ch.name.trim() && !!ch.origin?.type;
  state.ai.all = true;
  let ok = await fillOrigin('steps') && state.ch === ch;
  if (ok && !named()) {
    ok = false;
    state.ai.origin.message += `${ch.name.trim() ? '転生のしかた' : '名前'}が決まらなかったので、ここで止めました。${ch.name.trim() ? '「経緯」のタブで選んで' : '名前を書いて'}から、もう一度押してください。`;
  }
  if (ok && state.ai.all && pointBreakdown(state.rules, ch).unspent >= PLENTY) {
    ok = await suggest({ rest: hasOwnWork() });
    const bad = state.ch === ch && state.ai.all && !state.ai.plan.error && state.ai.plan.result?.validation.errors;
    // 作成ルールに合わない案なら、1度だけ直してもらう
    if (!ok && bad?.length) ok = await suggest({ rest: state.ai.plan.result.rest, fixFrom: { raw: state.ai.plan.result.raw, errors: bad } });
  }
  // まだ大きく余っていれば、続けて残りも使ってもらう。戻すときは、まとめて頼む前まで戻せるようにする
  const { before, hand } = state.ai.plan.result ?? {};
  if (ok && state.ai.all && before && pointBreakdown(state.rules, ch).unspent >= PLENTY && await suggest({ rest: true })) {
    const r = state.ai.plan.result;
    Object.assign(r, { before, hand, rest: false, same: sameAllocation(before, allocationOf(r.character)) });
  }
  if (state.ch !== ch) return;
  state.ai.all = false;
  if (state.ai.plan.result) state.ai.plan.result.quiet = ok; // 紹介を先に見せるので、変わった所は畳んでおく
  redrawAi();
  bringTo(!ok && (state.ai.plan.error || state.ai.plan.result) ? $('#proposal') : $('#steps'));
}

/** 待ちの表示が、押した所のそばに見えていなければ、手順の札を見せる。 */
function seeWaiting() {
  const seen = [...document.querySelectorAll('#view-create .waiting-row .btn')].some((el) => { const { top, bottom } = el.getBoundingClientRect(); return top > $('.bar').getBoundingClientRect().bottom && bottom < innerHeight - 70; });
  if (!seen) bringTo($('#steps'));
}

/** 頼んでいる途中かどうかが変わったとき、関わる所を描き直す。 */
function redrawAi() {
  renderGuide(true);
  renderProposal();
  renderSummary();
  if (state.tab === 'origin') renderPanel();
}

// ---------- 返ってきた案 ----------

const list = (label, items) => (items.length ? h('li', {}, `${label}：${items.join('、')}`) : null);

/** 特徴・転生技能の名前の列。 */
export const traitNames = (entries, map, ch) => entries.map((e) => {
  const def = map.get(e.id);
  if (!def) return null;
  const opt = def.options?.find((o) => o.id === e.option)?.label;
  return `${def.name}${e.level !== undefined && def.costPerLevel ? ` Lv${e.level}` : ''}${opt ? `（${opt}）` : ''}${e.detail && ch ? `：${detailText(state.rules, def, e)}` : ''}`;
}).filter(Boolean);

export function renderProposal() {
  const box = $('#proposal');
  const { error, result: r, busy } = state.ai.plan;
  if (state.ai.all || (!error && !r)) { box.replaceChildren(); return; }
  const failed = error ? h('p', { class: error.soft ? 'hint' : 'status error' }, error.message) : '';
  if (!r) { box.replaceChildren(failed); return; }
  const ch = r.character;
  const v = r.validation;
  const b = v.breakdown;
  const cap = state.rules.core.creation.skillValueCap;
  const skillName = (from, id) => skillDef(state.rules, from, id)?.name ?? id;
  const skills = Object.entries(ch.skills).map(([id, p]) => `${skillName(ch, id)} ${skillValue(state.rules, ch, id) ?? '—'}（${p}pt）`);
  const a = ch.attributes;
  // 反映する前の配分にあって、案にはないもの
  const was = r.before;
  const gone = !was ? [] : [
    ...Object.keys(was.skills).filter((id) => was.skills[id] > 0 && !ch.skills[id]).map((id) => skillDef(state.rules, was, id)?.name),
    ...['traits', 'reincarnation'].flatMap((k) => was[k].filter((e) => !ch[k].some((x) => x.id === e.id)).map((e) => state.rules[k].get(e.id)?.name)),
  ].filter(Boolean);
  const kit = isAutoGear(ch) && ch.kit ? state.rules.kits.find((k) => k.id === ch.kit)?.name : null;
  const errors = v.errors.length;
  const cut = was ? [] : lossesOf(ch); // 反映すると、自分で決めた分から減るもの
  const button = (id, label, onclick, primary = false) => h('button', { class: `btn${primary ? ' primary' : ''}`, type: 'button', id, onclick }, label);
  const close = (label) => button('btn-close-plan', label, () => { state.ai.plan.result = null; renderProposal(); renderGuide(true); });
  const put = () => {
    if (cut.length && !r.asking) { r.asking = true; redrawAi(); } else applyPlan(); // 減るものがあれば、先に見せて確かめる
    bringTo(box);
  };
  const buttons = r.asking ? [cut.length ? button('btn-keep-mine', '自分で直した分を残して頼み直す', () => suggest({ rest: true, mine: true }), true) : null, button('btn-apply', '反映する', put, !cut.length), close('やめる')] : [
    errors ? button('btn-fix', '問題を直してもらう', () => suggest({ rest: r.rest, prev: r, mine: r.mine, fixFrom: { raw: r.raw, errors: v.errors } }), true) : null,
    was ? (r.same ? null : button('btn-undo', '反映する前に戻す', undoPlan)) : button('btn-apply', errors ? 'このまま反映する' : 'もう一度反映する', put),
    button('btn-another', '別の案', () => suggest({ rest: r.rest, prev: r, mine: r.mine })),
    close('閉じる')];
  box.replaceChildren(failed, h('div', { class: 'proposal' },
    h('b', { class: 'proposal-title' }, `${!r.before ? '考えてもらった能力と持ち物です。まだ反映していません' : r.rest ? '残りのポイントの使い道を、登録票に反映しました' : '考えてもらった能力と持ち物を、登録票に反映しました'}（使用 ${b.spent} / ${b.total}pt）`),
    r.same ? h('p', {}, r.rest ? 'いまの配分に足せるものがありませんでした。「人物像」にこれから伸ばしたいことを書き足すと、見つかりやすくなります。' : 'いまの配分と同じになりました。「人物像」に得意なことや苦手なことを書き足すと、変わりやすくなります。') : null,
    cut.length ? h('p', { class: 'losses' }, `減るもの：${cut.join('、')}`) : null,
    r.rationale ? h('p', { class: 'rationale' }, r.rationale) : null,
    h('details', { open: !r.quiet }, h('summary', {}, was ? '変わった所' : '案の中身'),
      h('ul', {},
        r.rest && r.added.length ? h('li', {}, h('b', {}, `足したもの：${r.added.join('、')}`)) : null,
        h('li', {}, `能力値：${['st', 'dx', 'iq', 'ht'].map((k) => `${ATTR_NAME[k]}${was && was.attributes[k] !== a[k] ? `${was.attributes[k]}→` : ''}${a[k]}`).join(' ')}`),
        h('li', {}, `技能：${skills.join('、') || 'なし'}`),
        h('li', {}, `特徴・欠点：${traitNames(ch.traits, state.rules.traits, ch).join('、') || 'なし'}`),
        h('li', {}, `${specialWord()}：${traitNames(ch.reincarnation, state.rules.reincarnation, ch).join('、') || 'なし'}`),
        h('li', {}, `持ち物：${gearLine(state.rules, ch)}${kit ? `（初期セット「${kit}」、残り${coins(state.world, ledger(state.rules, ch).money)}）` : ''}`),
        list('外したもの', gone)),
      r.dropped.length ? h('p', { class: 'hint' }, `案から除いたもの：${r.dropped.join('、')}`) : null,
      r.adjusted?.length ? h('p', { class: 'hint' }, `技能値の上限（${cap}）を超えていたため下げたもの：${r.adjusted.map((x) => `${skillName(ch, x.id)} ${x.from}→${x.to}pt（技能値${x.value}）`).join('、')}`) : null),
    errors ? h('ul', { class: 'issues' }, v.errors.map((e) => h('li', { class: 'error' }, e))) : null,
    busy ? waiting('btn-stop-plan') : h('div', { class: 'row-actions' }, buttons),
  ));
}

function applyPlan() {
  if (isPlayed()) return;
  const r = state.ai.plan.result;
  const before = allocationOf(state.ch);
  const after = allocationOf(r.character);
  const own = ownPart();
  Object.assign(state.ch, structuredClone(after));
  Object.assign(r, { before, same: sameAllocation(before, after), asking: false, hand: state.ai.hand });
  state.ai.hand = { given: after, own: keptOwn(own, after) };
  commit();
  redrawAi();
}

async function undoPlan() {
  const r = state.ai.plan.result;
  const ch = state.ch;
  if (isPlayed() || !r?.before) return;
  // 反映したあとに自分で直した分も一緒に戻るので、先に確かめる
  if (!sameAllocation(allocationOf(ch), allocationOf(r.character))) {
    const pick = await askChoice({ title: '反映する前に戻しますか', body: '反映したあとに自分で直した能力・技能・特徴も、反映する前の状態に戻ります。', options: [{ id: 'undo', label: '戻す', primary: true }] });
    if (pick !== 'undo' || state.ch !== ch) return;
  }
  Object.assign(ch, structuredClone(r.before));
  state.ai.hand = r.hand;
  r.before = null;
  r.quiet = false;
  commit();
  redrawAi();
}

/** 並び順の違いは気にせず、同じ配分か。 */
function sameAllocation(x, y) {
  const key = (o) => JSON.stringify(NUMBERS.map((k) => Object.entries(o[k]).filter(([, v]) => v).sort(([p], [q]) => p.localeCompare(q)))
    .concat([o.traits, o.reincarnation].map((l) => l.map(entryKey).sort())));
  return key(x) === key(y);
}

/** 待っている間の1行と、中止のボタン。押した所のすぐ下に置く。同時に何か所かに出ることがあるので、ボタンのidは分ける。 */
export function waiting(id = 'btn-stop') {
  const { origin, plan, all } = state.ai;
  const job = origin.busy ? [origin.since, '名前と経緯を考えています…'] : [plan.since, plan.rest ? '残りのポイントの使い道を考えています…' : '能力と持ち物を決めています…'];
  return h('div', { class: 'waiting-row' }, waitLine(job[0], all ? `${origin.busy ? '1/2' : '2/2'}　${job[1]}` : job[1]),
    h('button', { type: 'button', class: 'btn small', id, onclick: stopAi }, '中止'));
}
