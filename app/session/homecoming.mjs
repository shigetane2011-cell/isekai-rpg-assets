// 冒険が終わったあと。持ち物・お金・失くした品・解けた呪いを登録票に戻し、冒険の記録と成長ポイントを残す。
// 持ち物と、機械が書ける分の記録は、終わった時点で自動で登録票に入れる。AIにまとめてもらうのは、押されたときだけ。
// まとめが返ったら、成長ポイントと記録をその場で登録票に入れる。本人が手直しした記録と、消した記録だけは、入れ替えてよいかを聞く。
import { h, $, waitLine, askLeave, bringTo, inView } from '../dom.mjs';
import { rulesFor, isParty } from '../../engine/resolve.mjs';
import { bringHome, receiveGrowth } from '../../engine/gear.mjs';
import { validateCharacter, checkAs } from '../../engine/points.mjs';
import { draftRecord, cleanRecord, keepRecord, closeThreads, reopenThreads, lineOf } from '../../engine/chronicle.mjs';
import { recordView, recordEditor, draftOf, applyDraft } from '../chronicle.mjs';
import { buildWrapPrompt, growthBonus, oldThreads } from './prompts.mjs';

/** 本人が手直しした記録か。まとめたときのままなら、edited と wrappedAt が同じになる。 */
const byHand = (r) => !!r?.edited && r.edited !== r.wrappedAt;

/**
 * 終わった冒険1つ分の後始末。env は画面側の値と操作：
 *   store, gm(), data, sid, s(), rules(), log(), growth()（反映済みの成長ポイント。まだなら undefined）, markGrowth(points), markHome(), render()
 *   here()：この冒険の画面をまだ開いているか, away(text, 失敗か)：ほかの画面へ移ったあとで済んだとき（できなかったとき）の知らせ
 *   writeEnding()：最後の場面がまだないときに、書いてもらう操作（書けないときは null）
 *   押したときの行き先：toSheet(id, tab), newHero(), nextStory(character, record), back()
 */
export function createHome(env) {
  // wrap：まとめ { busy, since, ctl } → { record, points, bonus, reason, closed } → 入れ終えたら kept（この回でポイントをもらえば paid、入れ替えを聞いていれば ask）が付く。edit：手直し中の文
  const H = { phase: 'idle', ch: null, error: '', wrap: null, edit: null, editError: '', open: false };
  const record = () => H.ch?.chronicle?.find((r) => r.sid === env.sid) ?? null;
  const paidOut = () => env.growth() ?? H.ch?.history?.find((x) => x.sid === env.sid)?.points;
  const itemName = (id) => env.rules().equipment.get(id)?.name ?? env.s().scenario.items?.find((x) => x.id === id)?.name ?? id;
  const gone = () => !!H.ch?.forgotten?.includes(env.sid);
  /** いまの冒険の中身。卓では待っているあいだに入れ替わるので、始めに1度だけ取って使う。 */
  const now = () => { const s = env.s(); const log = env.log(); return { s, log, me: isParty(s) ? s.actor : null }; };
  /** 機械が書ける分の記録。 */
  const draft = ({ s, log, me }, ch) => draftRecord(s, log, { sid: env.sid, me, ch, at: log.at(-1)?.at ?? new Date().toISOString() });
  /** 最後の場面が、登録票の記録を作ったあとで書かれたか（頼み直したとき・前の版で終わった冒険を書き直したとき）。 */
  const late = (s, had) => !!had && !!s.ending?.told && !had.scene && !(isParty(s) && s.left?.[s.actor] !== undefined);
  const findCh = async (id) => (await env.store.characters.list()).find((c) => c.id === id) ?? null;

  /** 登録票に戻す。何度呼んでも、同じ冒険からは1回しか入らない。 */
  async function settle() {
    if (!['idle', 'error'].includes(H.phase)) return;
    const at = now();
    const { s } = at;
    if (!s.pc.id) { H.phase = 'sample'; env.render(); return; }
    H.phase = 'busy';
    H.error = '';
    env.render();
    try {
      let ch = await findCh(s.pc.id);
      if (!ch) { H.phase = 'gone'; env.render(); env.markHome?.(); return; } // 戻す先がもうないので、卓を立てた人を待たせない
      const back = bringHome(rulesFor(env.data, s.world, null), ch, s.pc, s.pc.state.trip ?? env.sid, { nameOf: itemName, world: s.world, scenarioId: lineOf(s).scenarioId, title: s.scenario.title });
      const had = ch.chronicle?.find((r) => r.sid === env.sid);
      if (back) ch = back.ch;
      // 途中で抜けて戻った人は、2度目に帰ったときに、記録も書き足す
      const again = back && had;
      if (!had || (again && had.auto)) ch = keepRecord(ch, { ...draft(at, ch), gains: [...(had?.gains ?? []), ...(back?.changes ?? [])] });
      else if (again) { // 抜けたときにまとめてもらってある。続きの分は、もう一度まとめてもらうまで more を付けておく
        const { ending, place, route, scene } = draft(at, ch);
        ch = keepRecord(ch, { ...had, ending, place, route, ...(scene ? { scene } : {}), more: true, gains: [...(had.gains ?? []), ...back.changes] });
      } else if (late(s, had)) { // 終わり方だけが、あとから決まった
        const { ending, ...rest } = draft(at, ch);
        ch = keepRecord(ch, had.auto ? { ...rest, ending, gains: had.gains ?? [] } : { ...had, ending, scene: true, more: had.more ?? 'ending' });
      }
      if (back || late(s, had) || (!had && !ch.forgotten?.includes(env.sid))) await env.store.characters.save(ch);
      H.ch = ch;
      await env.markHome?.();
      H.phase = 'done';
    } catch (e) {
      Object.assign(H, { phase: 'error', error: e.message ?? e.code ?? String(e) });
    }
    env.render();
  }

  /** 最後の場面があとから書かれていれば、登録票の記録にも入れる。 */
  const renew = () => { if (H.phase !== 'done' || H.wrap?.busy || H.wrap?.saving || !late(env.s(), record())) return; H.phase = 'idle'; settle(); };

  /** AIに、成長ポイントと記録をまとめてもらい、登録票に入れる。 */
  async function wrapUp() {
    const at = now();
    const { s, log } = at;
    const before = H.wrap?.record ? H.wrap : null;
    const ctl = new AbortController();
    H.wrap = { busy: true, since: Date.now(), ctl };
    env.render();
    try {
      H.ch = (await findCh(s.pc.id)) ?? H.ch; // 登録票のほうで手直しされているかもしれない
      const from = reopenThreads(H.ch, before?.closed); // まとめ直すときは、さっき片づいたことにした約束も、もう一度見てもらう
      const had = record();
      const base = { ...draft(at, from), ...(had ? { gains: had.gains } : {}) };
      const old = oldThreads(s, from);
      const raw = await env.gm().json(buildWrapPrompt(env.rules(), s, log, base, from), { tier: 'default', signal: ctl.signal });
      if (!raw || typeof raw !== 'object') throw new Error('返ってきた内容を読み取れませんでした。もう一度押してください。');
      const bonus = growthBonus(env.rules(), s.pc);
      const max = env.rules().core.growth.perSessionMax;
      H.wrap = {
        points: Math.max(0, Math.min(max, Math.round(Number(raw.points) || 0))) + bonus, bonus, reason: String(raw.reason ?? '').slice(0, 300),
        record: cleanRecord(raw, base), reopen: before?.closed,
        closed: (Array.isArray(raw.closed) ? raw.closed : []).map((n) => old[Number(n) - 1]?.text).filter(Boolean),
      };
    } catch (e) {
      H.wrap = { ...before, error: e.message ?? String(e), stopped: ctl.signal.aborted };
      env.render();
      if (!env.here()) env.away(`『${s.scenario.title}』を、まとめられませんでした。もう一度開いて、頼み直してください。`, true);
      return;
    }
    await keep(s);
  }

  /**
   * まとめを登録票に入れる。成長ポイントは、1つの冒険から1回だけ。
   * 本人が手直しした記録・消した記録があるときは、記録は入れずに残しておき（w.ask）、swap で選んでもらう。
   */
  async function keep(s = env.s(), swap = false) {
    const w = H.wrap;
    if (w.saving) return;
    Object.assign(w, { saving: true, error: '' });
    env.render();
    try {
      let ch = await findCh(s.pc.id);
      if (!ch) throw new Error('登録票に元のキャラクターが見つかりません。');
      const had = ch.chronicle?.find((r) => r.sid === env.sid);
      const paid = env.growth() === undefined && !(ch.history ?? []).some((x) => x.sid === env.sid);
      if (paid) {
        w.repaid = receiveGrowth(ch, w.points);
        ch.history = [...(ch.history ?? []), { sid: env.sid, scenario: s.scenario.title, ending: s.ending?.title, points: w.points, reason: w.reason, at: new Date().toISOString() }];
      }
      ch = closeThreads(reopenThreads(ch, w.reopen), w.closed);
      const ask = !swap && (byHand(had) || !!ch.forgotten?.includes(env.sid));
      if (!ask) {
        const { forgotten, ...rest } = ch;
        const left = (forgotten ?? []).filter((x) => x !== env.sid);
        const at = new Date().toISOString();
        ch = keepRecord({ ...rest, ...(left.length ? { forgotten: left } : {}) }, { ...w.record, edited: at, wrappedAt: at });
      }
      await env.store.characters.save(ch);
      H.ch = ch;
      delete w.reopen;
      Object.assign(w, { saving: false, kept: true, ask, paid });
      H.open = true;
      if (paid) await env.markGrowth(w.points);
      if (!env.here()) env.away(paid ? `「${ch.name || '名前なし'}」の冒険をまとめました。成長ポイントを${w.points}もらいました。` : `「${ch.name || '名前なし'}」の冒険をまとめ直しました。`);
    } catch (e) {
      Object.assign(w, { saving: false, error: `登録票に入れられませんでした。もう一度押してください。（${e.message ?? e.code}）` });
      if (!env.here()) env.away(`『${s.scenario.title}』のまとめを、登録票に入れられませんでした。もう一度開いて、頼み直してください。`, true);
    }
    env.render();
    if (env.here()) show('#growth-done');
  }

  /** まとめたものを入れずに、いまの記録を残す。まとめ直しの勧め（more）も、もう出さない。 */
  async function keepMine() {
    const w = H.wrap;
    if (w.saving) return;
    if (record()?.more) {
      Object.assign(w, { saving: true, error: '' });
      env.render();
      try {
        const ch = await findCh(H.ch.id);
        const { more: _m, ...had } = ch?.chronicle?.find((x) => x.sid === env.sid) ?? {};
        if (!had.sid) throw new Error('登録票に、この冒険の記録が見つかりません。');
        H.ch = keepRecord(ch, { ...had, ...(env.s().ending?.told ? { scene: true } : {}), edited: new Date().toISOString() });
        await env.store.characters.save(H.ch);
      } catch (e) {
        Object.assign(w, { saving: false, error: `登録票に残せませんでした。もう一度押してください。（${e.message ?? e.code}）` });
        env.render();
        return;
      }
    }
    Object.assign(w, { saving: false, ask: false });
    env.render();
    show('#growth-done');
  }

  /** 手直しした記録を登録票に入れる。できなければ false。 */
  async function saveEdit() {
    try {
      const ch = await findCh(H.ch.id);
      const r = ch?.chronicle?.find((x) => x.sid === env.sid);
      if (!r) throw new Error('登録票に、この冒険の記録が見つかりません。');
      const next = keepRecord(ch, { ...applyDraft(r, H.edit), edited: new Date().toISOString() });
      await env.store.characters.save(next);
      Object.assign(H, { ch: next, edit: null, editError: '', open: true });
      return true;
    } catch (e) {
      H.editError = `保存できませんでした。もう一度押してください。（${e.message ?? e.code}）`;
      return false;
    } finally { env.render(); show('#kept-record'); }
  }

  /** 押した結果の頭が画面の外なら、見える所まで送る。 */
  const show = (sel) => { const el = $(`.act-box.end ${sel}`); if (el && !inView(el)) bringTo(el); };

  // ---------- 画面 ----------

  const btn = (text, onclick, attrs = {}) => h('button', { type: 'button', class: 'btn', onclick, ...attrs }, text);
  const row = (...xs) => h('div', { class: 'row-actions' }, xs);
  const back = () => btn('冒険の一覧に戻る', env.back, { id: 'btn-back' });
  /** 登録票に残っているポイント。 */
  const unspent = () => validateCharacter(rulesFor(env.data, env.s().world, null), H.ch, checkAs(H.ch)).breakdown.unspent;

  function luggage() {
    const gains = record()?.gains ?? [];
    return h('p', { id: 'brought-home' }, gains.length ? `持ち物とお金を登録票に入れました。${gains.join('。')}。` : gone() ? '持ち物とお金は、もう登録票に入れてあります。' : '持ち物とお金は、出発したときのままです。');
  }

  /** もらった成長ポイント。 */
  function growthLine(points, w) {
    const debt = H.ch?.pointsDebt;
    const reason = H.ch?.history?.find((x) => x.sid === env.sid)?.reason; // まとめ直しても、もらったときの理由のまま
    return h('div', { id: 'growth-done' },
      h('p', { class: 'growth' }, '成長ポイントを', h('b', { class: 'num' }, points), 'もらいました', w?.paid && w.bonus ? h('span', { class: 'meta' }, `　経験加速の+${w.bonus}を含む`) : null),
      reason ? h('p', {}, reason) : null,
      w?.repaid ? h('p', { class: 'hint' }, `呪いが解けて欠点がなくなったので、その欠点で受け取っていたポイントを、これからの成長ポイントで返していきます。今回は${w.repaid === points ? `${points}すべて` : w.repaid}がそこへ回りました${debt ? `（あと${debt}）` : '（これで返し終わりました）'}。`) : null);
  }

  /** まとめたあとに進む先。main は、ポイントを使うボタンを青にするか。 */
  function nextSteps(points, w, main) {
    const left = unspent();
    const gain = w?.paid ? points - (w.repaid ?? 0) : 0;
    const r = record();
    return [
      row(btn(left <= 0 ? '登録票を開く' : gain > 0 && gain < left ? `ポイントを使う（+${gain}で、残り${left}）` : `ポイントを使う（残り${left}）`,
        () => env.toSheet(H.ch.id, left > 0 ? 'skills' : 'records'), { class: `btn${main && left > 0 ? ' primary' : ''}`, id: 'btn-to-sheet' })),
      row(r ? btn('記録を手直しする', () => { H.edit = draftOf(r); env.render(); show('#kept-record'); }, { id: 'btn-wrap-edit' }) : null,
        r ? btn('この続きの話を作る', () => env.nextStory(H.ch, r), { id: 'btn-next-story' }) : null, back())];
  }

  /** 登録票に入った記録。手直しとまとめ直しは、ここからする。 */
  function keptRecord() {
    const r = record();
    if (H.edit) {
      return h('div', { class: 'wrap-up', id: 'kept-record' }, h('h3', {}, '冒険の記録を手直しする'), recordEditor(H.edit, 'wrap'),
        H.editError ? h('p', { class: 'status error' }, H.editError) : null,
        row(btn('手直しを保存する', saveEdit, { class: 'btn primary', id: 'btn-edit-save' }), btn('手直しをやめる', () => { Object.assign(H, { edit: null, editError: '' }); env.render(); show('#kept-record'); }, { id: 'btn-edit-cancel' })));
    }
    if (!r) return h('p', { class: 'hint', id: 'kept-record' }, 'この冒険の記録は、登録票から消してあります。');
    const fold = h('details', { open: H.open, id: 'kept-record' }, h('summary', {}, '登録票に入れた冒険の記録'), h('div', { class: 'wrap-up' }, recordView(r),
      h('p', { class: 'hint' }, '次の冒険では、GMがこの記録を読んで続きを進めます。'),
      env.gm()?.available ? row(btn('まとめ直してもらう', wrapUp, { class: 'btn small', id: 'btn-rewrap' })) : null));
    fold.addEventListener('toggle', () => { H.open = fold.open; });
    return fold;
  }

  /** まとめたものの、手直しした（消した）記録があるので、入れずに待っている。 */
  function askSwap(w) {
    return h('div', { class: 'wrap-up', id: 'ask-swap' },
      h('p', {}, gone() ? 'この冒険の記録は、登録票から消してあります。まとめた記録を入れ直しますか。' : 'この冒険の記録は、手直ししてあります。まとめた記録に置き換えますか。置き換えると、手直しした文は消えます。'),
      h('h3', {}, 'まとめた記録'), recordView(w.record),
      row(btn(gone() ? '記録を入れ直す' : 'この記録に置き換える', () => keep(env.s(), true), { id: 'btn-swap', disabled: !!w.saving }),
        btn(gone() ? '消したままにする' : 'いまの記録を残す', keepMine, { id: 'btn-keep-mine', disabled: !!w.saving })));
  }

  function afterHome() {
    const w = H.wrap;
    const points = paidOut();
    const r = record();
    if (w?.saving) return h('p', { class: 'hint' }, '登録票に入れています…');
    if (w?.busy) {
      return h('div', { class: 'wrap-up', id: 'wrapping' }, waitLine(w.since, '冒険をまとめています…'),
        h('p', { class: 'hint' }, '冒険の一覧に戻っても、まとめは続きます。終わると登録票に入ります。'), row(btn('中止', () => w.ctl.abort()), back()));
    }
    const error = w?.error ? h('p', { class: `status${w.stopped ? '' : ' error'}` }, w.error) : null;
    if (w?.record && !w.kept) return [luggage(), error, row(btn('まとめを登録票に入れる', () => keep(), { class: 'btn primary', id: 'btn-keep' }), back())]; // まとめは返ったが、保存できなかった
    if (points !== undefined && (w?.ask || (!r?.auto && !r?.more))) {
      return [growthLine(points, w), error, w?.ask ? askSwap(w) : null, H.edit ? null : nextSteps(points, w, !w?.ask), w?.ask ? null : keptRecord(), r ? null : luggage()]; // 記録があれば、持ち帰った物はそこに出ている
    }
    const write = env.s().ending?.pending ? env.writeEnding?.() : null;
    return [
      points !== undefined ? growthLine(points, w) : null, luggage(),
      env.gm()?.available ? [
        h('p', {}, write ? '最後の場面が、まだ書かれていません。先に書いてもらうと、成長ポイントと記録に、終わり方も入ります。'
          : r?.more === 'ending' ? 'いまの記録は、最後の場面ができる前にまとめたものです。もう一度まとめてもらうと、書かれた結末に合わせて直ります。'
          : r?.more ? 'いまの記録は、途中で別れたときのものです。もう一度まとめてもらうと、戻ってからの出来事と結末も入ります。'
          : `GMに冒険をまとめてもらうと、${points === undefined ? '成長ポイントがもらえ、' : ''}出来事・人との関係・残った約束が次の冒険へ引き継がれます。`),
        error, row(write ? btn('最後の場面を書いてもらう', () => write(), { class: 'btn primary', id: 'btn-write-ending' }) : null, btn('この冒険をまとめてもらう', wrapUp, { class: `btn${write ? '' : ' primary'}`, id: 'btn-wrap' }), back())]
        : [h('p', { class: 'hint' }, `いまはGMのAIを使えないので、まとめてもらえません。${env.gm()?.reason ?? ''}あとでこの冒険を開き直しても、まとめてもらえます。`), row(btn('登録票を開く', () => env.toSheet(H.ch.id, 'records'), { id: 'btn-to-sheet' }), back())]];
  }

  function view() {
    if (H.phase === 'busy' || H.phase === 'idle') return h('p', { class: 'hint' }, '持ち物とお金を登録票に戻しています…');
    if (H.phase === 'sample') {
      return [h('p', {}, '見本のキャラクターで遊んだので、持ち物・成長ポイント・記録は残りません。自分のキャラクターを作ると、次の冒険へ引き継げます。'),
        row(btn('転生ガチャで自分の主人公を作る', env.newHero, { class: 'btn primary', id: 'btn-new-hero' }), back())];
    }
    if (H.phase === 'gone') return [h('p', { class: 'hint' }, '登録票からこのキャラクターが消されているので、持ち物や記録は残せません。'), row(back())];
    if (H.phase === 'error') return [h('p', { class: 'status error' }, `持ち物を登録票に戻せませんでした：${H.error}`), row(btn('もう一度試す', settle, { class: 'btn primary' }), back())];
    return afterHome();
  }

  return {
    settle, renew, view, get phase() { return H.phase; },
    /** 登録票への持ち帰りが済み、待っているものも書きかけもない。 */
    get done() { return H.phase === 'done' && !H.wrap?.busy && !this.editing; },
    /** AIにまとめてもらっている（登録票に入れている）最中か。 */
    get wrapping() { return !!(H.wrap?.busy || H.wrap?.saving); },
    /** 記録の手直しを始めていて、まだ保存していないか。 */
    get editing() { return !!H.edit && JSON.stringify(H.edit) !== JSON.stringify(draftOf(record() ?? {})); },
    /** 手直しの途中で離れようとしたとき。離れてよければ true。 */
    leave: (next) => askLeave({ name: '冒険の記録', lost: ['記録の手直し'], next, save: saveEdit }),
  };
}
