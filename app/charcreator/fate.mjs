// 転生ガチャの欄：好きな言葉から経緯・種族・境遇を引き、5つの候補から転生技能を選んでポイントで買う。
import { h, notify } from '../dom.mjs';
import { wide, focus, thumbImg, methodArt, CHEAT_ART } from '../art.mjs';
import { fateOptions, fateList, drawFate, chooseFate, redrawFate, fitFate, describeFate, fateRecord, fateTotal, looksModern } from '../../engine/fate.mjs';
import { traitCost } from '../../engine/points.mjs';

export const blankFate = () => ({ open: false, seed: '', typeId: '', modern: null, draw: null, drawn: '', picked: [], fresh: null, unfolded: [] });

const randomSeed = () => String(Math.floor(Math.random() * 1e8)).padStart(8, '0');
/** 言葉を入れずに引いたときの番号か。 */
const isNumber = (seed) => /^\d{8}$/.test(seed);
/** 引いた運命の呼び名。 */
export const fateTitle = (seed) => (isNumber(seed) ? '引いた運命' : `「${seed}」の運命`);
const LABEL = { method: '経緯', race: '種族', job: '境遇' };

const optsOf = (f, { template, data, rules, world }) => fateOptions(template, { origins: data.origins.origins, rules, world, typeId: f.typeId || null, modern: f.modern ?? looksModern(world) });

/** 世界を変えたときに、型の指定と引いた結果を、その世界で引ける形に直す。 */
export function refitFate(f, env) {
  const allowed = env.world?.reincarnation?.allowedOrigins;
  if (f.typeId && allowed && !allowed.includes(f.typeId)) f.typeId = '';
  f.modern = null;
  f.drawn = '';
  if (!f.draw) return;
  f.draw = fitFate(optsOf(f, env), f.draw);
  f.picked = f.picked.filter((id) => f.draw.cheats.includes(id));
}

/** 引いた結果を登録票へ渡す形にする。 */
export function fateResult(f, env) {
  const opts = optsOf(f, env);
  const d = describeFate(opts, f.draw);
  return { method: d.method, race: d.race, job: d.job, cheats: f.picked.map((id) => env.rules.reincarnation.get(id)), record: fateRecord(opts, f.draw) };
}

/**
 * f は blankFate() の状態、env は { template, data, rules, world, total }。total は、この人の持ち点の合計。
 *   render()：描き直す　drawn()：引いたあと、結果の頭を見せる　close()：閉じる　places：世界と異変を選ぶ欄
 *   actions(spent, special)：結果に付ける、使い道の帯。spent は選んだ合計、special は「転生技能」か「覚醒スキル」（引けない人は null）
 */
export function fatePanel(f, env, { render, drawn, close, places, actions }) {
  const { data, world } = env;
  const opts = optsOf(f, env);
  const seed = h('input', { id: 'fate-seed', value: f.seed, maxlength: 60, autocomplete: 'off', placeholder: '例：運命、猫、2026' });
  const draw = (word) => {
    const before = JSON.stringify(f.draw);
    f.seed = f.drawn = word;
    f.draw = drawFate(opts, word || randomSeed());
    f.picked = [];
    f.fresh = 'all';
    render();
    drawn();
    if (JSON.stringify(f.draw) === before) notify('同じ言葉なので、同じ結果です。変えたいときは、言葉を書き換えるか「もう一度引く」を押してください。');
  };
  // 引くボタンは1つ。言葉があればその言葉で、なければおまかせで引く。引いたあとは、言葉を書き換えたときと、結果に手を入れたときだけ出す
  const pull = h('button', { type: 'button', class: `btn${f.draw ? '' : ' primary'}`, id: 'fate-draw', onclick: () => draw(seed.value.trim()) });
  const mark = () => { const word = seed.value.trim(); pull.textContent = word ? 'この言葉で引く' : 'おまかせで引く'; pull.hidden = !!f.draw && (!word || word === f.drawn); };
  mark();
  seed.addEventListener('input', () => { f.seed = seed.value; mark(); });
  seed.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); draw(seed.value.trim()); } });
  const allowed = world?.reincarnation?.allowedOrigins;
  const type = h('select', { id: 'fate-type' }, h('option', { value: '' }, 'おまかせ'),
    data.origins.origins.filter((o) => !allowed || allowed.includes(o.id)).map((o) => h('option', { value: o.id, selected: f.typeId === o.id }, o.name)));
  type.addEventListener('change', () => {
    f.typeId = type.value;
    f.drawn = '';
    if (f.draw) { f.draw = fitFate(optsOf(f, env), f.draw); f.picked = f.picked.filter((id) => f.draw.cheats.includes(id)); f.fresh = 'all'; }
    render();
  });
  const modern = h('input', { type: 'checkbox', id: 'fate-modern', checked: f.modern ?? looksModern(world) });
  modern.addEventListener('change', () => { f.modern = modern.checked; render(); });

  return [
    h('div', { class: 'sec' },
      h('div', { class: 'gacha-head' }, h('h2', {}, '転生ガチャ'), h('button', { type: 'button', class: 'btn small', id: 'fate-close', onclick: close }, '閉じる')),
      h('p', {}, 'どんな生まれで、どんな力を持つ人かを引きます。好きな言葉を入れると、その言葉で結果が決まります。'),
      h('p', { class: 'hint' }, `「${world?.title ?? ''}」では${fateTotal(opts).toLocaleString('ja-JP')}通り。同じ世界で同じ言葉なら、いつ誰が引いても同じ結果です。`),
      h('div', { class: 'gacha-form' },
        h('div', { class: 'field wide' }, h('label', { for: 'fate-seed' }, '好きな言葉（なくてもよい）'), seed),
        places,
        h('div', { class: 'field' }, h('label', { for: 'fate-type' }, '転生のしかた'), type)),
      opts.ownJobs ? null : h('label', { class: 'check', for: 'fate-modern' }, modern, '境遇を現代の言い方にする'),
      h('div', { class: 'row-actions' }, pull)),
    f.draw ? h('div', { class: 'sec', id: 'fate-result' }, resultCards(f, env, opts, { render, again: () => draw('') })) : null,
    f.draw ? actions(sumOf(f, env), f.draw.cheats.length ? specialOf(env, describeFate(opts, f.draw)) : null) : null,
  ];
}

/** 転生していない覚醒者の力は「覚醒スキル」と呼ぶ。 */
const specialOf = (env, d) => (env.data.origins.origins.find((x) => x.id === d.method.origin)?.reincarnated === false ? '覚醒スキル' : '転生技能');
const costOf = (env, id) => traitCost(env.rules.reincarnation.get(id), {});
const sumOf = (f, env) => f.picked.reduce((n, id) => n + costOf(env, id), 0);

function resultCards(f, env, opts, { render, again }) {
  const fate = f.draw;
  const d = describeFate(opts, fate);
  const fresh = f.fresh;
  f.fresh = null;
  const deal = (axis) => (fresh === 'all' || fresh === axis ? ' deal' : '');
  const change = (next, axis) => {
    f.draw = next;
    f.drawn = '';
    f.picked = f.picked.filter((id) => next.cheats.includes(id));
    f.fresh = axis;
    render();
  };
  const card = (axis, i) => {
    const list = fateList(opts, fate, axis);
    const o = d[axis];
    const select = h('select', { id: `fate-${axis}`, 'aria-label': `${LABEL[axis]}を選ぶ` }, list.map((x) => h('option', { value: x.id, selected: x.id === o.id }, `${x.name}（${x.note}）`)));
    select.addEventListener('change', () => change(chooseFate(opts, fate, axis, select.value), axis));
    const art = axis === 'method' ? methodArt(o) : null;
    const originName = axis === 'method' ? env.data.origins.origins.find((x) => x.id === o.origin)?.name : null;
    const rare = axis === 'race' && list.length > 1 && o.local === false && list.some((x) => x.local);
    return h('div', {
      class: `gacha-row fate-${axis}${art ? ' card-type' : ''}${deal(axis)}`, 'data-axis': axis,
      style: `--i:${fresh === 'all' ? i : 0};${art ? `background-image:url("${wide(art)}");background-position:${focus(art)}` : ''}`,
    },
    h('span', { class: 'gacha-label' }, LABEL[axis], originName && originName !== o.name ? h('span', { class: 'pill' }, `転生のしかた：${originName}`) : rare ? h('span', { class: 'pill warn' }, 'この世界では珍しい') : null),
    h('p', { class: 'gacha-name' }, o.name),
    h('p', { class: 'gacha-note' }, o.note),
    h('div', { class: 'gacha-tools' }, select,
      h('button', { type: 'button', class: 'btn small', disabled: list.length < 2, 'aria-label': `${LABEL[axis]}を引き直す`, onclick: () => change(redrawFate(opts, fate, axis), axis) }, '引き直す')));
  };

  const groups = env.data.reincarnation.groups ?? {};
  const limit = env.rules.core.creation.reincarnationLimit;
  const spent = sumOf(f, env);
  const cheat = (def, i) => {
    const on = f.picked.includes(def.id);
    const cost = costOf(env, def.id);
    const clash = f.picked.map((id) => env.rules.reincarnation.get(id)).find((x) => x.id !== def.id && (x.excludes?.includes(def.id) || def.excludes?.includes(x.id)));
    const no = !on && (spent + cost > limit || !!clash);
    const box = h('input', { type: 'checkbox', id: `cheat-${def.id}`, checked: on, disabled: no });
    box.addEventListener('change', () => { f.picked = on ? f.picked.filter((x) => x !== def.id) : [...f.picked, def.id]; render(); });
    const need = def.requiresTrait ? env.rules.traits.get(def.requiresTrait) : null;
    const [effect, price] = splitPrice(def.description);
    // 狭い画面では、できることと代償を畳んでおき、「くわしく」で開く（広い画面では、はじめから全部見える）
    const unfolded = f.unfolded.includes(def.id);
    const more = h('button', { type: 'button', class: 'text-link cheat-more', id: `more-${def.id}`, 'aria-expanded': String(unfolded), onclick: () => { f.unfolded = unfolded ? f.unfolded.filter((x) => x !== def.id) : [...f.unfolded, def.id]; render(); } }, unfolded ? '畳む' : 'くわしく');
    return h('label', { class: `cheat${on ? ' selected' : ''}${no ? ' off' : ''}${unfolded ? ' unfolded' : ''}${deal('cheats')}`, for: `cheat-${def.id}`, style: `--i:${fresh === 'all' ? i + 3 : i}` },
      thumbImg(CHEAT_ART[def.group]),
      h('span', { class: 'cheat-top' }, h('span', { class: 'gacha-label' }, groups[def.group] ?? ''), h('b', { class: 'cheat-cost num' }, cost, h('small', {}, def.costPerLevel ? 'pt〜' : 'pt'))),
      h('span', { class: 'cheat-name' }, box, def.name),
      h('span', { class: 'cheat-note' }, def.cheat.note),
      h('span', { class: 'cheat-effect' }, effect),
      price ? h('span', { class: 'cheat-price' }, price) : null,
      need ? h('span', { class: 'cheat-need' }, `「${need.name}」も必要（登録票に入れるときに一緒に加えます）`) : null,
      no ? h('span', { class: 'cheat-no' }, clash ? `「${clash.name}」とは一緒に取れません` : `合計${limit}ptを超えるので選べません`) : null,
      more);
  };
  const special = specialOf(env, d);

  return [
    h('div', { class: 'gacha-head' }, h('h2', {}, fateTitle(fate.seed)), h('button', { type: 'button', class: 'btn small', id: 'fate-again', onclick: again }, 'もう一度引く')),
    isNumber(fate.seed) || fate.changed.length ? h('p', { class: 'hint' }, [isNumber(fate.seed) ? `番号 ${fate.seed}（「好きな言葉」にこの番号を入れると、同じ結果になります）` : null, fate.changed.length ? `引いた結果から変えた要素：${fate.changed.map((a) => LABEL[a] ?? `${special}の候補`).join('、')}` : null].filter(Boolean).join('　')) : null,
    h('div', { class: 'gacha-rows fate-rows' }, ['method', 'race', 'job'].map(card)),
    d.cheats.length ? h('div', { class: 'gacha-head', id: 'fate-cheats' }, h('h3', {}, `持って行く${special}を選ぶ`),
      h('button', { type: 'button', class: 'btn small', id: 'cheat-redraw', onclick: () => change(redrawFate(opts, fate, 'cheats'), 'cheats') }, '候補の5つを引き直す')) : h('p', { class: 'hint' }, '現地人は転生していないので、転生技能は引けません。'),
    d.cheats.length ? h('p', { class: 'hint' }, `持ち点は全部で${env.total}pt。ここで使った残りで、能力や技能を取ります（${limit}ptまで）。`) : null,
    d.cheats.length ? h('div', { class: 'cheats' }, d.cheats.map(cheat)) : null,
  ];
}

/** 説明文を、できることと代償に分ける。 */
function splitPrice(text) {
  const i = text.indexOf('代償：');
  return i < 0 ? [text, null] : [text.slice(0, i).trim(), text.slice(i)];
}
