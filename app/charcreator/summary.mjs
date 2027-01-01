// 登録票の集計：残りポイント、できあがりの具合、直す所、保存と出発のボタン。
import { validateCharacter, checkAs, skillValue, skillDef } from '../../engine/points.mjs';
import { ledger, coins } from '../../engine/gear.mjs';
import { h, $, askChoice, bringTo } from '../dom.mjs';
import { playWith, resumeAdventure } from '../session/main.mjs';
import { capSkills, originDefOf } from './suggest.mjs';
import { state, commit, hold, goPanel, isPlayed, dirty, isBlank, setStatus, specialWord, fmtSigned, joining, joinTable, makeScenario } from './main.mjs';
import { PLENTY, aiBusy, fillOrigin, suggest, hasOwnWork, waiting } from './propose.mjs';
import { leftIssue, placeToCut } from './lists.mjs';
import { tripOf } from './library.mjs';

// ---------- 点検 ----------

/** いまの登録票を点検する。issues は確認事項 { level, text, go } で、go は直す欄（なければ null）。 */
export function evaluate() {
  const { ch, rules } = state;
  ch.money = ledger(rules, ch).money;
  const r = validateCharacter(rules, ch, checkAs(ch));
  const word = specialWord();
  const issues = [
    ...r.errors.map((text, i) => { const left = r.unknown.find((x) => x.at === i); return left ? leftIssue(left) : { level: 'error', text: text.replace(/^転生技能の/, `${word}の`), go: placeOf(text) }; }),
    ...(ch.money < 0 ? [{ level: 'error', text: `持ち物の代金が、所持金より${coins(state.world, -ch.money)}多くなっています`, go: { tab: 'gear', focus: ['gear-own'] } }] : []),
  ];
  const warn = (text, go = null) => issues.push({ level: 'warn', text, go });
  for (const e of ch.equipment) {
    const def = rules.equipment.get(e.id);
    if (def?.minSt && e.equipped && ch.attributes.st < def.minSt) {
      warn(def.kind === 'armor' ? `${def.name}は筋力${def.minSt}以上が必要です（現在${ch.attributes.st}）` : `${def.name}を扱うには筋力が${def.minSt - ch.attributes.st}足りないので、命中が下がります`, { tab: 'gear', focus: [`eq-${def.id}`] });
    }
    if (def?.skill && e.equipped && skillValue(rules, ch, def.skill) === null) {
      const skill = skillDef(rules, ch, def.skill);
      warn(`${def.name}は、技能「${skill?.name}」を習得しないと扱えません`, skillPlace(skill));
    }
  }
  if (ch.pointsDebt) warn(`呪いが解けて消えた欠点の分のポイントを、あと${ch.pointsDebt}返します。次にもらう成長ポイントが、先にそこへ回ります`);
  if (!ch.name.trim()) warn('名前がまだです', { field: 'f-name' });
  if (!ch.origin?.type) warn('転生のしかたを選んでいません', { tab: 'origin' });
  return { ...r, issues, errors: issues.filter((x) => x.level === 'error').map((x) => x.text) };
}

const skillPlace = (def) => (def ? { tab: 'skills', skillTag: 'all', ownedOnly: false, skillQuery: def.name, focus: [`sk-${def.id}`] } : { tab: 'skills' });
const traitPlace = (def) => (state.rules.reincarnation.has(def.id) ? { tab: 'reinc', reincGroup: 'all', reincQuery: def.name } : { tab: 'traits', traitKind: def.kind, traitGroup: 'all', traitQuery: def.name });

/** 点検の文から、直す欄を割り出す。 */
function placeOf(text) {
  const { rules, ch, data } = state;
  const at = (list) => list.filter((d) => text.startsWith(d.name)).sort((a, b) => b.name.length - a.name.length)[0];
  if (/^ポイントが .* 足りません/.test(text)) return placeToCut();
  if (text.startsWith('能力値を下げること')) return { tab: 'attrs' };
  if (text.startsWith('欠点で戻る')) return { tab: 'traits', traitKind: 'disadvantage', traitGroup: 'all', traitQuery: '' };
  if (text.startsWith('転生技能の合計')) return { tab: 'reinc', reincGroup: 'all', reincQuery: '' };
  if (text.includes('転生のしかた') && !text.includes('自動で付く')) return { tab: 'origin' };
  // 「〜には「魔法適性」が必要です」は、足りない特徴のほうへ
  const need = /には「(.+?)」が必要です/.exec(text)?.[1];
  const needed = need && [...rules.traits.values()].find((d) => d.name === need);
  if (needed) return { ...traitPlace(needed), focus: [`tr-${needed.id}`] };
  const mine = [...ch.traits, ...ch.reincarnation].map((e) => rules.traits.get(e.id) ?? rules.reincarnation.get(e.id)).filter(Boolean);
  const trait = at(mine) ?? mine.find((d) => text.includes(`「${d.name}」`));
  if (trait) return { ...traitPlace(trait), focus: [`target-${trait.id}`, `detail-${trait.id}`, `opt-${trait.id}`, `tr-${trait.id}`] };
  if (text.includes('転生技能を取れません')) return { tab: 'reinc', reincGroup: 'all', reincQuery: '' };
  const item = at(ch.equipment.map((e) => rules.equipment.get(e.id)).filter(Boolean));
  if (item) return { tab: 'gear', focus: [`eq-${item.id}`] };
  if (at([...data.core.attributes, ...data.core.derived])) return { tab: 'attrs' };
  const skill = at(Object.keys(ch.skills).map((id) => skillDef(rules, ch, id)).filter(Boolean));
  return skill ? skillPlace(skill) : null;
}

/** 確認事項の、直す欄へ移って、書く所にカーソルを置く。 */
export function goIssue({ go }) {
  if (!go) return;
  if (go.field) { bringTo($('#basics')); document.getElementById(go.field).focus({ preventScroll: true }); return; }
  const { focus = [], ...change } = go;
  goPanel(change);
  const el = focus.map((id) => document.getElementById(id)).find((x) => x && !x.disabled);
  if (!el) return;
  el.focus({ preventScroll: true });
  if (el.matches('h3')) { bringTo(el); return; } // 見出しなら、その下の一覧が読めるように頭へ
  // 貼り付いた絞り込みの下に隠れないように、画面の中ほどへ
  const y = el.getBoundingClientRect();
  if (y.top < 260 || y.bottom > innerHeight - 120) el.scrollIntoView({ block: 'center' });
}

// ---------- できあがりの具合 ----------

/** いま片づけることを1つだけ言う。[表示の色, 文, 直す欄（あれば）]。 */
export function standing(r) {
  const left = r.breakdown.unspent;
  if (state.ai.plan.busy) return ['busy', 'AIが使い道を決めています'];
  if (state.ai.origin.busy) return ['busy', 'AIが名前と経緯を考えています'];
  if (r.errors.length) return ['bad', `直す所が${r.errors.length}件あります`];
  if (!state.ch.name.trim()) return ['warn', '名前がまだです', { field: 'f-name' }];
  if (left >= PLENTY && !isPlayed()) return ['warn', 'まだポイントを使えます', { tab: 'attrs' }];
  if (dirty()) return ['warn', '保存していません'];
  return ['good', onward(r).standing];
}

/** 保存した人で、次にすること { label, run, text, standing }。直す所が残っていて進めないときは null。 */
export function onward(r) {
  const trip = tripOf(state.ch);
  const table = joining();
  if (trip && !table) return { label: '続きをする', run: () => resumeAdventure(trip), standing: `冒険の途中（『${trip.title}』）`, text: `『${trip.title}』の途中です。ここで直した分は、次の冒険から効きます。` };
  if (r.errors.length) return null;
  if (table) return { label: '卓に戻って加わる', run: depart, standing: '卓に加われます', text: `この人で「${table.title}」に加われます。` };
  if (state.noScenario) return { label: 'この世界のシナリオを作る', run: makeScenario, standing: 'あとはシナリオだけです', text: 'この世界のシナリオができれば、この人で冒険に出られます。' };
  return { label: '冒険に出る', run: depart, standing: '出発できます', text: 'この人で冒険に出られます。' };
}

/** 冒険に出る（卓から来ていれば、卓に戻る）。名前や能力がまだなら、先に決めるかを聞く。 */
async function depart() {
  const r = evaluate();
  const left = r.breakdown.unspent;
  const named = !!state.ch.name.trim();
  if (!isPlayed() && (!named || left >= PLENTY)) {
    const ai = state.gm?.available !== false && !aiBusy();
    const pick = await askChoice({
      title: named ? `${left}pt残っています` : '名前がまだです',
      body: named ? `このままでも${joining() ? '加われ' : '出発でき'}ますが、使っていないポイントの分だけ、できることが少なくなります。` : `このままでも${joining() ? '加われ' : '出発でき'}ますが、物語の中で名前を呼んでもらえません。`,
      options: [
        named ? { id: 'fix', label: ai ? (hasOwnWork() ? `残りの${left}ptを使ってもらう` : '能力と持ち物を決めてもらう') : '自分で使う', primary: true } : { id: 'fix', label: ai ? '名前と経緯を考えてもらう' : '名前を書く', primary: true },
        { id: 'go', label: joining() ? 'このまま卓に戻る' : 'このまま冒険に出る' }],
    });
    if (pick === 'fix') {
      if (!ai) { if (named) goPanel({ tab: 'attrs' }); else goIssue({ go: { field: 'f-name' } }); return; }
      bringTo($('#steps'));
      if (named) await suggest({ rest: hasOwnWork() }); else await fillOrigin('steps');
      return;
    }
    if (pick !== 'go') return;
  }
  if (joining()) joinTable(); else await playWith({ characterId: state.ch.id });
}

// ---------- 保存と出発のボタン ----------

/** 登録票の下の端。狭い画面では、下の帯の上まで。 */
export const floorOf = () => { const dock = $('.dock').getBoundingClientRect(); return dock.height ? dock.top : innerHeight; };

/** 札や案の青いボタンが、上と下の帯に隠れずに見えているか。見えていれば、保存の行のほうは白にして、青を1つに絞る。 */
function guided() {
  const top = $('.bar').getBoundingClientRect().bottom;
  const floor = floorOf();
  return [...document.querySelectorAll(':is(#start, #steps, #proposal) .btn.primary')].some((el) => { const r = el.getBoundingClientRect(); return r.height > 0 && r.top >= top && r.bottom <= floor; });
}

/** 保存の行は1つだけ作り、広い画面では集計のいちばん上、狭い画面では下の帯へ移す。 */
export function wireSave() {
  const narrow = matchMedia('(max-width: 960px)');
  const place = () => $(narrow.matches ? '#dock-save' : '#save-home').append($('#save-row'));
  narrow.addEventListener('change', place);
  place();
  $('#btn-depart').addEventListener('click', () => onward(evaluate())?.run());
  $('#dock-sum').addEventListener('click', () => bringTo($('#summary')));
  // 画面を送ると、札の青いボタンが見えたり隠れたりする
  let asked = 0;
  const look = () => { asked ||= requestAnimationFrame(() => { asked = 0; if (!$('#view-create').hidden && state.ch) paintSave(); }); };
  for (const type of ['scroll', 'resize']) addEventListener(type, look, { passive: true });
}

/** 保存の行のボタンのうち、いま押してほしいほうを青くする。 */
function paintSave() {
  const calm = aiBusy() || guided();
  $('#btn-save').classList.toggle('primary', !!dirty() && !calm);
  $('#btn-depart').classList.toggle('primary', !calm);
}

export function renderSave(r = null) {
  if (!state.ch) return;
  r ??= evaluate();
  const unsaved = dirty();
  const saved = !!state.ch.id && !unsaved;
  const btn = $('#btn-save');
  btn.textContent = state.saving ? '保存しています…' : saved ? '保存済み' : '保存する';
  btn.disabled = state.saving || saved || isBlank();
  const go = $('#btn-depart');
  const next = saved ? onward(r) : null;
  go.hidden = !next;
  if (next) go.textContent = next.label;
  paintSave();
  const [kind, text, place] = standing(r);
  for (const el of [$('#sum-standing'), $('#dock-issues')]) el.className = `standing ${kind}`;
  hold(() => $('#sum-standing').replaceChildren(place ? h('button', { type: 'button', class: 'text-link', id: 'btn-standing', onclick: () => goIssue({ go: place }) }, text) : text));
  $('#dock-issues').textContent = text;
  $('#save-note').textContent = saved && state.savedAt ? `保存しました ${state.savedAt}` : '';
}

// ---------- 集計欄 ----------

export function renderSummary() {
  const r = evaluate();
  const b = r.breakdown;
  const d = r.derived;
  const c = state.rules.core.creation;
  const { ch, rules } = state;
  const pct = Math.min(100, Math.round((b.spent / Math.max(1, b.total)) * 100));
  const over = b.unspent < 0;
  const played = isPlayed();
  const type = originDefOf(state.data, ch.origin);

  $('#sum-name').textContent = ch.name || '名前なし';
  $('#sum-who').textContent = [joining() ? `「${joining().title}」に加わる人` : '', type?.name, state.world?.title].filter(Boolean).join('／');

  const known = Object.entries(r.skillValues).filter(([id, v]) => v !== null && ch.skills[id] > 0).sort((x, y) => y[1] - x[1]);
  const top = known.slice(0, 6).map(([id, v]) => h('li', {}, h('span', {}, skillDef(rules, ch, id)?.name ?? id), h('span', { class: 'num' }, v)));
  const head = standing(r)[1]; // 頭に出ていることは、下で繰り返さない
  const issues = r.issues.filter((x) => x.text !== head).map((x) => h('li', { class: x.level }, x.go ? h('button', { type: 'button', onclick: () => goIssue(x) }, x.text) : x.text));
  const overCap = !played && Object.values(r.skillValues).some((v) => v !== null && v > c.skillValueCap);

  // 内訳の行は、押すとその欄へ移る
  const row = (label, change, n, limit = null) => h('tr', {}, h('td', {}, h('button', { type: 'button', class: 'text-link', onclick: () => goPanel(change) }, label)), h('td', { class: 'n' }, n, limit === null || played ? null : h('small', {}, ` / ${limit}`)));
  const total = h('input', { id: 'f-total', type: 'number', min: 50, max: 500, step: 5, value: ch.pointsTotal, class: 'num' });
  total.addEventListener('change', () => {
    ch.pointsTotal = Math.max(50, Math.min(500, Math.round(Number(total.value) || c.startingPoints)));
    commit({ panel: false });
  });
  const at = ch.attributes;
  const spare = !played && b.unspent > 0 && hasOwnWork() && !r.errors.length && state.gm?.available !== false; // 手で決めたあとの余りは、ここからでもAIに任せられる
  hold(() => $('#summary-body').replaceChildren(
    h('div', { class: 'sec' },
      h('div', { class: 'meter' },
        h('div', { class: 'big' }, h('span', {}, '残りポイント'), h('strong', { class: over ? 'over num' : 'num' }, b.unspent)),
        h('div', { class: 'bar' }, h('span', { class: over ? 'over' : '', style: `width:${pct}%` }))),
      state.ai.plan.busy && state.ai.plan.from === 'sum' ? waiting('btn-stop-sum') : spare ? h('button', { type: 'button', class: 'btn small', id: 'btn-use-ai', disabled: aiBusy(), onclick: () => suggest({ rest: true, from: 'sum' }) }, `残りの${b.unspent}ptをAIに使ってもらう`) : null,
      h('details', { class: 'split', open: state.splitOpen, ontoggle: (e) => { state.splitOpen = e.target.open; } },
        h('summary', {}, '内訳', h('span', { class: 'meta' }, played ? `使用 ${b.spent} / ${b.total}` : `欠点 ${b.disadvantages} / ${c.disadvantageLimit - b.lowered}　${specialWord()} ${b.reincarnation} / ${c.reincarnationLimit}`)),
        h('table', { class: 'bd' }, h('tbody', {},
          row('能力値', { tab: 'attrs' }, b.attrs + b.derived),
          row('技能', { tab: 'skills', skillTag: 'all', ownedOnly: false, skillQuery: '' }, b.skills),
          row('有利な特徴', { tab: 'traits', traitKind: 'advantage', traitGroup: 'all', traitQuery: '' }, b.advantages),
          row('欠点', { tab: 'traits', traitKind: 'disadvantage', traitGroup: 'all', traitQuery: '' }, b.disadvantages, c.disadvantageLimit - b.lowered),
          row(specialWord(), { tab: 'reinc', reincGroup: 'all', reincQuery: '' }, b.reincarnation, c.reincarnationLimit),
          h('tr', { class: 'total' }, h('td', {}, '使用 / 合計'), h('td', { class: 'n' }, `${b.spent} / ${b.total}`)))),
        h('div', { class: 'points-total' }, h('label', { for: 'f-total' }, played ? '成長を含むポイント' : '初期ポイント'), total)),
      issues.length ? h('ul', { class: 'issues', 'aria-label': '確認事項' }, issues) : null,
      overCap ? h('button', { class: 'btn small', type: 'button', id: 'btn-cap', onclick: fixOverCap }, `上限を超えた技能を${c.skillValueCap}以内に下げる`) : null),
    h('div', { class: 'sec' },
      h('dl', { class: 'stats main-stats' }, [['筋力', at.st], ['敏捷', at.dx], ['知力', at.iq], ['体力', at.ht]].map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', { class: 'num' }, v)))),
      h('dl', { class: 'stats' }, [['HP', d.hp], ['MP', d.mp], ['意志', d.will], ['知覚', d.per], ['速度', d.speed], ['回避', d.dodge], ['ダメージ', fmtSigned(d.str_bonus), '近くの武器で与えるダメージに足す数'], ['印象', fmtSigned(d.reaction), '人づきあいの判定（説得・交渉・威圧など）に足す数']]
        .map(([k, v, title]) => h('div', title ? { title } : {}, h('dt', {}, k), h('dd', { class: 'num' }, v))))),
    h('div', { class: 'sec' },
      h('h3', {}, '得意な技能'),
      top.length ? h('ul', { class: 'top-skills' }, top) : h('p', { class: 'hint' }, 'まだ技能を取っていません'),
      known.length > top.length ? h('button', { type: 'button', class: 'text-link', onclick: () => goPanel({ tab: 'skills', skillTag: 'all', skillQuery: '', ownedOnly: true }) }, `ほか${known.length - top.length}個を見る`) : null),
  ));

  $('#dock-points').textContent = b.unspent;
  $('#dock-total').textContent = b.total;
  $('#btn-remove').hidden = !state.library.some((x) => x.id === ch.id);
  $('#dock-points').classList.toggle('over', over);
  // 直す所のある欄は、タブに印を付ける
  const alerts = new Set(r.issues.filter((x) => x.level === 'error' && !x.text.startsWith('ポイントが')).map((x) => x.go?.tab));
  for (const t of document.querySelectorAll('#tabs .tab')) t.classList.toggle('alert', alerts.has(t.dataset.tab));
  renderSave(r);
}

function fixOverCap() {
  const adjusted = capSkills(state.rules, state.ch, state.rules.core.creation.skillValueCap);
  commit();
  if (adjusted.length) setStatus(`下げた技能：${adjusted.map((a) => `${skillDef(state.rules, state.ch, a.id)?.name ?? a.id} ${a.from}→${a.to}pt`).join('、')}。浮いたポイントは他に使えます。`);
}
