// 行動を書く欄。1人用と複数人の卓で共通（対決の欄は clash-view.mjs）。
//   書きかけは、冒険ごとに端末へ取っておく。読み込み直しても、GMに聞き返されても、書いた文は消えない。
//   最後の描写が画面に入りきらない間は1行に畳み、「続きがあります ↓」を出す。欄に触れるか、下まで読むと広がる。
import { h, $, bringTo } from '../dom.mjs';
import { derivedValues } from '../../engine/points.mjs';
import { presentNpcs, exitsOf, isParty, partyOf } from '../../engine/resolve.mjs';
import { powersOf } from '../../engine/powers.mjs';
import { hurt, markText } from './outcome.mjs';

// ---------- 書きかけ ----------
// { text: 欄の文, asked: 文を戻し終えた聞き返しの時刻, sent: GMに渡して、まだ記録になっていない行動 { text, n: 送ったときの記録の数 }, aside: 対決が始まって解決しなかったので、文を戻し終えた行動のid }

const KEY = (sid) => `isekai-trpg.draft.${sid}`;
let draft = { sid: null };
export function draftOf(sid) {
  if (draft.sid !== sid) {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(KEY(sid)) ?? 'null'); } catch { /* 読めなければ、書きかけはないものとする */ }
    draft = { text: '', asked: null, sent: null, aside: null, ...saved, sid };
  }
  return draft;
}
export function keepDraft(sid, patch) {
  const { sid: _sid, ...rest } = Object.assign(draftOf(sid), patch);
  try {
    if (rest.text || rest.asked || rest.sent || rest.aside) localStorage.setItem(KEY(sid), JSON.stringify(rest)); else localStorage.removeItem(KEY(sid));
  } catch { /* 保存できない端末では、開いている間だけ覚えておく */ }
}
export function dropDraft(sid) { keepDraft(sid, { text: '', asked: null, sent: null, aside: null }); }

/** 描き直す前に、欄の中身を控える（ほかの処理が欄を書き換えたり空にしたりした分も、ここで拾う）。 */
export function noteDraft() {
  const a = $('#act[data-draft]');
  if (a && a.value !== draftOf(a.dataset.draft).text) keepDraft(a.dataset.draft, { text: a.value });
}

/** 前の文を残したまま、後ろに足す。文が切れていなければ「。」でつなぐ。 */
const add = (a, b) => { const s = a.trimEnd(); return s ? `${s}${/[。、！？!?…」』）)]$/.test(s) ? '' : '。'}${b}` : b; };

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

/** いまの場面でとれそうな行動。先頭は行き先（2人以上の卓では、一行の全員が移る）。戦いの最中は、攻撃・守り・離れる・手当て。押しても欄に入るだけで、送らない。text は欄に入れる文、label は札の文（違うときだけ）。 */
function hints(rules, s) {
  const { pc } = s;
  const d = derivedValues(rules, pc);
  const here = presentNpcs(s);
  const foes = here.filter((n) => n.rt.attitude === 'hostile' && !n.rt.tamed);
  const exits = exitsOf(s).filter((x) => x.open).map((x) => x.label);
  const all = isParty(s) && partyOf(s).length > 1 ? 'みんなで' : '';
  const powers = powersOf(rules, pc).filter((p) => p.left !== 0 && p.eff.target !== 'defeated').slice(0, 2).map((p) => `「${p.name}」を使って、`);
  const care = careOf(rules, pc, d, foes.length > 0);
  if (foes.length) {
    return [...foes.slice(0, 2).map((n) => `${n.def.name}を攻撃する`), '身を守る', ...exits.slice(0, 1).map((x) => ({ text: `離れる（${x}）`, label: `${all}離れる（${x}）` })), ...care.slice(0, 1).map((x) => ({ text: x, label: '手当てする' })), ...powers];
  }
  const people = here.filter((n) => n.def.kind === 'npc').slice(0, 2).map((n) => `${n.def.name}に話しかける`);
  const tired = pc.state.hp < d.hp || pc.state.mp < d.mp;
  return [...exits.slice(0, 3).map((x) => ({ text: x, label: all + x, go: true })), '周りをよく調べる', ...people, ...care, ...(tired ? ['少し休む'] : []), ...powers];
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

/** 行動を書く欄 ta と、そこへ候補の文を入れる put(text)。書きかけを覚え、触れると広がる。対決の伏せて書く欄（clash-view.mjs）と共通。 */
export function writeArea(sid, hint, send, rows = 2) {
  const ta = h('textarea', { id: 'act', rows, maxlength: 600, 'data-draft': sid, 'data-hint': hint, placeholder: hint });
  ta.value = draftOf(sid).text;
  ta.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) { ev.preventDefault(); send(); } });
  // 押している途中で広げると、指の下に送るボタンが来て押し間違える。離してから広げる
  ta.addEventListener('pointerdown', () => { pressing = true; });
  ta.addEventListener('click', () => { pressing = false; open(true); });
  ta.addEventListener('focus', () => { if (!quiet) setTimeout(() => { if (!pressing && document.activeElement === ta) open(true); }); });
  ta.addEventListener('input', () => { keepDraft(sid, { text: ta.value }); open(true); grow(ta); });
  const put = (text) => { ta.value = add(ta.value.trim() === text ? '' : ta.value, text); keepDraft(sid, { text: ta.value }); open(true); grow(ta); ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); };
  return { ta, put };
}

/** 畳んでいる間に出す「続きがあります ↓」。foldBox が出し入れする。 */
export const moreButton = () => h('button', { type: 'button', class: 'act-more', hidden: true, onclick: readOn }, '続きがあります ↓');

/** 狭い画面で、押すと自分の欄が開くHPの札。 */
export function selfChip(rules, pc, openSelf) {
  const d = derivedValues(rules, pc);
  return h('button', { type: 'button', class: 'mini-status', id: 'btn-self', 'aria-haspopup': 'dialog', onclick: openSelf },
    h('span', { class: `num${pc.state.hp <= d.hp / 3 ? ' low' : ''}` }, `HP ${pc.state.hp}/${d.hp}`), h('span', { class: 'num more' }, `MP ${pc.state.mp}/${d.mp}`), h('span', { class: 'meta more' }, '自分の欄'));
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
    keepDraft(sid, { asked: last.at });
  }
  const someone = presentNpcs(s).find((n) => n.def.kind === 'npc');
  const foes = presentNpcs(s).filter((n) => n.rt.attitude === 'hostile' && !n.rt.tamed);
  const hint = `あなたの行動を書く（例：${someone ? `${someone.def.name}に、気になっていることを尋ねる` : '周りに変わったところがないか調べる'}）`;
  const { ta, put } = writeArea(sid, hint, () => { if (!busy) send(); });
  const marks = [...(pc.state.hp <= 0 ? ['気力だけで立っている'] : []), ...(pc.state.marks ?? []).filter((m) => (m.mods?.roll ?? 0) < 0).map((m) => markText(m).split('（')[0])];
  return h('div', { class: 'act-box writing', 'data-error': error ? '' : null },
    moreButton(),
    note,
    h('div', { class: 'act-top' }, h('label', { for: 'act', class: 'act-label' }, `${pc.name || 'あなた'}の行動`), selfChip(rules, pc, openSelf)),
    foes.length || marks.length ? h('p', { class: 'fight-line' }, [...marks, ...foes.map((n) => `${n.def.name}は${hurt(n.rt, n.def)}`)].join('　')) : null,
    ta,
    h('div', { class: 'filters quick' }, hints(rules, s).map((x) => {
      const text = x.text ?? x;
      return h('button', { type: 'button', class: `filter${x.go ? ' go' : ''}`, onclick: () => put(text) }, x.label ?? text);
    })),
    h('div', { class: 'row-actions send' },
      h('button', { type: 'button', class: 'btn primary', id: 'btn-act', disabled: busy || blocked, onclick: send }, busy ? '進行中…' : label),
      busy ? h('button', { type: 'button', class: 'btn stop', onclick: stop }, '中止') : extra,
      h('span', { class: 'hint keys' }, 'Ctrl+Enter でも送れます')),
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
const boxNow = () => $('.act-box.writing:not(.shut, .talking)'); // 卓で、番でないので閉じているときと、相談を書いているときは、畳まない

function open(on) {
  if (touched === on) return;
  touched = on;
  const read = lastOne()?.end <= innerHeight - (boxNow()?.offsetHeight ?? 0);
  foldBox();
  const hidden = lastOne()?.end - innerHeight + full + 8;
  if (on && read && hidden > 0) scrollBy({ top: hidden, behavior: 'instant' }); // 読み終えた文の終わりが、広がった欄に隠れないようにする
}
/** 送ったあとは、結果を読めるように畳んでよいことにする。 */
export function letGo() { touched = false; }
/** 画面の動きに合わせて畳む・広げる（ページを開いている間、1回だけ張る）。欄の外を押すか、外へフォーカスが移ったら、触れていないことにする。 */
export function watchBox() {
  for (const type of ['scroll', 'resize']) window.addEventListener(type, foldBox, { passive: true });
  let tall = innerHeight;
  window.addEventListener('resize', () => { // 文字盤が出て画面が低くなったら、いままで見えていた話の終わりを、欄のすぐ上に出し直す
    const end = lastOne()?.end;
    const hidden = end - (innerHeight - (boxNow()?.offsetHeight ?? 0)) + 8;
    if (innerHeight < tall && end <= tall && hidden > 0 && document.activeElement?.id === 'act') scrollBy({ top: hidden, behavior: 'instant' });
    tall = innerHeight;
  }, { passive: true });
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
  box.classList.remove('slim');
  grow($('#act', box));
  const chips = [...box.querySelectorAll('.quick .filter')];
  for (const c of chips) c.hidden = false;
  const rows = [...new Set(chips.map((c) => c.offsetTop))];
  for (const c of chips.filter((x) => rows.indexOf(x.offsetTop) > 1)) c.hidden = true;
  full = box.offsetHeight;
  box.parentElement.style.setProperty('--act-h', `${full}px`); // 最後の記録の高さの下限に使う（play.css）
  foldBox();
}

/** 最後の描写が、広げた欄の上に収まっていなければ、1行に畳む（触れている間は広げておく）。それでも隠れていれば「続きがあります」を出す。スクロールのたびに呼ぶ。 */
export function foldBox() {
  const box = boxNow();
  const last = lastOne();
  if (!box || !last || !full) return;
  const bottom = scrollY + innerHeight >= document.documentElement.scrollHeight - 4;
  const slim = !bottom && last.end > innerHeight - full + 8 && !touched && !('error' in box.dataset);
  if (slim !== box.classList.contains('slim')) {
    box.classList.toggle('slim', slim);
    const ta = $('#act', box);
    ta.placeholder = slim ? '行動を書く' : ta.dataset.hint;
    if (!slim) grow(ta);
  }
  $('#log').style.paddingBottom = slim ? `${28 + full - box.offsetHeight}px` : ''; // 畳んだ分だけページが縮んで、読んでいる所がずれるのを防ぐ
  const btn = $('.act-more', box);
  btn.hidden = bottom || last.end <= innerHeight - box.offsetHeight + 8;
  btn.textContent = last.top > innerHeight - box.offsetHeight ? 'いまの場面へ ↓' : '続きがあります ↓';
}

/** 続きを読む：ひと画面分に少し足りないだけ進める。いまの場面より前を読んでいたら、いまの場面の頭へ移る。 */
function readOn() {
  const box = boxNow();
  const last = lastOne();
  if (last.top > innerHeight - box.offsetHeight) { bringTo(last.el); return; }
  const page = box.getBoundingClientRect().top - ($('.bar')?.offsetHeight ?? 0) - 70;
  scrollBy({ top: Math.min(page, last.end - innerHeight + full + 12), behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
}
