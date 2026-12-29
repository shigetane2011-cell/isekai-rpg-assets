// 冒険の一覧と、始める前の画面。
import { h, twoStepButton } from '../dom.mjs';
import { makerSeen } from '../adapters/store.mjs';
import { incidentsOf, incidentIdsOf } from '../../engine/incident.mjs';
import { thumbImg, characterArt } from '../art.mjs';
import { renderTables } from './room.mjs';

const DEFAULT_WORLD = 'astra';

/**
 * 冒険の一覧と、始める前の画面。st は画面の状態（main.mjs の st）、act は操作：
 *   pickCharacter(i), pickScenario(id), openSession(id), removeSession(id), startSession(), startTable(), enterTable(sid)
 */
export function renderLobby(st, act) {
  const charIssues = (i) => st.issues.get(i) ?? [];
  const resume = st.sessions.length
    ? st.sessions.map((x) => h('div', { class: 'lib-item' },
      h('div', { class: 'who' }, h('b', {}, `${x.pcName || '名前なし'} ／ ${x.scenarioTitle}`),
        h('span', {}, `${x.status === 'ended' ? `終了：${x.ending ?? ''}` : x.status === 'down' ? '倒れたまま' : '進行中'} ／ ${x.updatedAt ? new Date(x.updatedAt).toLocaleString('ja-JP', { dateStyle: 'short', timeStyle: 'short' }) : ''}`)),
      h('div', { class: 'row-actions' },
        h('button', { type: 'button', class: 'btn small', onclick: () => act.openSession(x.id) }, '開く'),
        twoStepButton('削除', '本当に削除', () => act.removeSession(x.id)))))
    : [h('p', { class: 'empty' }, 'まだ冒険の記録はありません。')];

  const chars = st.characters.map((ch, i) => {
    const issues = charIssues(i);
    const radio = h('input', { type: 'radio', name: 'pick-char', id: `pc-${i}`, checked: st.pickChar === i });
    radio.addEventListener('change', () => act.pickCharacter(i));
    const world = st.worlds.get(ch.worldId ?? DEFAULT_WORLD);
    return h('label', { class: `pick${st.pickChar === i ? ' selected' : ''}`, for: `pc-${i}` },
      thumbImg(characterArt(ch, world)),
      h('span', { class: 'pick-title' }, radio, ch.name || '名前なし', ch._sample ? h('span', { class: 'meta' }, '見本') : null),
      h('span', { class: 'meta' }, `世界：${world?.title ?? ch.worldId ?? '不明'}${ch.worldId ? '' : '（未設定のためアストラとして扱う）'}`),
      ch.chronicle?.length ? h('span', { class: 'meta' }, `冒険${ch.chronicle.length}回。前回は「${ch.chronicle.at(-1).title}」`) : null,
      h('span', { class: 'pick-desc' }, (ch.concept || '').slice(0, 60)),
      issues.length ? h('span', { class: 'pick-warn' }, `${issues[0]}${issues.length > 1 ? `（ほかに${issues.length - 1}件）` : ''}。登録票で直してください`) : null);
  });

  const pickedWorld = st.worlds.get(st.characters[st.pickChar]?.worldId ?? DEFAULT_WORLD);
  const incidentNames = (ids) => incidentsOf(pickedWorld).filter((x) => ids.includes(x.id)).map((x) => x.name).join('＋');
  const scenarios = st.scenarios.map((sc) => {
    const incident = incidentNames(incidentIdsOf(pickedWorld, sc));
    const radio = h('input', { type: 'radio', name: 'pick-sc', id: `sc-${sc.id}`, checked: st.pickScenario === sc.id });
    radio.addEventListener('change', () => act.pickScenario(sc.id));
    return h('label', { class: `pick wide-pick${st.pickScenario === sc.id ? ' selected' : ''}`, for: `sc-${sc.id}` },
      thumbImg(sc.cover),
      h('span', { class: 'pick-title' }, radio, sc.title, h('span', { class: 'meta' }, `${sc.players.min}〜${sc.players.max}人`)),
      incident ? h('span', { class: 'meta' }, `起きている異変：${incident}`) : null,
      st.characters[st.pickChar]?.chronicle?.some((r) => r.scenarioId === sc.id) ? h('span', { class: 'meta' }, 'このキャラクターで前にも遊んだシナリオです。前に遊んだときの出来事は、なかったこととして始まります') : null,
      makerSeen.has(sc.id) ? h('span', { class: 'pick-warn' }, '制作者として中身を見たシナリオです') : null,
      h('span', { class: 'pick-desc' }, sc.summary));
  });

  const chosen = st.characters[st.pickChar];
  const blocked = !chosen || charIssues(st.pickChar).length > 0 || !st.pickScenario;
  const chosenWorld = chosen ? pickedWorld : null;
  // 始めるボタンを押せないときは、何が足りないかをボタンの下に書く
  const missing = !blocked ? '' : !chosen ? 'キャラクターを選ぶと始められます。'
    : charIssues(st.pickChar).length ? `「${chosen.name || '名前なし'}」は、このままでは冒険に出られません（${charIssues(st.pickChar)[0]}）。登録票で直すと始められます。`
      : st.scenarios.length ? 'シナリオを選ぶと始められます。' : `「${chosenWorld?.title ?? 'この世界'}」のシナリオがまだないので、始められません。「シナリオ工房」で作ると、ここに出ます。`;
  // 想定と違う異変の話でも遊べる。食い違いだけ知らせる
  const scNow = st.scenarios.find((x) => x.id === st.pickScenario);
  const happening = scNow ? incidentIdsOf(chosenWorld, scNow) : [];
  const meant = chosen?.incident && happening.length && !happening.includes(chosen.incident) ? incidentNames([chosen.incident]) : '';
  return [
    st.lobbyMsg ? h('p', { class: 'status' }, st.lobbyMsg) : null,
    h('div', { class: 'lobby' },
      h('section', { class: 'sheet' }, h('div', { class: 'sec' },
        h('h2', {}, '新しい冒険'),
        h('h3', {}, 'キャラクター'),
        h('p', { class: 'hint' }, '登録票で保存したキャラクターから選びます。冒険が終わると、持ち物・お金・成長ポイント・冒険の記録が登録票に戻り、次の冒険へ引き継がれます。'),
        h('div', { class: 'picks' }, chars),
        h('h3', {}, `シナリオ（${chosenWorld?.title ?? ''}）`),
        scenarios.length ? h('div', { class: 'picks' }, scenarios)
          : h('p', { class: 'hint' }, 'この世界のシナリオはまだありません。「シナリオ工房」で作れます。'),
        meant ? h('p', { class: 'hint', id: 'incident-gap' }, `このキャラクターは「${meant}」に関わる人として作られています。このシナリオで起きているのは「${incidentNames(happening)}」です。そのままでも遊べます（GMが、知られていない例外として扱います）。`) : null,
        h('div', { class: 'row-actions' },
          h('button', { type: 'button', class: 'btn primary', disabled: blocked, onclick: act.startSession }, 'ひとりで冒険を始める'),
          st.store.tables && st.tables.canWrite !== false ? h('button', { type: 'button', class: 'btn', id: 'btn-table', disabled: blocked || st.starting, onclick: act.startTable }, 'みんなで遊ぶ卓を立てる') : null),
        missing ? h('p', { class: 'hint', id: 'start-why' }, missing) : null,
        !st.gm?.available ? h('p', { class: 'hint' }, `いまはGMのAIを使えません。${st.gm?.reason ?? ''}冒険を始めて画面を見ることはできます。`) : null,
      )),
      h('section', { class: 'sheet' },
        renderTables(st.store.tables, st.tables, act.enterTable),
        h('div', { class: 'sec' },
          h('h2', {}, 'ひとり旅の続き'),
          h('div', { class: 'library' }, resume))),
    ),
  ];
}
