/* 混桌对战：node test/duel.js [局数] [挑战者] [陪打] [种子前缀]
   同一批种子里轮流让一席用「挑战者」难度，其余四席用「陪打」难度；五席实力相同时胜率应为 20%。
   难度可写成 hard 或 hard:look=0,threat=0，用来单独检验某项能力。 */
['data', 'dialogue', 'game', 'ai'].forEach(f => require('../js/' + f + '.js'));
const { game: G, ai: A } = globalThis.FenJia;
const N = +process.argv[2] || 300;
function level(spec) {
  const [base, mods] = spec.split(':'); if (!A.LEVEL[base]) throw new Error('没有这种难度：' + base);
  if (mods) A.LEVEL[spec] = Object.assign({}, A.LEVEL[base], Object.fromEntries(mods.split(',').map(x => { const [k, v] = x.split('='); return [k, +v]; })));
  return spec;
}
const hero = level(process.argv[3] || 'hard'), rest = level(process.argv[4] || 'normal');
let win = 0, pts = 0, avg = 0, hits = 0;
for (let k = 0; k < N; k++) {
  const me = k % 5, seed = (process.argv[5] || 'duel') + Math.floor(k / 5), levels = G.ALL.map(i => i === me ? hero : rest);
  let s = G.createGame({ seed }); const t = A.createTable(seed, { levels });
  while (!G.isOver(s)) s = G.applyAction(s, t.next(s, -1));
  const r = s.result; if (r.winners.includes(me)) win += 1 / r.winners.length;
  pts += r.scores[me].total / N; hits += r.scores[me].hits.length / N; avg += r.scores.reduce((a, x) => a + (x.seat === me ? 0 : x.total / 4), 0) / N;
}
const p = win / N;
console.log(`${hero} 对四席 ${rest}，${N} 局：胜率 ${(p * 100).toFixed(1)}%（±${(196 * Math.sqrt(p * (1 - p) / N)).toFixed(1)}），得分 ${pts.toFixed(1)}，对手均分 ${avg.toFixed(1)}，猜中 ${hits.toFixed(2)}/4`);
