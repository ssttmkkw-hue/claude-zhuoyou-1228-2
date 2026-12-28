/* 无头测试：node test/simulate.js 500 [easy|normal|hard] */
const assert = require('assert');
['data', 'dialogue', 'game', 'ai', 'recap'].forEach(f => require('../js/' + f + '.js'));
const { game: G, ai: A, data: D, dialogue: L, recap: R } = globalThis.FenJia;
const N = +process.argv[2] || 200, difficulty = process.argv[3] || 'normal';
const { ITEMS } = D, ALL = G.ALL;

function play(seed, opt) {
  const o = opt || {};
  let s = G.createGame({ seed, options: { difficulty } });
  const table = A.createTable(seed), acts = [];
  let steps = 0, slow = 0;
  while (!G.isOver(s)) {
    assert(++steps < 400, '步数超限');
    const t = performance.now();
    let a = table.next(s, o.human === undefined ? -1 : o.human);
    slow = Math.max(slow, performance.now() - t);
    if (!a) a = o.act(s, o.human, table);
    acts.push(a);
    s = G.applyAction(s, a);
  }
  return { s, acts, steps, slow };
}
function check(s) {
  s.players.forEach((p, i) => {
    assert(p.coins >= 0);
    assert.strictEqual(10 + s.ledger.filter(l => l.seat === i).reduce((t, l) => t + l.delta, 0), p.coins, '铜钱账目不平');
  });
  assert.deepStrictEqual(s.players.flatMap(p => p.items).sort((a, b) => a - b), ITEMS.map(i => i.id));
  assert(s.result.winners.length >= 1);
  assert.deepStrictEqual(G.ownedBefore(s, 9).map(x => x.slice().sort()), s.players.map(p => p.items.slice().sort()), '公开历史应能推出归属');
  const r = R.recap(s); assert(r.length <= 6 && r.every(x => x.title && !/undefined|NaN/.test(x.text)));
  s.log.forEach(e => { assert(!/[{}]|undefined|NaN/.test(e.text), e.text); });
  const says = s.log.filter(e => e.data.type && ['speak', 'vote', 'propose', 'call', 'answer', 'interject', 'haggle', 'deal'].includes(e.data.type) && e.seat >= 0);
  says.forEach((e, i) => { if (i) assert(!(says[i - 1].text === e.text), '连续重复：' + e.text); });
  return says;
}

/* —— 规则单元测试 —— */
const throws = (f, re) => assert.throws(f, re);
function toPropose(seed) {
  let s = G.applyAction(G.createGame({ seed }), { type: 'advance' });
  while (s.phase === 'speak') s = G.applyAction(s, { type: 'speak', seat: s.turn, claims: [{ kind: 'chat' }] });
  return s;
}
const Z = [0, 0, 0, 0, 0];
const passHaggle = s => { while (s.phase === 'haggle') s = G.applyAction(s, { type: 'haggle', seat: s.turn, coins: 0 }); return s; };
const rawPropose = (s, alloc, coins, ious) => G.applyAction(s, { type: 'propose', seat: s.turn, proposal: { alloc, coins: coins || Z, ious: ious || [] } });
const propose = (...a) => passHaggle(rawPropose(...a));
function voteAll(s, f) { while (['vote', 'call', 'haggle'].includes(s.phase)) { const i = G.waiting(s)[0]; const d = s.draft; s = G.applyAction(s, s.phase === 'haggle' ? { type: 'haggle', seat: i, coins: 0 } : s.phase === 'call' ? { type: 'call', seat: i, iou: null } : { type: 'vote', seat: i, yes: f(i) }); if (s.draft !== d) break; } return s; }
const total = s => s.players.reduce((t, p) => t + p.coins, 0);
{
  const s0 = toPropose('u1'), L0 = s0.leader, o = k => G.left(L0, k), snap = JSON.stringify(s0);
  // 付出方反对则作废
  const c = Z.slice(); c[o(1)] = -3; c[L0] = 3;
  let s = voteAll(propose(s0, [L0, L0, L0, L0], c), i => i !== o(1));
  assert.strictEqual(s.phase, 'propose'); assert.strictEqual(s.draft, 2); assert.strictEqual(s.turn, o(1), '二稿换人');
  assert(s.history[0].drafts[0].votes.filter(Boolean).length === 4 && s.players[L0].coins === 10);
  assert.strictEqual(JSON.stringify(s0), snap, '不得修改旧状态');
  // 不得透支、合计为零、非法行动
  const big = Z.slice(); big[o(1)] = -11; big[L0] = 11;
  throws(() => propose(s0, [0, 1, 2, 3], big), /不够付/);
  throws(() => propose(s0, [0, 1, 2, 3], [1, 0, 0, 0, 0]), /为零/);
  throws(() => propose(s0, [0, 1, 2]), /归属/);
  throws(() => G.applyAction(s0, { type: 'vote', seat: 0, yes: true }), /轮不到/);
  // 抓阄与茶水钱
  s = voteAll(propose(s, [0, 1, 2, 3]), () => false);
  assert.strictEqual(s.phase, 'lottery');
  for (let k = 0; k < 4; k++) s = G.applyAction(s, { type: 'advance' });
  assert.strictEqual(s.phase, 'intermission'); assert.strictEqual(total(s), 45);
  assert.strictEqual(s.players.reduce((t, p) => t + p.items.length, 0), 4);
  // 刚好三票通过，且无奖
  s = voteAll(propose(s0, [L0, o(1), o(2), o(2)]), i => i === o(1) || i === o(2));
  assert(s.last.passed && !s.last.unanimous && total(s) === 50);
  s = voteAll(propose(s0, [L0, o(1), o(2), o(2)]), i => i === o(1));
  assert.strictEqual(s.draft, 2);
  // 五票家和奖
  s = voteAll(propose(s0, [0, 1, 2, 3]), () => true);
  assert(s.last.unanimous); assert.strictEqual(s.players[L0].coins, 15); assert.strictEqual(s.players[o(1)].coins, 12);
  // 人情条：先转出，再在下一轮要求履约 / 赖账
  const iou = s0.ious.find(u => u.signer === L0);
  s = voteAll(propose(s0, [0, 1, 2, 3], Z, [{ id: iou.id, to: o(1) }]), () => true);
  assert.strictEqual(s.ious.find(u => u.id === iou.id).holder, o(1));
  s = G.applyAction(s, { type: 'advance' });
  while (s.phase === 'speak') s = G.applyAction(s, { type: 'speak', seat: s.turn, claims: [{ kind: 'chat' }] });
  assert.strictEqual(s.turn, o(1));
  const q = propose(s, [0, 1, 2, 3]);
  assert.strictEqual(q.phase, 'call');
  const called = G.applyAction(q, { type: 'call', seat: o(1), iou: iou.id });
  assert.strictEqual(called.phase, 'answer');
  const yes = G.applyAction(called, { type: 'answer', seat: L0, honor: true });
  assert(yes.votes[L0].yes && !yes.ious.some(u => u.id === iou.id) && !G.legalActions(yes, L0).length);
  const no = G.applyAction(called, { type: 'answer', seat: L0, honor: false });
  assert.strictEqual(no.players[L0].coins, called.players[L0].coins - 3); assert.strictEqual(no.players[o(1)].coins, called.players[o(1)].coins + 3);
  assert(!no.ious.some(u => u.id === iou.id) && G.legalActions(no, L0).length === 4);
  // 署名人需付出超过 3 枚时条子不能用；3 枚可以
  const pc = n => { const x = Z.slice(); x[L0] = -n; x[o(1)] = n; return x; };
  assert.strictEqual(propose(s, [0, 1, 2, 3], pc(4)).phase, 'vote'); assert.strictEqual(propose(s, [0, 1, 2, 3], pc(3)).phase, 'call');
}
/* 还价 */
{
  const s0 = toPropose('u1'), L0 = s0.leader, o = k => G.left(L0, k), plan = [L0, o(1), o(2), o(2)];
  const ask = (s, n) => G.applyAction(s, { type: 'haggle', seat: s.turn, coins: n });
  let s = rawPropose(s0, plan); assert.strictEqual(s.phase, 'haggle'); assert.strictEqual(s.turn, o(1));
  throws(() => ask(s, 6), /添不起/); throws(() => ask(s, 1.5), /添不起/); throws(() => ask(s, -1), /添不起/);
  s = ask(ask(ask(ask(s, 0), 0), 2), 4); assert.strictEqual(s.phase, 'deal'); assert.strictEqual(s.turn, L0);
  throws(() => G.applyAction(s, { type: 'deal', seat: L0, with: o(1) }), /没有还价/);
  assert.strictEqual(G.legalActions(s, L0).length, 3);
  // 答应一位：他必投赞成，钱随方案走；没被答应的照常投票
  const d = G.applyAction(s, { type: 'deal', seat: L0, with: o(3) });
  assert(d.votes[o(3)].yes && !G.legalActions(d, o(3)).length && G.legalActions(d, o(4)).length === 4); assert.strictEqual(d.proposal.coins[L0], -2);
  let e = voteAll(d, i => i === o(1)); assert(e.last.passed); assert.strictEqual(e.players[o(3)].coins, 12); assert.strictEqual(e.players[L0].coins, 8);
  assert.deepStrictEqual(e.history[0].drafts[0].deal, { seat: o(3), coins: 2 });
  e = voteAll(d, () => true); assert(e.last.passed && !e.last.unanimous && total(e) === 50, '谈来的票不算家和');
  e = voteAll(d, () => false); assert(e.draft === 2 && total(e) === 50 && e.players[L0].coins === 10, '没通过就不付钱');
  const n = G.applyAction(s, { type: 'deal', seat: L0, with: -1 }); assert(!n.deal && !Object.keys(n.forced).length && n.phase === 'vote');
  // 提案人掏空了钱就没得还价；余额封顶
  const c = Z.slice(); c[L0] = -10; c[o(1)] = 10; assert.strictEqual(rawPropose(s0, plan, c).phase, 'vote');
  c[L0] = -8; c[o(1)] = 8; assert.strictEqual(G.askCap(rawPropose(s0, plan, c)), 2);
}
/* 拍桌子 */
{
  const s0 = propose(toPropose('u1'), [0, 1, 2, 3]), L0 = s0.leader, o = k => G.left(L0, k);
  const cast = (s, k, yes, slam) => G.applyAction(s, { type: 'vote', seat: o(k), yes, slam });
  let s = cast(s0, 1, true, true); assert.deepStrictEqual(G.viewFor(s, o(2)), G.viewFor(cast(s0, 1, false), o(2)), '亮票前不得泄露拍桌子');
  s = cast(cast(cast(s, 2, false), 3, false), 4, false); assert(s.last.passed && !s.slams[o(1)] && s.slams[o(2)], '一人拍桌加提案人即满三票');
  s = cast(cast(cast(cast(s0, 1, true), 2, true), 3, false, true), 4, false); assert.strictEqual(s.draft, 2, '反对拍桌抵掉一票');
  s = passHaggle(rawPropose(s, [0, 1, 2, 3])); assert.strictEqual(G.legalActions(s, o(3)).length, 2); throws(() => cast(s, 3, true, true), /拍过/);
  s = cast(cast(cast(cast(s0, 1, true, true), 2, true), 3, true), 4, true); assert(s.last.unanimous, '拍桌不碍家和');
  const c = Z.slice(); c[o(1)] = -1; c[L0] = 1; s = propose(toPropose('u1'), [0, 1, 2, 3], c);
  s = cast(cast(cast(cast(s, 1, false), 2, true, true), 3, true), 4, true); assert.strictEqual(s.draft, 2, '拍桌压不过画押');
}
/* 续局：任何一步存下来再读回，后面的走向一致 */
for (let k = 0; k < 4; k++) {
  const full = play('save' + k).acts, cut = 7 + k * 17; let s = G.createGame({ seed: 'save' + k, options: { difficulty } }), t = A.createTable('save' + k);
  for (let i = 0; i < cut; i++) s = G.applyAction(s, t.next(s, -1));
  const f = JSON.parse(JSON.stringify({ s, t: t.save() })); s = f.s; t = A.createTable('save' + k, { saved: f.t });
  for (let i = cut; i < full.length; i++) { const a = t.next(s, -1); assert.deepStrictEqual(a, full[i]); s = G.applyAction(s, a); }
  assert(G.isOver(s));
}
/* 成套与家规 */
{
  assert.strictEqual(G.setBonus([]), 0); assert.strictEqual(G.setBonus([0, 1]), 2); assert.strictEqual(G.setBonus([0, 1, 2]), 5); assert.strictEqual(G.setBonus([0, 1, 2, 16]), 5);
  const mind = { deep: '吃食', light: '手艺', hate: '书信' };
  assert.strictEqual(G.worthOf(mind, [0], 1), 11); assert.strictEqual(G.worthOf(mind, [0, 1], 2), 13); assert.strictEqual(G.worthOf(mind, [], 16, D.RULES.junkman), 3);
  const at = rule => { const s = toPropose('u1'); s.rule = s.history[0].rule = rule; return s; };
  const L0 = at('plain').leader, o = k => G.left(L0, k), plan = [L0, o(1), o(2), o(2)];
  let s = voteAll(propose(at('witness'), plan), i => i !== o(3) && i !== o(4)); assert.strictEqual(s.draft, 2, '三票不够');
  s = voteAll(propose(at('witness'), plan), i => i !== o(4)); assert(s.last.passed && !s.last.unanimous);
  s = voteAll(propose(at('birthday'), plan), () => true); assert.strictEqual(total(s), 50 + 23);
  s = voteAll(propose(at('early'), plan), i => i !== o(4)); assert.strictEqual(s.players[L0].coins, 13);
  s = voteAll(propose(voteAll(propose(at('early'), plan), () => false), plan), i => i !== o(4)); assert(s.last.passed && total(s) === 50, '二稿没有饭点奖');
  s = voteAll(propose(at('junkman'), plan), i => i !== o(4)); assert.strictEqual(s.players[o(2)].coins, 13);
  for (const [rule, sum] of [['tea', 35], ['junkman', 48]]) {
    s = voteAll(propose(voteAll(propose(at(rule), plan), () => false), plan), () => false);
    while (s.phase === 'lottery') s = G.applyAction(s, { type: 'advance' });
    assert.strictEqual(total(s), sum, rule);
  }
  s = voteAll(propose(at('bare'), plan), i => i !== o(4)); assert(s.players[o(3)].coins === 13 && s.players[o(4)].coins === 13 && total(s) === 56);
  assert.strictEqual(rawPropose(at('fixed'), plan).phase, 'vote', '一口价不还价');
  assert(!('rules' in G.viewFor(at('plain'), 0)), '不得提前看到后面的家规');
}
/* 公平性：换掉别人的心思与牌堆，视图与决策不变 */
for (let k = 0; k < 20; k++) {
  const { acts } = play('fair' + k); let s = G.createGame({ seed: 'fair' + k, options: { difficulty } });
  for (const a of acts) {
    if (s.phase !== 'over' && G.waiting(s)[0] >= 0) {
      const me = G.waiting(s)[0], x = JSON.parse(JSON.stringify(s));
      ALL.forEach(i => { if (i !== me) x.players[i].mind = { deep: '玩物', light: '吃食', hate: '相片' }; });
      x.deck = []; x.rules = []; x.rngState = 7; Object.keys(x.votes).forEach(v => { if (+v !== me && !x.forced[v]) x.votes[v].yes = !x.votes[v].yes; });
      assert.deepStrictEqual(G.viewFor(x, me), G.viewFor(s, me));
      if (k < 3) assert.deepStrictEqual(A.createTable('z').decideFor(x, me), A.createTable('z').decideFor(s, me));
    }
    s = G.applyAction(s, a);
  }
}
/* 人格替换：同一局面至少 3 种提案 */
{
  let min = 9, sum = 0;
  for (let k = 0; k < 20; k++) {
    let s = G.createGame({ seed: 'p' + k }); const t = A.createTable('p' + k);
    while (s.phase !== 'propose') s = G.applyAction(s, t.next(s, -1));
    const v = G.viewFor(s, s.turn), set = new Set(D.SEATS.map(key => { const m = A.createMemory(s.turn); const w = JSON.parse(JSON.stringify(v)); w.players[s.turn].persona = key; A.observe(w, m); return JSON.stringify(A.searchProposals(w, m, D.PERSONAS[key]).list[0].p); }));
    min = Math.min(min, set.size); sum += set.size;
  }
  console.log(`人格替换：20 个局面平均 ${(sum / 20).toFixed(1)} 种不同提案，最少 ${min} 种`);
  assert(sum / 20 >= 3);
}
/* 语料下限 */
{
  assert(L.count() >= 250);
  ['want', 'nowant', 'offer', 'promise', 'expose', 'chat', 'propose', 'yes', 'no', 'call', 'draw', 'interject', 'haggle', 'deal', 'nodeal', 'slamyes', 'slamno'].forEach(k => { assert(L.T[k].length >= 6, k); D.SEATS.forEach(p => assert(L.T[k + '|' + p].length >= 4, k + p)); });
}
/* 人类座位：随机合法行动 + 部分交给「替我决定」 */
let hs = 0;
function randomHuman(rng) {
  const R = n => Math.floor(rng() * n); // 随机整数
  return (s, me, table) => {
    hs++;
    if (rng() < 0.2) return table.decideFor(s, me);
    const l = G.legalActions(s, me), t = l[0].type; assert(l.length);
    if (t === 'speak') {
      const c = [{ kind: 'want', item: s.table[R(4)] }, { kind: 'nowant', item: s.table[R(4)] }, { kind: 'promise', target: G.left(me, 1 + R(4)) }, { kind: 'expose', target: G.left(me, 1 + R(4)), tag: D.TAGS[R(6)] }, { kind: 'chat' }];
      if (s.players[me].coins) c.push({ kind: 'offer', item: s.table[R(4)], coins: 1 + R(s.players[me].coins) });
      const claims = [c[R(c.length)]]; if (rng() < 0.5) claims.push(c[R(c.length)]);
      const say = table.preview(s, me, claims, 0); assert(say && !/[{}]/.test(say));
      return { type: 'speak', seat: me, claims, say };
    }
    if (t === 'propose') {
      const coins = Z.slice(), o = G.left(me, 1 + R(4)), n = R(4), ious = [];
      if (s.players[me].coins >= n) { coins[me] = -n; coins[o] = n; }
      if (n === 0) coins[me] = coins[o] = 0;
      const u = s.ious.find(x => x.holder === me); if (u && rng() < 0.5) ious.push({ id: u.id, to: o });
      return { type: 'propose', seat: me, proposal: { alloc: [R(5), R(5), R(5), R(5)], coins, ious } };
    }
    if (t === 'guess') { const guess = {}; ALL.forEach(i => { if (i !== me) guess[i] = D.TAGS[R(6)]; }); return { type: 'guess', seat: me, guess }; }
    return Object.assign({ seat: me }, l[R(l.length)]);
  };
}
for (let k = 0; k < 50; k++) { const st = { rngState: k }; check(play('h' + k, { human: k % 5, act: randomHuman(() => G.rand(st)) }).s); }
console.log(`人类座位：50 局（每席 10 局），${hs} 步操作，全部正常终局`);
assert.deepStrictEqual(play('same').acts, play('same').acts); console.log('同种子复现：一致');

/* —— 平衡统计 —— */
const st = { d1: 0, d2: 0, lot: 0, uni: 0, r: 0, win: [0, 0, 0, 0, 0], pts: [0, 0, 0, 0, 0], steps: 0, slow: 0, call: 0, honor: 0, ask: 0, deal: 0, slam: 0, slam1: 0, flip: 0, iou: 0, short: 0, ins: 0 }, lens = [];
for (let k = 0; k < N; k++) {
  const { s, steps, slow } = play('b' + k), says = check(s);
  says.forEach(e => { const n = [...e.text].length; if (n < 8 || n > 45) { st.short++; lens.push(e.text); } });
  s.history.forEach(h => { st.r++; st[{ draft1: 'd1', draft2: 'd2', lottery: 'lot' }[h.outcome]]++; h.drafts.forEach(d => { if (d.unanimous) st.uni++; if (d.passed) st.iou += d.ious.length; st.slam += d.slams.length; if (h.round === 1) st.slam1 += d.slams.length; if (d.slams.length && d.payers.every(i => d.votes[i]) && d.passed !== (d.votes.filter(Boolean).length >= d.need)) st.flip++; }); });
  s.log.forEach(e => { if (e.data.type === 'haggle') st.ask++; if (e.data.type === 'deal' && e.data.with >= 0) st.deal++; });
  s.log.forEach(e => { if (e.data.type === 'answer') { st.call++; if (e.data.honor) st.honor++; } });
  s.result.winners.forEach(i => st.win[i] += 1 / s.result.winners.length);
  s.result.scores.forEach(x => { st.pts[x.seat] += x.total / N; st.ins += x.insight / 10 / N / 4 * 5 / 5; });
  st.steps = Math.max(st.steps, steps); st.slow = Math.max(st.slow, slow);
}
const pc = x => (x * 100).toFixed(1) + '%';
console.log(`${N} 局（${difficulty}）全部正常终局，最长 ${st.steps} 步，单步最慢 ${st.slow.toFixed(0)}ms`);
console.log(`一稿 ${pc(st.d1 / st.r)}  二稿 ${pc(st.d2 / st.r)}  抓阄 ${pc(st.lot / st.r)}  全票 ${pc(st.uni / st.r)}`);
console.log('胜率 ' + D.SEATS.map((k, i) => D.PERSONAS[k].name + ' ' + pc(st.win[i] / N) + '（均 ' + st.pts[i].toFixed(1) + '）').join('  '));
console.log(`每局还价 ${(st.ask / N).toFixed(1)} 次，谈成 ${(st.deal / N).toFixed(1)} 次；拍桌子 ${(st.slam / N).toFixed(1)} 次，第一轮占 ${pc(st.slam1 / (st.slam || 1))}，扭转结果 ${(st.flip / N).toFixed(2)} 次`);
console.log(`每局转让条子 ${(st.iou / N).toFixed(1)} 张，要求还人情 ${(st.call / N).toFixed(1)} 次，履约 ${pc(st.honor / (st.call || 1))}；台词超长/过短 ${st.short}`, lens.slice(0, 5));
if (N >= 100) assert(st.slam1 / st.slam < 0.35, '拍桌子不该大半耗在第一轮');
if (N >= 300 && difficulty === 'normal') {
  const a = st.d1 / st.r, l = st.lot / st.r, u = st.uni / st.r;
  assert(a >= 0.55 && a <= 0.85 && l >= 0.03 && l <= 0.15 && u >= 0.05 && u <= 0.25, '平衡未达标');
  st.win.forEach(w => assert(w / N >= 0.14 && w / N <= 0.26, '座位胜率未达标'));
  console.log('平衡指标全部达标');
}
