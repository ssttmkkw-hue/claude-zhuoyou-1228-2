/* 终局回顾：从公开记录里挑出值得一提的几幕。纯函数，不碰 DOM */
(function (root) {
  const NS = root.FenJia = root.FenJia || {};
  const { ITEMS } = NS.data, G = NS.game, ALL = G.ALL;

  // 当众许诺「你下回提的方案我投赞成」，之后第一次表决却投了反对
  function brokenPromises(s) {
    const open = [], broken = [];
    s.log.forEach(e => {
      const d = e.data;
      if (d.type === 'speak') d.claims.forEach(c => { if (c.kind === 'promise' && !open.some(p => p.from === e.seat && p.to === c.target)) open.push({ from: e.seat, to: c.target }); });
      if (d.type === 'result') open.slice().forEach(p => {
        if (p.to !== d.seat) return;
        open.splice(open.indexOf(p), 1);
        if (!d.votes[p.from]) broken.push({ from: p.from, to: p.to, round: e.round });
      });
    });
    return broken;
  }

  function recap(s) {
    const nm = i => s.players[i].name, out = [], sc = s.result.scores, rk = s.result.ranking;
    const add = (title, text) => out.push({ title, text });
    const top = list => list.slice().sort((a, b) => b.n - a.n)[0];
    if (s.result.winners.length === 1) {
      const gap = sc[rk[0]].total - sc[rk[1]].total;
      if (gap <= 2) add('险胜', gap ? `${nm(rk[0])}只比${nm(rk[1])}多 ${gap} 分。` : `${nm(rk[0])}与${nm(rk[1])}同分，靠知心奖或件数分出高下。`);
      else if (gap >= 10) add('一骑绝尘', `${nm(rk[0])}领先第二名 ${gap} 分。`);
    }
    const own = {}; s.players.forEach((p, i) => p.items.forEach(id => { own[id] = i; }));
    const goods = ITEMS.filter(x => !x.burden).map(x => {
      const v = ALL.map(i => G.valueOf(s.players[i].mind, x.id)), best = Math.max(...v);
      return { x, o: own[x.id], got: v[own[x.id]], best, fan: v.indexOf(best), n: best - v[own[x.id]] };
    });
    const home = goods.filter(g => !g.n && s.players[g.o].mind.deep === g.x.tag).sort((a, b) => b.best - a.best)[0];
    if (home) add('物归其主', `${home.x.name}跟了最念它的${nm(home.o)}，值 ${home.got} 分。`);
    const pity = top(goods);
    if (pity.n >= 5) add('最大的遗憾', `${pity.x.name}在${nm(pity.o)}手里值 ${pity.got} 分，在${nm(pity.fan)}心里值 ${pity.best} 分。`);
    const sets = top(sc.map(x => ({ i: x.seat, n: x.setsPts, sets: x.sets })));
    if (sets.n >= 4) add('收藏家', `${nm(sets.i)}凑成${sets.sets.map(t => `${t.tag} ${t.n} 件`).join('、')}，多得 ${sets.n} 分。`);
    // 拍桌子：优先讲真把结果翻过来的那一次
    const bangs = s.history.flatMap(r => r.drafts.flatMap(d => {
      const plain = d.votes.filter(Boolean).length >= d.need, flip = d.payers.every(i => d.votes[i]) && plain !== d.passed;
      return d.slams.map(i => ({ round: r.round, i, yes: d.votes[i], passed: d.passed, seat: d.seat, n: flip && d.votes[i] === d.passed ? 1 : 0 }));
    })), bang = top(bangs);
    if (bang && bang.n) add('一掌定音', `第 ${bang.round} 轮，${nm(bang.i)}一拍桌子，硬是把${nm(bang.seat)}的单子${bang.yes ? '拍过了' : '拍黄了'}。`);
    else if (bang) add('白拍一场', `第 ${bang.round} 轮，${nm(bang.i)}拍了桌子${bang.yes ? '赞成' : '反对'}，结果一点没变。`);
    const lie = brokenPromises(s)[0];
    if (lie) add('空头支票', `第 ${lie.round} 轮，${nm(lie.from)}答应过${nm(lie.to)}，表决时却投了反对。`);
    const cheat = s.log.find(e => e.data.type === 'answer' && !e.data.honor);
    if (cheat) add('赖账', `第 ${cheat.round} 轮，${nm(cheat.seat)}不认${nm(cheat.data.holder)}手里的条子，赔了 ${cheat.data.paid} 枚。`);
    const deals = s.history.flatMap(r => r.drafts.filter(d => d.deal && d.passed).map(d => ({ round: r.round, from: d.seat, to: d.deal.seat, n: d.deal.coins })));
    const big = top(deals);
    if (big && big.n >= 3) add('一票难求', `第 ${big.round} 轮，${nm(big.from)}多掏 ${big.n} 枚，才换来${nm(big.to)}点头。`);
    const no = ALL.map(i => ({ i, n: s.history.reduce((t, r) => t + r.drafts.filter(d => !d.votes[i]).length, 0) })), hard = top(no);
    if (hard.n >= 3) add('最难说话', `${nm(hard.i)}一共投了 ${hard.n} 次反对。`);
    const wise = top(sc.map(x => ({ i: x.seat, n: x.hits.length })));
    if (wise.n >= 3) add('知心人', `${nm(wise.i)}猜中了 ${wise.n} 个人的心事。`);
    const uni = s.history.filter(r => r.drafts.some(d => d.unanimous)).length;
    if (uni >= 2) add('一家和气', `有 ${uni} 轮五个人都点了头。`);
    return out.slice(0, 6);
  }
  NS.recap = { recap, brokenPromises };
})(typeof window !== 'undefined' ? window : globalThis);
