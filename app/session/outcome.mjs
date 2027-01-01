// 行動の結論と、それで変わったことを、読む人の言葉にする。1人用と複数人の卓で共通。画面には触れない（turn.mjs が記録に残し、view.mjs が見せる）。
// 解決の前と後の状態を比べて作るので、エンジンと描写のどちらが動かしたものも漏れない。
// ここに書くのは、PCが知り得ることだけ。フラグや、その場にいない者の変化、相手の正確なHPは書かない。
import { partyOf, isParty, presentNpcs, follows, exitsOf, npcDef, currentLocation, neededFoe, pcCombat } from '../../engine/resolve.mjs';
import { derivedValues, skillDef } from '../../engine/points.mjs';
import { parseDice } from '../../engine/dice.mjs';
import { coins, moneyWent } from '../../engine/gear.mjs';
import { callings, nameNow } from '../../engine/chronicle.mjs';
import { conditionName } from './prompts.mjs';
import { WHY_STOP } from '../../engine/steps.mjs';

export const ATTITUDE = { hostile: ['敵対', 'bad'], unfriendly: ['冷たい', 'warn'], neutral: ['中立', ''], favorable: ['好意的', 'good'], friendly: ['友好的', 'good'] };
const WARMTH = Object.keys(ATTITUDE);
/** 態度の札の文。魔物の unfriendly は、近づけば襲ってくる手前の構え。 */
export const attitudeName = (def, value) => (def?.kind === 'monster' && value === 'unfriendly' ? '警戒している' : ATTITUDE[value]?.[0] ?? value);

/** 相手の様子。正確なHPは見せない。 */
export function hurt(rt, def) {
  const max = def.statblock?.hp ?? 10;
  if (rt.status === 'defeated' || rt.hp <= 0) return '倒れている';
  const r = rt.hp / max;
  return r >= 1 ? '無傷' : r > 0.5 ? '軽傷' : '深手';
}

const signed = (n) => (n < 0 ? `−${-n}` : `+${n}`);
const MOD = { roll: '判定', will: '意志', per: '知覚', str_bonus: '近接の攻撃', dodge: '回避', parry: '受け', block: '盾防御', dr: '防護点', reaction: '人づきあい', aim: '次の射撃', hp: 'HP', mp: 'MP', st: '筋力', dx: '敏捷', iq: '知力', ht: '体力', speed: '素早さ' };
/** 痛みや一時的な強化が、何にどれだけ、いつまで効くか。 */
export function markText(m) {
  const mods = Object.entries(m.mods ?? {}).filter(([, v]) => v).map(([k, v]) => `${MOD[k] ?? k}に${signed(v)}`).join('・');
  const span = { next: '次の行動まで', night: '一晩たつまで', session: 'この冒険が終わるまで', use: '次に使うまで' }[m.until] ?? (m.left ? `あと${m.left}回の行動` : '');
  return `${m.name}${mods ? `：${mods}` : ''}${span ? `（${span}）` : ''}`;
}
export const markTone = (m) => { const n = Object.values(m.mods ?? {}).reduce((a, v) => a + v, 0); return n < 0 ? 'bad' : n > 0 ? 'good' : ''; };

/** 数の頭の負号を、画面の書き方にそろえる。 */
export const minus = (n) => String(n).replace('-', '−');

/**
 * HPが0以下でまだ立っているとき、次に傷を負うと何が起きうるか。立っていられなければ、その心配がなければ空。
 * 傷を負うたびに意識の判定があり、HPが −(最大HP) まで減っていると生死の判定が先に来る（engine の pcConsciousness）。
 */
export function peril(rules, s) {
  const { pc } = s;
  const { hp, conditions = [] } = pc.state;
  if (hp > 0 || conditions.some((c) => ['dead', 'unconscious'].includes(c))) return '';
  const { dr, drHead } = pcCombat(rules, pc);
  const hits = presentNpcs(s).filter((n) => n.rt.attitude === 'hostile' && !n.rt.tamed).flatMap((n) => (n.def.statblock?.attacks ?? []).map((a) => { const d = parseDice(a.damage); return d.count * d.sides + d.mod - Math.min(dr, drHead); }));
  const worst = Math.max(...(hits.length ? hits : [6])); // 敵がいなければ、足を踏み外したときくらいの傷（1d6）で考える
  return `HPが${minus(hp)}です。次に傷を負うと、${hp - worst <= -derivedValues(rules, pc).hp ? '命を落とす' : '気を失う'}かもしれません`;
}

// ---------- 名乗る前の人 ----------

/**
 * 記録に残す文や札から、まだ名前の出ていない人の名前を、名乗る前の呼び方に置き換える関数を返す（エンジンの文は、いつも名前で書かれるため）。
 * log はその行動までの記録。描写で名前が出たなら、それも入れて渡す。me は卓でのPCのid。
 */
export function veil(s, log, me = null) {
  const hidden = s.scenario.npcs.map((n) => [n.name, nameNow(n, log, me)]).filter(([name, now]) => name !== now)
    // 「カイ」が「スカイ」の中に当たらないように、片仮名の名前は、前後が片仮名でない所だけを替える
    .map(([name, now]) => [new RegExp(/^[ァ-ヶー]+$/.test(name) ? `(^|[^ァ-ヶー])${name}(?![ァ-ヶー])` : `()${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'g'), now]);
  const walk = (x) => (typeof x === 'string' ? hidden.reduce((text, [re, now]) => text.replace(re, (_, before) => `${before}${now}`), x)
    : Array.isArray(x) ? x.map(walk) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, walk(v)])) : x);
  return hidden.length ? walk : (x) => x;
}

// ---------- 自分の行動の結論 ----------

/** 技能ごとの言い切り [うまくいった, いかなかった]。 */
const SAY = {
  climbing: ['登りきった', '登りきれなかった'], swimming: ['泳ぎきった', '泳ぎきれなかった'], jumping: ['跳び越えた', '跳びきれなかった'], running: ['走りきった', '足が追いつかなかった'],
  acrobatics: ['身軽にこなした', '体勢を崩した'], riding: ['うまく乗りこなした', '乗りこなせなかった'], labor: ['力でやりとげた', '力が足りなかった'], endurance: ['最後まで持ちこたえた', '息が続かなかった'],
  stealth: ['気づかれずにすんだ', '隠れきれなかった'], pickpocket: ['気づかれずに抜き取った', '抜き取れなかった'], lockpicking: ['錠を開けた', '錠を開けられなかった'], traps: ['罠をうまく扱った', '罠をうまく扱えなかった'],
  disguise: ['変装で押し通した', '変装は通用しなかった'], escape: ['抜け出した', '抜け出せなかった'], shadowing: ['気づかれずにあとをつけた', 'あとをつけきれなかった'], concealment: ['うまく隠し持てた', '隠しきれなかった'],
  lip_reading: ['唇の動きを読みとった', '唇の動きを読みとれなかった'], sabotage: ['うまく壊せた', '壊せなかった'], forgery: ['本物らしく作れた', '本物らしくは作れなかった'],
  grappling: ['組み勝った', '組み負けた'],
  medicine: ['手当てができた', '手当てはうまくいかなかった'], first_aid: ['手当てができた', '手当てはうまくいかなかった'],
  ancient_lang: ['読み解いた', '読み解けなかった'], cryptography: ['読み解いた', '読み解けなかった'], appraisal: ['値打ちを見抜いた', '値打ちは分からなかった'], research: ['調べがついた', '調べはつかなかった'],
  forensics: ['残った跡から読みとれた', '残った跡からは何も読みとれなかった'],
  negotiation: ['話がまとまった', '話はまとまらなかった'], persuasion: ['言葉が届いた', '言葉は届かなかった'], intimidation: ['脅しが効いた', '脅しは効かなかった'], etiquette: ['礼を失わずにすんだ', '礼を欠いてしまった'],
  deception: ['信じさせた', '信じてもらえなかった'], acting: ['演じきった', '芝居は通じなかった'], leadership: ['皆をまとめた', '皆をまとめられなかった'], streetwise: ['話を聞き出した', '役に立つ話は聞けなかった'],
  performance: ['場を沸かせた', '場は沸かなかった'], animal_handling: ['動物が言うことを聞いた', '動物は言うことを聞かなかった'], interrogation: ['口を割らせた', '相手は口を割らなかった'], insight: ['相手の本心が見えた', '相手の本心は読めなかった'],
  gambling: ['賭けに勝った', '賭けに負けた'], taunt: ['挑発に乗せた', '挑発には乗ってこなかった'],
  survival: ['野外の知恵が役に立った', '野外の知恵が足りなかった'], tracking: ['跡をたどれた', '跡を見失った'], observation: ['気づいたことがあった', '何も気づけなかった'], navigation: ['道を見定めた', '道を見失った'], hunting: ['獲物をとった', '獲物はとれなかった'],
  boating: ['うまく舵を取った', '舵を取りきれなかった'], teamster: ['うまく御した', '言うことを聞かせられなかった'], meditation: ['心を静めた', '心が静まらなかった'], flight: ['うまく飛べた', 'うまく飛べなかった'],
  administration: ['段取りよく運んだ', '段取りが追いつかなかった'], lobbying: ['根回しが効いた', '根回しは効かなかった'], teaching: ['うまく教えた', 'うまく伝わらなかった'], carousing: ['酒の席に打ち解けた', '酒の席になじめなかった'],
  counseling: ['話を引き出した', '話してもらえなかった'], caretaking: ['うまく世話をした', '手が行き届かなかった'], tactics: ['読みが当たった', '読みが外れた'],
  sleight: ['手もとを見られずにすんだ', '手もとを見破られた'], dirty_tricks: ['うまく出し抜いた', '手の内を読まれた'],
  cooking: ['おいしくできた', 'うまく作れなかった'],
  st: ['力で押し切った', '力が足りなかった'], dx: ['うまく身をこなした', '体がついていかなかった'], iq: ['見当がついた', '見当がつかなかった'], ht: ['体が持ちこたえた', '体が持たなかった'], will: ['心を強く保った', '心が揺らいだ'], per: ['気づいたことがあった', '何も気づけなかった'],
};
/** 表にない技能は、種類で言い切る。 */
const SAY_TAG = [
  ['craft', ['手ぎわよく仕上げた', 'うまく仕上がらなかった']], ['knowledge', ['思い当たることがあった', '思い当たることがなかった']], ['magic', ['魔法は思いどおりにかかった', '魔法はうまくかからなかった']],
  ['social', ['うまく話を運べた', 'うまく話を運べなかった']], ['combat', ['思いどおりに動けた', '思いどおりには動けなかった']], ['body', ['うまく体を動かせた', '体がついていかなかった']],
];
function say(rules, pc, id, ok) {
  const def = skillDef(rules, pc, id);
  const words = SAY[id] ?? SAY_TAG.find(([tag]) => def?.tags?.includes(tag))?.[1] ?? [`${def?.name ?? '試み'}はうまくいった`, `${def?.name ?? '試み'}はうまくいかなかった`];
  return words[ok ? 0 : 1];
}

const list = (names) => names.filter(Boolean).join('と');

/** 自分のとった行動がどうなったか。行動の結論として言うことがなければ null。 */
function verdict(rules, s, adj, res) {
  const good = (t) => ({ t, tone: 'good' });
  const bad = (t) => ({ t, tone: 'bad' });
  const plain = (t) => ({ t, tone: '' });
  const name = (id) => npcDef(s, id)?.name ?? (s.pcs?.[id] ? s.pcs[id].name || '名前なし' : '相手');
  const ok = ['success', 'hit'].includes(res.outcome);
  const by = res.opposedRoll?.show; // 相手が振った判定
  const beaten = !by?.won ? '' : res.opposedRoll.success ? `（${by.by}の${by.what.replace(/^抵抗（(.+)）$/, '$1')}${res.mainRoll?.success && res.mainRoll.margin === res.opposedRoll.margin ? 'と互角。引き分けは、仕掛けた側の負け' : 'が上回った'}）` : '（相手も失敗したが、こちらのしくじりのほうが大きかった）';
  // 自分が与えた傷を、相手ごとにまとめる（配下が与えた分は、配下の手番として書く）
  const sum = new Map();
  for (const x of res.hpChanges) if (x.who !== 'pc' && x.raw !== undefined) sum.set(x.who, (sum.get(x.who) ?? 0) - x.delta);
  for (const a of res.allyActions ?? []) if (sum.has(a.target)) { sum.set(a.target, sum.get(a.target) - a.damage); if (!sum.get(a.target)) sum.delete(a.target); }
  const wounds = [...sum];
  const struck = () => {
    if (wounds.every(([, n]) => !n)) return plain(`${list(wounds.map(([id]) => name(id)))}にあたったが、傷はつかなかった`);
    const felled = wounds.filter(([id]) => res.defeated.includes(id)).map(([id]) => name(id));
    return good(`${wounds.map(([id, n]) => `${name(id)}に${n}`).join('、')}の傷を負わせ${!felled.length ? 'た' : felled.length === wounds.length ? '、倒した' : `、${list(felled)}を倒した`}`);
  };

  if (adj.onPc && !res.urgeFailed) return plain(`${adj.summary || `${name(adj.onPc)}に手を出した`}。どうなるかは、${name(adj.onPc)}の番で決まる`);
  if (res.urgeFailed) return bad(res.urgeFailed === 'pact' ? '破れない契約に縛られて、背けなかった' : `「${res.urgeName}」に負けて、しようとしたことはできなかった`);
  if (adj.kind === 'attack') {
    const foe = name(adj.attack.target);
    if (res.outcome === 'hit') {
      const n = res.damageRoll?.damage ?? 0;
      if (!n) return plain(`${foe}にあたったが、傷はつかなかった`);
      return good(res.defeated.includes(adj.attack.target) ? `${foe}に${n}の傷を負わせ、倒した` : `${foe}にあたり、${n}の傷を負わせた`);
    }
    if (res.outcome === 'defended') {
      const how = [...res.rolls].reverse().find((r) => ['dodge', 'parry', 'block'].includes(r.show?.tag))?.show.tag;
      return bad(`${foe}に${how === 'parry' ? '受け止められた' : how === 'block' ? '盾で防がれた' : 'かわされた'}`);
    }
    return bad(res.outcome === 'fumble' ? `大きく外し、${foe}にはあたらなかった` : `${foe}にはあたらなかった`);
  }
  if (adj.kind === 'spell') {
    if (res.outcome === 'fumble') return bad('魔法が暴れて、自分が傷ついた');
    if (res.outcome === 'failure') return bad('魔法はうまくかからなかった');
    if (res.outcome === 'resisted') return bad(by?.tag === 'dodge' ? `${by.by}にかわされた` : `${by?.by ?? '相手'}に魔法が効かなかった`);
    if (adj.spell.form === 'attack' && wounds.length) return struck();
    if (adj.spell.form === 'heal') return res.hpChanges.some((x) => x.delta > 0) ? good('傷がふさがった') : plain('ふさぐほどの傷はなかった');
    if (adj.spell.form === 'hold') return null; // 動きを封じたことは、エンジンの知らせに出る
    return good('魔法は思いどおりにかかった');
  }
  if (adj.kind === 'check' || adj.kind === 'contest') return ok ? good(say(rules, s.pc, adj.check.skill, true)) : bad(`${say(rules, s.pc, adj.check.skill, false)}${beaten}`);
  if (adj.kind === 'power') {
    if (ok) return wounds.length ? struck() : res.notes.length ? null : good(`「${res.power?.name}」が力をあらわした`);
    return bad(res.outcome === 'resisted' ? `「${res.power?.name}」は${by?.by ?? '相手'}に効かなかった` : `「${res.power?.name}」はうまくいかなかった`);
  }
  if (adj.kind === 'rest') return ok ? good(adj.rest?.kind === 'night' ? '一晩休んだ' : 'ひと息ついた') : bad('敵がいるので休めなかった');
  return null; // 移動は場所の札、売り買いや持ち替えはエンジンの知らせで分かる
}

// ---------- 敵と配下の手番、倒れた者 ----------

/** 場所の危険を、何でしのいだか [しのいだ, しのげなかった]。 */
const DANGER = { will: ['心を引かれたが、踏みとどまった', '心を引かれて、足が止まらなかった'], per: ['危ないものに、先に気づいた', '危ないものに、気づくのが遅れた'], iq: ['危ない仕掛けを見抜いた', '危ない仕掛けを見抜けなかった'] };

function around(s, adj, res) {
  const out = [];
  const npc = (id) => npcDef(s, id)?.name;
  const who = (id) => (isParty(s) ? `${s.pcs[id]?.name || '名前なし'}が` : '');
  for (const a of res.allyActions ?? []) out.push(a.hit ? { t: `配下の${npc(a.npc)}が、${npc(a.target)}に${a.damage}の傷を負わせた`, tone: 'good' } : { t: `配下の${npc(a.npc)}の${a.attack}は、${npc(a.target)}にあたらなかった`, tone: '' });
  const own = ['attack', 'spell', 'power'].includes(adj.kind);
  const told = res.notes.join('\n');
  const mine = own ? res.hpChanges.filter((x) => x.who !== 'pc' && x.raw !== undefined && !(res.allyActions ?? []).some((a) => a.target === x.who)).map((x) => x.who) : [];
  for (const id of res.defeated) if (!mine.includes(id) && !told.includes(`${npc(id)}は気を失った`) && !told.includes(`${npc(id)}の命が尽きた`)) out.push({ t: `${npc(id)}は倒れた`, tone: s.npcs[id]?.attitude === 'hostile' ? 'good' : '' });
  for (const x of res.hazards) { const [yes, no] = DANGER[x.by] ?? [`危ない所は、うまく切り抜けた${x.text ? `（${x.text}）` : ''}`, `危ない所を避けられなかった${x.text ? `（${x.text}）` : ''}`]; out.push(x.success ? { t: yes, tone: 'good' } : { t: no, tone: 'bad' }); }
  for (const a of res.npcActions.filter((x) => x.hit)) {
    const where = `${npc(a.npc)}の${a.attack}が${a.head ? '頭に' : ''}あた`;
    out.push(a.damage ? { t: `${where}り、${who(a.target)}${a.damage}の傷を負った`, tone: 'bad' } : { t: `${where}ったが、防具のおかげで傷はなかった`, tone: 'good' });
  }
  for (const a of res.npcActions.filter((x) => x.evaded)) out.push({ t: `「${a.evaded}」で、${npc(a.npc)}の${a.attack}をかわした`, tone: 'good' });
  const missed = res.npcActions.filter((x) => !x.hit && !x.evaded);
  if (missed.length) out.push({ t: `${list([...new Set(missed.map((a) => npc(a.npc)))])}の攻撃は、あたらなかった`, tone: 'good' });
  for (const d of res.downs) out.push({ t: `${isParty(s) ? `${s.pcs[d.pid]?.name || '名前なし'}は` : ''}${d.how === 'dead' ? '命を落とした' : '気を失って倒れた'}`, tone: 'bad' });
  return out;
}

// ---------- エンジンの知らせ ----------

/** 知らせの出し方。[文の形, 出す所（line 結論 | chip 札 | skip 出さない）, 良し悪し]。上から順に当てはめる。どれでもなければ、短いものは札、長いものは結論に並べる。 */
const NOTES = [
  [/手足を傷めた（|^使った相手は|^敵がいるので休めない|^魔法が暴走して/, 'skip'], // 印の札や結論で分かる
  [/の反動：|を払った$/, 'skip'],
  [/もうけた$/, 'line', 'good'], [/^元手の.+を失った$/, 'line', 'bad'], [/^どちらもうまくいかなかったが/, 'line', ''],
  [/を(売った|買った)（|を手に取った$|を身に着けた$|を外した$|に乗りこんだ$|から降りた$|守りに徹した|狙いをつけた|虫の知らせ|の心の中:|が見えた|契約/, 'line', ''],
  [/呪いが解けた|踏みとどまった|敵の攻撃を受けなかった|動きを封じられた|動きを止めた|ひるませた|の注意は|気を失った$|命が尽きた|気圧されて|配下になった|作り出した|形になった|使える$/, 'line', 'good'],
  [/身動きがとれず|朦朧としている|動きが鈍った|温かい食事|落ち着きを取り戻した|目を覚ました|意識を取り戻した|傷を半分に|を拾った|手の中に戻って/, 'chip', 'good'],
  [/置いてきた|よく眠れなかった|防げなかった/, 'chip', 'bad'],
];
function sortNotes(adj, res, marked) {
  const lines = [];
  const chips = [];
  for (const raw of res.notes) {
    if (marked.some((m) => raw.includes(m))) continue; // 新しく付いた印は、効き目を書いた札で出す
    if (adj.kind === 'use_item' && /を使った（/.test(raw)) { lines.push({ t: raw, tone: '' }); continue; }
    const t = raw.replace(/^(「.+?」(?:が見えた|の心の中)|.+?の心の中): /, '$1：');
    const [, as, tone] = NOTES.find(([re]) => re.test(t)) ?? [null, t.length > 30 ? 'line' : 'chip', ''];
    if (as === 'line') lines.push({ t, tone }); else if (as === 'chip') chips.push({ t, tone });
  }
  return { lines, chips };
}

// ---------- 変わったこと ----------

/** 品ごとの数。 */
const bag = (pc) => { const m = new Map(); for (const e of pc.equipment ?? []) m.set(e.id, (m.get(e.id) ?? 0) + (e.qty ?? 1)); return m; };

/** 解決の前と後を比べ、変わったことを札の文にする。here は、いまの場所に着いたときの状態（そこにいる人と道は、これと比べる）。 */
function changes(rules, was, s, eff, told, here = was) {
  const out = [];
  const add = (t, tone = '') => out.push({ t, tone });
  const party = isParty(s);
  const gear = (id) => rules.equipment.get(id)?.name ?? id;
  for (const { id, pc } of partyOf(s)) {
    const old = party ? was.pcs[id] : was.pc;
    if (!old) continue;
    const of = party ? `${pc.name || '名前なし'}の` : '';
    const to = party ? `${pc.name || '名前なし'}：` : '';
    const d = derivedValues(rules, pc);
    const hp = pc.state.hp - old.state.hp;
    const mp = pc.state.mp - old.state.mp;
    if (hp) add(`${of}HP ${signed(hp)}（残り ${minus(pc.state.hp)}/${d.hp}）`, hp < 0 ? 'bad' : 'good');
    if (mp) add(`${of}MP ${signed(mp)}（残り ${pc.state.mp}/${d.mp}）`, mp < 0 ? '' : 'good');
    const had = old.state.conditions ?? [];
    const has = pc.state.conditions ?? [];
    for (const c of has) if (!had.includes(c) && !['unconscious', 'dead'].includes(c)) add(`${to}${conditionName(c)}を受けた`, 'bad');
    for (const c of had) if (!has.includes(c) && !['unconscious', 'dead'].includes(c)) add(`${to}${conditionName(c)}が治った`, 'good');
    if (pc.state.held !== old.state.held) add(pc.state.held ? `${to}${pc.state.held}` : `${to}自由に動けるようになった`, pc.state.held ? 'bad' : 'good');
    for (const m of fresh(old, pc)) add(`${to}${markText(m)}`, markTone(m));
    const [a, b] = [bag(old), bag(pc)];
    for (const x of eff?.applied ?? []) if (x.rest && x.from && (!party || (x.to ?? s.actor) === id)) { a.delete(x.from); b.delete(x.takeItem); } // 一部を使って、別の品に分けた分。下で「使った」とだけ書く
    for (const [item, n] of b) {
      const more = n - (a.get(item) ?? 0);
      if (more > 0 && !told.includes(gear(item))) add(`${to}${gear(item)}${more > 1 ? `を${more}つ` : 'を'}${eff?.applied.some((x) => x.giveItem === item && x.back) ? '取り戻した' : '手に入れた'}`, 'good');
    }
    for (const [item, n] of a) {
      const left = b.get(item) ?? 0;
      if (left < n && !told.includes(gear(item))) { const lost = eff?.applied.find((x) => x.takeItem === item); add(`${to}${gear(item)}${lost?.used ? (left ? 'を使った' : 'がなくなった') : lost ? 'を失った' : 'が減った'}${left ? `（残り${left}）` : ''}`, lost && !lost.used ? 'bad' : ''); }
    }
    for (const x of eff?.applied ?? []) if (x.rest && (!party || (x.to ?? s.actor) === id)) add(`${to}${x.was}を使った（残りは${x.rest}）`);
    for (const k of old.keepsakes ?? []) if (!(pc.keepsakes ?? []).some((x) => x.name === k.name && x.scenarioId === k.scenarioId)) add(`${to}${k.name}を手放した`);
    const money = (pc.money ?? 0) - (old.money ?? 0);
    const bills = (eff?.applied ?? []).filter((x) => 'money' in x && x.for && (!party || (x.to ?? s.actor) === id)); // 何の代金かが分かるものは、分けて書く
    if (money && bills.reduce((n, x) => n + x.money, 0) === money) bills.forEach((x, i) => add(`${to}${x.for}：${coins(s.world, Math.abs(x.money))}${moneyWent(x.money, x.for)}${i === bills.length - 1 ? `（残り ${coins(s.world, pc.money ?? 0)}）` : ''}`, x.money > 0 ? 'good' : moneyWent(x.money, x.for) === 'を失った' ? 'bad' : ''));
    else if (money) add(`${to}${coins(s.world, Math.abs(money))}${money > 0 ? 'を受け取った' : 'が減った'}（残り ${coins(s.world, pc.money ?? 0)}）`, money > 0 ? 'good' : '');
  }
  for (const id of s.revealedClues) {
    if (was.revealedClues.includes(id)) continue;
    const clue = s.scenario.locations.flatMap((l) => l.clues ?? []).find((c) => c.id === id);
    if (clue) out.push(clue.made ? { t: clue.text, tone: 'clue', noted: true } : { t: `手がかり：${clue.text}`, tone: 'clue' });
  }
  const stayed = here.location === s.location;
  const turned = new Set((eff?.applied ?? []).map((x) => x.npcAttitude).filter(Boolean)); // 描写の中で、態度が変わった人
  const before = new Map(presentNpcs(here).map((n) => [n.id, n]));
  const after = new Map(presentNpcs(s).map((n) => [n.id, n]));
  for (const [id, { def, rt }] of after) {
    const old = before.get(id)?.rt;
    if (!old) {
      if (stayed) add(follows(s, def) ? `${def.name}が一緒に来ることになった` : `${def.name}が${(here.met ?? []).includes(id) ? '来た' : '現れた'}`, rt.attitude === 'hostile' ? 'bad' : follows(s, def) ? 'good' : '');
      if (stayed && turned.has(id) && here.npcs[id] && here.npcs[id].attitude !== rt.attitude) add(`${def.name}の態度：${attitudeName(def, rt.attitude)}`, ATTITUDE[rt.attitude]?.[1] === 'good' ? 'good' : ['bad', 'warn'].includes(ATTITUDE[rt.attitude]?.[1]) ? 'bad' : '');
      continue;
    }
    if (rt.hp !== old.hp) add(`${def.name}：${hurt(rt, def)}`, (rt.hp < old.hp) === (rt.attitude === 'hostile') ? 'good' : 'bad');
    if (!rt.tamed && follows(s, def) && !follows(here, npcDef(here, id))) add(`${def.name}が一緒に来ることになった`, 'good');
    if (rt.attitude !== old.attitude && !rt.tamed) add(`${def.name}の態度：${attitudeName(def, old.attitude)} → ${attitudeName(def, rt.attitude)}`, WARMTH.indexOf(rt.attitude) > WARMTH.indexOf(old.attitude) ? 'good' : 'bad');
  }
  if (stayed) {
    for (const [id, { def, rt }] of before) if (!after.has(id) && s.npcs[id]?.status !== 'defeated' && turned.has(id) && s.npcs[id].attitude !== rt.attitude) add(`${def.name}の態度：${attitudeName(def, rt.attitude)} → ${attitudeName(def, s.npcs[id].attitude)}`, WARMTH.indexOf(s.npcs[id].attitude) > WARMTH.indexOf(rt.attitude) ? 'good' : 'bad');
    for (const [id, { def }] of before) if (!after.has(id) && s.npcs[id]?.status !== 'defeated') add(`${def.name}${s.npcs[id]?.status === 'active' ? 'がこの場を離れた' : 'が去った'}`);
    for (const [id, { def }] of before) if (s.npcs[id]?.dead && !here.npcs[id].dead) add(`${def.name}が死んだ`, 'bad');
    const open = new Set(exitsOf(here).filter((x) => x.open).map((x) => x.to));
    for (const x of exitsOf(s)) if (x.open && !open.has(x.to)) add(`行ける所が増えた：${x.label}`, 'good');
  }
  if ((s.day ?? 1) !== (was.day ?? 1)) add(`${s.day}日目の${s.time}になった`);
  else if (s.time !== was.time) add(`${s.time}になった`);
  return out;
}
/** 前にはなかったか、効き目が変わった印。 */
const fresh = (old, pc) => (pc.state.marks ?? []).filter((m) => !(old.state.marks ?? []).some((x) => x.name === m.name && JSON.stringify(x.mods) === JSON.stringify(m.mods)));

/**
 * 行動の結論 lines [{ t, tone }] と、変わったこと chips [{ t, tone }]。noted は、話の中で分かって書きとめたこと。tone は、遊ぶ人にとって good | bad | ''（どちらでもない）| clue。
 * was は解決の前、s は後の状態。描写の効果で変わった分は入れない（本文より先に中身が見えてしまうので、changesAfter で別に出す）。場所を移ったら place に、着いた場所と時を入れる。
 */
export function outcomeOf(rules, was, s, adj, res, here = was) {
  if (res.rewound) {
    const pc = res.rewinder ? s.pcs[res.rewinder] : s.pc;
    const old = res.rewinder ? was.pcs[res.rewinder] : was.pc;
    return { lines: [{ t: `いちど倒れたが、「${res.rewound}」でこの行動の前まで時が巻き戻った`, tone: '' }], chips: fresh(old, pc).map((m) => ({ t: markText(m), tone: markTone(m) })) };
  }
  const marked = partyOf(s).flatMap(({ id, pc }) => fresh(isParty(s) ? was.pcs[id] ?? pc : was.pc, pc).map((m) => m.name));
  // ひと続きの行動は、段ごとに書いて並べる
  const many = (res.steps ?? []).filter((x) => !x.adj.hop).length > 1; // 段がいくつもあれば、どの段の結論かが分かるように、していたことを添える
  const each = (res.steps ?? [{ adj, res }]).map((x) => {
    const own = verdict(rules, s, x.adj, x.res);
    const head = many && x.adj.summary && ['check', 'contest', 'spell', 'power'].includes(x.adj.kind) ? `${x.adj.summary}：` : '';
    return { notes: sortNotes(x.adj, x.res, marked), rest: around(s, x.adj, x.res), own: x.res.paid ? { t: `${head}すんなりとはいかなかったが、先へは進めた。その代わり、${x.res.paid}`, tone: 'bad' } : own && head ? { ...own, t: `${head}${own.t}` } : own };
  });
  const lines = [...each.flatMap(({ own, notes, rest }) => [own, ...notes.lines, ...rest]), res.stopped ? unfinished(res.stopped) : null].filter((x, i, all) => x && all.findIndex((y) => y?.t === x.t) === i); // 同じ技能を続けて使うと、同じ文になる
  const said = lines.map((x) => x.t).join('\n');
  const chips = [...changes(rules, was, s, null, res.notes.join('\n'), here), ...each.flatMap((x) => x.notes.chips)].filter((x) => !said.includes(x.t));
  const loc = currentLocation(s);
  return { lines, chips, ...(was.location !== s.location ? { place: { id: loc.id, name: loc.name, when: [s.day > 1 ? `${s.day}日目の` : '', s.time].join('') } } : {}) };
}

/** 続きが残って止まったとき。残りがいくつもあれば、いちばんしたかった最後の段を書く。 */
const unfinished = ({ why, left }) => ({ t: left.length > 1 ? `「${left.at(-1)}」までは、まだできていない（${WHY_STOP[why]}）` : `「${left[0]}」は、まだしていない（${WHY_STOP[why]}）`, tone: '' });

/** 描写の効果で変わった分。本文のあとに出す。was は効果を適用する前の状態。 */
export const changesAfter = (rules, was, s, eff) => [
  ...(was.location !== s.location ? [{ t: `「${currentLocation(s).name}」へ移った`, tone: '' }] : []), // 描写で起きた出来事が、一行を動かした
  ...changes(rules, was, s, eff, ''),
];

// ---------- 気を失ったあと ----------

/**
 * この文で初めて名前の出た、顔の絵のある人物のid。記録の meets に控えておき、文のそばに顔を出す（view.mjs）。
 * states はその前後の状態で、その場にいる人だけを数える（うわさ話に出ただけの人の顔は出さない）。pid はひそかな行動のときだけ渡す。
 */
export function firstMet(log, text, states, pid = null) {
  const met = new Set(log.filter((e) => e.visibility !== 'actor' || (pid && e.pid === pid)).flatMap((e) => e.meets ?? []));
  const here = new Map(states.flatMap(presentNpcs).map((n) => [n.id, n.def]));
  return [...here].filter(([id, def]) => def.face && !met.has(id) && callings(def.name, true).some((x) => text.includes(x))).map(([id]) => id);
}

/** 倒れている間に去る敵と、話に要るので残る敵の呼び名 { gone, stay }。いなければ空。 */
export function foesLeft(s, log, me = null) {
  const names = (need) => list(presentNpcs(s).filter((n) => n.rt.attitude === 'hostile' && !n.rt.tamed && neededFoe(s, n.id) === need).map((n) => nameNow(n.def, log, me)));
  return { gone: names(false), stay: names(true) };
}

/** 倒れていた人が目を覚ました場面。敵がどうなったかまで書く。敵を去らせる wakeParty より前に呼ぶ。 */
export function wakeLine(s, who, dead = false, log = []) {
  const { gone, stay } = foesLeft(s, log);
  return [
    dead ? `止まっていたはずの息が、ふいに戻った。${who}は地面の上で目を開けた。` : `しばらくたってから、${who}は地面の上で目を覚ました。`,
    gone ? `${gone}は、とどめを刺さずに立ち去ったらしく、あたりには姿も物音もない。` : '',
    stay ? `${stay}は、もうこちらを襲ってこない。元いた場所に戻って、じっとしている。` : '',
    '体じゅうが痛い。',
  ].join('');
}
