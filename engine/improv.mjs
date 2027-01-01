// 即興：プレイヤーの行動に合わせて、GMがその場で作り足した場所・人・品・分かったことを、シナリオの写し（s.scenario）に足すための部品。
// シナリオで決まっているのは、背景で起きたこと・始まりの状況・人物と敵・位置関係だけ。そこから先に要る道や人は、ここで作り足し、変えてよい。
// GMが決めるのは名前と中身だけで、id・強さの数値・上限はここで決める。足した物は、用意してあった物と同じように扱われる（移動・判定・記録・画面の処理は変わらない）。
// 画面にも保存先にも触れない。
import { findGear, gain } from './gear.mjs';
import { tidyCast } from './cast.mjs';
import { evalCond } from './cond.mjs';
import { looksModern } from './fate.mjs';
import { passNight, renewGmUses } from './powers.mjs';
import { derivedValues } from './points.mjs';

/** 作り足せる数。all は1つの冒険、once は1回の行動（裁定では続きの段まで、描写では効果の全部）ごと。 */
export const LIMIT = { place: { all: 14, once: 1 }, npc: { all: 18, once: 3 }, item: { all: 8, once: 2 }, learn: { all: 80, once: 2 }, now: { once: 6 }, look: { once: 2 } };
/** 作り足した人や魔物の強さ。GMは段階だけを選ぶ。 */
const STRENGTH = {
  weak: { hp: 7, dr: 0, speed: 5, dodge: 8, will: 9, per: 10, ht: 10, skill: 9, damage: '1d6-2' },
  normal: { hp: 11, dr: 0, speed: 5, dodge: 8, will: 11, per: 11, ht: 11, skill: 11, damage: '1d6' },
  strong: { hp: 16, dr: 1, speed: 6, dodge: 9, will: 13, per: 13, ht: 13, skill: 13, damage: '1d6+2' },
  crowd: { hp: 32, dr: 0, speed: 5, dodge: 6, will: 10, per: 12, ht: 10, skill: 11, damage: '1d6+1' }, // 大勢の一まとまり
};
const ATTITUDES = ['hostile', 'unfriendly', 'neutral', 'favorable', 'friendly'];
/** サイコロを振る行動。用意された道をよけて通るには、このどれかに成功していなければならない。 */
export const ROLLED = ['check', 'contest', 'attack', 'spell', 'power'];
/** 脇役の顔（data/backgrounds.json の faces と同じid）。 */
export const FACES = {
  elder: '老婆', swordsman: '剣を背負った若い男', innkeeper: '酒場の主人、中年の男', merchant: '旅の商人、三十代の女', guard: '門番、中年の男', scholar: '眼鏡の老学者、男', healer: '治療師、三十代の女',
  noble: '貴族、五十代の女', informant: '裏通りの情報屋、中年の男', shopwoman: '現代の店の人、六十代の女', captain: '現代の消防の隊長、男', constable: '現代の若い警察官、男', suit: '現代の若い会社員、男',
  child: '現代の子ども、男の子', student: '現代の高校生、女の子',
};
/** その世界に合う顔。現代の世界に門番や貴族は、昔の世界に会社員は出さない。 */
export const facesOf = (world) => Object.entries(FACES).filter(([id, look]) => (looksModern(world) ? !['innkeeper', 'merchant', 'guard', 'noble'].includes(id) : !look.startsWith('現代')));
/** 結末を申し出てよくなるまでの行動の数と、断られてから次に申し出るまでの数。 */
const OFFER = { first: 5, again: 5 };

/** GMの書いた文を整える。文字か数でなければ、書いていないものとみなす。 */
const text = (x, n) => (['string', 'number'].includes(typeof x) ? String(x) : '').replace(/【GMのみ】|^#+\s*/g, '').replace(/\s+/g, ' ').trim().slice(0, n);
const same = (a, b) => a.replace(/[\s「」『』・]/g, '') === b.replace(/[\s「」『』・]/g, '');
const placeOf = (s, id) => s.scenario.locations.find((l) => l.id === id);
const countMade = (list) => (list ?? []).filter((x) => x.made).length;
export const nextId = (kind, list) => { let i = countMade(list) + 1; while (list.some((x) => x.id === `made_${kind}${i}`)) i += 1; return `made_${kind}${i}`; };
/** 同じ名前の人が何人かいるときは、この場にいる人、どこかで元気にしている人、の順に選ぶ。 */
const nearest = (s, list, at = [s.location]) => list.find((n) => s.npcs[n.id]?.status === 'active' && at.includes(s.npcs[n.id].location))
  ?? list.find((n) => s.npcs[n.id]?.status === 'active') ?? list.find((n) => s.npcs[n.id]?.status !== 'defeated') ?? list[0] ?? null;
const called = (s, w) => s.scenario.npcs.filter((n) => same(n.name, w) || (n.stranger && same(n.stranger, w)));
/** idか名前（名乗る前の呼び名も）から、用意のある人や魔物を見つける。 */
export const personOf = (s, q) => { const w = text(q, 60); return w ? s.scenario.npcs.find((n) => n.id === w) ?? nearest(s, called(s, w)) : null; };
/** 名前につく肩書き。「ガルド隊長」のように人の名前についていれば、その人の名前とみなす。 */
const TITLE = '[村町隊団店局部課係船会社番班校署所組頭族酋駅市学院園館室艦機]長|先生|教授|博士|神父|司祭|司教|僧侶|王|女王|王子|王女|姫|公爵|伯爵|男爵|騎士|刑事|巡査|警部|警官|記者|親方|親分|棟梁|番頭|女将|主人|店主|亭主|大家|隊員|兵士?|番?兵|医師|弁護士';
/** 肩書きの前にあっても、人の名前ではない言葉。 */
const GROUP = '消防|警備|警察|救助|救急|自衛|自警|騎士|傭兵|衛兵|守備|親衛|護衛|近衛|見回り|探検|調査|捜索|討伐|開拓|盗賊|山賊|海賊|商人|町内会|生徒会|研究|配信|新聞|雑誌|テレビ|週刊誌|高校|中学|小学|大学|酒場|宿屋|食堂|料理|鍛冶|ギルド|工房|漁師|石工|大工|門番|見張り|見習い|新人|若手|年寄り|ベテラン|王国|帝国|^(?:[国城村町女男若老大小副元前新敵]|味方)';
/** 役目や見た目で呼んでいるだけの言葉。名前の終わりがこれなら、呼び名とみなす。 */
const ROLE = [
  '[^ァ-ヶー][員客官]|[衛門番警歩騎傭新水敵味守哨老]兵|[漁猟医教牧調絵占庭石薬]師|者|番|衆|用心棒|頭領|馬丁|(?:^|[のいたな])[客頭嬢坊]|怪我人|けが人|たち|ども|連中|仲間|一味|一団|一行|群れ|野次馬|群衆|人々|人影|幽霊|亡霊',
  '[村町商旅老詩役職狩番住隣軍浪病囚芸武巨住地客達]人|(?:管理|案内|見物|使用|仲介|通行|世話|料理|怪我|けが|付き添い|雇い|目撃|密売|代理|支配|保証)人|[農村町住市島漁国]民|(?:高校|大学|中学|小学|留学|門下|研究|転校)生|[門守護近]衛|看守|武士|部下|手下|子分|追っ手|刺客|密偵|斥候|受付|執事|給仕|侍女|女中|下男|助手|司書|秘書|奴隷|捕虜|人質|黒服|地主|家主|坊主',
  '[の若大老美赤黒白金銀髪髭毛服目い][男女娘母父兄弟姉妹婆爺人]|の子|(?:^|の)[婆爺]|[なたる][男女娘子人]|[母父]親|息子|子ども|子供|赤ん坊|少年|少女|青年|若者|老婆|老爺|老女|老夫婦|夫婦|親子|兄弟|姉妹|双子|家族',
  '屋さん|(?:お|[のなたい]お?)(?:婆|爺|姉|兄|母|父|奥|客|嬢|坊)(?:さん|ちゃん|さま|様)|お(?:ばあ|じい|ば|じ)(?:さん|ちゃん|さま|様)|おっちゃん|おっさん|おやじ',
  '(?:剣|消防|修道|魔導|魔術|力|棋|運転|税理|操縦|整備)士|運転手|操縦手|(?:盗|山|海|馬)賊|野盗|泥棒|強盗|巫女|魔女|修道女|貴族|領主|学生|生徒',
  '[ァ-ヶーぁ-ん]屋|(?:酒|花|肉|魚|八百|宿|薬|本|米|服|靴|床|鍛冶|道具|武器|防具|情報|飯|茶|質|両替|材木)屋',
  '見張り|見回り|船乗り|馬乗り|酔っ?ぱらい|酔っ払い|物売り|物乞い|日雇い|(?:魔法|魔術|呪い|獣|蛇|鳥|火|人形|剣|槍|弓|術)使い|召使い|小間使い|賞金稼ぎ|用心棒|見習い|手伝い|付き添い|通りすがり|(?:羊|牛|馬|豚|鳥|鷹)飼い|炭焼き|石切り|木こり|樵|水汲み|墓守り?|灯台守|森番|渡し守|語り部',
].join('|');
/** 前に片仮名が続かないときだけ、役目とみなす言葉（「ステファン」は人の名前）。 */
const KANA = 'ガードマン|スタッフ|マスター|オーナー|ボス|リーダー|ドライバー|ウェイター|ウェイトレス|バーテンダー|メイド|コック|シェフ|[レリ]ポーター|アナウンサー|キャスター|カメラマン|ディレクター|プロデューサー|マネージャー|サラリーマン|ホームレス|シスター|ハンター|ヤンキー|チンピラ|ごろつき|ヤクザ|パイロット|ナース|ドクター|コーチ|ファン|アイドル|カップル|グループ|ママ|パパ|メンバー|バイト';
const CALLED = [new RegExp(`(?:^|.)(?:${ROLE})$`), new RegExp(`(?:^|[^ァ-ヶー])(?:${KANA})$`), new RegExp(`(?:^|[のいたなる]|${GROUP})(?:${TITLE})$`), new RegExp(`^(?:${ROLE})$`)];
/**
 * 名前で見分けられる人か。用意のある人、名乗る前の呼び名がある人、人の名前が付いている人。作り足した「ゴブリン」や「警備員」は、同じ呼び名の別の者がいてよい。
 * 呼び名だけの人には、GMが role の印を付ける。印がなければ、名前の形で見分ける。
 */
export function isNamed(n) {
  if (!n.made || n.stranger) return true;
  if (n.role || n.kind === 'monster') return false;
  const plain = n.name.replace(/[\sA-Za-zＡ-Ｚ0-9０-９①-⑳甲乙丙]+$/, '') || n.name;
  return ![plain, plain.replace(/(さん|さま|様|くん|君|ちゃん)$/, '')].some((x) => CALLED.some((re) => re.test(x)));
}
/** 行き止まりから、来た道を戻れるか。戻る道が書かれていないだけの所（前の形のシナリオの自宅など）では、入ってきた道を逆にたどる。まだ閉じている出口が1つでもあれば、わざと出られなくしてある所なので、戻さない。 */
function joined(s, a, b) {
  const ways = s.scenario.locations.flatMap((l) => (l.exits ?? []).map((x) => ({ from: l.id, to: x.to, open: evalCond(x.condition, s.flags) })));
  const spread = (from) => { const seen = new Set(from); for (const at of seen) for (const w of ways) if (w.from === at && w.open) seen.add(w.to); return seen; };
  let seen = spread([a]);
  while (!seen.has(b)) {
    if (ways.some((w) => !w.open && seen.has(w.from))) return false;
    const next = spread([...seen, ...ways.filter((w) => w.open && seen.has(w.to)).map((w) => w.from)]);
    if (next.size === seen.size) return false;
    seen = next;
  }
  return true;
}
/** 出口を1つ通るだけで行き来できる場所か。 */
const beside = (s, a, b) => a === b || !!placeOf(s, a)?.exits?.some((x) => x.to === b);
/**
 * GMが「この人を出す」と書いた相手が、もういる人なら、その人。at は現れる場所。
 * 見た目まで書いて新しく作ろうとしているなら、同じ名前でも、そこにいる者か、一緒に来る者か、名前で見分けられる人のときだけ本人とみなす（見張りを抜けて入った先の「見張り」は、別の人）。
 * 名前で見分けられる人が死んでいれば、それも本人とみなして、出てこられないと断る（同じ名前の別人として、生き返らせない）。
 */
const picks = (list, n) => (list ?? []).some((q) => q === n.id || same(q, n.name) || (n.stranger && same(q, n.stranger)));
const comesAlong = (n, rt, s, move) => !picks(move?.without, n) && ((rt.tamed && rt.follows !== false) || picks(move?.with, n) || (rt.follows ?? (!!n.follow && evalCond(n.follow, s.flags))));
function castOf(s, x, at, move = null) {
  if (typeof x === 'string' || x?.npc || x?.id) return personOf(s, x?.npc ?? x?.id ?? x);
  const list = called(s, text(x?.name, 60));
  if (!text(x?.public, 200)) return nearest(s, list, [at, s.location]);
  const here = list.filter((n) => { const rt = s.npcs[n.id]; return rt?.status === 'active' && (rt.location === at || (rt.location === s.location && comesAlong(n, rt, s, move))); });
  return nearest(s, here.length ? here : list.filter(x.role === true ? (n) => !n.made && n.name.includes('の') : isNamed), [at, s.location]); // 呼び名だけの人だと書いてあれば、よその「門番」とは別人。用意のある「スーツの若い人」のように、その人だけを指す呼び名なら本人
}

/** その場所の絵に使えるid（この世界の場面と、このシナリオに出てくる場面）。 */
export const scenesOf = (s) => [...new Set([...(s.world?.backgrounds ?? []), ...s.scenario.locations.map((l) => l.background)].filter(Boolean))];

// ---------- 作る ----------

/** 新しい人物か魔物。{ def, attitude } か { why }。 */
function draftPerson(s, x, id, along = []) {
  const raw = typeof x === 'string' ? { name: x } : x; // 名前だけを書いてきたもの
  const name = text(raw?.name, 24);
  if (!name || /^(な[しい]|無し|いない|不明|none|null|\w*_\w*)$/i.test(name) || (/^[a-z][\w-]*$/i.test(name) && !text(raw.public, 200))) return { why: '作り足す人の名前がない' }; // 知らないidは、名前ではない
  const monster = ['monster', 'beast', '魔物'].includes(raw.kind);
  const strong = raw.strength === 'strong' && [...s.scenario.npcs, ...along].filter((n) => n.made === 'strong').length < 2;
  const level = strong ? 'strong' : ['weak', 'crowd'].includes(raw.strength) ? raw.strength : 'normal';
  const { skill, damage, ...body } = STRENGTH[level];
  const stranger = raw.role === true ? '' : text(raw.stranger, 24); // 呼び名だけの人に、名乗る前の呼び名は要らない
  const kin = (s.bond?.kin ?? []).find((k) => same(k.name, name)); // 始まりのときに決めておいた、主人公のゆかりの人
  const cast = tidyCast(Object.fromEntries(['part', 'past', 'creed', 'voice'].map((k) => [k, kin?.[k] ?? raw[k]])));
  return {
    def: {
      id, name, kind: monster ? 'monster' : 'npc', made: strong ? 'strong' : true, ...(stranger && !same(stranger, name) ? { stranger } : {}), ...(raw.role === true ? { role: true } : {}),
      public: text(raw.public, 200) || name, secret: text(raw.secret, 240) || null, motivation: text(raw.motivation, 160) || null,
      ...Object.fromEntries(Object.entries(cast).filter(([, v]) => v !== undefined)),
      knows: [raw.knows ?? []].flat().map((x) => text(x, 160)).filter(Boolean).slice(0, 4),
      attitude: ATTITUDES.includes(raw.attitude) ? raw.attitude : 'neutral',
      statblock: { ...body, attacks: [{ name: text(raw.attack, 16) || (monster ? '体当たり' : '拳'), skill, damage, reach: ['engaged'] }], skills: {}, tags: monster ? ['animal'] : ['human'] },
      ...(Object.keys(FACES).includes(raw.face) && !monster ? { face: raw.face } : {}),
    },
  };
}

/** いま通れる道だけで、a から b へ行けるか。 */
function leads(s, a, b) {
  const seen = new Set([a]);
  for (const id of seen) for (const x of placeOf(s, id)?.exits ?? []) if (evalCond(x.condition, s.flags)) seen.add(x.to);
  return seen.has(b);
}

/** 新しい場所。いまの場所（from）と行き来できる。隣り合う場所（near）が書いてあれば、いま出口1つで行ける所と、前に作り足した所にかぎって、そことも行き来できる（用意の難所をよけて通る道には、ならないように）。{ place, label } か { why }。 */
function draftPlace(s, raw, from, canGo) {
  const name = text(raw?.name, 30);
  if (!name) return { why: '作り足す場所に、名前（place の name）がない' };
  if (!text(raw.public, 300)) return { why: `「${name}」に、着いたときに見えるもの（place の public）がない` };
  const id = nextId('place', s.scenario.locations);
  const near = [...new Set([raw.near ?? []].flat().map((q) => placeTo(s, { to: typeof q === 'string' ? q : '' })))].filter((to) => to && to !== from && (canGo(to) || (placeOf(s, to).made && leads(s, from, to))) && leads(s, to, from)).slice(0, 2);
  const scene = scenesOf(s).includes(raw.background) ? raw.background : placeOf(s, from)?.background;
  return {
    place: {
      id, name, made: true, public: text(raw.public, 300), secret: text(raw.secret, 300) || null, ...(scene ? { background: scene } : {}), npcs: [],
      clues: [raw.clues ?? []].flat().map((x) => text(x?.text ?? x, 160)).filter(Boolean).slice(0, 2).map((t, i) => ({ id: `${id}_c${i + 1}`, text: t, made: true })),
      exits: [...near.map((to) => ({ to, label: `${placeOf(s, to).name}へ`, made: true })), { to: from, label: text(raw.back, 30) || `${placeOf(s, from)?.name ?? '前の場所'}へ戻る`, made: true, back: true }],
    },
    label: text(raw.label, 30) || `${name}へ`,
  };
}

/**
 * GMが書いた行き先（move）が、もうある場所なら、そのid。名前で書かれていても、新しい場所として書かれていても受ける。なければ null。
 * 酒場や宿屋のように、よその町にも同じ名前の場所がある。新しく作ろうとしている（place がある）なら、隣にある所と、用意のある所だけを同じ場所とみなす。
 * 前の形のシナリオには、着くと冒険が終わるはずだった、出口のない場所（自宅など）がある。隣でなければ同じ場所とはみなさず、新しく作らせる（途中で家に帰っても、続けて遊べるように）。
 */
export function placeTo(s, move) {
  if (placeOf(s, move?.to)) return move.to;
  const list = (q) => s.scenario.locations.filter((l) => same(l.name, text(q, 60)));
  const near = (all) => all.find((l) => beside(s, s.location, l.id));
  if (!move?.place) { const all = move?.to ? list(move.to) : []; return (near(all) ?? all[0])?.id ?? null; }
  const all = list(move.place.name ?? move.place);
  const open = all.find((l) => (placeOf(s, s.location)?.exits ?? []).some((x) => x.to === l.id && evalCond(x.condition, s.flags)));
  return (all.find((l) => l.id === s.location) ?? open ?? near(all) ?? all.find((l) => !l.made && l.exits?.length))?.id ?? null;
}

/** GMが書いた移動の指定（move）の形をそろえる。文字だけのもの、列になったものも受ける。 */
export function tidyMove(raw) {
  if (raw?.kind !== 'move') return raw;
  const one = Array.isArray(raw.move) ? raw.move[0] : raw.move;
  const m = typeof one === 'string' ? { to: one } : one && typeof one === 'object' ? one : {};
  const ids = (x) => [x ?? []].flat().map((q) => q?.id ?? q?.npc ?? q).filter((q) => typeof q === 'string');
  const { with: along, without, ...rest } = m;
  return { ...raw, move: { ...rest, ...(ids(along).length ? { with: ids(along) } : {}), ...(ids(without).length ? { without: ids(without) } : {}) } };
}

/** GMが相手に書いた名前を、その場にいる者のidに直す。 */
function withIds(v, raw) {
  const fix = (q) => { if (!q || typeof q !== 'string' || v.pcs?.[q]) return q; const n = personOf(v, q); return n && v.npcs[n.id]?.location === v.location ? n.id : q; };
  const r = structuredClone(raw);
  for (const [box, key] of [['attack', 'target'], ['spell', 'target'], ['power', 'target'], ['item', 'target'], ['check', 'patient']]) if (r[box]?.[key]) r[box][key] = fix(r[box][key]);
  if (r.check?.opponent?.npc) r.check.opponent.npc = fix(r.check.opponent.npc);
  return r;
}

/**
 * GMの裁定のうち、作り足す分（cast・place・via）を読み取り、決まった形にする。
 *   made      足すもの { at, people, comes, along（comes のうち、一緒に行く人）, place, label, link }。なければ null。点検の済んだ裁定にそのまま付け、解決のときに install で足す
 *   raw       作り足した物のidに直した裁定
 *   problems  作れなかった訳
 * rolled は、この段の前に、判定に成功していることが前提になっているか（用意された道をよけて通れる）。canGo は、いま通れる道で行ける場所か。
 * tally は、続きの段まで通して数える、作った数。lenient なら、来られない人の分は捨てて、行動だけを通す（差し戻した後）。
 */
export function improvise(s, raw, { rolled = false, canGo = () => false, tally = {}, lenient = false } = {}) {
  if (!raw || typeof raw !== 'object') return { made: null, raw, problems: [] };
  if (raw.made) return { made: raw.made, raw, problems: [] };
  raw = tidyMove(raw);
  const problems = [];
  const made = {};
  let to = raw.move?.to;
  if (raw.kind === 'move' && raw.move && typeof raw.move === 'object') {
    const known = placeOf(s, placeTo(s, raw.move));
    const asked = !known && (to === 'new' || !!raw.move.place);
    if (known && known.id !== s.location) {
      to = known.id;
      const back = !canGo(to) && joined(s, s.location, to);
      if (!canGo(to) && (back || raw.move.via || raw.move.place)) {
        if (rolled || back || !placeOf(s, s.location)?.exits?.length) made.link = { to, label: text(raw.move.via, 30) || `${known.name}へ` };
        else problems.push(`「${known.name}」へは、まだ通れない。別のやり方で行くなら、先に判定のある段（check など）を置き、その続きの move に via を書く`);
      } else if (rolled && raw.move.avoid && text(raw.move.via, 30) && !(placeOf(s, s.location)?.exits ?? []).some((x) => x.to === to && evalCond(x.condition, s.flags))) made.link = { to, label: text(raw.move.via, 30) }; // 途中の場所を、わざとよけて行く
    } else if (known) problems.push(`いまいる場所が「${known.name}」である`);
    else if (asked && (countMade(s.scenario.locations) >= LIMIT.place.all || tally.place >= LIMIT.place.once)) problems.push(tally.place ? '1回の行動で作れる場所は1つまで。続きは次の行動に回す' : 'この冒険で作り足せる場所は、もういっぱい。すでにある場所のどれかで話を進める');
    else if (asked) {
      const { place, label, why } = draftPlace(s, typeof raw.move.place === 'string' ? { name: raw.move.place } : raw.move.place, s.location, canGo);
      if (why) problems.push(why); else { Object.assign(made, { place, label }); to = place.id; tally.place = 1; }
    }
  }
  const at = raw.kind === 'move' ? to : s.location; // 人が現れる所。移るなら、着いた先
  for (const x of [raw.cast ?? []].flat().slice(0, LIMIT.npc.once)) {
    const old = castOf(s, x, at, raw.move);
    if (old) {
      const rt = s.npcs[old.id];
      if (rt?.status === 'defeated') { if (!lenient) problems.push(`「${old.name}」は${rt.dead ? '死んでいる' : '倒れている'}ので、出てこられない`); } else if (!rt || rt.status !== 'active' || rt.location !== at) { (made.comes ??= []).push(old.id); if (picks(raw.move?.with, old)) (made.along ??= []).push(old.id); }
      continue;
    }
    if (countMade(s.scenario.npcs) + (made.people?.length ?? 0) >= LIMIT.npc.all || tally.npc >= LIMIT.npc.once) break;
    const { def } = draftPerson(s, x, nextId('npc', [...s.scenario.npcs, ...(made.people ?? [])]), made.people);
    if (def) { (made.people ??= []).push(def); tally.npc = (tally.npc ?? 0) + 1; } // 形の崩れたものは捨てて、行動だけを通す
  }
  const any = Object.keys(made).length > 0;
  made.at = at;
  const fixed = raw.kind === 'move' && raw.move ? { ...raw, move: { to, ...(raw.move.with ? { with: raw.move.with } : {}), ...(raw.move.without ? { without: raw.move.without } : {}) } } : raw;
  return { made: any ? made : null, raw: { ...fixed, cast: undefined }, problems };
}

/** 作り足した分のうち、相手の名前をidに直す。view は、足したあとの状態。 */
export const named = (view, raw) => (raw && typeof raw === 'object' && !raw.made ? withIds(view, raw) : raw);

// ---------- 足す ----------

const hpOf = (def) => def.statblock?.hp ?? 10;

/** 点検の済んだ、作り足す分を状態に入れる。渡した s を書き換えて返す。 */
export function install(s, made) {
  const here = placeOf(s, s.location);
  const sc = s.scenario;
  const at = made.at ?? s.location;
  /** 出口を足す。同じ行き先の、まだ通れない出口があれば置き換える。 */
  const open = (loc, exit) => { loc.exits = [...(loc.exits ?? []).filter((x) => x.to !== exit.to), { ...exit, made: true }]; };
  if (made.place) {
    if (!placeOf(s, made.place.id)) {
      sc.locations.push(structuredClone(made.place));
      for (const x of made.place.exits) if (x.to !== here.id && placeOf(s, x.to)) open(placeOf(s, x.to), { to: made.place.id, label: `${made.place.name}へ` });
    }
    open(here, { to: made.place.id, label: made.label });
  }
  if (made.link) {
    open(here, { to: made.link.to, label: made.link.label });
    const there = placeOf(s, made.link.to);
    if (!(there.exits ?? []).some((x) => x.to === here.id && !x.condition)) open(there, { to: here.id, label: `${here.name}へ戻る` });
  }
  for (const def of made.people ?? []) {
    if (sc.npcs.some((n) => n.id === def.id)) continue;
    sc.npcs.push(structuredClone(def));
    s.npcs[def.id] = { hp: hpOf(def), attitude: def.attitude, location: at, status: 'active', lookAt: at };
  }
  for (const id of made.comes ?? []) { bring(s, id, at); if (made.along?.includes(id)) rejoin(s, id); } // 「呼んで、一緒に行く」なら、別れた連れも連れに戻る
  return s;
}

/** 用意のある人を、そこへ来させる。別れた連れは、来ただけでは連れに戻さない（自分の用事かもしれない）。前は連れだった印を残すので、また連れて出るときは、move の with か npcFollows で戻る。 */
export function bring(s, id, where) {
  const def = s.scenario.npcs.find((n) => n.id === id);
  const { went: _w, left: _l, unseen: _u, ...old } = s.npcs[id] ?? { hp: hpOf(def), attitude: def.attitude ?? 'neutral' };
  s.npcs[id] = { ...old, location: where, status: 'active' };
  if (bound(s, id)) rejoin(s, id);
}

/** 配下か、シナリオに書いてある同行の条件がそろっている人か。印がなくても、ついて歩く。 */
export function bound(s, id) {
  const { follow } = s.scenario.npcs.find((n) => n.id === id) ?? {};
  return !!s.npcs[id].tamed || (!!follow && evalCond(follow, s.flags));
}
/** その場に残す・待たせる。次にそこを通っても、黙ってはついてこない（また連れて行くには、move の with か npcFollows に書く）。連れだった人には、待っている印を付ける。 */
export function stay(s, id) {
  if (bound(s, id) || 'follows' in s.npcs[id]) s.npcs[id].follows = false;
}
/** 待たせていた人を、また連れて出る。話の中で連れになった人には、連れの印を付けなおす。 */
export function rejoin(s, id) {
  if (s.npcs[id].follows !== false) return;
  if (bound(s, id)) delete s.npcs[id].follows; else s.npcs[id].follows = true;
}

/** 手がかりを、ひそかに知ったPCたち。空なら、みんなが知っている。前の形の記録では、1人のidだけが入っている。 */
export const ownersOf = (s, id) => [s.clueOwner?.[id] ?? []].flat();

/** 一行が、その場所に着いた。いない間に変わった様子は、ここで初めて目に入る。 */
export function seePlace(s, id) {
  const loc = s.scenario.locations.find((l) => l.id === id);
  if (loc?.unseen) { showNow(loc, loc.unseen); delete loc.unseen; }
  for (const rt of Object.values(s.npcs)) if (rt.location === id) delete rt.unseen;
}
/** もとの説明は残し、変わった所だけを書き足す。 */
const showNow = (loc, now) => { loc.public = `${loc.was ??= loc.public}いまは、${now}`; };

// ---------- 描写といっしょに起きる変化 ----------

/** 1回の描写の中で、種類ごとに数えて上限を見る。 */
const over = (turn, kind) => { turn[kind] = (turn[kind] ?? 0) + 1; return turn[kind] > (LIMIT[kind].once ?? Infinity); };
export const IMPROV_KEYS = ['learn', 'outdated', 'newNpc', 'npcComes', 'npcFollows', 'npcNow', 'placeNow', 'newItem', 'held', 'time', 'plan', 'offerEnding'];
/** 1日の時刻。描写で進められるのは、その日のうちと、夜通し何かをして迎えた翌朝だけ（ふだん翌朝になるのは、休んだとき）。 */
export const TIMES = ['朝', '昼', '夕方', '夜', '夜更け'];
const HOURS = [/朝|午前/, /昼|正午|午後/, /夕|日没|日暮れ/, /夜/, /夜更け|深夜|真夜中/]; // シナリオの始まりの時刻は、いろいろな書き方がある
const DAWN = /夜明け|未明|明け方/;
/** 時刻の並びの何番目か。「朝八時、夜勤明け」のように説明が続くものは、先に書いてある時刻で見る。夜明け前と、時刻の書いていないものは -1。 */
const hourOf = (t) => {
  const first = (t ?? '').split(/[、。]/).find((x) => DAWN.test(x) || HOURS.some((h) => h.test(x))) ?? '';
  return DAWN.test(first) ? -1 : HOURS.findLastIndex((x) => x.test(first));
};
/** いまの時刻より後の、その日のうちの時刻（夜明け前なら、朝も入る）。 */
export const laterTimes = (s) => TIMES.filter((_, i) => i > hourOf(s.time));
/** 時刻を進めた書き方。「四月なかばの月曜日の朝」のような日付は残す。日付だけなら、そのあとに足す。 */
function laterThan(old, now) {
  const [, day] = /^(.+)の(?:夜明け前?|未明|明け方|早朝|朝|昼過ぎ|昼|夕方|夕暮れ|夕|日没|夜更け|深夜|真夜中|夜|正午|(?:午前|午後)?(?:[0-9０-９一二三四五六七八九十]+時(?:半|ごろ|過ぎ|前)?)?)$/.exec(old ?? '') ?? /^(.*(?:日|曜|なかば|半ば|初め|はじめ|末|ごろ))$/.exec(old ?? '') ?? [];
  const [head, ...rest] = (old ?? '').split('、'); // 「月曜日の朝、七時半すぎ」
  if (!day && rest.length) return laterThan(head, now);
  return day && hourOf(day) < 0 ? `${day}の${now}` : now;
}
/** 「2日目の夜」のような、いまの時刻。 */
const clockText = (s) => `${(s.day ?? 1) > 1 ? `${s.day}日目の` : ''}${s.time || ''}`;
const WEEK = '日月火水木金土';
/** 次の日の朝にする。時刻に曜日が書いてあれば、曜日も進める（「月曜日の夜」の次は「火曜日の朝」）。 */
export function nextMorning(s) {
  const [, day, tail] = /([日月火水木金土])(曜日?)/.exec(s.time ?? '') ?? [];
  return Object.assign(s, { day: (s.day ?? 1) + 1, time: day ? `${WEEK[(WEEK.indexOf(day) + 1) % 7]}${tail}の朝` : TIMES[0] });
}

/**
 * 描写の効果のうち、即興で起きたことを検証して適用する。{ applied } か { why }。
 * turn は1回の描写の間の数え（空の {} を渡して使い回す）。to は品を受け取るPC。secret は、卓で仲間に隠れてした行動の描写か。passed は、この行動で通った場所のid。
 */
export function applyImprov(rules, s, e, turn, { to = s.pc, calm = true, busy = false, secret = false, passed = [] } = {}) {
  const sc = s.scenario;
  const here = placeOf(s, s.location);
  if ('learn' in e) {
    const t = text(e.learn?.text ?? e.learn, 140);
    if (!t) return { why: '分かったことが空' };
    const all = sc.locations.flatMap((l) => l.clues ?? []);
    const old = all.find((c) => same(c.text, t));
    if (old && s.revealedClues.includes(old.id)) {
      const own = ownersOf(s, old.id);
      if (!own.length || (secret && own.includes(s.actor))) return { why: 'もう分かっている' };
      return { applied: { revealClue: old.id } }; // 一部のPCだけが知っていたことが、みんなの前で分かったか、別のPCにもひそかに分かった（だれのものかは turn.mjs が直す）
    }
    if (over(turn, 'learn') || countMade(all) >= LIMIT.learn.all) return { why: '一度に分かることが多すぎる' };
    const id = old?.id ?? nextId('clue', all);
    if (!old) (here.clues ??= []).push({ id, text: t, made: true, when: clockText(s) });
    s.revealedClues.push(id);
    if (old?.setsFlag) s.flags[old.setsFlag] = true; // 用意の手がかりと同じことが分かったなら、それで開く道も開く
    return { applied: { revealClue: id } };
  }
  if ('outdated' in e) {
    const c = sc.locations.flatMap((l) => l.clues ?? []).find((x) => x.id === e.outdated || same(x.text, text(e.outdated, 140)));
    if (!c) return { why: '知らない手がかり' };
    if (c.setsFlag && !s.revealedClues.includes(c.id)) return { why: 'まだ見つけていない、この先の道に関わる手がかり' };
    if (c.past) return { why: 'もう、済んだことになっている' };
    c.past = true;
    return { applied: { outdated: c.id } };
  }
  if ('newNpc' in e || 'npcComes' in e) {
    const raw = e.newNpc ?? e.npcComes;
    const old = castOf(s, raw, s.location);
    if (old) {
      const rt = s.npcs[old.id];
      if (rt?.status === 'defeated') return { why: rt.dead ? '死んだ者は来られない' : '倒れている者は来られない' };
      if (rt?.status === 'active' && rt.location === s.location) return { why: 'もうこの場にいる' };
      bring(s, old.id, s.location);
      return { applied: { npcComes: old.id } };
    }
    if (!('newNpc' in e)) return { why: '知らない人。新しく出すなら newNpc に書く' };
    if (over(turn, 'npc')) return { why: '一度に現れる人が多すぎる' };
    if (countMade(sc.npcs) >= LIMIT.npc.all) return { why: 'この冒険で作り足せる人は、もういっぱい' };
    const { def, why } = draftPerson(s, raw, nextId('npc', sc.npcs));
    if (why) return { why };
    install(s, { people: [def] });
    return { applied: { npcComes: def.id } };
  }
  if ('npcFollows' in e) {
    const def = personOf(s, e.npcFollows);
    const rt = s.npcs[def?.id];
    if (rt && e.value === false) { stay(s, def.id); return { applied: { npcFollows: def.id, value: false } }; }
    if (rt?.location !== s.location || rt.status !== 'active') return { why: 'この場にいないNPC' };
    if (!rt.tamed && !['favorable', 'friendly'].includes(rt.attitude)) return { why: '好意的でない相手は、ついてこない' };
    if (bound(s, def.id)) delete rt.follows; else rt.follows = true; // シナリオに同行の条件があって、そろっているなら、それに任せる
    return { applied: { npcFollows: def.id, value: true } };
  }
  if ('npcNow' in e) {
    const def = personOf(s, e.npcNow);
    if (!def) return { why: '知らない人' };
    if (over(turn, 'now')) return { why: '一度に変えることが多すぎる' };
    if (text(e.public, 200)) { def.public = text(e.public, 200); if (s.npcs[def.id]) s.npcs[def.id].lookAt = s.npcs[def.id].location; }
    if (text(e.secret, 240) && !s.npcs[def.id]?.secretKnown) def.secret = text(e.secret, 240); // PCが心を読んで知った秘密は、もう変えられない
    if (text(e.motivation, 160)) def.motivation = text(e.motivation, 160);
    if (text(e.ties, 160)) def.ties = text(e.ties, 160);
    if (e.knows) def.knows = [e.knows].flat().map((x) => text(x, 160)).filter(Boolean).slice(0, 5);
    return { applied: { npcNow: def.id } };
  }
  if ('placeNow' in e) {
    if (over(turn, 'look')) return { why: '一度に変えることが多すぎる' };
    const now = text(e.placeNow?.public ?? e.placeNow, 300)?.replace(/^いまは、?/, '');
    const secret = text(e.placeNow?.secret ?? e.secret, 300);
    const at = e.at ? placeOf(s, placeTo(s, { to: e.at })) : here;
    if (!at) return { why: '知らない場所' };
    if (!now && !secret) return { why: '場所の様子が空' };
    if (now && (at === here || passed.includes(at.id) || e.seen === true)) { showNow(at, now); delete at.unseen; } else if (now) at.unseen = now; // 見ていない場所のことは、次に着いたときに見える
    if (secret) Object.assign(at, { secret, renewed: true }); else delete at.renewed; // renewed は、秘密もいまの様子に合わせて書き直してあるか
    return { applied: { placeNow: at.id } };
  }
  if ('newItem' in e) {
    const name = text(e.newItem?.name ?? e.newItem, 24);
    if (!name) return { why: '品の名前がない' };
    const list = (sc.ruleExtensions ??= {}).equipment ??= [];
    const found = findGear(rules, name);
    const known = found?.made && !list.some((x) => x.id === found.id) ? null : found; // 保存できずにやり直したときの、前の回の品は数えない
    if (known && (to.equipment ?? []).some((x) => x.id === known.id)) return { why: 'もう持っている' };
    if (over(turn, 'item')) return { why: '一度に手に入る品が多すぎる' };
    if (!known && countMade(list) >= LIMIT.item.all) return { why: 'この冒険で作り足せる品は、もういっぱい' };
    const def = known ?? { id: nextId('item', list), name, kind: 'gear', price: 0, made: true, description: text(e.note ?? e.newItem?.note, 120) || '話の中で手に入れた品。数値の効き目はない。' };
    if (!known) list.push(def);
    if (def.made || !rules.equipment.has(def.id)) rules.equipment.set(def.id, def);
    gain(rules, to, def.id, 1, calm);
    return { applied: { giveItem: def.id } };
  }
  if ('held' in e) {
    const how = e.held === true ? '身動きがとれない' : text(e.held, 60);
    if (!how) { if (!to.state.held) return { why: 'もう自由になっている' }; delete to.state.held; return { applied: { held: false } }; }
    if (to.state.held === how) return { why: 'もう、そうなっている' };
    to.state.held = how;
    return { applied: { held: how } };
  }
  if ('time' in e && Number(e.days) >= 2) { // 旅や、同じ暮らしを続けることで、何日もたった
    if (busy) return { why: '戦いの最中に、日はたたない' };
    const [n, at] = [Math.min(365, Math.round(Number(e.days))), TIMES.indexOf(e.time === '翌朝' ? '朝' : e.time)];
    if (at < 0) return { why: '時刻の書き方が違う' };
    for (let i = 0; i < n; i++) nextMorning(s);
    if (at > 0) s.time = laterThan(s.time, e.time);
    for (const { pc } of s.members ? s.members.map((id) => ({ pc: s.pcs[id] })) : [{ pc: s.pc }]) {
      passNight(rules, pc); renewGmUses(rules, pc, ['day']);
      if (pc.state.conditions?.includes('dead')) continue;
      const d = derivedValues(rules, pc); // 毎晩ふつうに眠ったものとして、傷と力を戻す
      pc.state.hp = Math.max(pc.state.hp, Math.min(d.hp, pc.state.hp + Math.floor(d.ht / 3) * n)); pc.state.mp = Math.max(pc.state.mp, d.mp);
    }
    return { applied: { time: clockText(s), days: n } };
  }
  if ('time' in e && e.time === '翌朝') {
    if (hourOf(s.time) < TIMES.indexOf('昼')) return { why: 'いまがもう朝なので、進めない' }; // 休んで迎えた朝を、もう1日進めてしまわないように
    nextMorning(s);
    for (const { pc } of s.members ? s.members.map((id) => ({ pc: s.pcs[id] })) : [{ pc: s.pc }]) { passNight(rules, pc); renewGmUses(rules, pc, ['day']); } // 眠っていないので、傷や力は戻らない
    return { applied: { time: clockText(s) } };
  }
  if ('time' in e) {
    const to = TIMES.indexOf(e.time);
    if (to < 0) return { why: '時刻の書き方が違う' };
    if (to <= hourOf(s.time)) return { why: '時刻は戻せない。夜が明けたのなら「翌朝」と書く' };
    s.time = laterThan(s.time, e.time);
    return { applied: { time: e.time } };
  }
  if ('plan' in e) {
    if (secret) return { why: 'ひそかな行動のことは、みんなの目に触れる手帳に残さない' };
    const me = s.actor ?? 'pc';
    const said = e.plan?.aim && typeof e.plan.aim === 'object' ? e.plan.aim : { [me]: e.plan?.aim }; // 卓では、ほかのPCの目当ても、済んでいれば書き直せる
    const aims = Object.fromEntries(Object.entries(said).map(([id, x]) => [id, text(x, 60)]).filter(([id, x]) => x && (id === me || s.pcs?.[id])));
    const aim = Object.keys(aims).length;
    const next = text(e.plan?.next, 240);
    const open = Array.isArray(e.plan?.open) ? e.plan.open.map((x) => text(x, 60)).filter(Boolean).slice(0, 6) : null; // 片づけば、空の列で書いてくる
    if (!aim && !next && !open) return { why: '手帳が空' };
    s.plan = { ...(s.plan ?? {}), ...(next ? { next } : {}), ...(open ? { open } : {}), ...(aim ? { aims: { ...(s.plan?.aims ?? {}), ...aims }, aimAt: { ...(s.plan?.aimAt ?? {}), ...Object.fromEntries(Object.keys(aims).map((id) => [id, s.location])) } } : {}) };
    return { applied: { plan: true } };
  }
  if ('offerEnding' in e) {
    if (busy) return { why: '戦いの最中には終われない' };
    if (secret) return { why: 'ひそかな行動の番には、みんなの冒険の終わりを申し出ない' };
    if (!mayOffer(s)) return { why: '結末を申し出るには早い' };
    const title = text(e.offerEnding?.title ?? e.offerEnding, 30); // 最後の場面は、受けたあとに書く（それまでに起きたことを、全部入れるため）
    if (!title) return { why: '結末の題がない' };
    s.closing = { title };
    return { applied: { offerEnding: title } };
  }
  return { why: '使えない効果' };
}

/** 描写の前にGMが書いた、話全体の見通しを手帳に控える。次の番と、最後の場面で使う。 */
export function keepStory(s, note) {
  if (!note || typeof note !== 'object') return;
  const line = (x, n) => text(typeof x === 'string' ? x : null, n);
  const story = { about: line(note.about, 160), act: line(note.act, 12), peak: line(note.peak, 220), seeds: Array.isArray(note.seeds) ? note.seeds.map((x) => line(x, 60)).filter(Boolean).slice(0, 6) : null };
  const said = Object.fromEntries(Object.entries(story).filter(([, v]) => v));
  if (Object.keys(said).length) s.plan = { ...(s.plan ?? {}), story: { ...(s.plan?.story ?? {}), ...said } };
}

/** PCがいま目指していること。卓では、その人の分だけ。 */
export const aimOf = (s, id = s.actor) => s.plan?.aims?.[id ?? 'pc'] ?? null;

// ---------- 冒険の終わり ----------
// いつ終わるかは、条件では決めない。GMが「一区切りついた」と申し出て受けるか、遊ぶ人が自分で終える。
// どちらも、最後の場面はまだ書かれていない（pending）。書くのは app/session/turn.mjs の tellEnding。

/** いま、GMが終わりを申し出てよいか。始まってすぐと、断られた直後は受けない。 */
export const mayOffer = (s) => s.status === 'active' && !s.closing && (s.turns ?? 0) >= OFFER.first && (s.turns ?? 0) >= (s.closingAfter ?? 0);
/** 申し出を受けて、冒険を終える。 */
export function takeOffer(s) {
  if (!s.closing || s.status !== 'active') return false;
  s.ending = { id: 'made', title: s.closing.title, pending: true };
  s.status = 'ended';
  delete s.closing;
  return true;
}
/** 遊ぶ人が、ここで終えると決めた。題は、最後の場面と一緒にGMが付ける。倒れた・死んだところで終わりにしてもよい。 */
export function endHere(s) {
  if (!['active', 'down'].includes(s.status) || s.clash) return false;
  s.ending = { id: 'own', title: '', pending: true };
  s.status = 'ended';
  delete s.closing;
  return true;
}
/** 最後の場面の具合。wait＝まだ書かれていない、told＝起きたことから書いてある、fixed＝前の版で、シナリオに用意してあった文のまま終わった。 */
export const sceneOf = (s) => (!s.ending ? null : s.ending.pending ? 'wait' : s.ending.told || s.ending.id === 'made' ? 'told' : 'fixed');
/** 申し出を断る。続けて行動したときも、断ったことになる。 */
export function passOffer(s) {
  if (!s.closing) return false;
  delete s.closing;
  s.closingAfter = (s.turns ?? 0) + OFFER.again;
  return true;
}
