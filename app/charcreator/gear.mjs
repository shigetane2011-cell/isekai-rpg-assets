// 登録票の「持ち物」の欄：お金、特徴で持つ品（ゆかりの品と呪われた品）、初期セット、持っている品、店の品。
// 値段も効き目も engine/gear.mjs が計算する。ctx は登録票の側の値と操作（main.mjs の panelCtx）。
import { h, bringTo } from '../dom.mjs';
import { skillValue, skillDef, traitCost } from '../../engine/points.mjs';
import { WEARABLE, gearFacts, ledger, kitsFor, takeKit, isAutoGear, isGoods, relicItem, outfit, setWorn, strainOf, unarmedSkills, gain, coins, lostRelics } from '../../engine/gear.mjs';
import { elsewhere, foreignName } from './lists.mjs';
import { search } from './words.mjs';
import { keep, counter, picker, results, fold, itemRow, leftBlock } from './picks.mjs';

/** 品物の名前。この世界にない品でも、idは出さない。 */
const nameFor = (rules, id) => rules.equipment.get(id)?.name ?? foreignName('equipment', id) ?? '名前の分からない品';
const itemName = (rules, x) => `${nameFor(rules, x.id)}${(x.qty ?? 1) > 1 ? `×${x.qty}` : ''}`;

/** お金の行。 */
function moneyLine({ rules, ch, world }) {
  const m = ledger(rules, ch);
  const left = h('b', { class: 'num', id: 'money-left', style: m.money < 0 ? 'color:var(--bad)' : '' }, coins(world, m.money));
  if (ch.purse === undefined) return h('p', { class: 'hint' }, '最初の所持金 ', h('b', { class: 'num' }, coins(world, m.budget)), '（特徴「裕福」「貧乏」などで変わります）から、持ち物の代金を引きます。残り ', left, '。');
  return h('p', { class: 'hint' }, '冒険から持ち帰ったお金 ', h('b', { class: 'num' }, coins(world, m.budget)), '。ここで買い足すと定価で引かれ、手放すと半額が戻ります。残り ', left, '。');
}

/** 初期セットのカード。冒険に出たあとは出さない。 */
function kitCards(ctx) {
  const { rules, ch, world, ui, twoStep, commit, renderPanel, jobKit, note } = ctx;
  if (ch.purse !== undefined || !(rules.kits ?? []).length) return null;
  const list = kitsFor(rules, ch, jobKit);
  const best = Math.max(0, ...list.filter((x) => x.kit.id !== jobKit).map((x) => x.score));
  const shown = ui.allKits ? list : list.slice(0, 4);
  const now = ch.autoGear && isAutoGear(ch) ? ch.kit : null;
  return [h('h3', {}, '初期セット'),
    h('p', { class: 'hint' }, '職業ごとに、最初に要る物をまとめました。武器は、取っている技能と筋力に合う物に替わります。特徴で同じ種類の武器を持っていれば、その分は省きます。選んだあとで足したり減らしたりもできます。'),
    h('div', { class: 'kits' }, shown.map(({ kit, items, left, cost, score }) => {
      const label = now === kit.id ? '入れ直す' : 'このセットにする';
      const btn = h('button', { type: 'button', class: 'btn small', id: `kit-${kit.id}`, disabled: !items.length }, label);
      const put = () => { let out; keep(btn, () => { out = takeKit(rules, ch, kit); ch.kit = kit.id; commit(); }); note(`初期セット「${kit.name}」を持ち物に入れました。${out.length ? `お金が足りないので、${out.map((id) => rules.equipment.get(id).name).join('、')}は外しました。` : ''}`); };
      btn.addEventListener('click', () => { if (isAutoGear(ch)) put(); else twoStep(`kit-${kit.id}`, btn, label, 'いまの持ち物と入れ替える', put); });
      return h('article', { class: `kit${now === kit.id ? ' selected' : ''}` },
        h('h4', {}, kit.name, kit.id === jobKit ? h('span', { class: 'pill good' }, '引いた境遇に合う') : best > 0 && score === best ? h('span', { class: 'pill good' }, 'いまの技能に合う') : null, now === kit.id ? h('span', { class: 'pill' }, '選択中') : null),
        h('p', { class: 'desc' }, kit.note),
        h('p', {}, items.map((x) => itemName(rules, x)).join('、') || 'いまの所持金では、どれも買えません'),
        left.length ? h('p', { class: 'hint' }, `お金が足りないので外れる物：${left.map((id) => rules.equipment.get(id).name).join('、')}`) : null,
        h('div', { class: 'kit-foot' }, h('span', { class: 'meta num' }, coins(world, cost)), btn));
    })),
    list.length > 4 ? h('div', { class: 'row-actions' }, h('button', { type: 'button', class: 'btn small', id: 'btn-kits', onclick: (ev) => keep(ev.currentTarget, () => { ui.allKits = !ui.allKits; renderPanel(); }) }, ui.allKits ? 'おすすめだけにする' : `ほかのセットも見る（全${list.length}組）`)) : null];
}

/** 武器・盾の技能値と、その技能を選ぶ場所への案内。 */
function skillLink({ rules, ch, goPanel }, id) {
  const sk = skillDef(rules, ch, id);
  if (!sk) return null;
  const v = skillValue(rules, ch, id);
  return h('button', { type: 'button', class: 'filter', 'data-link': id, onclick: () => goPanel({ tab: 'skills', skillTag: 'all', skillQuery: sk.name, ownedOnly: false }) },
    v === null ? `「${sk.name}」を習得する（いまは扱えません）` : `「${sk.name}」${v}${ch.skills[id] ? '' : '（未習得）'}`);
}

/** 効き目の1行。数値の効き目がなければ、どんな品かの一言を出す。 */
const facts = (rules, def) => gearFacts(rules, { ...def, notes: null }).join('、') || (def.notes ?? 'とくに効き目はありません');

/** いまの能力値と技能では、うまく使えない訳。 */
function troubles({ rules, ch }, def) {
  const learn = def.skill && skillDef(rules, ch, def.skill);
  const short = -strainOf(def, ch.attributes.st);
  return [
    learn && skillValue(rules, ch, def.skill) === null ? `技能「${learn.name}」を習得しないと扱えません` : null,
    short ? `筋力が${short}足りません（${{ weapon: '命中', shield: '回避・盾防御' }[def.kind] ?? '回避'}−${short}）` : null,
  ].filter(Boolean);
}

/** 「手に持つ・身に着ける」の印。冒険に出るときの姿（engine/gear.mjs の outfit）のとおりに付ける。 */
function wearBox({ rules, ch, commit, note }, def) {
  if (!WEARABLE.includes(def.kind)) return null;
  const on = !!outfit(rules, ch).find((x) => x.id === def.id)?.equipped;
  const cb = h('input', { type: 'checkbox', id: `eq-${def.id}`, 'data-main': '', checked: on });
  cb.addEventListener('change', () => {
    let why = null;
    keep(cb, () => { why = setWorn(rules, ch, def.id, cb.checked); commit(); });
    if (why) note(`${why}。`, true);
  });
  return h('label', { class: 'check', for: `eq-${def.id}` }, cb, def.kind === 'weapon' && !def.worn ? '手に持つ' : '身に着ける');
}

/** 特徴で持っている品と、失くしている品。 */
function relicRows(ctx) {
  const { rules, ch, twoStep, commit, note } = ctx;
  const rows = (ch.traits ?? []).map((t) => ({ t, def: rules.traits.get(t.id), item: rules.equipment.get(relicItem(rules.traits.get(t.id), t)) })).filter((x) => x.item);
  if (!rows.length) return null;
  const lost = lostRelics(rules, ch).map((x) => x.trait.id);
  return [h('h3', {}, 'ゆかりの品と呪われた品'), h('div', { class: 'list' }, rows.map(({ t, def, item }) => {
    const gone = lost.includes(t.id);
    const back = traitCost(def, t);
    const btn = gone ? h('button', { type: 'button', class: 'btn small', id: `give-up-${t.id}`, 'data-main': '' }, 'あきらめて手放す') : null;
    btn?.addEventListener('click', () => twoStep(`give-up-${t.id}`, btn, 'あきらめて手放す', `本当に手放す（${back}ポイント戻る）`, () => {
      ch.traits = ch.traits.filter((x) => x !== t);
      ch.gaveUp = [...(ch.gaveUp ?? []), t.id];
      commit();
      note(`「${item.name}」をあきらめました。${back}ポイントを、ほかのことに使えます。この品を、もう一度取ることはできません。`);
    }));
    return itemRow({
      id: `relic-${t.id}`,
      cls: 'owned reinc',
      name: item.name,
      meta: gone ? h('span', { class: 'pill bad' }, '失くしている') : item.cursed ? h('span', { class: 'pill bad' }, '呪われている') : null,
      controls: gone ? btn : wearBox(ctx, item),
      sub: !gone && item.skill ? [skillLink(ctx, item.skill)] : [],
      desc: facts(rules, item),
      why: gone ? [h('span', {}, '次の冒険には持っていけません。冒険の中で取り返すと戻ります。')] : troubles(ctx, item).map((x) => h('span', {}, x)),
      detail: [
        item.notes ? h('p', {}, item.notes) : null,
        item.curse?.lift ? h('p', {}, h('b', {}, '呪いを解く手がかり　'), item.curse.lift) : null,
        h('p', {}, `${def.kind === 'disadvantage' ? '欠点' : '特徴'}「${def.name}」で持っている品です。${item.cursed ? '売ることも、手放すこともできません。' : '売ったり、人に渡したりはできません。'}`),
      ],
      data: { 'data-relic': item.id },
    });
  }))];
}

/** 品物の1行。shop は店の一覧に出すとき（身に着ける・技能への案内は、持っている品のほうにだけ出す）、left は残りのお金、group は添える分類の名前。 */
function row(ctx, def, { shop = false, left = 0, group = null } = {}) {
  const { rules, ch, world, commit, stepper } = ctx;
  const entry = ch.equipment.find((x) => x.id === def.id);
  const qty = entry ? entry.qty ?? 1 : 0;
  const setQty = (n) => {
    if (n <= 0) ch.equipment = ch.equipment.filter((x) => x.id !== def.id);
    else if (entry) entry.qty = n;
    else gain(rules, ch, def.id, n);
    commit();
  };
  return itemRow({
    id: `${shop ? 'shop' : 'gear'}-${def.id}`,
    cls: `goods${qty ? ' owned' : ''}`,
    name: def.name,
    meta: group ? h('span', { class: 'pill' }, group) : null,
    value: h('span', { class: 'value cost' }, def.price ? coins(world, def.price) : null, shop && def.price > left ? h('small', {}, `あと${coins(world, def.price - left)}足りない`) : null),
    controls: isGoods(def) || qty ? counter(stepper, `${shop ? 's' : 'q'}-${def.id}`, qty, 0, isGoods(def) ? 99 : qty, setQty, `${def.name}の数`) : null,
    sub: shop || !qty ? [] : [wearBox(ctx, def), def.skill ? skillLink(ctx, def.skill) : null].filter(Boolean),
    desc: facts(rules, def),
    why: [...troubles(ctx, def), def.foreign ? 'この世界では売っていない品です' : null].filter(Boolean).map((x) => h('span', {}, x)),
    detail: [def.notes && def.notes !== facts(rules, def) ? h('p', {}, def.notes) : null, shop && WEARABLE.includes(def.kind) ? h('p', {}, '買うと「持っている品」に入り、手に持つ・身に着けるを選べます。') : null],
    data: { 'data-item': def.id },
  });
}

/** 冒険を始めるときの姿。 */
function ready({ rules, ch }) {
  const on = outfit(rules, ch).filter((e) => e.equipped).map((e) => rules.equipment.get(e.id));
  const names = (list) => list.map((d) => d.name).join('と');
  const hands = on.filter((d) => (d.kind === 'weapon' && !d.worn) || d.kind === 'shield');
  const body = on.filter((d) => !hands.includes(d));
  return h('p', { class: 'hint', id: 'gear-ready' }, '冒険は、', h('b', {}, hands.length ? `${names(hands)}を手に` : '何も持たず'), body.length ? ['、', h('b', {}, `${names(body)}を身に着けて`)] : null, '始まります。ほかの品は荷物に入れて持ち歩きます。');
}

/** 武器の技能を取っているのに、それで使える物を持っていないとき。 */
function unarmed(ctx, groupOf) {
  const { rules, ch, ui, renderPanel } = ctx;
  const list = unarmedSkills(rules, ch).map((id) => rules.skills.get(id)).filter(Boolean);
  if (!list.length) return null;
  return h('div', { class: 'cap-note', id: 'gear-unarmed' }, h('span', {}, `${list.map((s) => `「${s.name}」${skillValue(rules, ch, s.id)}`).join('、')}を取っていますが、それに使う${list.every((s) => s.id === 'shield') ? '盾' : '武器'}を持っていません。`),
    list.map((s) => {
      const def = [...rules.equipment.values()].filter((e) => isGoods(e) && (e.skill === s.id || e.throwSkill === s.id)).sort((a, b) => a.price - b.price)[0];
      return def ? h('button', { type: 'button', class: 'btn small', 'data-arm': s.id, onclick: () => { Object.assign(ui, { gearGroup: groupOf(def), gearQuery: '' }); renderPanel(); bringTo(document.getElementById('shop')); } }, `店で「${s.name}」の品を見る`) : null;
    }));
}

export function gearPanel(ctx) {
  const { rules, ch, world, data, ui, commit } = ctx;
  const goods = [...rules.equipment.values()].filter(isGoods);
  const owned = ch.equipment.map((e) => rules.equipment.get(e.id)).filter((d) => d && !d.signature);
  const strange = ch.equipment.filter((e) => !rules.equipment.has(e.id));
  const { money } = ledger(rules, ch);
  // 工房で作った世界の品には分類がない。見落とさないよう「この世界の品」として先頭に出す
  const groupOf = (e) => (data.equipment.groups?.[e.group] ? e.group : 'local');
  const groups = [['local', 'この世界の品'], ...Object.entries(data.equipment.groups ?? {})].map(([g, name]) => ({ g, name, list: goods.filter((e) => groupOf(e) === g) })).filter((x) => x.list.length);
  const picked = () => groups.find((x) => x.g === ui.gearGroup);
  const has = (e) => ch.equipment.some((x) => x.id === e.id);
  const rows = (list, grouped = false) => h('div', { class: 'list' }, list.map((e) => row(ctx, e, { shop: true, left: money, group: grouped ? nameOf(e) : null })));
  const nameOf = (e) => groups.find((x) => x.g === groupOf(e)).name;
  const fill = () => {
    const q = ui.gearQuery.trim();
    const near = goods.map((e) => ({ item: e, name: e.name, text: `${gearFacts(rules, e).join(' ')} ${nameOf(e)}` }));
    if (q) return results({ query: q, found: search(near, q), rows: (list) => rows(list, true), near, elsewhere: elsewhere('gear', q) });
    if (picked()) return rows(picked().list);
    return h('div', { class: 'folds' }, groups.map((x) => fold({ key: `gear-${x.g}`, title: x.name, count: x.list.length, mine: x.list.filter(has).length, word: '持っている', eg: x.list.slice(0, 6).map((e) => e.name).join('、'), body: () => rows(x.list) })));
  };
  return [
    moneyLine(ctx),
    unarmed(ctx, groupOf),
    relicRows(ctx),
    kitCards(ctx),
    h('h3', { id: 'gear-own', tabindex: -1 }, '持っている品'),
    owned.length ? [ready(ctx), h('div', { class: 'list', id: 'owned-gear' }, owned.map((e) => row(ctx, e)))] : h('p', { class: 'empty' }, 'まだ何も持っていません'),
    leftBlock('left-gear', 'この世界では使えないもの', '冒険には持っていけません。世界を元に戻せば、また使えます。', strange.map((e) => ({
      id: e.id, name: nameFor(rules, e.id), value: null,
      drop: (btn) => keep(btn, () => { ch.equipment = ch.equipment.filter((x) => x !== e); commit(); }),
    }))),
    ch.keepsakes?.length ? h('p', { class: 'hint' }, `思い出の品（数値の効き目はありません）：${ch.keepsakes.map((k) => k.name).join('、')}`) : null,
    h('div', { id: 'shop' }, picker({
      head: h('div', { class: 'pick-head' }, h('h3', {}, '店の品'), h('p', { class: `hint${money < 0 ? ' short' : ''}`, id: 'shop-money' }, '残り ', h('b', { class: 'num' }, coins(world, money)))),
      id: 'f-gear-q', label: '店の品の分類', query: ui.gearQuery, placeholder: '名前や効き目で探す', group: picked()?.g ?? 'all',
      groups: [['all', `すべて（${goods.length}）`], ...groups.map((x) => [x.g, `${x.name}（${x.list.length}）`])],
      set: (x) => { if (x.query !== undefined) ui.gearQuery = x.query; if (x.group) ui.gearGroup = x.group; },
      fill,
    })),
  ].flat(Infinity);
}

/** 持ち物を短く並べた文。配分案の説明に使う。 */
export const gearLine = (rules, ch) => ch.equipment.map((x) => itemName(rules, x)).join('、') || 'なし';
