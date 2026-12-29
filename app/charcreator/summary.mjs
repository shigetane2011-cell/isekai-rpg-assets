// 登録票の集計：残りポイント、できあがりの具合、直す所、保存と出発のボタン。
import { validateCharacter, checkAs, skillValue, skillDef } from '../../engine/points.mjs';
import { ledger, coins } from '../../engine/gear.mjs';
import { h, $, askChoice, bringTo } from '../dom.mjs';
import { playWith } from '../session/main.mjs';
import { capSkills, originDefOf } from './suggest.mjs';
import { leftIssue, placeToCut } from './lists.mjs';
import { state, commit, hold, goPanel, isPlayed, dirty, isBlank, setStatus, specialWord, fmtSigned } from './main.mjs';
import { PLENTY, aiBusy, fillOrigin, suggest, hasOwnWork } from './propose.mjs';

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
  if (r.breakdown.unspent > 0) warn(`ポイントが${r.breakdown.unspent}残っています`, { tab: 'skills', skillTag: 'all', ownedOnly: false, skillQuery: '' });
  return { ...r, issues, errors: issues.filter((x) => x.level === 'error').map((x) => x.text) };
}

const skillPlace = (def) => (def ? { tab: 'skills', skillTag: 'all', ownedOnly: false, skillQuery: def.name, focus: [`sk-${def.id}`] } : { tab: 'skills' });
const traitPlace = (def) => (state.rules.reincarnation.has(def.id) ? { tab: 'reinc', reincGroup: 'all', reincQuery: def.name } : { tab: 'traits', traitKind: def.kind, traitGroup: 'all', traitQuery: def.name });

/** 点検の文から、直す欄を割り出す。 */
function placeOf(text) {
  const { rules, ch, data } = state;
  const at = (list) => list.filter((d) => text.startsWith(d.name)).sort((a, b) => b.name.length - a.name.length)[0];
  if (/^ポイントが .* 足りません/.test(text)) return placeToCut();
  if (text.startsWith('欠点の合計')) return { tab: 'traits', traitKind: 'disadvantage', traitGroup: 'all', traitQuery: '' };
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

/** いま片づけることを1つだけ言う。[表示の色, 文]。 */
export function standing(r) {
  const left = r.breakdown.unspent;
  if (r.errors.length) return ['bad', `直す所が${r.errors.length}件あります`];
  if (!state.ch.name.trim()) return ['warn', '名前がまだです'];
  if (left >= PLENTY && !isPlayed()) return ['warn', `${left}pt残っています`];
  if (dirty()) return ['warn', '保存していません'];
  return ['good', '出発できます'];
}

/** 冒険に出る。名前や能力がまだなら、先に決めるかを聞く。 */
export async function depart() {
  const r = evaluate();
  const left = r.breakdown.unspent;
  const named = !!state.ch.name.trim();
  if (!isPlayed() && (!named || left >= PLENTY)) {
    const ai = state.gm?.available !== false && !aiBusy();
    const pick = await askChoice({
      title: named ? `${left}pt残っています` : '名前がまだです',
      body: named ? 'このままでも出発できますが、使っていないポイントの分だけ、できることが少なくなります。' : 'このままでも出発できますが、物語の中で名前を呼んでもらえません。',
      options: [
        named ? { id: 'fix', label: ai ? (hasOwnWork() ? `残りの${left}ptを使ってもらう` : '能力と持ち物を決めてもらう') : '自分で使う', primary: true } : { id: 'fix', label: ai ? '名前と経緯を考えてもらう' : '名前を書く', primary: true },
        { id: 'go', label: 'このまま冒険に出る' }],
    });
    if (pick === 'fix') {
      if (!ai) { if (named) goPanel({ tab: 'attrs' }); else goIssue({ go: { field: 'f-name' } }); return; }
      bringTo($('#steps'));
      if (named) await suggest({ rest: hasOwnWork() }); else await fillOrigin('steps');
      return;
    }
    if (pick !== 'go') return;
  }
  await playWith({ characterId: state.ch.id });
}

// ---------- 保存と出発のボタン ----------

const inSight = new Set(); // 画面に見えている案内（はじめ方、手順の札）

/** 保存の行は1つだけ作り、広い画面では集計のいちばん上、狭い画面では下の帯へ移す。 */
export function wireSave() {
  const narrow = matchMedia('(max-width: 960px)');
  const place = () => $(narrow.matches ? '#dock-save' : '#save-home').append($('#save-row'));
  narrow.addEventListener('change', place);
  place();
  $('#btn-depart').addEventListener('click', depart);
  $('#dock-sum').addEventListener('click', () => bringTo($('#summary')));
  // 手順の札が見えている間は、そちらに青いボタンがあるので、保存は白にする
  const watch = new IntersectionObserver((list) => {
    for (const x of list) if (x.isIntersecting) inSight.add(x.target); else inSight.delete(x.target);
    renderSave();
  }, { rootMargin: '-90px 0px -70px 0px' }); // 上と下の帯に隠れた分は、見えていないと数える
  for (const id of ['#start', '#steps']) watch.observe($(id));
}

export function renderSave(r = null) {
  if (!state.ch) return;
  r ??= evaluate();
  const unsaved = dirty();
  const saved = !!state.ch.id && !unsaved;
  const guided = aiBusy() || [...inSight].some((el) => el.querySelector('.btn.primary'));
  const btn = $('#btn-save');
  btn.textContent = state.saving ? '保存しています…' : saved ? '保存済み' : '保存する';
  btn.disabled = state.saving || saved || isBlank();
  btn.classList.toggle('primary', !!unsaved && !guided);
  const go = $('#btn-depart');
  go.hidden = !saved || !!r.errors.length;
  go.classList.toggle('primary', !guided);
  const [kind, text] = standing(r);
  for (const el of [$('#sum-standing'), $('#dock-issues')]) { el.textContent = text; el.className = `standing ${kind}`; }
  $('#save-note').textContent = saved && state.savedAt ? `保存しました ${state.savedAt}` : '';
}

// ---------- 集計欄 ----------

export function renderSummary() {
  const r = evaluate();
  const b = r.breakdown;
  const d = r.derived;
  const c = state.data.core.creation;
  const { ch, rules } = state;
  const pct = Math.min(100, Math.round((b.spent / Math.max(1, b.total)) * 100));
  const over = b.unspent < 0;
  const played = isPlayed();
  const type = originDefOf(state.data, ch.origin);

  $('#sum-name').textContent = ch.name || '名前なし';
  $('#sum-who').textContent = [type?.name, state.world?.title].filter(Boolean).join('／');

  const known = Object.entries(r.skillValues).filter(([id, v]) => v !== null && ch.skills[id] > 0).sort((x, y) => y[1] - x[1]);
  const top = known.slice(0, 6).map(([id, v]) => h('li', {}, h('span', {}, skillDef(rules, ch, id)?.name ?? id), h('span', { class: 'num' }, v)));
  const issues = r.issues.map((x) => h('li', { class: x.level }, x.go ? h('button', { type: 'button', onclick: () => goIssue(x) }, x.text) : x.text));
  const overCap = !played && Object.values(r.skillValues).some((v) => v !== null && v > c.skillValueCap);

  // 内訳の行は、押すとその欄へ移る
  const row = (label, change, n, limit = null) => h('tr', {}, h('td', {}, h('button', { type: 'button', class: 'text-link', onclick: () => goPanel(change) }, label)), h('td', { class: 'n' }, n, limit === null || played ? null : h('small', {}, ` / ${limit}`)));
  const total = h('input', { id: 'f-total', type: 'number', min: 50, max: 500, step: 5, value: ch.pointsTotal, class: 'num' });
  total.addEventListener('change', () => {
    ch.pointsTotal = Math.max(50, Math.min(500, Math.round(Number(total.value) || c.startingPoints)));
    commit({ panel: false });
  });
  const at = ch.attributes;
  hold(() => $('#summary-body').replaceChildren(
    h('div', { class: 'sec' },
      h('div', { class: 'meter' },
        h('div', { class: 'big' }, h('span', {}, '残りポイント'), h('strong', { class: over ? 'over num' : 'num' }, b.unspent)),
        h('div', { class: 'bar' }, h('span', { class: over ? 'over' : '', style: `width:${pct}%` }))),
      h('details', { class: 'split', open: state.splitOpen, ontoggle: (e) => { state.splitOpen = e.target.open; } },
        h('summary', {}, '内訳', h('span', { class: 'meta' }, played ? `使用 ${b.spent} / ${b.total}` : `欠点 ${b.disadvantages} / ${c.disadvantageLimit}　${specialWord()} ${b.reincarnation} / ${c.reincarnationLimit}`)),
        h('table', { class: 'bd' }, h('tbody', {},
          row('能力値', { tab: 'attrs' }, b.attrs + b.derived),
          row('技能', { tab: 'skills', skillTag: 'all', ownedOnly: false, skillQuery: '' }, b.skills),
          row('有利な特徴', { tab: 'traits', traitKind: 'advantage', traitGroup: 'all', traitQuery: '' }, b.advantages),
          row('欠点', { tab: 'traits', traitKind: 'disadvantage', traitGroup: 'all', traitQuery: '' }, b.disadvantages, c.disadvantageLimit),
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
  $('#dock-points').classList.toggle('over', over);
  // 直す所のある欄は、タブに印を付ける
  const alerts = new Set(r.issues.filter((x) => x.level === 'error' && !x.text.startsWith('ポイントが')).map((x) => x.go?.tab));
  for (const t of document.querySelectorAll('#tabs .tab')) t.classList.toggle('alert', alerts.has(t.dataset.tab));
  renderSave(r);
}

function fixOverCap() {
  const adjusted = capSkills(state.rules, state.ch, state.data.core.creation.skillValueCap);
  commit();
  if (adjusted.length) setStatus(`下げた技能：${adjusted.map((a) => `${skillDef(state.rules, state.ch, a.id)?.name ?? a.id} ${a.from}→${a.to}pt`).join('、')}。浮いたポイントは他に使えます。`);
}
