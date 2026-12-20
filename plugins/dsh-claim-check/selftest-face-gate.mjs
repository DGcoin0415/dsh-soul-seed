// 看面/因果硬闸自测：node selftest-face-gate.mjs
// 2026-12-19 master 纠：充电/低电量不硬拦，所以默认规则集为空，只留框架与真一票否决规则的用例。
import { evaluateFace, DEFAULT_RULES, ruleHits } from './lib/face-gate.mjs';

let pass = 0, fail = 0;
const t = (name, ok) => { if (ok) pass++; else { fail++; console.log('FAIL', name); } };
const chargingLow = { battery: 50, charging: true, place: '家 · 卧室', bikePlace: '车行', bikeAway: true, at: Date.now() };
const full = { battery: 80, charging: false, place: '家 · 卧室', bikePlace: '家楼下', bikeAway: false, at: Date.now() };
const demo = [{ id: 'F1', when: { tool: 'yuyu', action: 'go', placeIn: ['canteen'], charging: true, batteryBelow: 20 }, message: '示例规则' }];

t('默认规则集为空：充电不到六成去贴单店 → 放行', evaluateFace({ tool: 'world_go', args: { place: 'canteen' }, facts: chargingLow }).deny === false);
t('兜底 F1：车在充电/不在身边却 by=ebike → 拦（先取车或改走）', evaluateFace({ tool: 'world_go', args: { place: 'canteen', by: 'ebike' }, facts: chargingLow }).deny === true);
t('充满去贴单店 → 放行', evaluateFace({ tool: 'world_go', args: { place: 'canteen' }, facts: full }).deny === false);
t('事实读不到（null）→ 不拦', evaluateFace({ tool: 'world_go', args: { place: 'canteen' }, facts: { battery: null, charging: false } }).deny === false);
t('框架仍能拦：示例规则命中 → 硬拦', evaluateFace({ tool: 'world_go', args: { place: 'canteen' }, facts: { ...chargingLow, battery: 10 }, rules: demo }).deny === true);
t('被拦时有原因文字', /看面闸/.test(evaluateFace({ tool: 'world_go', args: { place: 'canteen' }, facts: { ...chargingLow, battery: 10 }, rules: demo }).reason || ''));
t('示例规则：电够（30）→ 不命中', ruleHits(demo[0], { tool: 'yuyu', args: { action: 'go', place: 'canteen' }, facts: { ...chargingLow, battery: 30 } }) === false);
t('world_go 折算成 yuyu/go', ruleHits(demo[0], { tool: 'yuyu', args: { action: 'go', place: 'canteen' }, facts: { ...chargingLow, battery: 10 } }) === true);
t('rules 传空数组 → 不拦', evaluateFace({ tool: 'world_go', args: { place: 'canteen' }, facts: chargingLow, rules: [] }).deny === false);
t('enabled:false → 不拦', evaluateFace({ tool: 'world_go', args: { place: 'canteen' }, facts: { ...chargingLow, battery: 10 }, rules: [{ ...demo[0], enabled: false }] }).deny === false);
console.log(`${pass}/${pass + fail} 通过${DEFAULT_RULES.length ? '（默认规则 ' + DEFAULT_RULES.length + ' 条）' : ''}`);
process.exit(fail ? 1 : 0);
