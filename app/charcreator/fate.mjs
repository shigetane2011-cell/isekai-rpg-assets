// 転生ガチャの欄：シード値で転生方法・種族・境遇を引き、5つのチート候補から転生技能を選んでポイントで買う。
import { h, notify } from '../dom.mjs';
import { wide, focus, thumbImg, methodArt, CHEAT_ART } from '../art.mjs';
import { fateOptions, fateList, drawFate, chooseFate, redrawFate, fitFate, describeFate, fateRecord, fateTotal, looksModern } from '../../engine/fate.mjs';
import { traitCost } from '../../engine/points.mjs';

export const blankFate = () => ({ open: false, seed: '', typeId: '', modern: null, draw: null, picked: [], fresh: null });

const randomSeed = () => String(Math.floor(Math.random() * 1e8)).padStart(8, '0');
const LABEL = { method: '転生方法', race: '種族', job: '境遇' };

const optsOf = (f, { template, data, rules, world }) => fateOptions(template, { origins: data.origins.origins, rules, world, typeId: f.typeId || null, modern: f.modern ?? looksModern(world) });

/** 世界を変えたときに、型の指定と引いた結果を、その世界で引ける形に直す。 */
export function refitFate(f, env) {
  const allowed = env.world?.reincarnation?.allowedOrigins;
  if (f.typeId && allowed && !allowed.includes(f.typeId)) f.typeId = '';
  f.modern = null;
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
 * f は blankFate() の状態、env は { template, data, rules, world }。
 * render は描き直し、actions は結果の下に置くボタンの列。
 */
export function fatePanel(f, env, { render, actions }) {
  const { data, world } = env;
  const opts = optsOf(f, env);
  const seed = h('input', { id: 'fate-seed', value: f.seed, maxlength: 60, autocomplete: 'off', placeholder: '好きな言葉や数字（例：運命、2026）' });
  seed.addEventListener('input', () => { f.seed = seed.value; });
  const draw = () => {
    if (!f.seed.trim()) f.seed = randomSeed();
    const before = JSON.stringify(f.draw);
    f.draw = drawFate(opts, f.seed);
    f.picked = [];
    f.fresh = 'all';
    render();
    if (JSON.stringify(f.draw) === before) notify('同じシード値なので、同じ結果です。変えたいときは、シード値を書き換えるか「おまかせで引く」を押してください。');
  };
  seed.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); draw(); } });
  const allowed = world?.reincarnation?.allowedOrigins;
  const type = h('select', { id: 'fate-type' }, h('option', { value: '' }, '型もシード値に任せる'),
    data.origins.origins.filter((o) => !allowed || allowed.includes(o.id)).map((o) => h('option', { value: o.id, selected: f.typeId === o.id }, o.name)));
  type.addEventListener('change', () => {
    f.typeId = type.value;
    if (f.draw) { f.draw = fitFate(optsOf(f, env), f.draw); f.picked = f.picked.filter((id) => f.draw.cheats.includes(id)); f.fresh = 'all'; }
    render();
  });
  const modern = h('input', { type: 'checkbox', id: 'fate-modern', checked: f.modern ?? looksModern(world) });
  modern.addEventListener('change', () => { f.modern = modern.checked; render(); });

  return [
    h('div', { class: 'sec' },
      h('h2', {}, '転生ガチャ'),
      h('p', { class: 'hint' }, `好きな言葉をシード値にすると、転生方法・種族・境遇が決まり、チートの候補が5つ出ます。「${world?.title ?? ''}」で引けるのは${fateTotal(opts).toLocaleString('ja-JP')}通り。同じ世界で同じシード値なら、いつ誰が引いても同じ結果です。`),
      h('div', { class: 'gacha-form' },
        h('div', { class: 'field' }, h('label', { for: 'fate-seed' }, 'シード値'), seed),
        h('div', { class: 'field' }, h('label', { for: 'fate-type' }, '転生の型'), type)),
      h('div', { class: 'row-actions' },
        h('button', { type: 'button', class: 'btn primary', id: 'fate-draw', onclick: draw }, 'このシード値で引く'),
        h('button', { type: 'button', class: 'btn', id: 'fate-random', onclick: () => { f.seed = randomSeed(); draw(); } }, 'おまかせで引く')),
      h('label', { class: 'check', for: 'fate-modern' }, modern, '境遇を現代の世界の言い方にする')),
    f.draw ? h('div', { class: 'sec' }, resultCards(f, env, opts, render), actions) : null,
  ];
}

function resultCards(f, env, opts, render) {
  const fate = f.draw;
  const d = describeFate(opts, fate);
  const fresh = f.fresh;
  f.fresh = null;
  const deal = (axis) => (fresh === 'all' || fresh === axis ? ' deal' : '');
  const change = (next, axis) => {
    f.draw = next;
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
    h('span', { class: 'gacha-label' }, LABEL[axis], originName && originName !== o.name ? h('span', { class: 'pill' }, `型：${originName}`) : rare ? h('span', { class: 'pill warn' }, 'この世界では珍しい') : null),
    h('p', { class: 'gacha-name' }, o.name),
    h('p', { class: 'gacha-note' }, o.note),
    h('div', { class: 'gacha-tools' }, select,
      h('button', { type: 'button', class: 'btn small', disabled: list.length < 2, 'aria-label': `${LABEL[axis]}を引き直す`, onclick: () => change(redrawFate(opts, fate, axis), axis) }, '引き直す')));
  };

  const groups = env.data.reincarnation.groups ?? {};
  const limit = env.data.core.creation.reincarnationLimit;
  const costOf = (id) => traitCost(env.rules.reincarnation.get(id), {});
  const spent = f.picked.reduce((n, id) => n + costOf(id), 0);
  const cheat = (def, i) => {
    const on = f.picked.includes(def.id);
    const cost = costOf(def.id);
    const clash = f.picked.map((id) => env.rules.reincarnation.get(id)).find((x) => x.id !== def.id && (x.excludes?.includes(def.id) || def.excludes?.includes(x.id)));
    const no = !on && (spent + cost > limit || !!clash);
    const box = h('input', { type: 'checkbox', id: `cheat-${def.id}`, checked: on, disabled: no });
    box.addEventListener('change', () => { f.picked = on ? f.picked.filter((x) => x !== def.id) : [...f.picked, def.id]; render(); });
    const need = def.requiresTrait ? env.rules.traits.get(def.requiresTrait) : null;
    const [effect, price] = splitPrice(def.description);
    return h('label', { class: `cheat${on ? ' selected' : ''}${no ? ' off' : ''}${deal('cheats')}`, for: `cheat-${def.id}`, style: `--i:${fresh === 'all' ? i + 3 : i}` },
      thumbImg(CHEAT_ART[def.group]),
      h('span', { class: 'cheat-top' }, h('span', { class: 'gacha-label' }, groups[def.group] ?? ''), h('b', { class: 'cheat-cost num' }, cost, h('small', {}, def.costPerLevel ? 'pt〜' : 'pt'))),
      h('span', { class: 'cheat-name' }, box, def.name),
      h('span', { class: 'cheat-note' }, `${def.cheat.name !== def.name ? `${def.cheat.name}：` : ''}${def.cheat.note}`),
      h('span', { class: 'cheat-effect' }, effect),
      price ? h('span', { class: 'cheat-price' }, price) : null,
      need ? h('span', { class: 'cheat-note' }, `「${need.name}」も必要（登録票に写すときに一緒に加えます）`) : null,
      no ? h('span', { class: 'cheat-price' }, clash ? `「${clash.name}」とは一緒に取れません` : `合計${limit}ptを超えるので選べません`) : null);
  };

  return [
    h('div', { class: 'gacha-head' }, h('h2', {}, `「${fate.seed}」の運命`),
      fate.changed.length ? h('span', { class: 'hint' }, `シード値の結果から変えた要素：${fate.changed.map((a) => LABEL[a] ?? 'チートの候補').join('、')}`) : null),
    h('div', { class: 'gacha-rows fate-rows' }, ['method', 'race', 'job'].map(card)),
    d.cheats.length ? h('div', { class: 'gacha-head' }, h('h3', {}, 'この運命を変えるチートを選ぶ'),
      h('span', { class: 'cheat-sum' }, '選んだ合計 ', h('b', { class: 'num' }, spent), ` ／ ${limit}pt`)) : h('p', { class: 'hint' }, '現地人は転生していないので、チートは引けません。'),
    d.cheats.length ? h('div', { class: 'cheats' }, d.cheats.map(cheat)) : null,
    d.cheats.length ? h('div', { class: 'row-actions' },
      h('button', { type: 'button', class: 'btn small', id: 'cheat-redraw', onclick: () => change(redrawFate(opts, fate, 'cheats'), 'cheats') }, '候補の5つを引き直す'),
      h('span', { class: 'hint' }, 'チートは無料ではなく、選んだ分のポイントを使います。1つも選ばなくてもかまいません。')) : null,
  ];
}

/** 説明文を、できることと代償に分ける。 */
function splitPrice(text) {
  const i = text.indexOf('代償：');
  return i < 0 ? [text, null] : [text.slice(0, i).trim(), text.slice(i)];
}
