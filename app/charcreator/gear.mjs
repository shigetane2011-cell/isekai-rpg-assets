// 登録票の「持ち物」の欄：お金、特徴で持つ品（ゆかりの品と呪われた品）、初期セット、持っている品、店の品。
// 値段も効き目も engine/gear.mjs が計算する。ctx は登録票の側の値と操作（main.mjs の gearCtx）。
import { h } from '../dom.mjs';
import { skillValue, skillDef, traitCost } from '../../engine/points.mjs';
import { WEARABLE, gearFacts, ledger, kitsFor, takeKit, isAutoGear, isGoods, relicItem, wear, takeOff, gain, coins, lostRelics } from '../../engine/gear.mjs';

const itemName = (rules, x) => `${rules.equipment.get(x.id)?.name ?? x.id}${(x.qty ?? 1) > 1 ? `×${x.qty}` : ''}`;

/** お金の行。 */
function moneyLine({ rules, ch, world }) {
  const m = ledger(rules, ch);
  const left = h('b', { class: 'num', id: 'money-left', style: m.money < 0 ? 'color:var(--bad)' : '' }, coins(world, m.money));
  if (ch.purse === undefined) return h('p', { class: 'hint' }, '最初の所持金 ', h('b', { class: 'num' }, coins(world, m.budget)), '（特徴「裕福」「貧乏」などで変わります）から、持ち物の代金を引きます。残り ', left, '。');
  return h('p', { class: 'hint' }, '冒険から持ち帰ったお金 ', h('b', { class: 'num' }, coins(world, m.budget)), '。ここで買い足すと定価で引かれ、手放すと半額が戻ります。残り ', left, '。');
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
    const btn = gone ? h('button', { type: 'button', class: 'btn small', id: `give-up-${t.id}` }, 'あきらめて手放す') : null;
    btn?.addEventListener('click', () => twoStep(`give-up-${t.id}`, btn, 'あきらめて手放す', `本当に手放す（${back}ポイント戻る）`, () => {
      ch.traits = ch.traits.filter((x) => x !== t);
      ch.gaveUp = [...(ch.gaveUp ?? []), t.id];
      commit();
      note(`「${item.name}」をあきらめました。${back}ポイントを、ほかのことに使えます。この品を、もう一度取ることはできません。`);
    }));
    return h('div', { class: `item owned reinc${gone ? ' locked' : ''}`, 'data-relic': item.id },
      h('div', { class: 'title' }, item.name, h('span', { class: 'meta' }, `${def.kind === 'disadvantage' ? '欠点' : '特徴'}「${def.name}」`), gone ? h('span', { class: 'pill bad' }, '失くしている') : item.cursed ? h('span', { class: 'pill bad' }, '呪われている') : null),
      h('div', { class: 'controls' }, btn),
      describe(rules, item, item.curse?.lift ? [h('br'), `呪いを解く手がかり：${item.curse.lift}`] : null, gone ? [h('br'), '次の冒険には持っていけません。冒険の中で取り返すと戻ります。'] : null));
  }))];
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
    h('p', { class: 'hint' }, '職業ごとに、最初に要る物をまとめました。武器は、習得した技能と筋力に合い、お金の足りる物が店にあれば、それに替わります。選んだあとで足したり減らしたりもできます。'),
    h('div', { class: 'kits' }, shown.map(({ kit, items, left, cost, score }) => {
      const label = now === kit.id ? '入れ直す' : 'このセットにする';
      const btn = h('button', { type: 'button', class: `btn small${now === kit.id ? '' : ' primary'}`, id: `kit-${kit.id}`, disabled: !items.length }, label);
      const put = () => { const out = takeKit(rules, ch, kit); ch.kit = kit.id; commit(); note(`初期セット「${kit.name}」を持ち物に入れました。${out.length ? `お金が足りないので、${out.map((id) => rules.equipment.get(id).name).join('、')}は外しました。` : ''}`); };
      btn.addEventListener('click', () => { if (isAutoGear(ch)) put(); else twoStep(`kit-${kit.id}`, btn, label, 'いまの持ち物と入れ替える', put); });
      return h('article', { class: `kit${now === kit.id ? ' selected' : ''}` },
        h('h4', {}, kit.name, kit.id === jobKit ? h('span', { class: 'pill good' }, '引いた境遇に合う') : best > 0 && score === best ? h('span', { class: 'pill good' }, 'いまの技能に合う') : null, now === kit.id ? h('span', { class: 'pill' }, '選択中') : null),
        h('p', { class: 'desc' }, kit.note),
        h('p', {}, items.map((x) => itemName(rules, x)).join('、') || 'いまの所持金では、どれも買えません'),
        left.length ? h('p', { class: 'hint' }, `お金が足りないので外れる物：${left.map((id) => rules.equipment.get(id).name).join('、')}`) : null,
        h('div', { class: 'kit-foot' }, h('span', { class: 'meta num' }, coins(world, cost)), btn));
    })),
    list.length > 4 ? h('div', { class: 'row-actions' }, h('button', { type: 'button', class: 'btn small', id: 'btn-kits', onclick: () => { ui.allKits = !ui.allKits; renderPanel(); } }, ui.allKits ? 'おすすめだけにする' : `ほかのセットも見る（全${list.length}組）`)) : null];
}

/** 武器・盾の技能値と、その技能を選ぶ場所への案内。 */
function skillLink({ rules, ch, goPanel }, id) {
  const sk = skillDef(rules, ch, id);
  if (!sk) return null;
  const v = skillValue(rules, ch, id);
  return h('button', { type: 'button', class: 'filter', 'data-link': id, onclick: () => goPanel({ tab: 'skills', skillTag: 'all', skillQuery: sk.name, ownedOnly: false }) },
    v === null ? `「${sk.name}」を習得する（いまは扱えません）` : `「${sk.name}」${v}${ch.skills[id] ? '' : '（未習得）'}`);
}

/** 効き目と、どんな品かの一言。 */
const describe = (rules, def, ...more) => h('p', { class: 'desc' }, gearFacts(rules, { ...def, notes: null }).join('、') || '数値の効き目はない', def.notes ? [h('br'), def.notes] : null, more);

/** 品物の1行。shop は店の一覧に出すとき（身に着ける・技能への案内は、持っている品のほうにだけ出す）。 */
function row(ctx, def, shop = false) {
  const { rules, ch, world, commit, stepper, note } = ctx;
  const entry = ch.equipment.find((x) => x.id === def.id);
  const qty = entry ? entry.qty ?? 1 : 0;
  const setQty = (n) => {
    if (n <= 0) ch.equipment = ch.equipment.filter((x) => x.id !== def.id);
    else if (entry) entry.qty = n;
    else gain(rules, ch, def.id, n);
    commit();
  };
  let equip = null;
  if (!shop && entry && WEARABLE.includes(def.kind)) {
    const cb = h('input', { type: 'checkbox', id: `eq-${def.id}`, checked: !!entry.equipped });
    cb.addEventListener('change', () => { const why = cb.checked ? wear(rules, ch, def.id) : takeOff(rules, ch, def.id); commit(); if (why) note(why, true); });
    equip = h('label', { class: 'check', for: `eq-${def.id}` }, cb, def.kind === 'weapon' && !def.worn ? '手に持つ' : '身に着ける');
  }
  const learn = def.skill && skillDef(rules, ch, def.skill);
  const locked = learn && skillValue(rules, ch, def.skill) === null;
  const weak = def.minSt > ch.attributes.st;
  return h('div', { class: `item${qty ? ' owned' : ''}`, 'data-item': def.id },
    h('div', { class: 'title' }, def.name, def.price ? h('span', { class: 'cost' }, coins(world, def.price)) : null,
      locked ? h('span', { class: 'meta' }, `技能「${learn.name}」を習得しないと扱えない`) : null,
      def.foreign ? h('span', { class: 'meta' }, 'この世界では売っていない品') : null,
      weak ? h('span', { class: 'meta' }, `筋力が${def.minSt - ch.attributes.st}足りない（${{ weapon: '命中', shield: '回避・盾防御' }[def.kind] ?? '回避'}−${def.minSt - ch.attributes.st}）`) : null),
    h('div', { class: 'controls' }, equip, isGoods(def) || qty ? stepper(`${shop ? 's' : 'q'}-${def.id}`, qty, 0, isGoods(def) ? 99 : qty, setQty, `${def.name}の数`) : null),
    describe(rules, def),
    !shop && learn && qty ? h('div', { class: 'sub-controls' }, skillLink(ctx, def.skill)) : null);
}

export function gearPanel(ctx) {
  const { rules, ch, data, ui, renderPanel, commit } = ctx;
  const goods = [...rules.equipment.values()].filter(isGoods);
  const owned = ch.equipment.map((e) => rules.equipment.get(e.id)).filter((d) => d && !d.signature);
  const strange = ch.equipment.filter((e) => !rules.equipment.has(e.id));
  // 工房で作った世界の品には分類がない。見落とさないよう「この世界の品」として先頭に出す
  const groupOf = (e) => (data.equipment.groups?.[e.group] ? e.group : 'local');
  const groups = [['local', 'この世界の品'], ...Object.entries(data.equipment.groups ?? {})].map(([id, name]) => [id, name, goods.filter((e) => groupOf(e) === id).length]).filter(([, , n]) => n);
  if (ui.gearGroup !== 'all' && !groups.some(([id]) => id === ui.gearGroup)) ui.gearGroup = groups[0]?.[0] ?? 'all';
  const shop = h('div', { class: 'list', id: 'shop' });
  const fill = () => {
    const q = ui.gearQuery.trim();
    const rows = goods.filter((e) => (q || ui.gearGroup === 'all' || groupOf(e) === ui.gearGroup) && (!q || e.name.includes(q) || gearFacts(rules, e).some((x) => x.includes(q))));
    shop.replaceChildren(...(rows.length ? rows.map((e) => row(ctx, e, true)) : [h('p', { class: 'empty' }, '条件に合う品はありません')]));
  };
  const search = h('input', { class: 'inline-input', id: 'f-gear-q', type: 'search', placeholder: '名前や効き目で探す（例：隠密、松明）', value: ui.gearQuery });
  search.addEventListener('input', () => { ui.gearQuery = search.value; fill(); });
  fill();
  return [
    moneyLine(ctx),
    relicRows(ctx),
    kitCards(ctx),
    h('h3', {}, '持っている品'),
    owned.length || strange.length ? h('div', { class: 'list', id: 'owned-gear' }, owned.map((e) => row(ctx, e)), strange.map((e) => h('div', { class: 'item owned locked' },
      h('div', { class: 'title' }, e.id, h('span', { class: 'meta' }, 'この世界にはない品')),
      h('div', { class: 'controls' }, h('button', { type: 'button', class: 'btn small', onclick: () => { ch.equipment = ch.equipment.filter((x) => x !== e); commit(); } }, '持ち物から外す')),
      h('p', { class: 'desc' }, '冒険には持っていけません。元の世界に戻すと、また使えます。'))))
      : h('p', { class: 'empty' }, 'まだ何も持っていません'),
    ch.keepsakes?.length ? h('p', { class: 'hint' }, `思い出の品（数値の効き目はありません）：${ch.keepsakes.map((k) => k.name).join('、')}`) : null,
    h('h3', {}, '店の品'),
    h('div', { class: 'filters' }, [...groups, ['all', 'すべて', goods.length]].map(([id, name, n]) => h('button', { type: 'button', class: 'filter', 'data-gear': id, 'aria-pressed': String(ui.gearGroup === id), onclick: () => { ui.gearGroup = id; ui.gearQuery = ''; renderPanel(); } }, `${name} ${n}`)), search),
    shop,
  ].flat(Infinity);
}

/** 持ち物を短く並べた文。配分案の説明に使う。 */
export const gearLine = (rules, ch) => ch.equipment.map((x) => itemName(rules, x)).join('、') || 'なし';
