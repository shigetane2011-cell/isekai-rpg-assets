// 品物の効き目、身に着け方、値段、ゆかりの品、冒険のあとの引き継ぎ。
// AIは「どの品を使うか」を答えるだけで、数値・代金・残りの数はここで決まる。ブラウザ・Node 両対応の純粋なES module。

export const WEARABLE = ['weapon', 'armor', 'shield'];
const MOD_NAME = { roll: '自分の判定', str_bonus: '近接ダメージ', hp: '最大HP', mp: '最大MP', will: '意志', per: '知覚', speed: '速度', dodge: '回避', parry: '受け', block: '盾防御', dr: '防護点', reaction: '反応' };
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

/** 特徴で持っている品（ゆかりの品・呪われた品）。失くしている物は入らない。 */
export function relicEntries(rules, ch) {
  return (ch.traits ?? []).filter((t) => !t.lost).map((t) => relicItem(rules.traits.get(t.id), t)).filter((id) => id && rules.equipment.has(id))
    .map((id) => ({ id, qty: 1, equipped: WEARABLE.includes(rules.equipment.get(id).kind) }));
}

/** 失くしているゆかりの品 [{ trait, item }]。 */
export function lostRelics(rules, ch) {
  return (ch.traits ?? []).filter((t) => t.lost).map((t) => ({ trait: rules.traits.get(t.id), item: rules.equipment.get(relicItem(rules.traits.get(t.id), t)) })).filter((x) => x.trait && x.item);
}

/** 手元にある品 [{ def, entry }]。冒険の外では、特徴で持つ品も数える（冒険中は持ち物に入っている）。 */
export function heldGear(rules, ch) {
  const list = ch.state?.brought ? ch.equipment ?? [] : [...relicEntries(rules, ch), ...(ch.equipment ?? []).filter((e) => !rules.equipment.get(e.id)?.signature)];
  return list.map((entry) => ({ entry, def: rules.equipment.get(entry.id) })).filter((x) => x.def && (x.entry.qty ?? 1) > 0);
}

/** いま効き目のある品。武器・鎧・盾は、身に着けているものだけ。 */
export function activeGear(rules, ch) {
  return heldGear(rules, ch).filter(({ def, entry }) => !WEARABLE.includes(def.kind) || entry.equipped);
}

/** id か名前で品物を探す（AIは名前で書くことがある）。 */
export function findGear(rules, q) {
  const s = String(q ?? '').trim();
  return rules.equipment.get(s) ?? [...rules.equipment.values()].find((e) => e.name === s || e.name.replace(/[（(].*$/, '') === s) ?? null;
}

// ---------- 判定への効き目 ----------

/**
 * その技能の判定に、持ち物から自動で付く修正 { value, parts: [{ name, value }] }。
 * 同じ技能に効く品がいくつあっても、いちばん良い1つだけが効く。必要な道具がないときの不利と、鎧の隠密への不利もここで足す。
 */
export function gearBonus(rules, ch, skill) {
  const gear = activeGear(rules, ch);
  const parts = [];
  let best = null;
  for (const { def } of gear) {
    for (const b of def.bonus ?? []) {
      if (b.skill !== skill) continue;
      if (b.value < 0) parts.push({ name: def.name, value: b.value });
      else if (b.value > (best?.value ?? 0)) best = { name: def.name, value: b.value };
    }
    if (skill === 'stealth' && def.stealthPenalty) parts.push({ name: def.name, value: def.stealthPenalty });
  }
  const need = Object.entries(rules.tools ?? {}).find(([, t]) => t.skills.includes(skill));
  if (need && !gear.some(({ def }) => def.tool === need[0])) parts.push({ name: `${need[1].name}なし`, value: need[1].penalty });
  if (best) parts.unshift(best);
  return { value: parts.reduce((n, p) => n + p.value, 0), parts };
}

/** 場面に合えば効く品 [{ id, name, value, applies, gear, expend }]。1つの品に2つ以上あれば、2つ目からは id に #2 を付ける。 */
export function gearSituations(rules, ch) {
  return activeGear(rules, ch).flatMap(({ def }) => (def.bonus ?? []).filter((b) => b.when)
    .map((b, i) => ({ id: i ? `${def.id}#${i + 1}` : def.id, name: def.name, value: b.value, applies: b.when, gear: def.id, expend: isExpendable(def) })));
}

export const isExpendable = (def) => !!def.expend || def.kind === 'consumable';

/** 必要な筋力に届かないときの命中・受けの不利。 */
export const strainOf = (def, st) => Math.min(0, st - (def.minSt ?? 0));

// ---------- 身に着ける ----------

const slotOf = (def) => (def.kind === 'armor' ? (def.location === 'head' ? 'head' : 'body') : def.kind);
const handsOf = (def) => def.hands ?? 1;

/**
 * 武器を手に取る・鎧や盾を身に着ける。両手がふさがる物、同じ場所に着ける物は外す。
 * 呪われた品とぶつかって身に着けられなければ、その理由を返す。できたら null。
 */
export function wear(rules, pc, id) {
  const entry = (pc.equipment ?? []).find((e) => e.id === id);
  const def = rules.equipment.get(id);
  if (!entry || !def || !WEARABLE.includes(def.kind)) return `${def?.name ?? id}は身に着ける物ではない`;
  const others = pc.equipment.filter((e) => e !== entry && e.equipped).map((e) => ({ e, d: rules.equipment.get(e.id) })).filter((x) => x.d && WEARABLE.includes(x.d.kind));
  const weapons = others.filter((x) => x.d.kind === 'weapon');
  const shields = others.filter((x) => x.d.kind === 'shield');
  let off;
  if (def.kind === 'armor') off = others.filter((x) => slotOf(x.d) === slotOf(def));
  else if (def.kind === 'shield') off = [...shields, ...weapons.filter((x) => handsOf(x.d) === 2), ...weapons.filter((x) => handsOf(x.d) === 1).slice(1)];
  else if (handsOf(def) === 2) off = [...weapons, ...shields];
  else off = [...weapons.filter((x) => handsOf(x.d) === 2), ...(weapons.filter((x) => handsOf(x.d) === 1).length + shields.length > 1 ? weapons.filter((x) => handsOf(x.d) === 1) : [])];
  const stuck = off.find((x) => x.d.cursed);
  if (stuck) return `${stuck.d.name}が離れないので、${def.name}を${def.kind === 'armor' ? '着られない' : '持てない'}`;
  for (const x of off) x.e.equipped = false;
  entry.equipped = true;
  return null;
}

/** 外す・しまう。外せなければ理由を返す。 */
export function takeOff(rules, pc, id) {
  const entry = (pc.equipment ?? []).find((e) => e.id === id);
  const def = rules.equipment.get(id);
  if (!entry || !def) return `${def?.name ?? id}を持っていない`;
  if (def.cursed) return `${def.name}は呪われていて外せない`;
  entry.equipped = false;
  return null;
}

/** 盾を構えられるか。両手の武器しか手にしていなければ使えない。 */
export function shieldReady(rules, ch) {
  const w = activeGear(rules, ch).filter((x) => x.def.kind === 'weapon');
  return !w.length || w.some((x) => handsOf(x.def) === 1);
}

/** 品を受け取る。手が空いている・その場所に何も着けていないなら、そのまま身に着ける（calm=false の戦いの最中は、鎧は着けない）。 */
export function gain(rules, pc, id, qty = 1, calm = true) {
  const def = rules.equipment.get(id);
  const have = pc.equipment.find((e) => e.id === id && !e.temp);
  if (have) { have.qty = (have.qty ?? 1) + qty; return false; }
  pc.equipment.push({ id, qty });
  if (!def || !WEARABLE.includes(def.kind)) return false;
  const on = activeGear(rules, pc);
  const free = def.kind === 'weapon' ? !on.some((x) => x.def.kind === 'weapon') && !(handsOf(def) === 2 && on.some((x) => x.def.kind === 'shield'))
    : def.kind === 'shield' ? shieldReady(rules, pc) && !on.some((x) => x.def.kind === 'shield') && on.filter((x) => x.def.kind === 'weapon').length < 2
      : calm && !on.some((x) => slotOf(x.def) === slotOf(def) && (x.def.dr ?? 0) >= (def.dr ?? 0));
  return free ? wear(rules, pc, id) === null : false;
}

/** 品を1つ減らす。 */
export function spend(pc, id, qty = 1) {
  const e = (pc.equipment ?? []).find((x) => x.id === id);
  if (!e) return false;
  e.qty = (e.qty ?? 1) - qty;
  if (e.qty <= 0) pc.equipment = pc.equipment.filter((x) => x !== e);
  return true;
}

// ---------- 説明 ----------

const effectText = (e) => [
  e.heal ? `HPを${e.heal}回復` : null,
  e.mp ? `MPを${e.mp}回復` : null,
  e.cure === 'all' ? '毒や麻痺を治す' : e.cure === 'poison' ? '毒を消す' : null,
  e.buff ? `${Object.entries(e.buff.mods).map(([k, v]) => `${MOD_NAME[k] ?? k}${signed(v)}`).join('・')}（${e.buff.until === 'night' ? '一晩' : `${e.buff.rounds}回の行動の間`}）` : null,
];

/** 効き目を短い言葉の列にする。登録票・冒険の画面・AIへの依頼文が同じものを使う。 */
export function gearFacts(rules, def) {
  const skill = (id) => rules.skills.get(id)?.name ?? id;
  const range = def.reach && !def.reach.includes('engaged') ? (def.reach.includes('far') ? '遠くまで届く' : '離れた相手に届く') : null;
  return [
    def.damage ? `ダメージ ${def.damage}` : null,
    def.skill && def.kind === 'weapon' ? skill(def.skill) : null,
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
    def.tool ? `${rules.tools?.[def.tool]?.name ?? def.tool}として使える` : null,
    ...(def.effect ? effectText(def.effect) : []),
    def.uses ? `1つの冒険で${def.uses}回` : null,
    def.kind !== 'consumable' && def.expend ? '使うとなくなる' : null,
    def.notes ?? null,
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
/** 店で扱う品か（素手、呼び出し専用、ゆかりの品、値段のない品は売り買いできない）。 */
export const isGoods = (def) => !!def && def.id !== 'unarmed' && !def.summonOnly && !def.signature && def.price > 0;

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
 * 武器は、ポイントを使った武器の技能で扱えて、もとの武器より高くない物に替える。力が足りない武器・鎧も軽い物にする。
 * すでに武器を特徴で持っているなら、セットの武器は省く。
 */
export function fitKit(rules, ch, kit) {
  const st = ch.attributes?.st ?? 10;
  const learned = (id) => (ch.skills ?? {})[id] ?? 0;
  const relics = relicEntries(rules, ch).map((e) => rules.equipment.get(e.id));
  const all = [...rules.equipment.values()].filter((e) => isGoods(e));
  const items = [];
  let main = true;
  for (const x of kit.items) {
    let def = rules.equipment.get(x.id);
    if (!def) continue;
    if (def.kind === 'weapon' && !isExpendable(def)) {
      if (relics.some((r) => r.kind === 'weapon')) continue;
      const top = Math.max(0, ...all.filter((e) => e.kind === 'weapon').map((e) => learned(e.skill)));
      const fits = (e) => e.kind === 'weapon' && !isExpendable(e) && e.price <= def.price && (e.minSt ?? 0) <= st;
      if (main && top > 0 && learned(def.skill) < top) {
        const pick = all.filter((e) => fits(e) && learned(e.skill) === top).sort((a, b) => b.price - a.price)[0];
        if (pick) def = pick;
      } else if ((def.minSt ?? 0) > st) {
        const pick = all.filter((e) => fits(e) && e.skill === def.skill).sort((a, b) => b.price - a.price)[0];
        if (pick) def = pick;
      }
      main = false;
    }
    if (def.kind === 'armor' && (def.minSt ?? 0) > st) def = all.filter((e) => e.kind === 'armor' && slotOf(e) === slotOf(def) && (e.minSt ?? 0) <= st && e.price <= def.price).sort((a, b) => b.price - a.price)[0] ?? def;
    if (def.kind === 'armor' && relics.some((r) => r.kind === 'armor' && slotOf(r) === slotOf(def))) continue;
    if (items.some((y) => y.id === def.id)) continue;
    items.push({ id: def.id, qty: x.qty ?? 1 });
  }
  const twoHanded = items.some((x) => rules.equipment.get(x.id).kind === 'weapon' && handsOf(rules.equipment.get(x.id)) === 2)
    && !items.some((x) => rules.equipment.get(x.id).kind === 'weapon' && handsOf(rules.equipment.get(x.id)) === 1);
  const out = { equipment: items.filter((x) => !(twoHanded && rules.equipment.get(x.id).kind === 'shield')) };
  for (const x of [...out.equipment].reverse()) if (WEARABLE.includes(rules.equipment.get(x.id).kind) && !isExpendable(rules.equipment.get(x.id))) wear(rules, out, x.id);
  return out.equipment;
}

/** 所持金に収まらない分を、道具の後ろのほうから外す。武器・鎧・盾と服は最後まで残す。{ items, left: 外した品のid } */
export function affordable(rules, ch, items) {
  const budget = startMoney(rules, ch);
  const keep = [...items];
  const left = [];
  while (keep.length && kitCost(rules, keep) > budget) {
    const loose = keep.filter((x) => !WEARABLE.includes(rules.equipment.get(x.id).kind));
    const out = (loose.length ? loose : keep).at(-1);
    keep.splice(keep.indexOf(out), 1);
    left.push(out.id);
  }
  return { items: keep, left };
}

/** 持ち物の並びを1つの文字列にする。セットから入れたままか、手で選び直したかを見分けるのに使う。 */
export const gearKey = (list) => (list ?? []).map((e) => `${e.id}×${e.qty ?? 1}`).sort().join(' ');
/** 白紙のままか、セットやAIの案で入れたままで、本人が選び直していない持ち物か。 */
export const isAutoGear = (ch) => !(ch.equipment ?? []).length || [ch.autoGear, 'clothes×1'].includes(gearKey(ch.equipment));

/** セットを持ち物に入れる。いまの持ち物は入れ替わる。お金が足りずに外した品のidを返す。 */
export function takeKit(rules, ch, kit) {
  const { items, left } = affordable(rules, ch, fitKit(rules, ch, kit));
  ch.equipment = items;
  ch.autoGear = gearKey(items);
  return left;
}

/** その世界の言い方で書いた金額。世界の通貨に「銀貨1枚＝100円」のような換算が書いてあれば、それも添える。 */
export function coins(world, n) {
  const m = /銀貨1枚[＝=]\s*([\d,.]+)\s*([^\s\d（）()、。]+?)(?:として|$|[（）()、。])/.exec(world?.currency ?? '');
  return `${n}銀貨${m ? `（${Math.round(n * Number(m[1].replace(/,/g, ''))).toLocaleString('ja-JP')}${m[2]}）` : ''}`;
}

/** その世界で選べるセットを、向いている順に並べる。jobKit は転生ガチャの境遇に決めてあるセット。 */
export function kitsFor(rules, ch, jobKit = null) {
  const score = (k) => (k.id === jobKit ? 100 : 0) + (k.skills ?? []).reduce((n, id) => n + ((ch.skills ?? {})[id] ?? 0), 0);
  return (rules.kits ?? []).map((kit) => ({ kit, ...affordable(rules, ch, fitKit(rules, ch, kit)), score: score(kit) }))
    .map((x) => ({ ...x, cost: kitCost(rules, x.items) }))
    .sort((a, b) => b.score - a.score);
}

// ---------- 冒険への出入り ----------

/** 冒険に持っていく物を整える。この世界にない品は置いていく（登録票からは消えない）。 */
export function packGear(rules, pc) {
  const known = (pc.equipment ?? []).filter((e) => rules.equipment.has(e.id) && !rules.equipment.get(e.id).signature && (e.qty ?? 1) > 0);
  const relics = relicEntries(rules, pc);
  const brought = { money: pc.money ?? 0, items: countOf(known) };
  pc.equipment = [...known, ...relics.map((e) => ({ ...e, equipped: false }))];
  for (const e of relics) if (e.equipped) wear(rules, pc, e.id);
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

/** 失くしていたゆかりの品が戻った。 */
export function regainRelic(rules, pc, id) {
  const t = (pc.traits ?? []).find((x) => x.lost && relicItem(rules.traits.get(x.id), x) === id);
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
 * 増えた分・減った分だけを足し引きするので、出発のあとで登録票をいじっていても、ほかの冒険と並んで進めていても壊れない。
 * 同じ冒険から2度は写さない（そのときは null）。rules はワールドまでのルール（シナリオだけの品は、思い出の品として名前だけ残す）。
 */
export function bringHome(rules, ch, pc, sid, nameOf = (id) => id) {
  if (!pc.state?.brought || (ch.returned ?? []).includes(sid)) return null;
  const out = markBefore(structuredClone(ch));
  const changes = [];
  const mine = (pc.equipment ?? []).filter((e) => !e.temp && !rules.equipment.get(e.id)?.signature);
  const end = countOf(mine);
  const start = pc.state.brought.items;
  out.equipment = (out.equipment ?? []).filter((e) => !rules.equipment.get(e.id)?.signature);
  for (const id of new Set([...Object.keys(start), ...Object.keys(end)])) {
    const diff = (end[id] ?? 0) - (start[id] ?? 0);
    const def = rules.equipment.get(id);
    if (!def) {
      if (diff > 0) { out.keepsakes = [...new Set([...(out.keepsakes ?? []), nameOf(id)])]; changes.push(`${nameOf(id)}（思い出の品）`); }
      continue;
    }
    const e = out.equipment.find((x) => x.id === id);
    if (diff) {
      const q = Math.max(0, (e?.qty ?? 0) + diff);
      if (!e && q) out.equipment.push({ id, qty: q }); else if (e) e.qty = q;
      changes.push(`${def.name}${signed(diff)}`);
    }
    const last = mine.find((x) => x.id === id);
    const cur = out.equipment.find((x) => x.id === id);
    if (last && cur && WEARABLE.includes(def.kind)) cur.equipped = !!last.equipped;
  }
  out.equipment = out.equipment.filter((e) => (e.qty ?? 1) > 0);
  const gold = (pc.money ?? 0) - pc.state.brought.money;
  if (gold) changes.push(`銀貨${signed(gold)}`);

  for (const t of out.traits ?? []) {
    const p = (pc.traits ?? []).find((x) => x.id === t.id);
    if (!p || !relicItem(rules.traits.get(t.id), t)) continue;
    const name = rules.equipment.get(relicItem(rules.traits.get(t.id), t))?.name;
    if (p.lost && !t.lost) { t.lost = true; changes.push(`${name}を失くした`); }
    if (!p.lost && t.lost) { delete t.lost; changes.push(`${name}を取り戻した`); }
  }
  for (const x of pc.state.lifted ?? []) {
    if (!(out.traits ?? []).some((t) => t.id === x.id)) continue;
    out.traits = out.traits.filter((t) => t.id !== x.id);
    out.freed = [...(out.freed ?? []), x.id];
    out.pointsDebt = (out.pointsDebt ?? 0) + x.points;
    changes.push(`${x.name}の呪いが解けた`);
  }
  out.money = Math.max(0, ledger(rules, ch).money + gold);
  out.purse = out.money;
  out.carried = countOf(out.equipment);
  out.returned = [...(out.returned ?? []), sid];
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
