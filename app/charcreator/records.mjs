// 登録票の「冒険の記録」の欄：いまの人間関係、残っている約束、冒険ごとの記録。読み返しと手直し。
import { h } from '../dom.mjs';
import { recordTitle, recordView, recordEditor, draftOf, applyDraft } from '../chronicle.mjs';
import { pastOf } from '../../engine/chronicle.mjs';

export function recordsPanel({ ch, world, ui, commit, renderPanel, twoStep, note }) {
  const list = [...(ch.chronicle ?? [])].reverse();
  const past = pastOf(ch, world?.id, null);
  const here = list.filter((r) => r.worldId === world?.id);
  const threads = here.flatMap((r) => (r.threads ?? []).map((t) => [t, r.title]));
  const points = (ch.history ?? []).reduce((n, x) => n + (Number(x.points) || 0), 0);
  const last = here[0];
  const rows = list.map((r, i) => {
    const editing = ui.recordEdit?.sid === r.sid ? ui.recordEdit : null;
    const del = h('button', { type: 'button', class: 'btn small', id: `rec-del-${i}` }, '消す');
    del.addEventListener('click', () => twoStep(`rec-del-${r.sid}`, del, '消す', '本当に消す', () => { ch.chronicle = ch.chronicle.filter((x) => x.sid !== r.sid); commit(); note('記録を消しました。「保存」を押すと確定します。'); }));
    return h('details', { class: 'chron-item', open: i === 0 || !!editing },
      h('summary', {}, recordTitle(r)),
      editing ? recordEditor(editing.draft, 'rec') : recordView(r),
      h('div', { class: 'row-actions' },
        editing ? [
          h('button', { type: 'button', class: 'btn small primary', id: 'rec-done', onclick: () => {
            ch.chronicle = ch.chronicle.map((x) => (x.sid === r.sid ? { ...applyDraft(r, editing.draft), edited: new Date().toISOString() } : x));
            ui.recordEdit = null;
            commit();
            note('記録を書き直しました。「保存」を押すと、次の冒険のGMに伝わります。');
          } }, '書き直しを終える'),
          h('button', { type: 'button', class: 'btn small', onclick: () => { ui.recordEdit = null; renderPanel(); } }, 'やめる')]
          : [h('button', { type: 'button', class: 'btn small', id: `rec-edit-${i}`, onclick: () => { ui.recordEdit = { sid: r.sid, draft: draftOf(r) }; renderPanel(); } }, '手直しする'), del]));
  });
  return [
    h('p', { class: 'hint' }, `これまでに${list.length}回冒険し、成長ポイントを${points}もらいました。次の冒険では、GMがこの記録を読んで続きを進めます。覚え違いがあれば、ここで直せます。`),
    last?.place ? h('p', {}, h('b', {}, 'いまいる場所：'), `${last.place}（「${last.title}」のあと）`) : null,
    past.people.length ? [h('h3', {}, `いまの人間関係（${world.title}）`), h('ul', { class: 'plain people' }, past.people.map((p) => h('li', {}, h('b', {}, p.name), p.relation ? `　${p.relation}` : '', p.change ? h('span', { class: 'meta' }, `　${p.change}`) : null)))] : null,
    threads.length ? [h('h3', {}, '残っている約束や謎'), h('ul', { class: 'plain' }, threads.map(([t, title]) => h('li', {}, t, h('span', { class: 'meta' }, `　「${title}」`))))] : null,
    h('h3', {}, '冒険ごとの記録'),
    rows,
  ].flat(Infinity);
}
