/* AI：信念、底线、提案搜索、表决、人格。只接收 viewFor 的结果。 */
(function (root) {
  const NS = root.FenJia = root.FenJia || {};
  const { TAGS, ITEMS, PERSONAS, ROUNDS, cn } = NS.data;
  const G = NS.game, D = NS.dialogue, ALL = G.ALL;

  // 120 种「深念、浅念、嫌弃」组合
  const COMBOS = [];
  for (let a = 0; a < 6; a++) for (let b = 0; b < 6; b++) for (let c = 0; c < 6; c++)
    if (a !== b && b !== c && a !== c) { const m = [0, 0, 0, 0, 0, 0]; m[a] = 4; m[b] = 2; m[c] = -2; COMBOS.push({ deep: a, m }); }
  const TI = id => TAGS.indexOf(ITEMS[id].tag);
  const sig = x => 1 / (1 + Math.exp(-x));
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const TEMP = { easy: 1.2, normal: 0.6, hard: 0.25 };
  const TUNE = { base: 0, voteT: 2, estT: 1.7, vote: 0 };

  function createMemory(seat) {
    return {
      seat, last: 0, w: ALL.map(() => COMBOS.map(() => 1 / 120)), honesty: [0.7, 0.7, 0.7, 0.7, 0.7],
      affinity: [0, 0, 0, 0, 0], events: [], promises: [], exposed: [], prop: null, lastSpeaker: -1,
      emotion: 'calm', moodRound: 0, cost: null
    };
  }

  /* —— 信念更新：只看公开事件 —— */
  function bump(w, f) {
    let sum = 0;
    for (let i = 0; i < 120; i++) { w[i] *= f(COMBOS[i].m) + 1e-6; sum += w[i]; }
    for (let i = 0; i < 120; i++) w[i] /= sum;
  }
  function estimate(w) {
    const mods = [0, 0, 0, 0, 0, 0], deep = [0, 0, 0, 0, 0, 0];
    for (let i = 0; i < 120; i++) { deep[COMBOS[i].deep] += w[i]; for (let t = 0; t < 6; t++) mods[t] += w[i] * COMBOS[i].m[t]; }
    return { mods, deep };
  }
  // 人情条价值随剩余轮数下降；送出自己署名的条子是欠债，终局不值分
  const iouGain = round => 1 + 0.7 * (ROUNDS - round) / 4;
  const iouCost = (u, seat, round) => u.signer === seat ? 0.4 + 1.1 * (ROUNDS - round) / 4 : iouGain(round);
  function iouNet(p, ious, seat, round) {
    let v = 0;
    p.ious.forEach(t => { if (t.to === seat && t.signer !== seat) v += iouGain(round); if (t.from === seat) v -= iouCost(t, seat, round); });
    return v;
  }

  function observe(view, mem) {
    const me = mem.seat, mind = view.players[me].mind, P = PERSONAS[view.players[me].persona];
    const feel = (who, d) => { if (who !== me && who >= 0) mem.affinity[who] = clamp(mem.affinity[who] + d * P.grudge, -5, 5); };
    const note = (round, who, text, bad) => { mem.events.push({ round, who, text, bad }); if (mem.events.length > 3) mem.events.shift(); };
    const mood = (m, round) => {
      mem.moodRound = round;
      if (m === 'smug' && mem.emotion === 'angry') return;
      mem.emotion = m;
    };
    const name = i => view.players[i].name;
    view.log.forEach(e => {
      if (e.id <= mem.last) return;
      mem.last = e.id;
      const d = e.data;
      if (e.kind === 'say' && e.seat >= 0) mem.lastSpeaker = e.seat;
      if (d.type === 'round') {
        if (mem.emotion === 'angry' && e.round - mem.moodRound >= 2) mem.emotion = 'calm';
        if (mem.emotion === 'smug' && e.round - mem.moodRound >= 2) mem.emotion = 'calm';
      } else if (d.type === 'speak') {
        d.claims.forEach(c => {
          const w = mem.w[e.seat], h = mem.honesty[e.seat];
          if (e.seat !== me) {
            const t = c.item === undefined ? -1 : TI(c.item), face = t < 0 ? 0 : ITEMS[c.item].face;
            if (c.kind === 'want') bump(w, m => Math.exp(0.25 * h * m[t]));
            if (c.kind === 'nowant') bump(w, m => Math.exp(-0.25 * h * m[t]));
            if (c.kind === 'offer') bump(w, m => sig(face + m[t] - c.coins));
          }
          if (c.kind === 'promise') { mem.promises = mem.promises.filter(p => !(p.from === e.seat && p.to === c.target)); mem.promises.push({ from: e.seat, to: c.target, round: e.round }); }
          if (c.kind === 'expose') {
            if (e.seat === me) mem.exposed.push(c.target);
            if (c.target === me && c.tag === mind.deep) { feel(e.seat, -0.5); mood('angry', e.round); note(e.round, e.seat, name(e.seat) + '当众点破我的心事', true); }
          }
        });
      } else if (d.type === 'propose') {
        mem.prop = Object.assign({ draft: d.draft, items: d.items, next: d.next, round: e.round }, d.proposal);
        if (e.seat !== me) mem.prop.alloc.forEach((o, k) => { if (o === e.seat) { const t = TI(d.items[k]); bump(mem.w[o], m => Math.exp(0.35 * m[t])); } });
      } else if (d.type === 'answer') {
        if (d.holder === me) {
          if (d.honor) { feel(d.signer, 1); note(e.round, d.signer, name(d.signer) + '还了我人情', false); }
          else { feel(d.signer, -2); mood('angry', e.round); note(e.round, d.signer, name(d.signer) + '赖了我的条子', true); }
        }
      } else if (d.type === 'vote') {
        const p = mem.prop, who = e.seat;
        if (who !== me && !d.forced) {
          const tags = p.items.map(TI), faces = p.items.map(i => ITEMS[i].face);
          const extra = p.coins[who] + iouNet(p, view.ious, who, p.round), plus = p.next === who ? 2 : 0;
          bump(mem.w[who], m => {
            let g = extra, tot = 0;
            for (let k = 0; k < 4; k++) { const v = faces[k] + m[tags[k]]; tot += v; if (p.alloc[k] === who) g += v; }
            return sig((d.yes ? 0.5 : -0.5) * (g - (tot / 5 - 1 + plus)));
          });
        }
        const pr = mem.promises.find(x => x.from === who && x.to === p.seat);
        if (pr) {
          mem.promises = mem.promises.filter(x => x !== pr);
          if (!d.forced) {
            mem.honesty[who] = clamp(mem.honesty[who] + (d.yes ? 0.1 : -0.2), 0.1, 1);
            if (p.seat === me && !d.yes) { feel(who, -1); note(e.round, who, name(who) + '答应赞成我又反悔', true); }
          }
        }
        if (p.seat === me && who !== me && d.yes && !d.forced) feel(who, 0.3 / P.grudge);
      } else if (d.type === 'result' && d.passed) {
        const p = mem.prop; let best = 0, got = p.coins[me] + iouNet(p, view.ious, me, p.round), any = false, bestId = -1;
        p.alloc.forEach((o, k) => { if (o === me) { any = true; const v = G.valueOf(mind, p.items[k]); got += v; if (v > best) { best = v; bestId = p.items[k]; } } });
        if (best >= 6) { feel(p.seat, best >= 9 ? 2 : 1); mood('smug', e.round); if (p.seat !== me) note(e.round, p.seat, `${name(p.seat)}把${ITEMS[bestId].name}分给我`, false); }
        else if (!any && got <= 0 && p.seat !== me) { feel(p.seat, -1); mood('angry', e.round); note(e.round, p.seat, name(p.seat) + '把我晾在一边', true); }
        else if (got < -1) mood('angry', e.round);
      }
    });
    // 局势：明显落后则焦虑，回升则平静
    const scores = ALL.map(i => {
      const mods = i === me ? TAGS.map(t => G.modOf(mind, t)) : estimate(mem.w[i]).mods;
      return view.players[i].coins + view.players[i].items.reduce((s, id) => s + ITEMS[id].face + mods[TI(id)], 0);
    });
    const avg = scores.reduce((a, b) => a + b, 0) / 5;
    if (mem.emotion === 'calm' && view.round >= 2 && scores[me] < avg - 4) mem.emotion = 'anxious';
    else if (mem.emotion === 'anxious' && scores[me] >= avg - 2) mem.emotion = 'calm';
    mem.scores = scores;
  }

  /* —— 估值上下文 —— */
  function context(view, mem, P) {
    const me = mem.seat, mind = view.players[me].mind;
    const items = view.table;
    const mods = ALL.map(i => i === me ? TAGS.map(t => G.modOf(mind, t)) : estimate(mem.w[i]).mods);
    const val = ALL.map(i => items.map(id => ITEMS[id].face + mods[i][TI(id)]));
    const next = view.draft === 1 ? G.left(view.leader) : -1;
    const base = ALL.map(i => val[i].reduce((a, b) => a + b, 0) / 5 - 1 + (i === next ? 2 : 0) + TUNE.base);
    base[me] += P.base;
    if (next >= 0 && next !== me && mem.affinity[next] <= -1.5) base[me] -= 1;
    if (mem.emotion === 'anxious') base[me] -= 0.15 * Math.abs(base[me]);
    return { me, mind, items, val, base, next };
  }
  function gainOf(cx, p, i, view) {
    let s = p.coins[i];
    for (let k = 0; k < 4; k++) if (p.alloc[k] === i) s += cx.val[i][k];
    return p.ious.length ? s + iouNet(p, view.ious, i, view.round) : s;
  }

  function softmax(list, temp, rng) {
    if (list.length === 1) return list[0];
    const mean = list.reduce((s, x) => s + x.u, 0) / list.length;
    const sd = Math.sqrt(list.reduce((s, x) => s + (x.u - mean) ** 2, 0) / list.length) || 1;
    const top = Math.max(...list.map(x => x.u));
    const w = list.map(x => Math.exp((x.u - top) / sd / temp)), sum = w.reduce((a, b) => a + b, 0);
    let r = rng() * sum;
    for (let i = 0; i < list.length; i++) { r -= w[i]; if (r <= 0) return list[i]; }
    return list[list.length - 1];
  }

  /* —— 提案搜索 —— */
  function evalProposal(view, mem, P, cx, p) {
    const me = cx.me, gain = ALL.map(i => gainOf(cx, p, i, view)), mine = gain[me];
    let pay = 1, nPay = 0, all = 1, dist = [1, 0, 0, 0, 0];
    const acc = [1, 1, 1, 1, 1];
    for (const i of ALL) {
      if (i === me) continue;
      const g = gain[i];
      let a = sig((g - cx.base[i] - 0.15 * Math.max(0, mine - g)) / TUNE.estT);
      if (p.coins[i] >= -3 && view.ious.some(u => u.holder === me && u.signer === i && !p.ious.some(t => t.id === u.id))) a += (1 - a) * 0.35;
      acc[i] = a; all *= a;
      if (p.coins[i] < 0 || p.ious.some(t => t.from === i)) { pay *= a; nPay++; }
      else for (let k = 4; k >= 0; k--) dist[k] = dist[k] * (1 - a) + (k ? dist[k - 1] * a : 0);
    }
    let enough = 0; for (let k = Math.max(0, 2 - nPay); k < 5; k++) enough += dist[k];
    const pass = pay * enough;
    let bonus = 0;
    ALL.forEach(i => { if (i !== me) bonus += 0.05 * mem.affinity[i] * P.grudge * clamp(gain[i], -4, 8); });
    p.alloc.forEach((o, k) => { if (o === me && G.modOf(cx.mind, ITEMS[cx.items[k]].tag) === 4) bonus += P.own; });
    if (P.consensus) bonus += P.consensus * all * 2;
    if (p.ious.length) bonus += P.iou;
    const gs = gain.filter((_, i) => i !== me);
    if (P.fair) bonus += P.fair * Math.min(...gs);
    if (P.thrift) bonus += P.thrift * p.coins[me];
    if (P.sentiment) p.alloc.forEach((o, k) => { if (o !== me) bonus += P.sentiment * (cx.val[o][k] - ITEMS[cx.items[k]].face); });
    if (P.rival) bonus -= P.rival * Math.max(0, ...gs);
    return { u: mine * pass + all * 6 + (1 - pass) * Math.max(0, cx.base[me]) + bonus * pass, pass, all, mine, acc };
  }

  function searchProposals(view, mem, P) {
    const cx = context(view, mem, P), me = cx.me, others = ALL.filter(i => i !== me), out = [];
    const coins = view.players.map(p => p.coins);
    for (let code = 0; code < 625; code++) {
      const alloc = [code % 5, Math.floor(code / 5) % 5, Math.floor(code / 25) % 5, Math.floor(code / 125)];
      const g = [0, 0, 0, 0, 0];
      alloc.forEach((o, k) => { g[o] += cx.val[o][k]; });
      const gap = ALL.map(i => cx.base[i] + P.margin - g[i]);
      const order = others.slice().sort((a, b) => gap[a] - gap[b]);
      for (const mode of [2, 4]) for (const ask of (P.ask ? [0, P.ask] : [0])) {
        const d = [0, 0, 0, 0, 0]; let asked = false;
        if (ask) for (const i of others) if (gap[i] < -4) { const t = Math.min(ask, 3, Math.floor(-gap[i] - 3), coins[i]); if (t > 0) { d[i] = -t; asked = true; } }
        if (ask && !asked) continue;
        for (let n = 0; n < mode; n++) { const need = Math.ceil(gap[order[n]] - 0.25); if (need > 0) d[order[n]] += need; }
        if (mode === 4 && order.slice(2).every(i => Math.ceil(gap[i] - 0.25) <= 0)) continue; // 与拉拢两人相同
        d[me] = 0; d[me] = -d.reduce((a, b) => a + b, 0);
        if (coins[me] + d[me] < 0) continue;
        const p = { alloc, coins: d, ious: [] };
        const r = evalProposal(view, mem, P, cx, p);
        out.push({ p, mode, u: r.u, r });
      }
    }
    out.sort((a, b) => b.u - a.u);
    const seen = new Set(), top = [];
    for (const c of out) { const k = JSON.stringify([c.p.alloc, c.p.coins]); if (!seen.has(k)) { seen.add(k); top.push(c); } if (top.length >= 8) break; }
    // 前 8 名尝试用一张人情条替换 1～2 枚铜钱
    const held = view.ious.filter(u => u.holder === me).sort((a, b) => (a.signer === me ? 0 : 1) - (b.signer === me ? 0 : 1));
    const extra = [];
    top.forEach(c => others.forEach(i => {
      if (c.p.coins[i] < 1) return;
      const u = held.find(x => x.signer !== i); if (!u) return;
      const cut = Math.min(2, c.p.coins[i]), coins2 = c.p.coins.slice(); coins2[i] -= cut; coins2[me] += cut;
      const p = { alloc: c.p.alloc, coins: coins2, ious: [{ id: u.id, from: me, to: i, signer: u.signer }] };
      const r = evalProposal(view, mem, P, cx, p);
      extra.push({ p, mode: c.mode, u: r.u, r });
    }));
    return { list: top.concat(extra).sort((a, b) => b.u - a.u).slice(0, 8), cx };
  }

  /* —— 表决 —— */
  function judge(view, mem, P) {
    const cx = context(view, mem, P), me = cx.me, p = view.proposal;
    const mine = gainOf(cx, p, me, view), theirs = gainOf(cx, p, p.seat, view);
    const envy = P.envy * (mem.emotion === 'angry' ? 1.15 : 1) * Math.max(0, theirs - mine);
    const promised = mem.promises.some(x => x.from === me && x.to === p.seat) ? 2 * P.honesty : 0;
    // 家和奖只有全票才发：按其余人点头的估计概率折算自己那 2 枚
    let all = 1;
    ALL.forEach(i => { if (i !== me && i !== p.seat) all *= sig((gainOf(cx, p, i, view) - cx.base[i]) / TUNE.estT); });
    const net = mine - cx.base[me] + 0.3 * mem.affinity[p.seat] - envy + promised + 2 * all + TUNE.vote;
    const pays = G.payersOf(p, view.ious).includes(me);
    return { cx, mine, theirs, envy, net, pays, promised };
  }
  function whyVote(view, mem, j, yes, rng) {
    const p = view.proposal, me = j.cx.me, S = view.players;
    const got = p.alloc.map((o, k) => ({ id: j.cx.items[k], v: j.cx.val[me][k], o })).filter(x => x.o === me);
    const best = got.slice().sort((a, b) => b.v - a.v)[0], junk = got.find(x => ITEMS[x.id].burden);
    const c = [];
    const slots = { 目标: S[p.seat].name };
    if (yes) {
      if (best && best.v > 0) { c.push('item'); slots.物件 = ITEMS[best.id].name; }
      if (p.coins[me] > 0) { c.push('coin'); slots.数字 = cn(p.coins[me]); }
      if (p.ious.some(t => t.to === me)) c.push('iou');
      if (!c.length && mem.affinity[p.seat] >= 1) c.push('friend');
      if (!c.length && new Set(p.alloc).size === 4) c.push('fair');
      if (!c.length || (rng() < 0.2 && j.mine > 0)) c.push('ok');
    } else {
      const old = mem.events.filter(e => e.bad && e.who === p.seat && e.round < view.round).pop();
      if (old && mem.affinity[p.seat] < -1) { c.push('grudge'); slots.轮次 = cn(old.round).replace('两', '二'); slots.事件 = old.text; }
      if (junk) { c.push('junk'); slots.累赘 = ITEMS[junk.id].name; }
      if (!got.length) c.push('none');
      if (p.coins[me] < 0) { c.push('pay'); slots.数字 = cn(-p.coins[me]); }
      if (j.theirs > 6 && j.theirs - j.mine > 6) c.push('rich');
      if (!c.length) c.push('low');
    }
    const code = c[Math.floor(rng() * c.length)];
    return { code, text: D.reason(code, slots, rng), slots };
  }

  /* —— 开口 —— */
  function chooseClaims(view, mem, P, rng, temp) {
    const cx = context(view, mem, P), me = cx.me, coins = view.players[me].coins, c = [];
    const lying = rng() < (1 - P.honesty) * 0.6;
    cx.items.forEach((id, k) => {
      const it = ITEMS[id], m = G.modOf(cx.mind, it.tag), v = it.face + m;
      if (v > 0 && m >= 0) c.push({ claim: { kind: 'want', item: id }, u: m * 0.6 + 0.4 + v * 0.05, why: `${it.name}对我值 ${v} 分` });
      if (v >= 6 && coins >= 2) c.push({ claim: { kind: 'offer', item: id, coins: clamp(Math.round(v * 0.4), 1, Math.min(5, coins)) }, u: m * 0.55 + 0.3, why: `${it.name}值 ${v} 分，出点钱也划算` });
      if (m < 0 || it.burden) c.push({ claim: { kind: 'nowant', item: id }, u: -m * 0.5 + (it.burden ? 1.1 : 0.2), why: `${it.name}对我只值 ${v} 分` });
      if (lying && m >= 2 && !it.burden) c.push({ claim: { kind: 'nowant', item: id }, u: 2.6, why: `故意压低兴趣，其实${it.name}对我值 ${v} 分` });
      if (lying && m <= 0 && it.face >= 5) c.push({ claim: { kind: 'want', item: id }, u: 1.9, why: `虚晃一枪，${it.name}对我只值 ${v} 分` });
    });
    const tgt = view.leader !== me ? view.leader : G.left(view.leader);
    if (!mem.promises.some(x => x.from === me && x.to === tgt)) c.push({ claim: { kind: 'promise', target: tgt }, u: 0.5 + P.promise + 0.2 * mem.affinity[tgt], why: `先卖${view.players[tgt].name}一个好` });
    ALL.forEach(i => {
      if (i === me || mem.exposed.includes(i)) return;
      const d = estimate(mem.w[i]).deep, b = d.indexOf(Math.max(...d));
      if (d[b] > 0.42) c.push({ claim: { kind: 'expose', target: i, tag: TAGS[b] }, u: d[b] * 2.4 + P.expose, why: `估计${view.players[i].name}深念${TAGS[b]}（把握 ${Math.round(d[b] * 100)}%）` });
    });
    c.push({ claim: { kind: 'chat' }, u: 0.7, why: '先不露底' });
    const first = softmax(c, temp, rng), res = [first];
    if (rng() < 0.4 && first.claim.kind !== 'chat') {
      const rest = c.filter(x => x.claim.kind !== first.claim.kind && x.claim.kind !== 'chat' && (x.claim.item === undefined || x.claim.item !== first.claim.item));
      if (rest.length) res.push(softmax(rest, temp, rng));
    }
    return res;
  }

  // 把表态写成一句话；kk 的预览也用它
  function sentence(view, mem, claims, speech, rng, preview) {
    const me = mem.seat, S = view.players, parts = [];
    claims.forEach((c, n) => {
      const slots = {};
      if (c.item !== undefined) { slots.物件 = ITEMS[c.item].name; slots.旧事 = ITEMS[c.item].story; }
      if (c.coins) slots.数字 = cn(c.coins);
      if (c.target !== undefined) slots.目标 = S[c.target].name;
      if (c.tag) slots.标签 = c.tag;
      if (c.kind === 'chat') {
        if (view.leader !== me && view.leader >= 0) slots.主事 = S[view.leader].name;
        const e = mem.events[mem.events.length - 1];
        if (e) { slots.轮次 = cn(e.round).replace('两', '二'); slots.事件 = e.text; }
      }
      const used = parts.join('').length;
      const ctx = max => ({ seat: me, persona: S[me].persona, emotion: mem.emotion, slots, preview, max });
      const s = D.pick(c.kind, ctx(n ? 45 - used : claims.length > 1 ? 30 : 45), speech, rng) || D.pick(c.kind, ctx(45), speech, rng);
      if (s) parts.push(s);
    });
    return parts.join('');
  }

  /* —— 统一入口 —— */
  function decide(view, mem, P, rng, speech) {
    observe(view, mem);
    const me = mem.seat, S = view.players, temp = TEMP[(view.options || {}).difficulty] || TEMP.normal;
    const talk = (intent, slots) => D.pick(intent, { seat: me, persona: P.key, emotion: mem.emotion, slots: slots || {} }, speech, rng);

    if (view.phase === 'speak') {
      const list = chooseClaims(view, mem, P, rng, temp);
      let claims = list.map(x => x.claim), say = sentence(view, mem, claims.slice(0, 1), speech, rng);
      if (claims[1]) { // 第二句放得下才说，保证说出的话与表态一致
        const s2 = D.pick(claims[1].kind, { seat: me, persona: P.key, emotion: mem.emotion, max: 45 - [...say].length, slots: slotsOf(claims[1], S) }, speech, rng);
        if (s2) say += s2; else claims = claims.slice(0, 1);
      }
      return { action: { type: 'speak', seat: me, claims }, say, reason: list.slice(0, claims.length).map(x => x.why).join('；') };
    }
    if (view.phase === 'propose') {
      const { list, cx } = searchProposals(view, mem, P);
      const c = softmax(list, temp * 0.6, rng), p = c.p, slots = {};
      const gifts = p.alloc.map((o, k) => ({ o, id: cx.items[k] })).filter(x => x.o !== me && !ITEMS[x.id].burden);
      if (gifts.length) { slots.物件甲 = ITEMS[gifts[0].id].name; slots.甲 = S[gifts[0].o].name; const b = gifts.find(x => x.o !== gifts[0].o); if (b) { slots.物件乙 = ITEMS[b.id].name; slots.乙 = S[b.o].name; } }
      if (p.coins[me] < 0) slots.数字 = cn(-p.coins[me]);
      const likely = ALL.filter(i => i !== me && c.r.acc[i] > 0.5).map(i => S[i].name);
      return { action: { type: 'propose', seat: me, proposal: { alloc: p.alloc, coins: p.coins, ious: p.ious.map(t => ({ id: t.id, to: t.to })) } }, say: talk('propose', slots),
        reason: `自己约得 ${c.r.mine.toFixed(1)} 分，估计通过率 ${Math.round(c.r.pass * 100)}%，${likely.length ? '指望' + likely.join('、') + '点头' : '没把握有人点头'}` };
    }
    if (view.phase === 'call') {
      const j = judge(view, mem, P), p = view.proposal;
      const good = p.seat === me ? evalProposal(view, mem, P, j.cx, p).mine - j.cx.base[me] : j.net;
      const opts = view.legal.filter(a => a.iou !== null).map(a => {
        const u = view.ious.find(x => x.id === a.iou), i = u.signer;
        const no = 1 - sig((gainOf(j.cx, p, i, view) - j.cx.base[i]) / TUNE.estT);
        // 对方本想反对：六成履约换来关键票，四成赔 3 枚
        const pen = Math.min(3, S[i].coins);
        const v = no * (0.6 * 0.45 * good + 0.4 * pen) - iouGain(view.round) * 0.8;
        return { a, i, u, no, v: good < 0 && view.round < ROUNDS ? -9 : v };
      }).sort((a, b) => b.v - a.v);
      if (opts.length && opts[0].v > 0) {
        const o = opts[0];
        return { action: { type: 'call', seat: me, iou: o.a.iou }, say: talk('call', { 目标: S[o.i].name, 轮次: cn(o.u.since).replace('两', '二') }), reason: `估计${S[o.i].name}有 ${Math.round(o.no * 100)}% 会反对，用条子锁票` };
      }
      return { action: { type: 'call', seat: me, iou: null }, say: '', reason: '条子先留着' };
    }
    if (view.phase === 'answer') {
      const j = judge(view, mem, P), h = view.pendingCall.holder, pen = Math.min(3, S[me].coins);
      // 赖账代价：铜钱 + 交情；履约代价：方案对自己的损失 × 这一票的分量
      const x = pen + 1 + 0.25 * mem.affinity[h] + (P.honesty - 0.6) * 2 + 0.65 * j.net;
      const honor = rng() < sig(x / (temp * 1.5));
      return { action: { type: 'answer', seat: me, honor }, say: talk(honor ? 'honor' : 'renege', { 目标: S[h].name }), reason: `方案对我净值 ${j.net.toFixed(1)}，赖账要赔 ${pen} 枚` };
    }
    if (view.phase === 'vote') {
      const j = judge(view, mem, P);
      let yes = rng() < sig(j.net / (temp * TUNE.voteT));
      if (j.pays && j.net < 0) yes = false;
      const w = whyVote(view, mem, j, yes, rng);
      return { action: { type: 'vote', seat: me, yes }, say: talk(yes ? 'yes' : 'no', { 理由: w.text, 目标: S[view.proposal.seat].name }),
        reason: `收益 ${j.mine.toFixed(1)}，底线 ${j.cx.base[me].toFixed(1)}，净值 ${j.net.toFixed(1)}${j.promised ? '（许过诺）' : ''}` };
    }
    if (view.phase === 'guess') {
      const guess = {};
      ALL.forEach(i => { if (i !== me) { const d = estimate(mem.w[i]).deep; guess[i] = TAGS[d.indexOf(Math.max(...d))]; } });
      return { action: { type: 'guess', seat: me, guess }, say: '', reason: '按五轮的言行推断' };
    }
    return null;
  }
  function slotsOf(c, S) {
    const s = {};
    if (c.item !== undefined) { s.物件 = ITEMS[c.item].name; s.旧事 = ITEMS[c.item].story; }
    if (c.coins) s.数字 = cn(c.coins);
    if (c.target !== undefined) s.目标 = S[c.target].name;
    if (c.tag) s.标签 = c.tag;
    return s;
  }

  /* —— 一桌 AI：各座位记忆独立，只共用「说过哪些模板」的去重表 —— */
  function createTable(seed) {
    const stream = tag => { const st = { rngState: G.hashSeed('ai|' + seed + '|' + tag) }; return () => G.rand(st); };
    const mems = ALL.map(createMemory), rngs = ALL.map(i => stream(i)), rngT = stream('table'), speech = D.createSpeech(), plan = {};

    function decideFor(state, seat) {
      const view = G.viewFor(state, seat), P = PERSONAS[view.players[seat].persona];
      const r = decide(view, mems[seat], P, rngs[seat], speech);
      if (!r) return null;
      r.action.say = r.say; r.action.reason = r.reason;
      return r.action;
    }
    // 返回下一步行动；轮到 human 时返回 null
    function next(state, human) {
      const wait = G.waiting(state);
      if (!wait.length) return null;
      if (state.phase === 'speak' && state.spoken && !state.interjected) {
        if (!(state.round in plan)) plan[state.round] = rngT() < 0.25 ? 1 + Math.floor(rngT() * 4) : 0;
        if (plan[state.round] === state.spoken) {
          plan[state.round] = -1;
          const last = G.left(state.turn, 4), c = ALL.filter(i => i !== state.turn && i !== last && i !== human);
          const i = c[Math.floor(rngT() * c.length)];
          observe(G.viewFor(state, i), mems[i]);
          const say = D.pick('interject', { seat: i, persona: state.players[i].persona, emotion: mems[i].emotion, slots: { 目标: state.players[last].name } }, speech, rngs[i]);
          if (say) return { type: 'interject', seat: i, say };
        }
      }
      if (wait[0] === -1) {
        const a = { type: 'advance', seat: -1 };
        if (state.phase === 'lottery' && !state.lottery.length) {
          const c = ALL.filter(i => i !== human); a.sayer = c[Math.floor(rngT() * c.length)];
          a.say = D.pick('draw', { seat: a.sayer, persona: state.players[a.sayer].persona, emotion: mems[a.sayer].emotion, slots: {} }, speech, rngT);
        }
        return a;
      }
      const ai = wait.filter(i => i !== human);
      return ai.length ? decideFor(state, ai[0]) : null;
    }
    // kk 的表态预览：换一句就换一颗种子
    function preview(state, seat, claims, salt) {
      const view = G.viewFor(state, seat); observe(view, mems[seat]);
      const st = { rngState: G.hashSeed('kk|' + state.log.length + '|' + JSON.stringify(claims) + '|' + salt) };
      return sentence(view, mems[seat], claims, speech, () => G.rand(st), true);
    }
    return { next, decideFor, preview, mems, speech };
  }
  function closing(state) {
    const st = { rngState: G.hashSeed('end|' + state.seed) }, rng = () => G.rand(st), sp = D.createSpeech(), rk = state.result.ranking;
    return ALL.map(i => D.pick(state.result.winners.includes(i) ? 'end_win' : rk.indexOf(i) >= 3 ? 'end_low' : 'end_mid', { seat: i, persona: state.players[i].persona, emotion: 'calm', slots: {} }, sp, rng));
  }

  NS.ai = { createMemory, observe, decide, createTable, closing, searchProposals, estimate, TUNE };
})(typeof window !== 'undefined' ? window : globalThis);
