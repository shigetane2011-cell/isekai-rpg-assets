// 世界ガチャの欄：好きな言葉で世界の骨格を引き、AIに書いてもらう前に選び直せる。
import { h, $, bringTo, notify } from '../dom.mjs';
import { wide, focus, worldTypeArt } from '../art.mjs';
import { fit } from './shared.mjs';
import { normalizeSeed, axesOf, drawWorld, redraw, choose, worldNumber, optionsOf, labelOf, isSecret } from '../../engine/gacha.mjs';

export const blankGacha = () => ({ seed: '', typeId: '', draw: null, hide: true, wish: '' });

/** 言葉を入れずに引いたときの言葉。読めば思い出せるように、数字ではなく3つの言葉をつなぐ。 */
const WORDS = '雨 雪 霧 月 星 虹 雷 海 川 森 砂 島 塔 橋 井戸 灯台 市場 駅 図書館 時計 鏡 鍵 地図 手紙 仮面 傘 ランプ 鈴 笛 歯車 石板 種 林檎 茸 蜂蜜 パン 猫 狐 鯨 梟 蛙 蜘蛛 竜 骨 影 夢 嘘 約束 忘れ物 昼寝 行列 祭り 迷子 王様 泥棒 仕立屋 郵便屋 双子 賢者 旅人'.split(' ');
const randomSeed = () => { const pick = () => WORDS[Math.floor(Math.random() * WORDS.length)]; return `${pick()}・${pick()}・${pick()}`; };

/** 希望を書く1行の欄。長く書くと伸びる。画面の下の帯に、AIに頼むボタンと並べて置く（world.mjs）。 */
export function wishField(g) {
  const wish = h('textarea', { id: 'gacha-wish', rows: 1, maxlength: 1500, placeholder: '例：海の上の町。暗すぎないように' });
  wish.value = g.wish;
  wish.addEventListener('input', () => { g.wish = wish.value; fit(wish); });
  return h('div', { class: 'field' }, h('label', { for: 'gacha-wish' }, '足したい希望（なくてもよい）'), wish);
}

/** g は blankGacha() の状態。render は描き直し。note は、AIに書いてもらうとどうなるかの説明。引いた設定でAIに頼むボタンは、画面の下の帯にある。 */
export function gachaPanel(template, g, { render, busy, note }) {
  const seed = h('input', { id: 'gacha-seed', value: g.seed, maxlength: 60, autocomplete: 'off', placeholder: '例：運命、猫、2026', disabled: busy });
  // 引くボタンは1つ。言葉があればその言葉で、なければおまかせで引く。引いたあとは、言葉を書き換えたときと、結果に手を入れたときだけ出す（転生ガチャと同じ）
  const pull = h('button', { type: 'button', class: `btn${g.draw ? '' : ' primary'}`, id: 'gacha-draw', disabled: busy, onclick: () => draw() });
  const pullRow = h('div', { class: 'row-actions' }, pull);
  const mark = () => {
    const word = normalizeSeed(g.seed);
    pull.textContent = word ? 'この言葉で引く' : 'おまかせで引く';
    pullRow.hidden = !!g.draw && (!word || (word === g.draw.seed && !g.draw.changed.length));
  };
  mark();
  seed.addEventListener('input', () => { g.seed = seed.value; mark(); });
  const draw = (random) => {
    if (random || !g.seed.trim()) g.seed = randomSeed();
    const before = JSON.stringify(g.draw);
    g.draw = drawWorld(template, g.seed, g.typeId || null);
    g.fresh = 'all';
    render();
    if (JSON.stringify(g.draw) === before) notify('同じ言葉なので、同じ結果です。変えたいときは、言葉を書き換えるか「もう一度引く」を押してください。');
    bringTo($('#view-world .gacha-head'));
  };
  seed.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); draw(); } });
  const type = h('select', { id: 'gacha-type', disabled: busy }, h('option', { value: '' }, '引いて決める'),
    template.types.map((t) => h('option', { value: t.id, selected: g.typeId === t.id }, t.name)));
  type.addEventListener('change', () => { g.typeId = type.value; if (g.draw) draw(); });
  const hide = h('input', { type: 'checkbox', id: 'gacha-hide', checked: g.hide, disabled: busy });
  hide.addEventListener('change', () => { g.hide = hide.checked; render(); });

  return h('section', { class: 'sheet ws-editor gacha' },
    h('div', { class: 'sec' },
      h('h2', {}, '世界ガチャ'),
      h('p', { class: 'hint' }, `${worldTotal(template)}通りの中から、世界のおおまかな設定が決まります。言葉を入れると、その言葉で決まる世界が出ます。同じ言葉なら、だれが引いても同じです。`),
      h('div', { class: 'gacha-form' },
        h('div', { class: 'field' }, h('label', { for: 'gacha-seed' }, '好きな言葉（なくてもよい）'), seed),
        h('div', { class: 'field' }, h('label', { for: 'gacha-type' }, '世界の型'), type)),
      h('label', { class: 'check', for: 'gacha-hide' }, hide, '秘密の要素は伏せたまま引く（自分も遊ぶなら、こちらがおすすめ）'),
      pullRow),
    !g.draw ? null : h('div', { class: 'sec' }, resultRows(template, g, { render, busy, again: () => draw(true) }), h('p', { class: 'hint' }, note)));
}

const worldTotal = (template) => worldNumber(template, drawWorld(template, '0')).total.toLocaleString('ja-JP');

function resultRows(template, g, { render, busy, again }) {
  const d = g.draw;
  const { number, total } = worldNumber(template, d);
  const fresh = g.fresh;
  g.fresh = null;
  const axes = axesOf(template, d.type);
  const art = worldTypeArt(d.type, optionsOf(template, d.type, 'incident')[d.picks.incident]?.id);
  const card = (axis, i) => {
    const label = labelOf(template, d.type, axis);
    const list = optionsOf(template, d.type, axis);
    const now = axis === 'type' ? list.findIndex((t) => t.id === d.type) : d.picks[axis];
    const secret = axis !== 'type' && isSecret(template, axis);
    const hidden = secret && g.hide;
    const o = list[now];
    const change = (draw) => { g.draw = draw; if (axis === 'type') g.typeId = ''; g.fresh = axis; render(); };
    let select = null;
    if (!hidden) {
      select = h('select', { id: `gacha-${axis}`, 'aria-label': `${label}を選ぶ`, disabled: busy },
        list.map((x, k) => h('option', { value: k, selected: k === now }, axis === 'type' ? x.name : `${x.name}（${x.note}）`)));
      select.addEventListener('change', () => change(choose(template, d, axis, Number(select.value))));
    }
    return h('div', {
      class: `gacha-row card-${axis}${hidden ? ' face-down' : ''}${fresh === 'all' || fresh === axis ? ' deal' : ''}`,
      'data-axis': axis,
      style: `--i:${fresh === 'all' ? i : 0};${axis === 'type' ? `background-image:url("${wide(art)}");background-position:${focus(art)}` : ''}`,
    },
    h('span', { class: 'gacha-label' }, label, secret && !hidden ? h('span', { class: 'pill warn' }, '秘密') : null),
    hidden ? h('p', { class: 'gacha-name' }, '伏せてあります') : h('p', { class: 'gacha-name' }, o.name),
    h('p', { class: 'gacha-note' }, hidden ? 'GMのAIだけが知っています' : axis === 'type' ? o.description : o.note),
    h('div', { class: 'gacha-tools' }, select,
      h('button', { type: 'button', class: 'btn small', id: `gacha-${axis}-again`, disabled: busy, 'aria-label': `${label}を引き直す`, onclick: () => change(redraw(template, d, axis)) }, '引き直す')));
  };
  return [
    h('div', { class: 'gacha-head' },
      h('h2', {}, `「${d.seed}」の世界`),
      g.hide ? null : h('span', { class: 'gacha-no num' }, `No. ${number.toLocaleString('ja-JP')} ／ ${total.toLocaleString('ja-JP')}`),
      h('button', { type: 'button', class: 'btn small', id: 'gacha-random', disabled: busy, onclick: again }, 'もう一度引く')),
    h('div', { class: `gacha-rows${axes.length > 5 ? ' many' : ''}` }, ['type', ...axes].map(card)),
    d.changed.length ? h('p', { class: 'hint' }, `引いた結果から変えた要素：${d.changed.map((a) => labelOf(template, d.type, a)).join('、')}`) : null,
  ];
}
