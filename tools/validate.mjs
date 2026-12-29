#!/usr/bin/env node
// ルールデータ・ワールド・シナリオ・キャラクターの整合性を点検する。点検の中身は engine/validate.mjs（ブラウザと共通）。
// 使い方: node tools/validate.mjs [ワールド・シナリオ・キャラクターのJSON ...]
// 引数なしなら、ルールデータ、worlds/*/world.json、scenarios/*/scenario.json、docs/examples/*.json と一覧ファイルを点検する。

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRules, validateCharacter, isValidSkillPoints } from '../engine/points.mjs';
import { checkRuleData, checkWorld, checkScenario, worldExtension } from '../engine/validate.mjs';
import { checkTemplate } from '../engine/gacha.mjs';
import { checkFateTemplate } from '../engine/fate.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));
const rel = (p) => p.replace(ROOT + '/', '');

let failures = 0;
function report(label, errors, notes = []) {
  console.log(`[${errors.length ? 'NG' : 'OK'}] ${label}`);
  for (const n of notes) console.log(`      ${n}`);
  for (const e of errors) console.log(`   ✗ ${e}`);
  failures += errors.length;
}

const data = Object.fromEntries(['core', 'skills', 'traits', 'reincarnation', 'equipment', 'origins']
  .map((k) => [k, readJson(join(ROOT, `data/rules/${k}.json`))]));
const backgrounds = readJson(join(ROOT, 'data/backgrounds.json'));
const base = checkRuleData(data, backgrounds);
report('ルールデータ', base.errors, base.notes);
{
  const r = checkTemplate(readJson(join(ROOT, 'data/templates/world-gacha.json')), base.ctx.originIds);
  report('世界ガチャの抽選表 data/templates/world-gacha.json', r.errors, r.notes);
  const f = checkFateTemplate(readJson(join(ROOT, 'data/templates/character-gacha.json')), {
    origins: data.origins.origins, encounterIds: new Set(data.origins.encounters.map((e) => e.id)),
    traitIds: base.ctx.traitIds, skillIds: base.ctx.skillIds, kits: data.equipment.kits, cheatCount: data.reincarnation.reincarnation.filter((t) => t.cheat).length,
  });
  report('転生ガチャの抽選表 data/templates/character-gacha.json', f.errors, f.notes);
}

// 組み込みのワールド（シナリオの点検で参照する）
const worlds = new Map();
const worldFiles = [];
for (const d of readdirSync(join(ROOT, 'worlds'), { withFileTypes: true })) {
  const p = join(ROOT, 'worlds', d.name, 'world.json');
  if (d.isDirectory() && existsSync(p)) { worldFiles.push(p); const w = readJson(p); worlds.set(w.id, w); }
}

function validateWorldFile(p) {
  const w = readJson(p);
  const r = checkWorld(base.ctx, w);
  report(`ワールド ${rel(p)}（${w.title}）`, r.errors, r.notes);
}
function validateScenarioFile(p) {
  const sc = readJson(p);
  const r = checkScenario(base.ctx, sc, worlds.get(sc.worldId));
  report(`シナリオ ${rel(p)}（${sc.title}）`, r.errors, r.notes);
}
function validateCharacterFile(p) {
  const ch = readJson(p);
  const rules = buildRules(data, worldExtension(worlds.get(ch.worldId)));
  const errors = [];
  if (ch.worldId && !worlds.has(ch.worldId)) errors.push(`ワールド "${ch.worldId}" が見つからない`);
  for (const [id, pts] of Object.entries(ch.skills ?? {})) if (!isValidSkillPoints(pts)) errors.push(`技能 ${id}: ${pts}pt`);
  const r = validateCharacter(rules, ch, { phase: 'creation' });
  const b = r.breakdown;
  report(`キャラクター ${rel(p)}（${ch.name}）`, [...errors, ...r.errors], [
    `能力値 ${b.attrs} / 派生 ${b.derived} / 技能 ${b.skills} / 有利 ${b.advantages} / 欠点 ${b.disadvantages} / 転生 ${b.reincarnation} → ${b.spent}/${b.total}`,
    `HP ${r.derived.hp} MP ${r.derived.mp} 意志 ${r.derived.will} 知覚 ${r.derived.per} 速度 ${r.derived.speed} 回避 ${r.derived.dodge}`,
    ...r.warnings,
  ]);
}

let targets = process.argv.slice(2).map((p) => resolve(p));
if (!targets.length) {
  targets.push(...worldFiles);
  for (const d of readdirSync(join(ROOT, 'scenarios'), { withFileTypes: true })) {
    const p = join(ROOT, 'scenarios', d.name, 'scenario.json');
    if (d.isDirectory() && existsSync(p)) targets.push(p);
  }
  for (const f of readdirSync(join(ROOT, 'docs/examples'))) if (f.endsWith('.json')) targets.push(join(ROOT, 'docs/examples', f));
}
for (const t of targets) {
  const j = readJson(t);
  if (j.reincarnation && j.genre !== undefined) validateWorldFile(t);
  else if (j.locations) validateScenarioFile(t);
  else if (j.attributes) validateCharacterFile(t);
  else report(rel(t), ['ワールドでもシナリオでもキャラクターでもない JSON']);
}

// 一覧ファイルと実体の整合
function checkIndex(dir, file, key, entryFile) {
  const errors = [];
  const idxPath = join(ROOT, dir, 'index.json');
  const idx = existsSync(idxPath) ? readJson(idxPath)[key] : [];
  const items = readdirSync(join(ROOT, dir), { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(ROOT, dir, d.name, entryFile)))
    .map((d) => ({ dname: d.name, obj: readJson(join(ROOT, dir, d.name, entryFile)) }));
  for (const { dname, obj } of items) {
    const row = idx.find((r) => r.id === obj.id);
    if (!row) { errors.push(`${obj.id} が ${dir}/index.json にない`); continue; }
    if (row.version !== obj.version) errors.push(`${obj.id}: 一覧の版 ${row.version} と実体の版 ${obj.version} が違う`);
    if (row.file !== `${dir}/${dname}/${entryFile}`) errors.push(`${obj.id}: 一覧の file が違う`);
    if (row.title !== obj.title) errors.push(`${obj.id}: 一覧の title が違う`);
    if (key === 'scenarios' && row.worldId !== obj.worldId) errors.push(`${obj.id}: 一覧の worldId が違う`);
  }
  for (const r of idx) if (!items.some((x) => x.obj.id === r.id)) errors.push(`一覧の ${r.id} に対応する実体がない`);
  report(`${file}`, errors, [`${idx.length} 件`]);
}
checkIndex('worlds', 'ワールド一覧 worlds/index.json', 'worlds', 'world.json');
checkIndex('scenarios', 'シナリオ一覧 scenarios/index.json', 'scenarios', 'scenario.json');

console.log(failures ? `\n${failures} 件の問題があります` : '\nすべて問題ありません');
process.exit(failures ? 1 : 0);
