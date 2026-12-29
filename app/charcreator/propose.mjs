// 登録票の、AIに頼む所：経緯の空欄、能力と持ち物の配分、その2つを続ける「おまかせ」。
import { validateCharacter, skillValue, skillDef, detailText, pointBreakdown } from '../../engine/points.mjs';
import { ledger, coins, kitsFor, takeKit, isAutoGear } from '../../engine/gear.mjs';
import { readyGm } from '../adapters/gm.mjs';
import { h, $, askChoice, bringTo, ensureSeen, waitLine } from '../dom.mjs';
import { gearLine } from './gear.mjs';
import { buildSuggestPrompt, sanitizeProposal, addToAllocation, buildOriginPrompt, mergeOrigin } from './suggest.mjs';
import { state, commit, renderPanel, isPlayed, sceneWorld, jobKit, specialWord, ATTR_NAME } from './main.mjs';
import { renderGuide } from './guide.mjs';

/** 使い残しがこれ以上あれば、まだ配分の途中と見なす。 */
export const PLENTY = 10;

const NO_ORIGIN = { busy: false, ctl: null, message: '', isError: false, from: '' };
const NO_PLAN = { busy: false, ctl: null, result: null, error: null };
export const blankAi = () => ({ origin: { ...NO_ORIGIN }, plan: { ...NO_PLAN }, all: false });

/** AIに何か頼んでいる途中か。 */
export const aiBusy = () => state.ai.origin.busy || state.ai.plan.busy;
/** 頼んだものを止める。 */
export const stopAi = () => { state.ai.all = false; state.ai.origin.ctl?.abort(); state.ai.plan.ctl?.abort(); };

/** AIに頼んで失敗したときの文。code があるのは app/adapters/gm.mjs からのもので、そのまま出せる。 */
const aiErrorText = (e) => (typeof e?.code === 'string' && e.message ? e.message : '返ってきた内容を読み取れませんでした。もう一度押してください。');

// ---------- 名前と経緯 ----------

/** 空いている欄だけを考えてもらう。from は押した場所（'steps'：手順の札、'panel'：経緯のタブ）。待ちの表示と結果をそこに出す。できたら true。 */
export async function fillOrigin(from) {
  if (aiBusy()) return false;
  const ctl = new AbortController();
  const ch = state.ch;
  state.ai.origin = { busy: true, since: Date.now(), ctl, message: '', isError: false, from };
  redrawAi();
  if (from === 'steps') seeWaiting();
  let done;
  try {
    const gm = state.gm = await readyGm(ctl.signal);
    const raw = await gm.json(buildOriginPrompt(state.data, sceneWorld(), { name: ch.name, concept: ch.concept.trim(), origin: ch.origin }), { tier: 'default', signal: ctl.signal });
    if (state.ch !== ch) return false; // 待っている間に、別のキャラクターを開いた
    const filled = mergeOrigin(state.data, state.world, ch.origin, raw);
    for (const [key, id, label, max] of [['concept', '#f-concept', '人物像', 300], ['name', '#f-name', '名前', 40]]) {
      if (ch[key].trim() || typeof raw?.[key] !== 'string' || !raw[key].trim()) continue;
      ch[key] = $(id).value = raw[key].trim().slice(0, max);
      filled.unshift(label);
    }
    done = { isError: false, message: filled.length ? `埋めた欄：${filled.join('、')}。自由に書き換えてください。` : '埋める欄がありませんでした。書き直したい欄は、空にしてから押してください。' };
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

/**
 * 配分を頼み、できたらそのまま登録票に反映する。できたら true。
 *   rest：いまの配分は減らさず、残りのポイントだけを使ってもらう　base：足す元の配分（省くと、いまの配分）
 *   fixFrom：ルールに合わなかった案を直してもらうとき { raw, errors }
 */
export async function suggest({ rest = false, base = null, fixFrom = null } = {}) {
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
  const from = rest ? { ...ch, ...(base ?? allocationOf(ch)) } : null;
  // 同じ頼み方で押し直したら、前に見せた案を渡して違う案を頼む
  const about = JSON.stringify([ch.worldId, ch.incident, concept, ch.origin, rest]);
  const { shown } = state.ai.plan;
  const another = !fixFrom && shown?.about === about ? shown.raw : null;
  state.ai.plan = { busy: true, since: Date.now(), ctl, result: null, error: null, shown, rest };
  redrawAi();
  seeWaiting();
  let next;
  try {
    const gm = state.gm = await readyGm(ctl.signal);
    const kits = isAutoGear(ch) && !(rest && ch.kit);
    const prompt = buildSuggestPrompt(state.data, state.rules, sceneWorld(), {
      name: ch.name, concept, origin: ch.origin, pointsTotal: ch.pointsTotal, keep: keptCheats(), kits,
      previous: fixFrom?.raw ?? null, errors: fixFrom?.errors ?? null, another, rest: from,
    });
    const raw = await gm.json(prompt, { tier: 'default', signal: ctl.signal });
    if (state.ch !== ch) return false; // 待っている間に、別のキャラクターを開いた
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('配分の形になっていない');
    let s = sanitizeProposal(state.rules, state.data, raw, { ...ch }, keptCheats());
    if (rest) {
      // 返ってきた案がいまの配分を減らしていても、足した分だけを取り込む
      const sum = addToAllocation(state.rules, state.data, from, s.character);
      s = { ...s, character: sum.character, added: sum.added, dropped: [...s.dropped, ...sum.dropped], adjusted: [] };
    }
    // 持ち物を自分で選んでいなければ、案の人物に合う初期セットを持たせる
    if (kits) {
      const kit = state.rules.kits?.find((k) => k.id === s.kit) ?? kitsFor(state.rules, s.character, jobKit())[0]?.kit;
      if (kit) { takeKit(state.rules, s.character, kit); s.character.kit = kit.id; }
    }
    s.character.money = ledger(state.rules, s.character).money;
    const v = validateCharacter(state.rules, s.character, { phase: 'creation' });
    next = { result: { ...s, raw, validation: v, before: null, same: false, rest, base: from && allocationOf(from) }, error: null, shown: { about, raw } };
  } catch (e) {
    if (state.ch !== ch) return false;
    next = { result: null, error: { code: e?.code, message: aiErrorText(e), soft: ctl.signal.aborted } };
  }
  state.ai.plan = { ...NO_PLAN, shown, ...next };
  // ルールに合う案は、そのまま登録票に入れる。合わない案は、直してもらうか選んでもらう
  const good = !!next.result && !next.result.validation.errors.length;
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
    const bad = state.ch === ch && state.ai.all && state.ai.plan.result?.validation.errors;
    // 作成ルールに合わない案なら、1度だけ直してもらう
    if (!ok && bad?.length) ok = await suggest({ rest: state.ai.plan.result.rest, base: state.ai.plan.result.base, fixFrom: { raw: state.ai.plan.result.raw, errors: bad } });
  }
  // まだ大きく余っていれば、続けて残りも使ってもらう。戻すときは、まとめて頼む前まで戻せるようにする
  const { before } = state.ai.plan.result ?? {};
  if (ok && state.ai.all && before && pointBreakdown(state.rules, ch).unspent >= PLENTY && await suggest({ rest: true })) {
    const r = state.ai.plan.result;
    Object.assign(r, { before, rest: false, same: sameAllocation(before, allocationOf(r.character)) });
  }
  if (state.ch !== ch) return;
  state.ai.all = false;
  if (state.ai.plan.result) state.ai.plan.result.quiet = ok; // 紹介を先に見せるので、変わった所は畳んでおく
  redrawAi();
  bringTo(ok || !state.ai.plan.error ? $('#steps') : $('#proposal'));
}

/** 待ちの表示は手順の札に出る。札が画面の外にある所（返ってきた案の「別の案」など）から頼んだら、そこを見せる。 */
function seeWaiting() {
  const { top, bottom } = $('#btn-stop')?.getBoundingClientRect() ?? {};
  if (top < $('.bar').getBoundingClientRect().bottom || bottom > innerHeight - 70) bringTo($('#steps'));
}

/** 頼んでいる途中かどうかが変わったとき、関わる所を描き直す。 */
function redrawAi() {
  renderGuide(true);
  renderProposal();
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
  const { error, result: r } = state.ai.plan;
  if (state.ai.all || (!error && !r)) { box.replaceChildren(); return; }
  if (error) {
    box.replaceChildren(h('p', { class: error.soft ? 'hint' : 'status error' }, error.message));
    return;
  }
  const ch = r.character;
  const v = r.validation;
  const b = v.breakdown;
  const cap = state.data.core.creation.skillValueCap;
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
  const again = () => suggest({ rest: r.rest, base: r.base });
  box.replaceChildren(h('div', { class: 'proposal' },
    h('b', { class: 'proposal-title' }, `${!r.before ? '考えてもらった能力と持ち物です。まだ反映していません' : r.rest ? '残りのポイントの使い道を、登録票に反映しました' : '考えてもらった能力と持ち物を、登録票に反映しました'}（使用 ${b.spent} / ${b.total}pt）`),
    r.same ? h('p', {}, r.rest ? 'いまの配分に足せるものがありませんでした。「人物像」にこれから伸ばしたいことを書き足すと、見つかりやすくなります。' : 'いまの配分と同じになりました。「人物像」に得意なことや苦手なことを書き足すと、変わりやすくなります。') : null,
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
    h('div', { class: 'row-actions' },
      errors ? h('button', { class: 'btn primary', type: 'button', id: 'btn-fix', onclick: () => suggest({ rest: r.rest, base: r.base, fixFrom: { raw: r.raw, errors: v.errors } }) }, '問題を直してもらう') : null,
      r.before ? (r.same ? null : h('button', { class: 'btn', type: 'button', id: 'btn-undo', onclick: undoPlan }, '反映する前に戻す'))
        : h('button', { class: 'btn', type: 'button', id: 'btn-apply', onclick: () => { applyPlan(); bringTo(box); } }, errors ? 'このまま反映する' : 'もう一度反映する'),
      h('button', { class: 'btn', type: 'button', id: 'btn-another', onclick: again }, '別の案'),
      h('button', { class: 'btn', type: 'button', id: 'btn-close-plan', onclick: () => { state.ai.plan.result = null; renderProposal(); renderGuide(true); } }, '閉じる')),
  ));
}

function applyPlan() {
  if (isPlayed()) return;
  const r = state.ai.plan.result;
  const before = allocationOf(state.ch);
  const after = allocationOf(r.character);
  Object.assign(state.ch, structuredClone(after));
  r.before = before;
  r.same = sameAllocation(before, after);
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
  r.before = null;
  r.quiet = false;
  commit();
  redrawAi();
}

/** 並び順の違いは気にせず、同じ配分か。 */
function sameAllocation(x, y) {
  const key = (o) => JSON.stringify([o.attributes, o.derivedBought, o.skills].map((m) => Object.entries(m).filter(([, v]) => v).sort(([p], [q]) => p.localeCompare(q)))
    .concat([o.traits, o.reincarnation].map((l) => l.map((e) => `${e.id}/${e.level ?? ''}/${e.option ?? ''}`).sort())));
  return key(x) === key(y);
}

/** 待っている間の1行と、中止のボタン。押した所のすぐ下に置く。手順の札と経緯のタブの両方に出ることがあるので、ボタンのidは分ける。 */
export function waiting(id = 'btn-stop') {
  const { origin, plan, all } = state.ai;
  const job = origin.busy ? [origin.since, '名前と経緯を考えています…'] : [plan.since, plan.rest ? '残りのポイントの使い道を考えています…' : '能力と持ち物を決めています…'];
  return h('div', { class: 'waiting-row' }, waitLine(job[0], all ? `${origin.busy ? '1/2' : '2/2'}　${job[1]}` : job[1]),
    h('button', { type: 'button', class: 'btn small', id, onclick: stopAi }, '中止'));
}
