// サイコロの札。誰が何を振り、目標がいくつで、どうなったかを、読めばそのまま分かる言葉で出す。
// 「つまずく 成功」のように名前と結果が逆に読めるものがあるので、判定の種類（tag）ごとに結果を言い切る。
// 色は振った人の成否ではなく、遊ぶ人にとって良いか悪いか。敵の振った分には印と名前を付け、値の内訳は出さない。
import { h } from '../dom.mjs';

/** 判定の種類ごとの言い方 [うまくいった, いかなかった]。 */
const WORDS = {
  act: ['成功', '失敗'], attack: ['成功', 'はずれた'], dodge: ['よけた', 'よけられず'], parry: ['受け止めた', '受けきれず'], block: ['盾で防いだ', '防ぎきれず'],
  stun: ['持ちこたえた', '朦朧とした'], awake: ['気を保った', '気を失った'], survive: ['命をつないだ', '命を落とした'], hazard: ['切り抜けた', '避けられず'],
  urge: ['こらえた', 'のまれた'], pact: ['振り切った', '縛られた'], oppose: ['上回った', '及ばず'], resist: ['耐えきった', '耐えきれず'], see: ['見破った', '見破れず'],
  backlash: ['こらえた', '反動が来た'], sleep: ['よく眠れた', 'よく眠れず'],
};
const SIDE = { foe: ['敵', 'bad'], npc: ['相手', 'warn'], pet: ['配下', 'good'] };

/** 控え（show）のない古い記録では、札の名前から推しはかる。 */
function guess(s, label) {
  const npc = s.scenario.npcs.find((n) => label.includes(`${n.name}の`));
  const what = npc ? label.slice(label.indexOf(`${npc.name}の`) + npc.name.length + 1) : label;
  const side = !npc ? 'pc' : label.startsWith('配下の') ? 'pet' : s.npcs[npc.id]?.attitude === 'hostile' || npc.attitude === 'hostile' ? 'foe' : 'npc';
  const tag = [['dodge', /回避/], ['parry', /防御（受け）/], ['block', /盾防御/], ['stun', /朦朧判定/], ['awake', /意識判定/], ['survive', /死亡判定/], ['urge', /の衝動（/], ['backlash', /の反動（/], ['resist', /抵抗（/], ['attack', /攻撃（/]].find(([, re]) => re.test(what))?.[0]
    ?? (npc ? (npc.statblock?.attacks?.some((a) => what.startsWith(a.name)) ? 'attack' : 'oppose')
      : s.scenario.locations.some((l) => l.hazards?.some((x) => what.startsWith(x.text))) ? 'hazard' : 'act');
  return { side, by: npc?.name, tag, what: what.replace(/判定(（.+）)?$/, '$1').replace(/^防御（(.+)）$/, '$1') };
}

/** サイコロの目。1〜6を点の並びで描く。 */
const PIPS = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };
const die = (n) => h('span', { class: 'die' }, Array.from({ length: 9 }, (_, i) => h('i', { class: PIPS[n]?.includes(i) ? 'on' : '' })));

const signed = (n) => (n < 0 ? `− ${-n}` : `＋ ${n}`);

/** r.out と r.won は、対決で2つの札を競わせて見せるときの、結果の言い方と勝ち負け（clash-view.mjs）。 */
function rollRow(s, r, alone) {
  const x = r.show ?? guess(s, r.label);
  const missed = x.tag === 'oppose' && !r.success; // どちらも失敗なら、しくじりの小さいほうの勝ちになるが、札には失敗と書く
  const won = r.won ?? (missed ? false : x.won ?? r.success);
  const mine = x.side === 'pc' || x.side === 'pet';
  // 敵や相手の回避は「かわした」。対抗で、出目は悪くないのに及ばなかったときと、ただの失敗は言い分ける
  const words = !mine && x.tag === 'dodge' ? ['かわした', 'かわせず'] : missed ? ['失敗', '失敗'] : WORDS[x.tag] ?? WORDS.act;
  const plain = ['act', 'attack'].includes(x.tag);
  const great = r.critical && (plain ? null : h('span', { class: 'pill' }, r.critical === 'success' ? '大成功' : '大失敗'));
  const out = r.out ?? (r.forced ? '成功に変えた' : plain && r.critical ? (r.critical === 'success' ? '大成功' : '大失敗') : words[won ? 0 : 1]);
  const [mark, cls] = SIDE[x.side] ?? [];
  return h('li', { class: `roll ${won === mine ? 'ok' : 'ng'}${r.critical ? ' crit' : ''}` },
    h('span', { class: 'roll-label' },
      mark ? [h('span', { class: `pill ${cls}` }, mark), h('b', {}, x.by)] : x.by ? h('b', {}, x.by) : alone ? null : h('b', {}, 'あなた'),
      h('span', {}, x.what), x.raw ? h('span', { class: 'meta' }, '習っていない技能') : null, great),
    h('span', { class: 'dice', role: 'img', 'aria-label': `出目 ${r.dice.join('、')}` }, r.dice.map(die)),
    h('span', { class: 'roll-num' }, h('b', { class: 'num' }, r.total), h('span', { class: 'aim' }, ' ／ 目標 ',
      x.mods ? h('span', { class: 'sum num' }, `${x.base} ${x.mods.map((m) => signed(m.v)).join(' ')} ＝ `) : null, h('span', { class: 'num' }, r.effective), ' 以下')),
    h('b', { class: 'roll-out' }, out),
    // 目標値の内訳。広い画面では上の式に数が出ているので、訳のある分だけ。狭い画面では式を畳み、ここに全部を出す（play.css）
    x.mods ? h('span', { class: `why${x.mods.some((m) => m.n) ? '' : ' bare'}` }, h('span', { class: 'from' }, `内訳 ${x.base} `),
      x.mods.map((m) => h('span', { class: m.n ? null : 'from' }, `${signed(m.v).replace(' ', '')}${m.n ? `（${m.n}）` : ''}`))) : null);
}

/** サイコロの札の列。3つ以上なら、1つずつを小さくする。first は、この冒険で初めて振ったとき（読み方を一言そえる）。 */
export function rollList(s, rolls, first = false) {
  const alone = rolls.every((r) => (r.show ?? guess(s, r.label)).side === 'pc');
  return [
    h('ul', { class: `rolls${rolls.length > 2 ? ' many' : ''}` }, rolls.map((r) => rollRow(s, r, alone))),
    first ? h('p', { class: 'hint how-to' }, 'サイコロ3つの合計が、目標の数以下なら成功です。') : null,
  ];
}
