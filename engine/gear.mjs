// 品物の効き目、身に着け方、値段、ゆかりの品、冒険のあとの引き継ぎ。
// AIは「どの品を使うか」を答えるだけで、数値・代金・残りの数はここで決まる。ブラウザ・Node 両対応の純粋なES module。

export const WEARABLE = ['weapon', 'armor', 'shield'];
const MOD_NAME = { roll: '自分の判定', str_bonus: '近接ダメージ', hp: '最大HP', mp: '最大MP', will: '意志', per: '知覚', speed: '速度', dodge: '回避', parry: '受け', block: '盾防御', dr: '防護点', reaction: '人づきあいの判定' };
/** 品物の mods（身に着けている間の修正）に書けるもの。 */
export const GEAR_MODS = Object.keys(MOD_NAME).filter((k) => k !== 'roll');
export const BUFF_MODS = Object.keys(MOD_NAME).filter((k) => !['hp', 'mp', 'speed'].includes(k));
const signed = (n) => `${n > 0 ? '+' : n < 0 ? '−' : '±'}${Math.abs(n)}`;

// ---------- 持っている品 ----------

/** その特徴で持つ品のid。品を持つ特徴でなければ null。 */
export function relicItem(def, entry) {
  const e = (def?.effects ?? []).find((x) => x.type === 'gear');
  return e ? e.item ?? e.itemByOption?.[entry.option] ?? null : null;
}

/** 特徴で持っている品（ゆかりの品・呪われた品）のid。失くしている物は入らない。 */
export const relicIds = (rules, ch) => (ch.traits ?? []).filter((t) => !t.lost).map((t) => relicItem(rules.traits.get(t.id), t)).filter((id) => id && rules.equipment.has(id));

/**
 * 冒険に出るときの持ち物と、その身に着け方。登録票の「手に持つ・身に着ける」の印のとおりにし、特徴で持つ品を加える。
 * 特徴で持つ武器は、手が空いていれば持つ（2つ以上あれば、先に並んでいるほうから）。鎧は、印の付いた物よりも特徴で持つほうを着る。
 */
export function outfit(rules, ch) {
  const pc = { equipment: (ch.equipment ?? []).filter((e) => rules.equipment.has(e.id) && !rules.equipment.get(e.id).signature && (e.qty ?? 1) > 0).map((e) => ({ ...e })) };
  for (const id of relicIds(rules, ch)) {
    const def = rules.equipment.get(id);
    const e = { id, qty: 1, equipped: false };
    pc.equipment.push(e);
    if (WEARABLE.includes(def.kind) && (def.kind === 'armor' || !inTheWay(rules, pc, def, e).length)) wear(rules, pc, id, e);
  }
  return pc.equipment;
}

/** 失くしているゆかりの品 [{ trait, item }]。 */
export function lostRelics(rules, ch) {
  return (ch.traits ?? []).filter((t) => t.lost).map((t) => ({ trait: rules.traits.get(t.id), item: rules.equipment.get(relicItem(rules.traits.get(t.id), t)) })).filter((x) => x.trait && x.item);
}

/** 手元にある品 [{ def, entry }]。冒険の外では、出発するときの姿で数える（冒険中は、特徴で持つ品も持ち物に入っている）。 */
export function heldGear(rules, ch) {
  const list = ch.state?.brought ? ch.equipment ?? [] : outfit(rules, ch);
  return list.map((entry) => ({ entry, def: rules.equipment.get(entry.id) })).filter((x) => x.def && (x.entry.qty ?? 1) > 0);
}

/** すぐに使える数（投げて手元にない分は除く）。own なら、一晩で消える作り物も除く。 */
/** その品の行。同じ品が2行（本物と作り物）あれば、手元にあるほう、その中では身に着けているほうを選ぶ。なければ null。 */
export function rowOf(pc, id) {
  const rows = (pc.equipment ?? []).filter((e) => e.id === id && (e.qty ?? 1) > 0);
  const near = rows.filter((e) => (e.away ?? 0) < (e.qty ?? 1));
  return near.find((e) => e.equipped) ?? near[0] ?? rows[0] ?? null;
}
export const inHand = (pc, id, own = false) => (pc.equipment ?? []).filter((e) => e.id === id && !(own && e.temp)).reduce((n, e) => n + (e.qty ?? 1) - (e.away ?? 0), 0);

/** いま効き目のある品。武器・鎧・盾は、身に着けているものだけ。 */
export function activeGear(rules, ch) {
  return heldGear(rules, ch).filter(({ def, entry }) => !WEARABLE.includes(def.kind) || entry.equipped);
}

/** 身に着けている間の修正（mods）が効く品。呪われた品は、しまっていても効き続ける。 */
export function modGear(rules, ch) {
  return heldGear(rules, ch).filter(({ def, entry }) => !WEARABLE.includes(def.kind) || entry.equipped || def.cursed);
}

/** かっこの中を省いた品の名前（「ロープ（15m）」→「ロープ」）。 */
export const plainName = (def) => def.name.replace(/[（(].*$/, '');

/** id か名前で品物を探す（AIは名前で書くことがある）。 */
export function findGear(rules, q) {
  const s = String(q ?? '').trim();
  const named = [...rules.equipment.values()].filter((e) => e.name === s || plainName(e) === s);
  return rules.equipment.get(s) ?? named.find((e) => !e.foreign) ?? named[0] ?? null;
}

// ---------- 判定への効き目 ----------

const bestBonus = (gear, skill) => gear.flatMap(({ def }) => (def.bonus ?? []).filter((b) => b.skill === skill && b.value > 0).map((b) => ({ name: plainName(def), value: b.value })))
  .reduce((a, b) => (b.value > (a?.value ?? 0) ? b : a), null);

/** 場面に合った品の修正のうち、自動で付いている分を超えるぶん。同じ判定に効く品は、いちばん良い1つだけが効くため。 */
export const overAuto = (rules, ch, skill, value) => (value > 0 ? Math.max(0, value - (bestBonus(activeGear(rules, ch), skill)?.value ?? 0)) : value);

/**
 * その技能の判定に、持ち物から自動で付く修正 { value, parts: [{ name, value }] }。
 * 同じ技能に効く品がいくつあっても、いちばん良い1つだけが効く。必要な道具がないときの不利と、鎧の隠密への不利もここで足す。
 */
export function gearBonus(rules, ch, skill) {
  const gear = activeGear(rules, ch);
  const parts = [];
  const best = bestBonus(gear, skill);
  for (const { def } of gear) {
    for (const b of def.bonus ?? []) {
      if (b.skill === skill && b.value < 0) parts.push({ name: plainName(def), value: b.value });
    }
    if (skill === 'stealth' && def.stealthPenalty) parts.push({ name: plainName(def), value: def.stealthPenalty });
  }
  const need = Object.entries(rules.tools ?? {}).find(([, t]) => t.skills.includes(skill));
  if (need && !gear.some(({ def }) => def.tool === need[0])) parts.push({ name: `${need[1].name}なし`, value: need[1].penalty });
  if (best) parts.unshift(best);
  return { value: parts.reduce((n, p) => n + p.value, 0), parts };
}

/**
 * 場面に合えば効く品 [{ id, name, value, applies, gear, expend }]。1つの品に2つ以上あれば、2つ目からは id に #2 を付ける。
 * 武器・鎧・盾は身に着けているときだけ。ただし carried の付いた効き目（隠し持つ、怪しまれずに持ち歩くなど）は、しまってあっても効く。
 */
export function gearSituations(rules, ch) {
  const on = new Set(activeGear(rules, ch).map((x) => x.entry));
  return heldGear(rules, ch).flatMap(({ def, entry }) => (def.bonus ?? []).filter((b) => b.when)
    .map((b, i) => ({ b, id: i ? `${def.id}#${i + 1}` : def.id })).filter(({ b }) => on.has(entry) || b.carried)
    .map(({ b, id }) => ({ id, name: def.name, value: b.value, applies: b.when, gear: def.id, expend: isExpendable(def) })));
}

export const isExpendable = (def) => !!def.expend || def.kind === 'consumable';

/** 必要な筋力に届かないときの命中・受けの不利。 */
export const strainOf = (def, st) => Math.min(0, st - (def.minSt ?? 0));

// ---------- 身に着ける ----------

const slotOf = (def) => (def.kind === 'armor' ? (def.location === 'head' ? 'head' : 'body') : def.kind);
/** ふさがる手の数。はめる武器（籠手）は、物を持つ手をふさがない。 */
export const handsOf = (def) => (def.worn ? 0 : def.hands ?? 1);

/** def を身に着けるために、外したりしまったりする物 [{ e, d }]。entry は、これから身に着ける物の行。 */
function inTheWay(rules, pc, def, entry) {
  const others = pc.equipment.filter((e) => e !== entry && e.equipped).map((e) => ({ e, d: rules.equipment.get(e.id) })).filter((x) => x.d && WEARABLE.includes(x.d.kind));
  const weapons = others.filter((x) => x.d.kind === 'weapon');
  const shields = others.filter((x) => x.d.kind === 'shield');
  if (def.worn) return weapons.filter((x) => x.d.worn);
  if (def.kind === 'armor') return others.filter((x) => slotOf(x.d) === slotOf(def));
  if (def.kind === 'shield') return [...shields, ...weapons.filter((x) => handsOf(x.d) === 2), ...weapons.filter((x) => handsOf(x.d) === 1).slice(1)];
  if (handsOf(def) === 2) return [...weapons.filter((x) => !x.d.worn), ...shields];
  return [...weapons.filter((x) => handsOf(x.d) === 2), ...(weapons.filter((x) => handsOf(x.d) === 1).length + shields.length > 1 ? weapons.filter((x) => handsOf(x.d) === 1) : [])];
}

/**
 * 武器を手に取る・鎧や盾を身に着ける。両手がふさがる物、同じ場所に着ける物は外す。
 * 呪われた武器は手放せないが、ほかの武器を使う間は、腰や背中にしまえる。脱げない鎧とぶつかって着られなければ、その理由を返す。できたら null。
 */
export function wear(rules, pc, id, entry = rowOf(pc, id)) {
  const def = rules.equipment.get(id);
  if (!entry || !def || !WEARABLE.includes(def.kind)) return `${def?.name ?? id}は身に着ける物ではない`;
  const off = inTheWay(rules, pc, def, entry);
  const stuck = off.find((x) => x.d.cursed && x.d.kind !== 'weapon');
  if (stuck) return `${stuck.d.name}が離れないので、${def.name}を${def.kind === 'armor' ? '着られない' : '持てない'}`;
  for (const x of off) x.e.equipped = false;
  entry.equipped = true;
  return null;
}

/** 外す・しまう。外せなければ理由を返す。 */
export function takeOff(rules, pc, id) {
  const entry = rowOf(pc, id);
  const def = rules.equipment.get(id);
  if (!entry || !def) return `${def?.name ?? id}を持っていない`;
  if (def.cursed) return `${def.name}は呪われていて外せない`;
  entry.equipped = false;
  return null;
}

/**
 * 登録票で「手に持つ・身に着ける」の印を付け外しする。冒険に出るときの姿（outfit）の上で替え、変わった印を持ち物に写すので、見えているとおりに始まる。
 * 特徴で持つ品には印がないので、手に取ったら、同じ手を使うほかの品の印を外し、特徴の並びの先頭に置く。できなければ理由を返す。
 */
export function setWorn(rules, ch, id, on) {
  const pc = { equipment: outfit(rules, ch) };
  const def = rules.equipment.get(id);
  const relic = !!def?.signature;
  if (relic && !on) return def.kind === 'weapon' ? `${def.name}は${def.cursed ? '手放せません。' : ''}ほかの武器を手に持つと、しまっておけます` : def.cursed ? `${def.name}は呪われていて、外せません` : `${def.name}は、着たまま冒険に出ます`;
  const own = on && !relic && def?.kind === 'armor' ? relicIds(rules, ch).map((x) => rules.equipment.get(x)).find((d) => d.kind === 'armor' && slotOf(d) === slotOf(def)) : null;
  if (own) return own.cursed ? `${own.name}が脱げないので、${def.name}は着られません` : `冒険には${own.name}を着て出ます。${def.name}には、冒険の中で着替えられます`;
  const why = on ? wear(rules, pc, id) : takeOff(rules, pc, id);
  if (why) return why;
  if (relic) ch.traits = [...ch.traits].sort((a, b) => Number(relicItem(rules.traits.get(b.id), b) === id) - Number(relicItem(rules.traits.get(a.id), a) === id));
  for (const e of ch.equipment) {
    const now = pc.equipment.find((x) => x.id === e.id);
    if (now && WEARABLE.includes(rules.equipment.get(e.id)?.kind)) e.equipped = !!now.equipped;
  }
  return null;
}

/** 盾を構えられるか。両手の武器しか手にしていなければ使えない。 */
export function shieldReady(rules, ch) {
  const w = activeGear(rules, ch).filter((x) => x.def.kind === 'weapon' && !x.def.worn);
  return !w.length || w.some((x) => handsOf(x.def) === 1);
}

/** いまの格好のまま身に着けられるか。手がふさがっている、同じ場所に着けている、使い切りの武器、力の足りない鎧なら false。 */
function fitsNow(rules, pc, def, calm) {
  if (!def || !WEARABLE.includes(def.kind) || isExpendable(def)) return false;
  const on = activeGear(rules, pc);
  const held = on.filter((x) => x.def.kind === 'weapon' && !x.def.worn);
  if (def.worn) return !on.some((x) => x.def.worn);
  if (def.kind === 'weapon') return !held.length && !(handsOf(def) === 2 && on.some((x) => x.def.kind === 'shield'));
  if (def.kind === 'shield') return shieldReady(rules, pc) && !on.some((x) => x.def.kind === 'shield') && held.length < 2;
  return calm && !strainOf(def, pc.attributes?.st ?? 10) && !on.some((x) => slotOf(x.def) === slotOf(def) && (x.def.dr > 0 || x.def.mods || x.def.bonus?.length));
}

/**
 * 品を受け取る。手が空いている・その場所に何も着けていないなら、そのまま身に着ける（calm=false の戦いの最中は、鎧は着けない）。
 * temp は一晩で消える作り物。身に着けたら true。
 */
export function gain(rules, pc, id, qty = 1, calm = true, temp = false) {
  const have = pc.equipment.find((e) => e.id === id && !!e.temp === temp);
  if (have) { have.qty = (have.qty ?? 1) + qty; return false; }
  pc.equipment.push({ id, qty, ...(temp ? { temp } : {}) });
  return fitsNow(rules, pc, rules.equipment.get(id), calm) ? wear(rules, pc, id) === null : false;
}

/** 品を減らし、減らせた数を返す。一晩で消える作り物から先に減る。own なら、作り物は減らさない（売るとき）。 */
export function spend(pc, id, qty = 1, own = false) {
  let left = qty;
  for (const e of (pc.equipment ?? []).filter((x) => x.id === id && !(own && x.temp)).sort((a, b) => Number(!!b.temp) - Number(!!a.temp))) {
    const n = Math.min(left, e.qty ?? 1);
    e.qty = (e.qty ?? 1) - n;
    left -= n;
    if (!e.away) continue;
    // 投げて手元にない分は、残った数を超えない
    e.away = Math.min(e.away, e.qty);
    if (e.away >= e.qty && e.equipped) Object.assign(e, { equipped: false, held: true });
  }
  pc.equipment = (pc.equipment ?? []).filter((x) => (x.qty ?? 1) > 0);
  return qty - left;
}

/** 手元の品を1つ、ほかのPCに移す。作り物は、渡しても作り物のまま（一晩で消える）。渡せたら true。 */
export function handOver(rules, from, to, id, calm = true) {
  if (inHand(from, id) < 1) return false;
  const temp = from.equipment.some((e) => e.id === id && e.temp);
  spend(from, id);
  gain(rules, to, id, 1, calm, temp);
  return true;
}

/** 空いている手の数。 */
const freeHands = (rules, pc) => activeGear(rules, pc).reduce((n, { def }) => n - (def.kind === 'shield' ? 1 : def.kind === 'weapon' ? handsOf(def) : 0), 2);

/** 投げた武器を拾い、拾った品のidを返す。手に持っていた物なら、手が空いていれば持ち直す。only なら、その品を1つだけ拾う。 */
export function pickUp(rules, pc, only = null) {
  const got = [];
  for (const e of pc.equipment ?? []) {
    if (!e.away || (only && e.id !== only)) continue;
    e.away = only ? e.away - 1 : 0;
    got.push(e.id);
    if (e.held && freeHands(rules, pc) >= handsOf(rules.equipment.get(e.id)) && wear(rules, pc, e.id, e) === null) delete e.held;
    if (!e.away) { delete e.away; delete e.held; }
    if (only) break;
  }
  return got;
}

// ---------- 説明 ----------

const effectText = (e) => [
  e.heal ? `HPを${e.heal}回復` : null,
  e.mp ? `MPを${e.mp}回復` : null,
  e.cure === 'all' ? '毒や麻痺を治す' : e.cure === 'poison' ? '毒を消す' : null,
  e.buff ? `${Object.entries(e.buff.mods).map(([k, v]) => `${MOD_NAME[k] ?? k}${signed(v)}`).join('・')}（${e.buff.until === 'night' ? '一晩' : `${e.buff.rounds}回の行動の間`}）` : null,
];

/** 道具が要る判定と、ないときの不利。 */
function toolText(rules, id) {
  const t = rules.tools?.[id];
  return t ? `${t.skills.map((x) => rules.skills.get(x)?.name ?? x).join('と')}の判定に要る（ないと${signed(t.penalty)}）` : `${id}として使える`;
}

/** 効き目を短い言葉の列にする。登録票・冒険の画面・AIへの依頼文が同じものを使う。plain なら、品物の一言（notes）は付けない。 */
export function gearFacts(rules, def, plain = false) {
  const skill = (id) => rules.skills.get(id)?.name ?? id;
  const range = def.reach && !def.reach.includes('engaged') ? (def.reach.includes('far') ? '遠くまで届く' : '離れた相手に届く') : null;
  return [
    def.damage ? `ダメージ ${def.damage}` : null,
    def.skill && def.kind === 'weapon' ? `技能は${skill(def.skill)}` : null,
    def.kind === 'weapon' && def.hands === 2 ? '両手' : null,
    range,
    def.throwSkill ? '投げても使える' : null,
    def.reload ? '撃った後に1回の装填が要る' : null,
    def.pierce ? `相手の防護点を${def.pierce}無視` : null,
    def.parry ? `受け${signed(def.parry)}` : null,
    def.kind === 'armor' ? `${def.location === 'head' ? '頭の' : ''}防護点 ${def.dr}` : null,
    def.blockBonus ? `盾防御${signed(def.blockBonus)}` : null,
    def.dodgeBonus ? `回避${signed(def.dodgeBonus)}` : null,
    def.dodgePenalty ? `回避${signed(def.dodgePenalty)}` : null,
    def.stealthPenalty ? `隠密${signed(def.stealthPenalty)}` : null,
    def.minSt ? `筋力${def.minSt}以上` : null,
    ...Object.entries(def.mods ?? {}).map(([k, v]) => `${MOD_NAME[k] ?? k}${signed(v)}`),
    ...(def.bonus ?? []).map((b) => `${b.skill ? skill(b.skill) : b.when}${signed(b.value)}`),
    def.tool ? toolText(rules, def.tool) : null,
    ...(def.effect ? effectText(def.effect) : []),
    def.uses ? `1つの冒険で${def.uses}回` : null,
    isExpendable(def) && !def.uses ? '1回使うとなくなる' : null,
    plain ? null : def.notes ?? null,
  ].filter(Boolean);
}

// ---------- お金 ----------

/** 作ったばかりの所持金。裕福・貧乏・浪費家で変わる。 */
export function startMoney(rules, ch) {
  const mult = (ch.traits ?? []).reduce((m, t) => m * (rules.traits.get(t.id)?.effects ?? []).filter((e) => e.type === 'resource' && e.target === 'money')
    .reduce((n, e) => n * (e.multiplierByOption?.[t.option] ?? e.multiplier ?? 1), 1), 1);
  return Math.floor(rules.core.creation.startingMoney * mult);
}

export const sellPrice = (def) => Math.floor((def?.price ?? 0) / 2);
/** 店で扱う品か（素手、呼び出し専用、ゆかりの品、値段のない品、この世界の時代に合わない品は売り買いできない）。 */
export const isGoods = (def) => !!def && def.id !== 'unarmed' && !def.summonOnly && !def.signature && !def.foreign && def.shop !== false && def.price > 0;

const countOf = (list) => (list ?? []).reduce((m, e) => ({ ...m, [e.id]: (m[e.id] ?? 0) + (e.qty ?? 1) }), {});

/**
 * 登録票の所持金の計算 { budget, spent, money }。
 * まだ冒険に出ていなければ、最初の所持金から品物の代金を引く。
 * 冒険から帰った後（ch.purse がある）は、持ち帰ったお金から、増やした品を定価で、減らした品を半額で計算する。
 */
export function ledger(rules, ch) {
  const now = countOf((ch.equipment ?? []).filter((e) => !rules.equipment.get(e.id)?.signature));
  const price = (id) => rules.equipment.get(id)?.price ?? 0;
  if (ch.purse === undefined) {
    const budget = startMoney(rules, ch);
    const spent = Object.entries(now).reduce((n, [id, q]) => n + price(id) * q, 0);
    return { budget, spent, money: budget - spent };
  }
  const had = ch.carried ?? {};
  const spent = [...new Set([...Object.keys(now), ...Object.keys(had)])].reduce((n, id) => {
    const diff = (now[id] ?? 0) - (had[id] ?? 0);
    return n + (diff > 0 ? price(id) * diff : sellPrice(rules.equipment.get(id)) * diff);
  }, 0);
  return { budget: ch.purse, spent, money: ch.purse - spent };
}

// ---------- 初期セット ----------

/** セットの代金。 */
export const kitCost = (rules, items) => items.reduce((n, x) => n + (rules.equipment.get(x.id)?.price ?? 0) * (x.qty ?? 1), 0);

/**
 * セットを、そのキャラクターが使える形に合わせる。
 * 武器は、ポイントを使った武器の技能で扱える物に替える（もとの武器より高くない物、なければいちばん安い物）。力が足りない武器・鎧も軽い物にする。
 * 同じ技能で使う武器や、同じ所に着ける鎧を特徴で持っているなら、セットの分は省く。
 */
export function fitKit(rules, ch, kit) {
  const st = ch.attributes?.st ?? 10;
  const learned = (id) => (ch.skills ?? {})[id] ?? 0;
  const def = (x) => rules.equipment.get(x.id);
  const relics = relicIds(rules, ch).map((id) => rules.equipment.get(id));
  const all = [...rules.equipment.values()].filter(isGoods);
  const weapons = all.filter((e) => e.kind === 'weapon' && !isExpendable(e) && (e.minSt ?? 0) <= st);
  const top = Math.max(0, ...all.filter((e) => e.kind === 'weapon').map((e) => learned(e.skill)));
  const items = [];
  let main = true;
  for (const x of kit.items) {
    let d = def(x);
    if (!d) continue;
    if (d.kind === 'weapon' && !isExpendable(d)) {
      if (main && top > 0 && learned(d.skill) < top) d = nearest(weapons.filter((e) => learned(e.skill) === top), d.price) ?? d;
      main = false;
      if (relics.some((e) => e.kind === 'weapon' && e.skill === d.skill)) continue;
      if ((d.minSt ?? 0) > st) d = nearest(weapons.filter((e) => e.skill === d.skill), d.price) ?? nearest(weapons, d.price) ?? d;
    }
    if (d.kind === 'armor') {
      if (relics.some((e) => e.kind === 'armor' && slotOf(e) === slotOf(d))) continue;
      if ((d.minSt ?? 0) > st) d = nearest(all.filter((e) => e.kind === 'armor' && slotOf(e) === slotOf(d) && (e.minSt ?? 0) <= st), d.price) ?? d;
    }
    if (!items.some((y) => y.id === d.id)) items.push({ id: d.id, qty: x.qty ?? 1 });
  }
  const held = [...items.map(def), ...relics].filter((e) => e.kind === 'weapon' && !isExpendable(e));
  const full = held.some((e) => handsOf(e) === 2) && !held.some((e) => handsOf(e) === 1);
  return dressed(rules, items.filter((x) => !(full && def(x).kind === 'shield')));
}

/** 値段が上限を超えない中で、いちばん高い物。なければ、いちばん安い物。 */
const nearest = (list, price) => [...list].sort((a, b) => (a.price <= price) === (b.price <= price) ? (a.price <= price ? b.price - a.price : a.price - b.price) : a.price <= price ? -1 : 1)[0] ?? null;

/** 並びの先頭を優先して、身に着けた状態にする。 */
function dressed(rules, items) {
  const out = { equipment: items.map(({ id, qty }) => ({ id, qty })) };
  for (const x of [...out.equipment].reverse()) if (WEARABLE.includes(rules.equipment.get(x.id).kind) && !isExpendable(rules.equipment.get(x.id))) wear(rules, out, x.id);
  return out.equipment;
}

/**
 * 所持金に収まる形にする。道具（後ろのほうから）、盾の順に外し、それでも足りなければ、鎧はいちばん安い服に、武器は安い物に替える。
 * 最後に、余ったお金で買える物を戻す。{ items, left: 買えなかった品のid }
 */
export function affordable(rules, ch, items) {
  const budget = startMoney(rules, ch);
  const def = (x) => rules.equipment.get(x.id);
  const st = ch.attributes?.st ?? 10;
  const over = (list) => kitCost(rules, list) > budget;
  if (!over(items)) return { items, left: [] };
  const goods = [...rules.equipment.values()].filter((e) => isGoods(e) && (e.minSt ?? 0) <= st && !isExpendable(e)).sort((a, b) => a.price - b.price);
  let keep = [...items];
  const left = [];
  const place = new Map(items.map((x, i) => [x, i])); // 替えた品は、元の品のあった所に置く
  const out = (x) => { keep = keep.filter((y) => y !== x); left.push(x); };
  const swap = (x, to) => {
    if (!to || to.price >= def(x).price) return;
    if (keep.some((y) => y !== x && y.id === to.id)) { out(x); return; }
    const y = { id: to.id, qty: 1 };
    place.set(y, place.get(x));
    keep = keep.map((z) => (z === x ? y : z));
    left.push(x);
  };
  while (over(keep) && keep.some((x) => !WEARABLE.includes(def(x).kind))) out(keep.filter((x) => !WEARABLE.includes(def(x).kind)).at(-1));
  for (const x of keep.filter((y) => def(y).kind === 'shield' || (def(y).kind === 'armor' && slotOf(def(y)) === 'head'))) if (over(keep)) out(x);
  for (const x of keep.filter((y) => def(y).kind === 'armor')) if (over(keep)) swap(x, goods.find((e) => e.kind === 'armor' && slotOf(e) === 'body'));
  for (const x of keep.filter((y) => def(y).kind === 'weapon').reverse()) {
    if (!over(keep)) break;
    const room = budget - kitCost(rules, keep.filter((y) => y !== x));
    const weapons = goods.filter((e) => e.kind === 'weapon');
    swap(x, weapons.filter((e) => e.skill === def(x).skill && e.price <= room).at(-1) ?? weapons[0]);
  }
  while (keep.length && over(keep)) out(keep.at(-1));
  for (const x of [...left].sort((a, b) => items.indexOf(a) - items.indexOf(b))) {
    if (['weapon', 'armor'].includes(def(x).kind) || over([...keep, x])) continue;
    keep.push(x);
    left.splice(left.indexOf(x), 1);
  }
  return { items: dressed(rules, keep.sort((a, b) => place.get(a) - place.get(b))), left: left.map((x) => x.id) };
}

/** 持ち物の並びを1つの文字列にする。セットから入れたままか、手で選び直したかを見分けるのに使う。 */
export const gearKey = (list) => (list ?? []).map((e) => `${e.id}×${e.qty ?? 1}`).sort().join(' ');
/** 白紙のままか、セットやAIの案で入れたままで、本人が選び直していない持ち物か。 */
export const isAutoGear = (ch) => !(ch.equipment ?? []).length || [ch.autoGear, 'clothes×1'].includes(gearKey(ch.equipment));

/** セットを持ち物に入れる。いまの持ち物は入れ替わる。特徴でも武器を持っていれば、腕の立つほうを手に持つ。お金が足りずに外した品のidを返す。 */
export function takeKit(rules, ch, kit) {
  const { items, left } = affordable(rules, ch, fitKit(rules, ch, kit));
  ch.equipment = items;
  ch.autoGear = gearKey(items);
  const skillOf = (id) => (ch.skills ?? {})[rules.equipment.get(id)?.skill] ?? 0;
  const held = items.filter((x) => x.equipped && rules.equipment.get(x.id).kind === 'weapon').map((x) => x.id);
  const relic = relicIds(rules, ch).filter((id) => rules.equipment.get(id).kind === 'weapon').sort((a, b) => skillOf(b) - skillOf(a))[0];
  if (relic && held.length && held.every((id) => skillOf(id) <= skillOf(relic))) setWorn(rules, ch, relic, true);
  return left;
}

/** 習得したのに、それで使える物を1つも持っていない、武器と盾の技能のid。素手で使える技能（格闘・組技）は数えない。 */
export function unarmedSkills(rules, ch) {
  const use = (e) => [['weapon', 'shield'].includes(e.kind) ? e.skill : null, e.throwSkill];
  const have = new Set(heldGear(rules, ch).flatMap((x) => use(x.def)));
  const sold = new Set([...rules.equipment.values()].filter(isGoods).flatMap(use));
  return Object.keys(ch.skills ?? {}).filter((id) => ch.skills[id] > 0 && sold.has(id) && !have.has(id) && !['brawling', 'grappling'].includes(id));
}

/** 説明文に「銀貨n枚」とあるのに、その世界では別のお金を使うとき、添える一言。 */
export const silverNote = (world, text) => { const one = coins(world, 1); return one.startsWith('銀貨') || !String(text ?? '').includes('銀貨') ? '' : `（この世界では、銀貨1枚が${one}）`; };

const DIGIT = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const SCALE = { 十: 10, 百: 100, 千: 1000, 万: 10000 };
/** 「1,000」「千」「2千5百」「一万」のような書き方を数にする。 */
function amount(text) {
  let sum = 0;
  let cur = null;
  for (const m of text.replace(/,/g, '').matchAll(/[\d.]+|[一二三四五六七八九十百千万]/g)) {
    if (SCALE[m[0]]) { sum = m[0] === '万' ? (sum + (cur ?? (sum ? 0 : 1))) * SCALE.万 : sum + (cur ?? 1) * SCALE[m[0]]; cur = null; } else cur = DIGIT[m[0]] ?? Number(m[0]);
  }
  return sum + (cur ?? 0);
}

/**
 * 世界の通貨の書き方から、お金の呼び名と、銀貨1枚がいくつ分かを読む。{ unit, rate, coin }。読めなければ null（銀貨のまま数える）。
 * 「円（銀貨1枚＝1000円）」「銀貨1枚を千円として数える」なら { unit: '円', rate: 1000 }、「灯貨。銀貨1枚と同じ価値」なら { unit: '灯貨', rate: 1, coin: true }。
 */
export function moneyOf(world) {
  const text = world?.currency ?? '';
  // 世界の画面が書く形（app/workshop/money.mjs）。名前に「と」や「は」が入っていても読める
  const own = /^(.+)（銀貨1枚(?:＝([\d,.]+)\1|と同じ)）$/.exec(text);
  if (own && (!own[2] || amount(own[2]) > 0)) return own[2] ? { unit: own[1], rate: amount(own[2]) } : { unit: own[1], rate: 1, coin: true };
  const m = /銀貨1枚(?:[＝=]|を|は|が)\s*(?:約|およそ)?\s*([\d,.一二三四五六七八九十百千万]+)\s*([^\s\d（）()、。]+?)(?:として|換算|相当|程度|くらい|ぐらい|ほど|に|で|と(?=[考しす同み見])|$|[（）()、。])/.exec(text);
  if (m && amount(m[1]) > 0) return { unit: m[2], rate: amount(m[1]) };
  const name = /^([^\s（）()、。＝=がはをとで]+)/.exec(text)?.[1];
  return name && name !== '銀貨' && /銀貨(?:1枚)?と(?:同じ|等しい|等価)/.test(text) ? { unit: name, rate: 1, coin: true } : null;
}

/** その世界の言い方で書いた金額。世界の通貨に「銀貨1枚＝100円」のような換算が書いてあれば、その世界のお金で書く。 */
/** お金が動いた向きの言い方。why は何のお金か（「取り返された銀貨」など）。 */
export const moneyWent = (n, why = '') => (n > 0 ? 'を受け取った' : /取られ|奪われ|取り返され|盗まれ|没収|巻き上げられ|すられ|落とした|なくした/.test(why) && !/(礼|代|賃|弁償|前金|手間|手数料|費用)$/.test(why) ? 'を失った' : why ? 'を払った' : 'が減った');
export function coins(world, n) {
  const m = moneyOf(world) ?? { unit: '銀貨', rate: 1, coin: true };
  const minus = n < 0 ? '−' : '';
  const v = Math.round(Math.abs(n) * m.rate);
  return m.coin ? `${m.unit}${minus}${m.unit === '銀貨' ? v : v.toLocaleString('ja-JP')}枚` : `${minus}${v.toLocaleString('ja-JP')}${m.unit}`;
}

/** その世界で選べるセットを、向いている順に並べる。jobKit は転生ガチャの境遇に決めてあるセット。 */
export function kitsFor(rules, ch, jobKit = null) {
  const score = (k) => (k.id === jobKit ? 100 : 0) + (k.skills ?? []).reduce((n, id) => n + ((ch.skills ?? {})[id] ?? 0), 0);
  return (rules.kits ?? []).map((kit) => ({ kit, ...affordable(rules, ch, fitKit(rules, ch, kit)), score: score(kit) }))
    .map((x) => ({ ...x, cost: kitCost(rules, x.items) }))
    .sort((a, b) => b.score - a.score);
}

// ---------- 冒険への出入り ----------

/** いまの持ち物・お金・失くした品を数えたもの。登録票へ戻すとき、ここからの増え減りだけを写す。 */
export function tally(rules, pc) {
  const own = (pc.equipment ?? []).filter((e) => !e.temp && !rules.equipment.get(e.id)?.signature && (e.qty ?? 1) > 0);
  return { money: pc.money ?? 0, items: countOf(own), lost: (pc.traits ?? []).filter((t) => t.lost).map((t) => t.id) };
}

/** 冒険に持っていく物を整える。このルールにない品は置いていく（登録票からは消えない）。 */
export function packGear(rules, pc) {
  const brought = tally(rules, pc);
  pc.equipment = outfit(rules, pc);
  return brought;
}

/** ゆかりの品を失くした。効き目は止まり、取り返すまで戻らない。 */
export function loseRelic(rules, pc, id) {
  const t = (pc.traits ?? []).find((x) => !x.lost && relicItem(rules.traits.get(x.id), x) === id);
  if (!t) return false;
  t.lost = true;
  pc.equipment = pc.equipment.filter((e) => e.id !== id);
  return true;
}

/** その品を失くしている特徴。失くしていなければ undefined。 */
export const lostTrait = (rules, pc, id) => (pc.traits ?? []).find((x) => x.lost && relicItem(rules.traits.get(x.id), x) === id);

/** 失くしていたゆかりの品が戻った。 */
export function regainRelic(rules, pc, id) {
  const t = lostTrait(rules, pc, id);
  if (!t) return false;
  delete t.lost;
  gain(rules, pc, id);
  return true;
}

/** 呪われた品を持つ特徴 [{ trait, entry, item }]。 */
export function cursesOf(rules, pc) {
  return (pc.traits ?? []).map((entry) => ({ entry, trait: rules.traits.get(entry.id) })).map((x) => ({ ...x, item: rules.equipment.get(relicItem(x.trait, x.entry)) }))
    .filter((x) => x.item?.cursed);
}

/** 呪いが解けた。欠点が消え、品はただの物になる。戻っていたポイントは覚えておき、冒険のあとに成長ポイントで返す。 */
export function liftCurse(rules, pc, traitId, cost) {
  const c = cursesOf(rules, pc).find((x) => x.entry.id === traitId);
  if (!c) return null;
  pc.traits = pc.traits.filter((t) => t !== c.entry);
  pc.equipment = pc.equipment.filter((e) => e.id !== c.item.id);
  if (c.item.curse?.after) gain(rules, pc, c.item.curse.after);
  pc.state.lifted = [...(pc.state.lifted ?? []), { id: traitId, name: c.trait.name, points: Math.abs(cost) }];
  return { name: c.item.name, after: rules.equipment.get(c.item.curse?.after)?.name ?? null };
}

/**
 * 冒険から帰ったPCの持ち物・お金・失くした品・解けた呪いを、登録票のキャラクターに写す。{ ch, changes: 文の列 }
 * その冒険で変わった分だけを写すので、出発のあとで登録票をいじっていても、ほかの冒険と並んで進めていても壊れない。
 * 登録票にもう残っていない品をこの冒険で売っていたら、その代金は入らない（1つの品が、2つの冒険で売れてしまうため）。
 * 同じ冒険から2度は写さない（そのときは null）。rules はワールドまでのルール（シナリオだけの品は、思い出の品として名前だけ残す）。
 * from は { nameOf(id), world, scenarioId, title }。
 */
export function bringHome(rules, ch, pc, key, { nameOf = (id) => id, world = null, scenarioId = null, title = '' } = {}) {
  if (!pc.state?.brought || (ch.returned ?? []).includes(key)) return null;
  const out = markBefore(structuredClone(ch));
  const changes = [];
  const last = { ...pc, equipment: structuredClone(pc.equipment ?? []).filter((e) => !e.temp) };
  pickUp(rules, last); // 投げたままの武器は、拾って帰る
  const mine = last.equipment.filter((e) => !rules.equipment.get(e.id)?.signature);
  const end = countOf(mine);
  const start = pc.state.brought.items;
  let twice = 0;
  out.equipment = (out.equipment ?? []).filter((e) => !rules.equipment.get(e.id)?.signature);
  for (const id of new Set([...Object.keys(start), ...Object.keys(end)])) {
    const diff = (end[id] ?? 0) - (start[id] ?? 0);
    const def = rules.equipment.get(id);
    if (!def) {
      if (diff > 0) {
        const name = nameOf(id);
        if (!(out.keepsakes ?? []).some((k) => k.name === name && k.scenarioId === scenarioId)) out.keepsakes = [...(out.keepsakes ?? []), { name, scenarioId, title }];
        changes.push(`${name}を思い出の品として持ち帰った`);
      }
      continue;
    }
    const e = out.equipment.find((x) => x.id === id);
    if (diff) {
      const q = (e?.qty ?? 0) + diff;
      if (q < 0) twice += sellPrice(def) * Math.min(-q, pc.state.sold?.[id] ?? 0);
      if (!e && q > 0) out.equipment.push({ id, qty: q }); else if (e) e.qty = Math.max(0, q);
      changes.push(`${def.name}が${Math.abs(diff)}つ${diff > 0 ? '増えた' : '減った'}`);
    }
    const kept = mine.find((x) => x.id === id);
    const cur = out.equipment.find((x) => x.id === id);
    if (kept && cur && WEARABLE.includes(def.kind)) cur.equipped = !!kept.equipped;
  }
  out.equipment = out.equipment.filter((e) => (e.qty ?? 1) > 0);
  for (const k of pc.state.parted ?? []) {
    if (!(out.keepsakes ?? []).some((x) => x.name === k.name && x.scenarioId === k.scenarioId)) continue;
    out.keepsakes = out.keepsakes.filter((x) => x.name !== k.name || x.scenarioId !== k.scenarioId);
    changes.push(`${k.name}を手放した`);
  }
  const earned = (pc.money ?? 0) - pc.state.brought.money;
  const gold = earned - twice;
  if (gold) changes.push(`お金が${coins(world, Math.abs(gold))}${gold > 0 ? '増えた' : '減った'}`);

  const lostBefore = pc.state.brought.lost ?? (ch.traits ?? []).filter((t) => t.lost).map((t) => t.id);
  for (const t of out.traits ?? []) {
    const p = (pc.traits ?? []).find((x) => x.id === t.id);
    if (!p || !!p.lost === lostBefore.includes(t.id)) continue;
    const name = rules.equipment.get(relicItem(rules.traits.get(t.id), t))?.name ?? rules.traits.get(t.id)?.name ?? t.id;
    if (p.lost) { t.lost = true; changes.push(`${name}を失くした`); } else { delete t.lost; changes.push(`${name}を取り戻した`); }
  }
  for (const x of pc.state.lifted ?? []) {
    if (!(out.traits ?? []).some((t) => t.id === x.id)) continue;
    out.traits = out.traits.filter((t) => t.id !== x.id);
    out.freed = [...(out.freed ?? []), x.id];
    out.pointsDebt = (out.pointsDebt ?? 0) + x.points;
    changes.push(`${x.name}の呪いが解けた`);
  }
  // 並んで進めた冒険でお金を使いすぎても、0で止める（登録票で使いすぎて、もともと足りない分は、そのまま残す）
  const was = ledger(rules, ch).money;
  out.money = was < 0 ? was + gold : Math.max(0, was + gold);
  out.purse = out.money;
  out.carried = countOf(out.equipment);
  out.returned = [...(out.returned ?? []), key];
  return { ch: out, changes };
}

/** 初めて冒険から帰ったとき、作ったときの特徴と転生技能を控える。このあとは「作成時だけ」の決まりを、これと比べて確かめる。 */
export function markBefore(ch) {
  ch.before ??= structuredClone({ traits: ch.traits ?? [], reincarnation: ch.reincarnation ?? [] });
  return ch;
}

/** 成長ポイントを受け取る。呪いが解けて返す分が残っていれば、先にそこへ充てる。返した分を返す。 */
export function receiveGrowth(ch, points) {
  markBefore(ch);
  const paid = Math.min(ch.pointsDebt ?? 0, Math.max(0, points));
  ch.pointsTotal = (ch.pointsTotal ?? 0) + points;
  if (paid) ch.pointsDebt -= paid;
  if (!ch.pointsDebt) delete ch.pointsDebt;
  return paid;
}
