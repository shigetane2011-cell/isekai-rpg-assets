// 行動を書く欄。1人用と複数人の卓で共通（対決の欄は clash-view.mjs）。
//   書きかけは、冒険ごとに端末へ取っておく。読み込み直しても、GMに聞き返されても、書いた文は消えない。
//   最後の描写が画面に入りきらない間は1行に畳み、欄の上のふちに「続きを読む ↓」の帯を付ける。終わりまで見えたら、帯の代わりに候補を1段出す。
//   欄に触れるか、下まで読むと広がる。
import { h, $, bringTo, askChoice } from '../dom.mjs';
import { derivedValues } from '../../engine/points.mjs';
import { presentNpcs, exitsOf, partyOf, playValue } from '../../engine/resolve.mjs';
import { powersOf } from '../../engine/powers.mjs';
import { nameNow } from '../../engine/chronicle.mjs';
import { hurt, markText, peril, minus, attitudeName } from './outcome.mjs';

// ---------- 書きかけ ----------
// { text: 欄の文, asked: 文を戻し終えた聞き返しの時刻, given: そのとき戻した文, sent: GMに渡して、まだ記録になっていない行動 { text, n: 送ったときの記録の数 }, aside: 対決が始まって解決しなかったので、文を戻し終えた行動のid }

const KEY = (sid) => `isekai-trpg.draft.${sid}`;
let draft = { sid: null };
export function draftOf(sid) {
  if (draft.sid !== sid) {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(KEY(sid)) ?? 'null'); } catch { /* 読めなければ、書きかけはないものとする */ }
    draft = { text: '', asked: null, given: null, sent: null, aside: null, ...saved, sid };
  }
  return draft;
}
export function keepDraft(sid, patch) {
  const { sid: _sid, ...rest } = Object.assign(draftOf(sid), patch);
  try {
    if (rest.text || rest.asked || rest.sent || rest.aside) localStorage.setItem(KEY(sid), JSON.stringify(rest)); else localStorage.removeItem(KEY(sid));
  } catch { /* 保存できない端末では、開いている間だけ覚えておく */ }
}
export function dropDraft(sid) { keepDraft(sid, { text: '', asked: null, given: null, sent: null, aside: null }); }

/** 描き直す前に、欄の中身を控える（ほかの処理が欄を書き換えたり空にしたりした分も、ここで拾う）。 */
export function noteDraft() {
  const a = $('#act[data-draft]');
  if (a && a.value !== draftOf(a.dataset.draft).text) keepDraft(a.dataset.draft, { text: a.value });
}

/** 前の文を残したまま、後ろに足す。文が切れていなければ「。」でつなぐ。 */
const add = (a, b) => { const s = a.trimEnd(); return s ? `${s}${/[。、！？!?…」』）)]$/.test(s) ? '' : '。'}${b}` : b; };

/**
 * 札や横の欄で選んだ文を、行動の欄に入れる。書いてあった文の後ろに足すが、聞き返されて戻ってきた文のままなら、丸ごと入れ替える。
 * 指で触る画面では、文字盤が出て話が隠れるので、続きを打つ文（「…を使って、」）のときだけ欄にフォーカスを移す。
 */
export function writeIn(sid, text) {
  noteDraft();
  const now = draftOf(sid);
  const old = now.text.trim();
  const whole = [text, now.given?.trim()].includes(old) ? text : add(now.text, text);
  keepDraft(sid, { text: whole, given: null });
  const ta = $('#act[data-draft]');
  if (!ta) return;
  keepingEnd(() => { ta.value = whole; open(true); grow(ta); });
  if (!text.endsWith('、') && !matchMedia('(hover: hover) and (pointer: fine)').matches) return;
  ta.focus({ preventScroll: true });
  ta.setSelectionRange(whole.length, whole.length);
}

/** 書いた文を欄に戻す。待つ間に次の文を書いていたら、消さずに後ろへ残す。 */
export function giveBack(sid, text) {
  noteDraft();
  const now = draftOf(sid).text.trim();
  const whole = !now ? text : now.includes(text) ? now : `${text}\n${now}`;
  keepDraft(sid, { text: whole });
  const a = $('#act[data-draft]');
  if (a) a.value = whole;
}

/** 開いた冒険に、GMへ届く前に途切れた行動が残っていれば、欄に戻して文を返す。 */
export function recover(sid, log) {
  const { sent } = draftOf(sid);
  if (!sent) return null;
  keepDraft(sid, { sent: null });
  if (log.length > sent.n) return null; // 記録になっている
  giveBack(sid, sent.text);
  return sent.text;
}

// ---------- 候補の札 ----------

/** 行き先の札の文。2人以上の一行は、1人が動くと全員で移る。 */
export const goText = (s, label) => `${partyOf(s).length > 1 ? 'みんなで' : ''}${label}`;

/** 力や魔法を使うときの書き出し。 */
export const useText = (name) => `${name}を使って、`;

/**
 * いまの場面でとれそうな行動。先頭は行き先。戦いの最中は、攻撃・守り・離れる・手当て。傷が深いときは、助かる手を先に出す。
 * 押しても欄に入るだけで、送らない。text は欄に入れる文、label は札の文（違うときだけ）。
 */
function hints(rules, s, log, me) {
  const { pc } = s;
  const d = derivedValues(rules, pc);
  const name = (n) => nameNow(n.def, log, me);
  const here = presentNpcs(s);
  const foes = here.filter((n) => n.rt.attitude === 'hostile' && !n.rt.tamed);
  // いまいる所から先へ行く道を前に、前の場所へ戻る道は後ろに置く（戻れと勧めているように見えないように）
  const open = exitsOf(s).filter((x) => x.open);
  const exits = [...open.filter((x) => !x.back), ...open.filter((x) => x.back)].map((x) => goText(s, x.label));
  const onward = open.filter((x) => !x.back).length;
  const low = pc.state.hp <= d.hp / 3;
  const magic = pc.state.mp > 0 ? Object.keys(pc.skills ?? {}).filter((id) => pc.skills[id] > 0 && /^magic_(?!heal)/.test(id)).sort((a, b) => playValue(rules, pc, b) - playValue(rules, pc, a)).slice(0, 1).map((id) => rules.skills.get(id).name) : [];
  const powers = [...powersOf(rules, pc).filter((p) => p.left !== 0 && p.eff.target !== 'defeated').map((p) => p.name), ...magic].map(useText);
  const care = careOf(rules, pc, d, foes.length > 0);
  const quickCare = care.slice(0, 1).map((x) => ({ text: x, label: '手当てする' })); // 急ぐときは、ひと目で選べる短い札にする
  if (foes.length) {
    const fight = [...foes.map((n) => ({ text: `${name(n)}を攻撃する`, label: `攻撃：${name(n)}` })), '身を守る'];
    const safe = [...exits.slice(0, 1).map((x) => `離れる（${x}）`), ...quickCare];
    return [...(low ? [...safe, ...fight] : [...fight, ...safe]), ...powers];
  }
  const people = here.filter((n) => n.def.kind === 'npc').map((n) => `${name(n)}に話しかける`);
  const rest = pc.state.hp < d.hp || pc.state.mp < d.mp ? ['少し休む'] : [];
  const ways = exits.map((x) => ({ text: x, go: true }));
  const first = Math.min(3, onward);
  return [...(low ? [...quickCare, ...rest] : []), ...ways.slice(0, first), '周りをよく調べる', ...people, ...(low ? care.slice(1) : [...care, ...rest]), ...powers, ...ways.slice(first)];
}

/** 傷があるときの手当て。持っている物と、できることだけを出す。 */
function careOf(rules, pc, d, fight) {
  if (pc.state.hp >= d.hp) return [];
  const item = (pc.equipment ?? []).find((e) => (e.qty ?? 1) > (e.away ?? 0) && rules.equipment.get(e.id)?.effect?.heal);
  const aid = ['first_aid', 'medicine'].find((id) => pc.skills?.[id] > 0 && !pc.state.cared?.[id]);
  return [
    item ? `${rules.equipment.get(item.id).name}で傷を手当てする` : null,
    pc.skills?.magic_heal > 0 && pc.state.mp > 0 ? `${rules.skills.get('magic_heal').name}で傷を癒やす` : null,
    aid && !fight ? `${rules.skills.get(aid).name}で傷を手当てする` : null,
  ].filter(Boolean).slice(0, 2);
}

// ---------- 欄 ----------

/** 行動を書く欄。書きかけを覚え、触れると広がる。対決の伏せて書く欄（clash-view.mjs）と共通。 */
export function writeArea(sid, hint, send, rows = 2) {
  const ta = h('textarea', { id: 'act', rows, maxlength: 600, 'data-draft': sid, 'data-hint': hint, placeholder: hint });
  ta.value = draftOf(sid).text;
  ta.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) { ev.preventDefault(); send(); } });
  // 押している途中で広げると、指の下に送るボタンが来て押し間違える。離してから広げる
  ta.addEventListener('pointerdown', () => { pressing = true; });
  ta.addEventListener('click', () => { pressing = false; open(true); });
  ta.addEventListener('focus', () => { if (!quiet) setTimeout(() => { if (!pressing && document.activeElement === ta) open(true); }); });
  ta.addEventListener('input', () => { keepDraft(sid, { text: ta.value }); keepingEnd(() => { open(true); grow(ta); }); });
  return ta;
}

/** 畳んでいる間に出す「続きを読む ↓」。foldBox が文を決めて出し入れする。 */
export const moreButton = () => h('button', { type: 'button', class: 'act-more', hidden: true, onclick: readOn });

/** 冒険をここで終えるかを確かめる。終えるなら true。 */
export async function askEnd(s, title = '') {
  const all = partyOf(s).length > 1;
  const yes = await askChoice({ title: 'ここで終えますか', body: `${title ? `「${title}」という題で、` : ''}${all ? 'みんなの' : 'この'}冒険が終わります。最後の場面は、これまでに起きたことからGMが書きます。あとから続きに戻ることはできません。`, options: [{ id: 'end', label: 'ここで終える', primary: true }], cancel: title ? 'まだ決めない' : 'まだ続ける' });
  return yes === 'end';
}

/** GMが申し出た、終わりの札。受けるか、続けるかを選べる。続けて行動を書いてもよい（そのときは、続けることになる）。 */
export function closingCard(s, { take, pass, busy = false }) {
  if (!s.closing || s.status !== 'active') return null;
  const end = async () => { if (await askEnd(s, s.closing.title)) take(); };
  return h('div', { class: 'offer closing' },
    h('p', {}, '話が一区切りつきました。ここで終えると、GMがこれまでに起きたことから、最後の場面「', h('b', {}, s.closing.title), '」を書きます。'),
    h('div', { class: 'row-actions' }, h('button', { type: 'button', class: 'btn primary', disabled: busy, onclick: end }, 'ここで終える'),
      h('button', { type: 'button', class: 'btn', disabled: busy, onclick: pass }, 'まだ続ける')));
}

/** 狭い画面で、押すと自分の欄が開くHPの札。 */
export function selfChip(rules, pc, openSelf) {
  const d = derivedValues(rules, pc);
  return h('button', { type: 'button', class: 'mini-status', id: 'btn-self', 'aria-haspopup': 'dialog', onclick: openSelf },
    h('span', { class: `num${pc.state.hp <= d.hp / 3 ? ' low' : ''}` }, `HP ${minus(pc.state.hp)}/${d.hp}`), h('span', { class: 'num more' }, `MP ${pc.state.mp}/${d.mp}`), h('span', { class: 'meta more' }, '自分の欄'));
}

/**
 * sid: 冒険　log: 記録　me: 卓での自分のPC　busy: 解決の途中か　error: うまくいかなかった訳　off: AIを使えない訳
 * send・stop・openSelf: 送る・中止する・自分の欄を開く　label・note・extra: 送るボタンの文、欄の上の知らせ、並べるボタン
 */
export function actBox({ s, rules, sid, log, me = null, busy, error = '', off = null, blocked = false, send, stop, openSelf, label = '行動する', note = null, extra = null }) {
  const { pc } = s;
  // 聞き返されたり、できないと言われたりしたら、書いた文を直して送り直せるように、1度だけ欄に戻す
  const last = me ? log.findLast((e) => e.pid === me) : log.at(-1);
  if (!busy && ['ooc', 'refuse'].includes(last?.type) && draftOf(sid).asked !== last.at) {
    giveBack(sid, last.action);
    keepDraft(sid, { asked: last.at, given: last.action });
  }
  const name = (n) => nameNow(n.def, log, me);
  const here = presentNpcs(s).filter((n) => !n.rt.tamed);
  const someone = here.find((n) => n.def.kind === 'npc');
  const foes = here.filter((n) => n.rt.attitude === 'hostile');
  const wary = foes.length ? here.filter((n) => n.def.kind === 'monster' && !foes.includes(n)) : []; // 戦いに加わっていないだけの魔物も、数に入れておけるように出す
  // 続けてすることを1回にまとめて書けると、例で伝える
  const hint = `あなたの行動を書く（例：${foes.length ? `身を守りながら、${name(foes[0])}の隙をさぐる` : `${someone ? `${name(someone)}に話を聞いてから` : '周りをよく調べてから'}、次の場所へ向かう`}）`;
  const first = !log.some((e) => e.type === 'action');
  const ta = writeArea(sid, hint, () => { if (!busy) send(); });
  const chips = hints(rules, s, log, me);
  const list = chips.map((x) => x.text ?? x).join('\n');
  const marks = (pc.state.marks ?? []).filter((m) => (m.mods?.roll ?? 0) < 0).map((m) => markText(m).split('（')[0]);
  const danger = peril(rules, s);
  return h('div', { class: 'act-box writing', 'data-error': error ? '' : null },
    moreButton(),
    danger ? h('p', { class: 'peril' }, danger.match(/[^。]+。?/g).map((x) => h('span', {}, x))) : null,
    note,
    h('div', { class: 'act-top' }, h('label', { for: 'act', class: 'act-label' }, `${pc.name || 'あなた'}の行動`), selfChip(rules, pc, openSelf)),
    foes.length || marks.length ? h('p', { class: 'fight-line' }, marks.map((x) => h('span', {}, x)),
      [...foes, ...wary].map((n) => h('span', {}, h('b', {}, name(n)), ` ${foes.includes(n) ? hurt(n.rt, n.def) : attitudeName(n.def, n.rt.attitude)}`))) : null,
    ta,
    h('div', { class: 'filters quick', 'data-all': unfolded === list ? '' : null }, chips.map((x) => {
      const text = x.text ?? x;
      return h('button', { type: 'button', class: `filter${x.go ? ' go' : ''}`, onclick: () => writeIn(sid, text) }, x.label ?? text);
    }), h('button', { type: 'button', class: 'filter rest', hidden: true, onclick: (ev) => { unfolded = list; ev.target.parentElement.dataset.all = ''; keepingEnd(() => { open(true); fitBox(); }); } }, 'ほかの候補')),
    h('div', { class: 'row-actions send' },
      h('button', { type: 'button', class: 'btn primary', id: 'btn-act', disabled: busy || blocked, onclick: send }, busy ? '進行中…' : label),
      busy ? h('button', { type: 'button', class: 'btn stop', onclick: stop }, '中止') : extra,
      h('span', { class: 'hint keys' }, 'Ctrl+Enter でも送れます')),
    first && !off && !busy ? h('p', { class: 'hint more' }, '候補にないことをしてもかまいません。続けてすることは、1回にまとめて書けます。') : null,
    off ? h('p', { class: 'hint' }, off) : null,
    error ? h('p', { class: 'status error' }, error) : null);
}

/** 欄を、中の文に合わせて伸ばす。 */
function grow(ta) {
  ta.style.height = '';
  if (ta.scrollHeight > ta.clientHeight) ta.style.height = `${Math.min(ta.scrollHeight + 2, innerHeight * 0.35)}px`;
}

// ---------- 畳む・広げる ----------

let touched = false; // 本人が欄に触れているか（描き直しをまたいで覚える）
let quiet = false;   // 描き直しのためにフォーカスを戻している間は、触れたことにしない
let pressing = false; // 欄の上で、指やマウスのボタンを押している途中か
let full = 0;        // 広げたときの欄の高さ
let low = 0;         // 畳んで、候補を1段出したときの欄の高さ
let ended = false;   // 物語の終わりが、欄の上に見えていたか
let unfolded = null; // 「ほかの候補」で開いた候補の並び。並びが変わったら、また畳む
const boxNow = () => $('.act-box.writing:not(.shut, .talking)'); // 卓で、番でないので閉じているときと、相談を書いているときは、畳まない
const endSeen = () => { const box = boxNow(); return !!box && lastOne()?.end <= innerHeight - box.offsetHeight + 8; };

/** 欄の高さが変わっても、見えていた物語の終わりが欄の裏に隠れないようにする。 */
function keepingEnd(change, seen = endSeen()) {
  change();
  if (seen && !endSeen()) showEnd();
}
/** 物語の終わりが、欄のすぐ上に来るように動かす。 */
export function showEnd() {
  const box = boxNow();
  const last = lastOne();
  if (box && last) scrollBy({ top: last.end - innerHeight + (box.classList.contains('slim') ? full : box.offsetHeight) + 12, behavior: 'instant' });
}

function open(on) {
  if (touched === on) return;
  keepingEnd(() => { touched = on; foldBox(); }, on && endSeen());
}
/** 送ったあとは、結果を読めるように畳んでよいことにする。 */
export function letGo() { touched = false; unfolded = null; }
/** 画面の動きに合わせて畳む・広げる（ページを開いている間、1回だけ張る）。欄の外を押すか、外へフォーカスが移ったら、触れていないことにする。 */
export function watchBox() {
  window.addEventListener('scroll', foldBox, { passive: true });
  window.addEventListener('resize', () => { if (touched) keepingEnd(fitBox, ended); else fitBox(); }); // 文字盤が出て画面が縮んでも、書きながら読めるようにする
  for (const type of ['pointerdown', 'focusin']) document.addEventListener(type, (ev) => { if (!ev.target.closest?.('.act-box')) open(false); });
}
/** 本人が触れたことにせずに、欄へフォーカスを戻す。 */
export function refocus(el, from = el.value.length, to = from) {
  quiet = true;
  el.focus({ preventScroll: true });
  if (typeof from === 'number') el.setSelectionRange?.(from, to);
  quiet = false;
}

/** 最後の記録と、その文の終わる高さ（畳んである「判定の記録」は数えない）。 */
function lastOne() {
  const seen = (x) => x.getClientRects().length > 0;
  const el = [...($('#log')?.children ?? [])].reverse().find((x) => seen(x) && !x.matches('details'));
  if (!el) return null;
  const tail = [...el.children].reverse().find((x) => seen(x) && !x.matches('.record')) ?? el;
  return { el, top: el.getBoundingClientRect().top, end: tail.getBoundingClientRect().bottom };
}

/** 描き直したあとに呼ぶ。欄の高さと、2段に入る分の候補を決めてから、畳むかを見る。 */
export function fitBox() {
  const box = boxNow();
  if (!box) {
    full = 0;
    const other = $('.play-main > .act-box');
    other?.parentElement.style.setProperty('--act-h', `${other.offsetHeight}px`);
    return;
  }
  box.classList.remove('slim', 'chips');
  $('.act-more', box).hidden = true;
  grow($('#act', box));
  fitChips($('.quick', box), innerHeight < 560 ? 1 : 2);
  full = box.offsetHeight;
  box.classList.add('slim', 'chips');
  low = box.offsetHeight;
  box.classList.remove('slim', 'chips');
  box.parentElement.style.setProperty('--act-h', `${full}px`); // 最後の記録の高さの下限に使う（play.css）
  foldBox();
}

/** 候補を rows 段までにする。あふれたら、最後の段の終わりに「ほかの候補」を置く。 */
function fitChips(quick, rows) {
  const rest = quick && $('.rest', quick);
  if (!rest) return; // 対決の欄の候補は少ないので、いつも全部見せる
  const chips = [...quick.querySelectorAll('.filter:not(.rest)')];
  for (const c of chips) c.hidden = false;
  rest.hidden = true;
  if ('all' in quick.dataset) return;
  const line = (el) => new Set(chips.filter((c) => !c.hidden && c.offsetTop <= el.offsetTop).map((c) => c.offsetTop).concat(el.offsetTop)).size;
  if (line(chips.at(-1)) <= rows) return;
  rest.hidden = false;
  for (const c of [...chips].reverse()) { if (line(rest) <= rows) break; c.hidden = true; }
}

/** 最後の描写が、広げた欄の上に収まっていなければ、1行に畳む（触れている間は広げておく）。スクロールのたびに呼ぶ。 */
export function foldBox() {
  const box = boxNow();
  const last = lastOne();
  if (!box || !last || !full) return;
  const bottom = scrollY + innerHeight >= document.documentElement.scrollHeight - 4;
  const slim = !bottom && last.end > innerHeight - full + 8 && !touched && !('error' in box.dataset);
  const read = last.end <= innerHeight - low + 8; // 終わりまで見えている
  const ta = $('#act', box);
  ta.placeholder = slim ? '行動を書く' : ta.dataset.hint;
  if (slim !== box.classList.contains('slim')) { box.classList.toggle('slim', slim); if (!slim) grow(ta); }
  box.classList.toggle('chips', slim && read);
  const more = $('.act-more', box);
  more.hidden = !slim || read;
  more.textContent = last.top > innerHeight - low ? 'いまの場面へ ↓' : '続きを読む ↓';
  $('#log').style.paddingBottom = slim ? `${28 + full - box.offsetHeight}px` : ''; // 畳んだ分だけページが縮んで、読んでいる所がずれるのを防ぐ
  ended = endSeen();
}

/** 続きを読む：ひと画面分に少し足りないだけ進める。いまの場面より前を読んでいたら、いまの場面の頭へ移る。 */
function readOn() {
  const box = boxNow();
  const last = lastOne();
  if (last.top > innerHeight - box.offsetHeight) { bringTo(last.el); return; }
  const page = box.getBoundingClientRect().top - ($('.bar')?.offsetHeight ?? 0) - 70;
  scrollBy({ top: Math.min(page, last.end - innerHeight + full + 12), behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
}
