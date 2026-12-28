/* AI：信念、底线、提案搜索、表决、人格。只接收 viewFor 的结果。 */
(function (root) {
  const NS = root.FenJia = root.FenJia || {};
  const { TAGS, ITEMS, PERSONAS, RULES, setPts, ROUNDS, cn } = NS.data;
  const G = NS.game, D = NS.dialogue, ALL = G.ALL;

  // 120 种「深念、浅念、嫌弃」组合
  const COMBOS = [];
  for (let a = 0; a < 6; a++) for (let b = 0; b < 6; b++) for (let c = 0; c < 6; c++)
    if (a !== b && b !== c && a !== c) { const m = [0, 0, 0, 0, 0, 0]; m[a] = 4; m[b] = 2; m[c] = -2; COMBOS.push({ deep: a, m }); }
  const TI = id => TAGS.indexOf(ITEMS[id].tag);
  const sig = x => 1 / (1 + Math.exp(-x));
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  // style 性情左右决定的力度；ask 开口还价的顾虑
  // read 按「换作是我会怎么说」反推心思的比重；look 盘算二稿会怎样的比重；deep 逐种心思核算头几名方案
  // wary 高手眼界高，估别人点头时要多打几分折扣；guard 数票时提防别人拍桌子；nerve 拍桌子的胆识，太高会在头两轮就把唯一一次用掉
  // temp 手滑程度；threat 提防领先者的力度；want / own / seen 是从台词、自留、表决里读心思的力度
  const LEVEL = {
    easy: { style: 1, ask: 1.6, read: 0, look: 0, deep: 0, wary: 0, guard: 0, nerve: 0.15, temp: 1.2, threat: 0, want: 0.25, own: 0.35, seen: 0.5 },
    normal: { style: 1, ask: 1.6, read: 0, look: 0, deep: 0, wary: 0, guard: 0, nerve: 0.1, temp: 0.6, threat: 0.15, want: 0.45, own: 0.15, seen: 0.4 },
    hard: { style: 0.7, ask: 0.9, read: 0.85, look: 0.8, deep: 24, wary: 1.2, guard: 1, nerve: 0.2, temp: 0.15, threat: 0.3, want: 0.7, own: 0.1, seen: 0.35 }
  };
  const levelOf = view => LEVEL[(view.options || {}).difficulty] || LEVEL.normal;
  const TUNE = { base: 0, voteT: 2, estT: 1.7, vote: 0, trust: 0.4, slam: 1.2 };

  function createMemory(seat) {
    return {
      seat, last: 0, w: ALL.map(() => COMBOS.map(() => 1 / 120)), honesty: [0.7, 0.7, 0.7, 0.7, 0.7],
      affinity: [0, 0, 0, 0, 0], events: [], promises: [], offers: [], exposed: [], prop: null, lastSpeaker: -1,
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
    p.ious.forEach(t => { if (t.to === seat) v += t.signer === seat ? iouCost(t, seat, round) : iouGain(round); if (t.from === seat) v -= iouCost(t, seat, round); });
    return v;
  }

  // 一次拿到若干件时的成套加分；cnt 是各标签已有件数
  function setGain(cnt, tags) {
    let s = 0;
    for (let a = 0; a < tags.length; a++) {
      let n = cnt[tags[a]]; for (let b = 0; b < a; b++) if (tags[b] === tags[a]) n++;
      s += setPts(n + 1) - setPts(n);
    }
    return s;
  }
  const countTags = items => { const c = [0, 0, 0, 0, 0, 0]; items.forEach(id => c[TI(id)]++); return c; };
  const ruleAt = (view, round) => RULES[(view.history[round - 1] || {}).rule] || RULES.plain;

  /* —— 反推：把 120 种心思逐一代入「会怎么开口」，看哪种最像 —— */
  // 与物件有关的表态及其吸引力；开口和读心共用一套，mods 是某种心思下六个标签的加减
  function itemClaims(items, cnt, mods, haul, coins, lying) {
    const c = [];
    items.forEach(id => {
      const it = ITEMS[id], t = TI(id), m = mods[t], set = setGain(cnt, [t]), v = it.face + m + set + (it.burden ? haul : 0), at = { id, v, set };
      if (v > 0 && m + set >= 0) c.push({ claim: { kind: 'want', item: id }, u: (m + set) * 0.6 + 0.4 + v * 0.05, at });
      if (v >= 6 && coins >= 2) c.push({ claim: { kind: 'offer', item: id, coins: clamp(Math.round(v * 0.4), 1, Math.min(5, coins)) }, u: (m + set) * 0.55 + 0.3, at });
      if (v < 0 || (m < 0 && !set)) c.push({ claim: { kind: 'nowant', item: id }, u: -m * 0.5 + (it.burden ? 1.1 : 0.2), at });
      if (lying && m >= 2 && !it.burden) c.push({ claim: { kind: 'nowant', item: id }, u: 2.6, at, lie: true });
      if (lying && m <= 0 && it.face >= 5) c.push({ claim: { kind: 'want', item: id }, u: 1.9, at, lie: true });
    });
    return c;
  }
  // 某种心思下说出这句话的概率。不知道对方的手滑程度，按普通人算
  function chanceOf(claim, items, cnt, mods, haul, P, lying) {
    const c = itemClaims(items, cnt, mods, haul, 10, lying);
    c.push({ claim: { kind: 'promise' }, u: 0.5 + P.promise }, { claim: { kind: 'chat' }, u: 0.7 });
    const mean = c.reduce((s, x) => s + x.u, 0) / c.length, sd = Math.sqrt(c.reduce((s, x) => s + (x.u - mean) ** 2, 0) / c.length) || 1;
    let hit = 0, sum = 0;
    c.forEach(x => {
      const e = Math.exp((x.u - mean) / sd / 0.6); sum += e;
      if (x.claim.kind === claim.kind && x.claim.item === claim.item) hit += e * (claim.kind === 'offer' ? Math.exp(-Math.abs(x.claim.coins - claim.coins)) : 1);
    });
    return hit / sum;
  }
  // 由表决或还价读心思：slope 为正表示这份方案他满意；shift 把门槛往上抬
  function readGain(mem, view, who, slope, shift) {
    const p = mem.prop, tags = p.items.map(TI), faces = p.items.map(i => ITEMS[i].face + (ITEMS[i].burden ? p.rule.haul : 0));
    const sets = tags.map(t => setGain(p.cnt[who], [t])), setGot = setGain(p.cnt[who], tags.filter((_, k) => p.alloc[k] === who));
    const extra = p.coins[who] + iouNet(p, view.ious, who, p.round) + (p.alloc.includes(who) ? 0 : p.rule.bare), plus = p.next === who ? 2 : 0;
    bump(mem.w[who], m => {
      let g = extra + setGot, tot = 0;
      for (let k = 0; k < 4; k++) { const v = faces[k] + m[tags[k]]; tot += v + sets[k]; if (p.alloc[k] === who) g += v; }
      return sig(slope * (g - (tot / 5 - p.rule.tea + plus) - shift));
    });
  }
  function readClaim(view, e, c, w, share) {
    const h = view.history[e.round - 1], cnt = countTags(G.ownedBefore(view, e.round)[e.seat]), P = PERSONAS[view.players[e.seat].persona], haul = ruleAt(view, e.round).haul;
    const lie = (1 - P.honesty) * 0.6, like = COMBOS.map(x => (1 - lie) * chanceOf(c, h.items, cnt, x.m, haul, P, false) + lie * chanceOf(c, h.items, cnt, x.m, haul, P, true));
    const mean = like.reduce((a, b) => a + b, 0) / 120; if (!mean) return;
    // 留一份余地：真人未必按这套想法开口
    let sum = 0; for (let i = 0; i < 120; i++) { w[i] *= share * like[i] / mean + 1 - share; sum += w[i]; }
    for (let i = 0; i < 120; i++) w[i] /= sum;
  }

  function observe(view, mem) {
    const me = mem.seat, mind = view.players[me].mind, P = PERSONAS[view.players[me].persona], L = levelOf(view);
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
          // 自己那份也照算：那是别人眼里的我，盘算二稿时用得上
          if (L.read) { if (c.kind !== 'promise' && c.kind !== 'expose') readClaim(view, e, c, w, L.read); }
          else if (e.seat !== me) {
            const t = c.item === undefined ? -1 : TI(c.item), face = t < 0 ? 0 : ITEMS[c.item].face;
            if (c.kind === 'want') bump(w, m => Math.exp(L.want * h * m[t]));
            if (c.kind === 'nowant') bump(w, m => Math.exp(-L.want * h * m[t]));
            if (c.kind === 'offer') bump(w, m => sig(face + m[t] - c.coins));
          }
          if (c.kind === 'offer') mem.offers = mem.offers.filter(o => o.round === e.round && !(o.seat === e.seat && o.item === c.item)).concat({ round: e.round, seat: e.seat, item: c.item, coins: c.coins });
          if (c.kind === 'promise') { mem.promises = mem.promises.filter(p => !(p.from === e.seat && p.to === c.target)); mem.promises.push({ from: e.seat, to: c.target, round: e.round }); }
          if (c.kind === 'expose') {
            if (e.seat === me) mem.exposed.push(c.target);
            if (c.target === me && c.tag === mind.deep) { feel(e.seat, -0.5); mood('angry', e.round); note(e.round, e.seat, name(e.seat) + '当众点破我的心事', true); }
          }
        });
      } else if (d.type === 'propose') {
        mem.prop = Object.assign({ draft: d.draft, items: d.items, next: d.next, round: e.round, cnt: G.ownedBefore(view, e.round).map(countTags), rule: ruleAt(view, e.round) }, d.proposal);
        if (e.seat !== me) mem.prop.alloc.forEach((o, k) => { if (o === e.seat) { const t = TI(d.items[k]); bump(mem.w[o], m => Math.exp(L.own * m[t])); } });
      } else if (d.type === 'haggle') {
        // 肯开口要钱，多半是眼下这份不够
        if (e.seat !== me) readGain(mem, view, e.seat, -0.5 * L.seen, d.coins / 2);
      } else if (d.type === 'deal') {
        const mineAsk = d.asks.find(x => x.seat === me);
        if (mineAsk && d.with === me) feel(e.seat, 0.3);
        else if (mineAsk) { feel(e.seat, -0.3); if (P.grudge > 1) note(e.round, e.seat, name(e.seat) + '没答应我的还价', true); }
        mem.prop.coins = d.after.slice();
      } else if (d.type === 'answer') {
        if (d.holder === me) {
          if (d.honor) { feel(d.signer, 1); note(e.round, d.signer, name(d.signer) + '还了我人情', false); }
          else { feel(d.signer, -2); mood('angry', e.round); note(e.round, d.signer, name(d.signer) + '赖了我的条子', true); }
        }
      } else if (d.type === 'vote') {
        const p = mem.prop, who = e.seat;
        if (who !== me && !d.forced) {
          readGain(mem, view, who, (d.yes ? 1 : -1) * L.seen * (d.slam ? 1.6 : 1), d.slam ? (d.yes ? 1.5 : -1.5) : 0);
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
        if (p.seat === me && d.slam) { feel(who, d.yes ? 1 : -1); note(e.round, who, name(who) + (d.yes ? '拍着桌子替我撑腰' : '拍着桌子反对我'), !d.yes); }
      } else if (d.type === 'result' && d.passed) {
        const p = mem.prop; let best = 0, got = p.coins[me] + iouNet(p, view.ious, me, p.round) + (p.alloc.includes(me) ? 0 : p.rule.bare), any = false, bestId = -1;
        p.alloc.forEach((o, k) => { if (o === me) { any = true; const v = G.valueOf(mind, p.items[k]) + setGain(p.cnt[me], [TI(p.items[k])]); got += v; if (v > best) { best = v; bestId = p.items[k]; } } });
        if (best >= 6) { feel(p.seat, best >= 9 ? 2 : 1); mood('smug', e.round); if (p.seat !== me) note(e.round, p.seat, `${name(p.seat)}把${ITEMS[bestId].name}分给我`, false); }
        else if (!any && got <= 0 && p.seat !== me) { feel(p.seat, -1); mood('angry', e.round); note(e.round, p.seat, name(p.seat) + '把我晾在一边', true); }
        else if (got < -1) mood('angry', e.round);
      }
    });
    // 局势：明显落后则焦虑，回升则平静
    const scores = ALL.map(i => {
      const mods = i === me ? TAGS.map(t => G.modOf(mind, t)) : estimate(mem.w[i]).mods;
      return view.players[i].coins + view.players[i].items.reduce((s, id) => s + ITEMS[id].face + mods[TI(id)], 0) + G.setBonus(view.players[i].items);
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
    const mods = ALL.map(i => i === me && mind ? TAGS.map(t => G.modOf(mind, t)) : estimate(mem.w[i]).mods);
    const rule = RULES[view.rule] || RULES.plain, L = levelOf(view), tags = items.map(TI);
    const cnt = G.ownedBefore(view, view.round).map(countTags);
    // val 只含物件本身；worth 另算单独拿到时的成套增量
    const val = ALL.map(i => items.map((id, k) => ITEMS[id].face + mods[i][tags[k]] + (ITEMS[id].burden ? rule.haul : 0)));
    const worth = ALL.map(i => val[i].map((v, k) => v + setGain(cnt[i], [tags[k]])));
    const next = view.draft === 1 ? G.left(view.leader) : -1;
    const lot = ALL.map(i => worth[i].reduce((a, b) => a + b, 0) / 5 - Math.min(rule.tea, view.players[i].coins));
    const base = ALL.map(i => lot[i] + (i === next ? 2 : 0) + TUNE.base);
    const cx = { style: L.style, me, mind, mods, items, tags, cnt, val, worth, base, next, rule, wary: L.wary, hot: L.guard ? ALL.map(i => i !== me && view.slams[i] && !(view.forced || {})[i]) : null, round: view.round, draft: view.draft, threat: threats(view, mem, L), dup: new Set(tags).size < tags.length };
    base[me] += P.base;
    if (next >= 0 && next !== me && mem.affinity[next] <= -1.5) base[me] -= 1;
    if (mem.emotion === 'anxious') base[me] -= 0.15 * Math.abs(base[me]);
    if (L.look && mind && view.draft === 1 && view.phase !== 'speak') base[me] += L.look * (secondDraft(view, mem, cx) - base[me]);
    return cx;
  }
  // 谁最可能赢：按已知局势给每位对手一个提防权重，越到后面越在意
  function threats(view, mem, L) {
    if (!L.threat || !mem.scores) return null;
    const s = mem.scores, e = s.map((x, i) => i === mem.seat ? 0 : Math.exp((x - s[mem.seat]) / 5)), sum = e.reduce((a, b) => a + b, 0);
    return e.map(x => x / sum * L.threat * (0.4 + 0.3 * (view.round - 1)));
  }
  // 一稿要是没过，二稿大概会给我多少：站到下一位提案人那边，用公开信息替他拟一稿
  function secondDraft(view, mem, cx) {
    const key = view.round + (view.proposal ? 'b' : 'a'); if (mem.ahead && mem.ahead.key === key) return mem.ahead.v;
    const me = cx.me, next = cx.next, own = next === me, lot = cx.val[me].reduce((s, v, k) => s + v + setGain(cx.cnt[me], [cx.tags[k]]), 0) / 5 - Math.min(cx.rule.tea, view.players[me].coins);
    const v2 = Object.assign({}, view, { draft: 2, proposal: null, options: { difficulty: 'normal' }, players: view.players.map((q, i) => own && i === me ? q : Object.assign({}, q, { mind: null })) });
    const m2 = own ? mem : Object.assign({}, mem, { seat: next, affinity: [0, 0, 0, 0, 0], emotion: 'calm' });
    const top = searchProposals(v2, m2, PERSONAS[view.players[next].persona]).list.slice(0, 4), best = top[0].u;
    let sum = 0, v = 0;
    top.forEach(c => { const k = Math.exp(c.u - best), g = gainOf(cx, c.p, me, view); sum += k; v += k * (c.r.pass * (g + c.r.all * (cx.rule.uni + (own ? 3 : 0))) + (1 - c.r.pass) * lot); });
    mem.ahead = { key, v: v / sum };
    return mem.ahead.v;
  }
  function gainOf(cx, p, i, view) {
    let s = p.coins[i];
    let first = -1, multi = false;
    for (let k = 0; k < 4; k++) if (p.alloc[k] === i) { s += cx.worth[i][k]; if (first < 0) first = k; else multi = true; }
    if (multi && cx.dup) { // 同标签一次拿两件以上，成套增量要连着算
      const got = [], one = []; for (let k = 0; k < 4; k++) if (p.alloc[k] === i) { got.push(cx.tags[k]); one.push(setGain(cx.cnt[i], [cx.tags[k]])); }
      s += setGain(cx.cnt[i], got) - one.reduce((a, b) => a + b, 0);
    }
    if (first < 0) s += cx.rule.bare;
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

  // 手里还有一次拍桌子的人，点头或摇头时真拍下去的大致比例，按轮次（自对弈统计）
  const SLAM_RATE = { yes: [0, 0, 0.02, 0.08, 0.25], no: [0.04, 0.07, 0.18, 0.38, 0.55] };

  /* —— 提案搜索 —— */
  // 每位表亲对提案人的牵连：欠条、许诺、本轮出价。整轮搜索只算一次
  function leanings(view, mem, me) {
    return {
      iou: ALL.map(i => view.ious.filter(u => u.holder === me && u.signer === i).map(u => u.id)),
      promise: ALL.map(i => mem.promises.some(x => x.from === i && x.to === me)),
      offer: ALL.map(i => mem.offers.filter(o => o.round === view.round && o.seat === i))
    };
  }
  // 某人点头的机会。deep 时对 120 种心思逐一核算再平均，比拿平均心思去算更准
  function nod(mem, cx, p, i, g, mine, deep) {
    const envy = 0.15 * Math.max(0, mine - g) + cx.wary;
    if (!deep) return sig((g - cx.base[i] - envy) / TUNE.estT);
    const w = mem.w[i], mean = cx.mods[i], coef = [0, 0, 0, 0, 0, 0]; let s = 0, off = g - cx.base[i] - envy;
    for (let k = 0; k < 4; k++) coef[cx.tags[k]] += (p.alloc[k] === i ? 1 : 0) - 0.2;
    for (let t = 0; t < 6; t++) off -= coef[t] * mean[t];
    for (let n = 0; n < 120; n++) { if (w[n] < 1e-4) continue; let x = off; for (let t = 0; t < 6; t++) if (coef[t]) x += coef[t] * COMBOS[n].m[t]; s += w[n] * sig(x / 1.3); }
    return s;
  }
  // 各人点头的机会给定时，方案通过的机会；edge 是我自己拍桌子带来的票数增减
  // cx.hot 记着谁还没拍过桌子：点头的可能多算一票，摇头的可能再抵掉一票
  function passOf(cx, p, acc, edge) {
    let pay = 1, d = new Array(16).fill(0); d[5 + (edge || 0)] = 1; // 下标 5 是零票
    for (const i of ALL) {
      const a = acc[i], hot = cx.hot && cx.hot[i] && a < 1, y2 = hot ? a * SLAM_RATE.yes[cx.round - 1] : 0, n2 = hot ? (1 - a) * SLAM_RATE.no[cx.round - 1] : 0, e = new Array(16).fill(0);
      const must = p.coins[i] < 0 || p.ious.some(t => t.from === i); // 付出的人摇头就作废，不必再数票
      if (must) pay *= a;
      const q = must && a ? 1 / a : 1;
      for (let k = 0; k < 16; k++) { if (!d[k]) continue; e[k + 1] += d[k] * (a - y2) * q; if (y2) e[k + 2] += d[k] * y2 * q; if (!must) { e[k] += d[k] * (1 - a - n2); if (n2) e[k - 1] += d[k] * n2; } }
      d = e;
    }
    let s = 0; for (let k = 5 + cx.rule.need; k < 16; k++) s += d[k];
    return pay * s;
  }
  // 站在投票人的位子上看这份方案：我点头、摇头、拍桌子各有几成会过
  function odds(view, mem, cx) {
    const p = view.proposal, theirs = gainOf(cx, p, p.seat, view), deep = levelOf(view).deep;
    const acc = ALL.map(i => i === p.seat || view.forced[i] ? 1 : i === cx.me ? 0 : nod(mem, cx, p, i, gainOf(cx, p, i, view), theirs, deep));
    const f = (mine, edge) => passOf(cx, p, acc.map((a, i) => i === cx.me && i !== p.seat ? mine : a), edge);
    return { at: f, yes: f(1), no: f(0), slamYes: f(1, 1), slamNo: f(0, -1) };
  }
  // 要不要拍桌子：只有一次，越早用越可惜；拍了能多扭转几分结果才拍
  function chooseSlam(view, mem, j, yes, rng, temp) {
    const L = levelOf(view); if (!L.nerve || !view.slams[mem.seat] || (yes ? j.net <= 0 : j.net >= 0)) return null;
    const o = odds(view, mem, j.cx), swing = yes ? o.slamYes - o.yes : o.no - o.slamNo;
    const cost = TUNE.slam * (0.15 + 0.85 * (ROUNDS - view.round) / (ROUNDS - 1)), u = L.nerve * Math.abs(j.net) * swing - cost;
    return swing > 0.03 && rng() < sig(u / (0.3 * temp)) ? `拍桌子能多扳回 ${Math.round(swing * 100)}% 的胜算` : null;
  }
  // o.sure 已锁定赞成的人；o.doubt 开过价而没被答应的人；o.deep 细算
  function evalProposal(view, mem, P, cx, p, o) {
    const opt = o || {};
    const me = cx.me, gain = ALL.map(i => gainOf(cx, p, i, view)), mine = gain[me];
    let pay = 1, nPay = 0, all = 1, dist = [1, 0, 0, 0, 0];
    const acc = [1, 1, 1, 1, 1];
    const F = cx.lean || (cx.lean = leanings(view, mem, me));
    for (const i of ALL) {
      if (i === me) continue;
      const g = gain[i];
      let a = nod(mem, cx, p, i, g, mine, opt.deep);
      if (p.coins[i] >= -3 && F.iou[i].length && (!p.ious.length || F.iou[i].some(id => !p.ious.some(t => t.id === id)))) a += (1 - a) * 0.35;
      // 对方当众许过诺、出过价，就更可能点头；信几分看以往说话算不算数
      if (F.promise[i]) a += (1 - a) * TUNE.trust * mem.honesty[i];
      if (p.coins[i] < 0 && F.offer[i].some(o => o.coins >= -p.coins[i] && p.alloc[cx.items.indexOf(o.item)] === i)) a += (1 - a) * TUNE.trust * mem.honesty[i];
      if (opt.doubt && opt.doubt.includes(i)) a *= 0.7;
      if (opt.sure && opt.sure.includes(i)) a = 1;
      acc[i] = a; all *= a;
      if (p.coins[i] < 0 || p.ious.some(t => t.from === i)) { pay *= a; nPay++; }
      else for (let k = 4; k >= 0; k--) dist[k] = dist[k] * (1 - a) + (k ? dist[k - 1] * a : 0);
    }
    let enough = 0; for (let k = Math.max(0, cx.rule.need - 1 - nPay); k < 5; k++) enough += dist[k];
    const pass = opt.deep && cx.hot ? passOf(cx, p, acc) : pay * enough;
    let bonus = 0;
    ALL.forEach(i => { if (i !== me) bonus += 0.05 * mem.affinity[i] * P.grudge * clamp(gain[i], -4, 8); });
    p.alloc.forEach((o, k) => { if (o === me && cx.mods[me][cx.tags[k]] > 3) bonus += P.own; });
    if (P.consensus) bonus += P.consensus * all * 2;
    if (p.ious.length) bonus += P.iou;
    const gs = gain.filter((_, i) => i !== me);
    if (P.fair) bonus += P.fair * Math.min(...gs);
    if (P.thrift) bonus += P.thrift * p.coins[me];
    if (P.sentiment) p.alloc.forEach((o, k) => { if (o !== me) bonus += P.sentiment * (cx.val[o][k] - ITEMS[cx.items[k]].face); });
    if (P.rival) bonus -= P.rival * Math.max(0, ...gs);
    bonus *= cx.style;
    if (cx.threat) for (const i of ALL) if (i !== me) bonus -= cx.threat[i] * (gain[i] - cx.base[i]);
    if (cx.draft === 1) bonus += cx.rule.first;
    return { u: mine * pass + (opt.sure ? 0 : all * (cx.rule.uni + 4)) + (1 - pass) * Math.max(0, cx.base[me]) + bonus * pass, pass, all, mine, acc };
  }

  // 枚举 625 种分法，各配几种补差价的办法
  function searchProposals(view, mem, P) {
    const cx = context(view, mem, P), me = cx.me, others = ALL.filter(i => i !== me), out = [], deep = levelOf(view).deep;
    const coins = view.players.map(p => p.coins);
    for (let code = 0; code < 625; code++) {
      const alloc = [code % 5, Math.floor(code / 5) % 5, Math.floor(code / 25) % 5, Math.floor(code / 125)];
      const g = [0, 0, 0, 0, 0];
      alloc.forEach((o, k) => { g[o] += cx.worth[o][k]; });
      if (cx.rule.bare) for (const i of ALL) if (!alloc.includes(i)) g[i] += cx.rule.bare;
      const bid = [0, 0, 0, 0, 0]; let bids = false;
      mem.offers.forEach(o => { if (o.round === view.round && o.seat !== me) { const k = cx.items.indexOf(o.item); if (k >= 0 && alloc[k] === o.seat) { bid[o.seat] = Math.min(o.coins, coins[o.seat]); bids = true; } } });
      const gap = ALL.map(i => cx.base[i] + P.margin - g[i]);
      const order = others.slice().sort((a, b) => gap[a] - gap[b]);
      for (const mode of [2, 4]) for (const ask of (P.ask ? (bids ? [0, P.ask, 'bid'] : [0, P.ask]) : [0])) {
        const d = [0, 0, 0, 0, 0]; let asked = false;
        if (ask === 'bid') { for (const i of others) if (bid[i]) { d[i] = -bid[i]; asked = true; } }
        else if (ask) for (const i of others) if (gap[i] < -4) { const t = Math.min(ask, 3, Math.floor(-gap[i] - 3), coins[i]); if (t > 0) { d[i] = -t; asked = true; } }
        if (ask && !asked) continue;
        for (let n = 0; n < mode; n++) { const need = Math.ceil(gap[order[n]] - 0.25); if (need > 0 && !(ask === 'bid' && bid[order[n]])) d[order[n]] += need; }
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
    for (const c of out) { const k = JSON.stringify([c.p.alloc, c.p.coins]); if (!seen.has(k)) { seen.add(k); top.push(c); } if (top.length >= (deep || 8)) break; }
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
    let list = top.concat(extra);
    if (deep) list.forEach(c => { c.r = evalProposal(view, mem, P, cx, c.p, { deep: true }); c.u = c.r.u; });
    return { list: list.sort((a, b) => b.u - a.u).slice(0, 8), cx };
  }

  /* —— 表决 —— */
  function judge(view, mem, P) {
    const cx = context(view, mem, P), me = cx.me, p = view.proposal;
    const mine = gainOf(cx, p, me, view), theirs = gainOf(cx, p, p.seat, view);
    const envy = cx.style * P.envy * (mem.emotion === 'angry' ? 1.15 : 1) * Math.max(0, theirs - mine);
    const promised = mem.promises.some(x => x.from === me && x.to === p.seat) ? 2 * P.honesty : 0;
    const danger = cx.threat ? ALL.reduce((t, i) => i === me ? t : t + cx.threat[i] * (gainOf(cx, p, i, view) - cx.base[i]), 0) : 0;
    // 家和奖只有全票才发：按其余人点头的估计概率折算自己那 2 枚
    let all = 1;
    ALL.forEach(i => { if (i !== me && i !== p.seat && !(view.forced || {})[i]) all *= sig((gainOf(cx, p, i, view) - cx.base[i]) / TUNE.estT); });
    const net = mine - cx.base[me] + 0.3 * mem.affinity[p.seat] - envy + promised + (view.deal ? 0 : cx.rule.uni * all) + TUNE.vote - danger;
    const pays = G.payersOf(p, view.ious).includes(me);
    return { cx, mine, theirs, envy, net, pays, promised };
  }
  function whyVote(view, mem, j, yes, rng) {
    const p = view.proposal, me = j.cx.me, S = view.players;
    const got = p.alloc.map((o, k) => ({ id: j.cx.items[k], v: j.cx.worth[me][k], set: setGain(j.cx.cnt[me], [j.cx.tags[k]]), o })).filter(x => x.o === me);
    const best = got.slice().sort((a, b) => b.v - a.v)[0], junk = got.find(x => ITEMS[x.id].burden && x.v < 0);
    const c = [];
    const slots = { 目标: S[p.seat].name };
    if (yes) {
      if (best && best.v > 0) { c.push('item'); slots.物件 = ITEMS[best.id].name; }
      const pair = got.find(x => x.set > 0); if (pair) { c.push('set'); slots.标签 = ITEMS[pair.id].tag; }
      if (p.coins[me] > 0) { c.push('coin'); slots.数字 = cn(p.coins[me]); }
      if (p.ious.some(t => t.to === me)) c.push('iou');
      if (!c.length && mem.affinity[p.seat] >= 1) c.push('friend');
      if (!c.length && new Set(p.alloc).size === 4) c.push('fair');
      if (!c.length || (rng() < 0.2 && j.mine > 0)) c.push('ok');
    } else {
      const old = mem.events.filter(e => e.bad && e.who === p.seat && e.round < view.round).pop();
      if (old && mem.affinity[p.seat] < -1) { c.push('grudge'); slots.轮次 = cn(old.round).replace('两', '二'); slots.事件 = old.text; }
      if (view.asks && view.asks.some(x => x.seat === me)) c.push('price');
      if (junk) { c.push('junk'); slots.累赘 = ITEMS[junk.id].name; }
      if (!got.length) c.push('none');
      if (p.coins[me] < 0) { c.push('pay'); slots.数字 = cn(-p.coins[me]); }
      if (j.theirs > 6 && j.theirs - j.mine > 6) c.push('rich');
      if (!c.length) c.push('low');
    }
    const code = c[Math.floor(rng() * c.length)];
    return { code, text: D.reason(code, slots, rng), slots };
  }

  /* —— 还价 —— */
  // 开多少：要得越多越可能被回绝；提案人越缺我这一票，越敢开口
  function chooseAsk(view, mem, P, rng, temp) {
    const j = judge(view, mem, P), cx = j.cx, q = view.proposal.seat;
    const passIf = odds(view, mem, cx).at;
    const yes = sig(j.net / (0.6 * TUNE.voteT)), now = passIf(yes), deal = passIf(1), cold = passIf(0.35), room = j.theirs - cx.base[q];
    const list = [{ n: 0, u: now * j.net + levelOf(view).ask - P.haggle, a: 1 }];
    for (let n = 1; n <= view.askCap; n++) {
      const a = 0.85 * sig(((room - n) * deal - room * cold) / 0.8);
      list.push({ n, a, u: a * deal * (j.net + n) + (1 - a) * now * j.net });
    }
    const c = softmax(list, temp * 0.6, rng);
    return { n: c.n, why: c.n ? `净值 ${j.net.toFixed(1)}，要 ${c.n} 枚，估计${Math.round(c.a * 100)}% 会答应` : '不还价' };
  }
  // 答应谁：逐个比较「添钱锁票」与「原样表决」
  function chooseDeal(view, mem, P, rng, temp) {
    const cx = context(view, mem, P), me = cx.me, p = view.proposal, deep = levelOf(view).deep, all = view.asks.map(x => x.seat);
    const list = [{ w: -1, n: 0, r: evalProposal(view, mem, P, cx, p, { deep, doubt: all }) }].concat(view.asks.map(x => {
      const coins = p.coins.slice(); coins[x.seat] += x.coins; coins[me] -= x.coins;
      return { w: x.seat, n: x.coins, r: evalProposal(view, mem, P, cx, Object.assign({}, p, { coins }), { deep, sure: [x.seat], doubt: all.filter(i => i !== x.seat) }) };
    }));
    list.forEach(x => { x.u = x.r.u; });
    const c = softmax(list, temp * 0.6, rng), was = Math.round(list[0].r.pass * 100), now = Math.round(c.r.pass * 100);
    return { w: c.w, n: c.n, why: c.w < 0 ? `不添也有 ${was}% 把握，不值得加钱` : `添 ${c.n} 枚，把握从 ${was}% 到 ${now}%` };
  }

  /* —— 开口 —— */
  function chooseClaims(view, mem, P, rng, temp) {
    const cx = context(view, mem, P), me = cx.me, coins = view.players[me].coins, c = [];
    const lying = rng() < (1 - P.honesty) * 0.6;
    itemClaims(cx.items, cx.cnt[me], cx.mods[me], cx.rule.haul, coins, lying).forEach(x => {
      const n = ITEMS[x.at.id].name, v = x.at.v, tip = x.at.set ? `（凑套 +${x.at.set}）` : '';
      const why = x.lie ? (x.claim.kind === 'want' ? `虚晃一枪，${n}对我只值 ${v} 分` : `故意压低兴趣，其实${n}对我值 ${v} 分`)
        : x.claim.kind === 'want' ? `${n}对我值 ${v} 分${tip}` : x.claim.kind === 'offer' ? `${n}值 ${v} 分${tip}，出点钱也划算` : `${n}对我只值 ${v} 分`;
      c.push({ claim: x.claim, u: x.u, why });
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
        if (view.rule && view.rule !== 'plain') slots.家规 = RULES[view.rule].name;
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
    const me = mem.seat, S = view.players, temp = levelOf(view).temp;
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
    if (view.phase === 'haggle') {
      const c = chooseAsk(view, mem, P, rng, temp);
      return { action: { type: 'haggle', seat: me, coins: c.n }, say: c.n ? talk('haggle', { 目标: S[view.proposal.seat].name, 数字: cn(c.n) }) : '', reason: c.why };
    }
    if (view.phase === 'deal') {
      const c = chooseDeal(view, mem, P, rng, temp);
      return { action: { type: 'deal', seat: me, with: c.w }, say: c.w < 0 ? talk('nodeal') : talk('deal', { 目标: S[c.w].name, 数字: cn(c.n) }), reason: c.why };
    }
    if (view.phase === 'call') {
      const j = judge(view, mem, P), p = view.proposal;
      const good = p.seat === me ? evalProposal(view, mem, P, j.cx, p).mine - j.cx.base[me] : j.net;
      const opts = view.legal.filter(a => a.iou !== null).map(a => {
        const u = view.ious.find(x => x.id === a.iou), i = u.signer;
        const no = 1 - sig((gainOf(j.cx, p, i, view) - j.cx.base[i]) / TUNE.estT);
        // 对方本想反对：六成履约换来关键票，四成赔钱
        const pen = Math.min(j.cx.rule.pen, S[i].coins);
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
      const j = judge(view, mem, P), h = view.pendingCall.holder, pen = Math.min(j.cx.rule.pen, S[me].coins);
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
      const slam = chooseSlam(view, mem, j, yes, rng, temp), act = { type: 'vote', seat: me, yes }; if (slam) act.slam = true;
      return { action: act, say: talk((slam ? 'slam' : '') + (yes ? 'yes' : 'no'), { 理由: w.text, 目标: S[view.proposal.seat].name }),
        reason: `${slam ? slam + '；' : ''}收益 ${j.mine.toFixed(1)}，底线 ${j.cx.base[me].toFixed(1)}，净值 ${j.net.toFixed(1)}${j.promised ? '（许过诺）' : ''}` };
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
  // opt.levels 可给每席单独定难度，供混桌对战测试
  function createTable(seed, opt) {
    // opt.saved 是 save() 的结果：续局时把记忆和随机数接上，走向与不中断时一致
    const old = opt && opt.saved, seeds = [];
    const stream = tag => { const st = { rngState: old ? old.rng[seeds.length] : G.hashSeed('ai|' + seed + '|' + tag) }; seeds.push(st); return () => G.rand(st); };
    const save = () => ({ mems, speech, plan, rng: seeds.map(x => x.rngState) });
    const mems = old ? old.mems : ALL.map(createMemory), rngs = ALL.map(i => stream(i)), rngT = stream('table'), speech = old ? old.speech : D.createSpeech(), plan = old ? old.plan : {};

    const viewOf = (state, i) => { const v = G.viewFor(state, i); if (opt && opt.levels) v.options = { difficulty: opt.levels[i] }; return v; };
    function decideFor(state, seat) {
      const view = viewOf(state, seat), P = PERSONAS[view.players[seat].persona];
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
          observe(viewOf(state, i), mems[i]);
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
      const view = viewOf(state, seat); observe(view, mems[seat]);
      const st = { rngState: G.hashSeed('kk|' + state.log.length + '|' + JSON.stringify(claims) + '|' + salt) };
      return sentence(view, mems[seat], claims, speech, () => G.rand(st), true);
    }
    // 探口风：只凭这一席看得到的信息，估每位表亲点头的机会
    function sound(state, seat, p, o) {
      const view = viewOf(state, seat), mem = mems[seat], P = PERSONAS[view.players[seat].persona]; observe(view, mem);
      const ious = p.ious.map(t => { const u = view.ious.find(x => x.id === t.id); return { id: u.id, from: u.holder, to: t.to, signer: u.signer }; });
      const r = evalProposal(view, mem, P, context(view, mem, P), { alloc: p.alloc, coins: p.coins, ious }, Object.assign({ deep: true }, o));
      return { acc: r.acc, pass: r.pass };
    }
    // 投票前掂量胜算：同样只凭这一席看得到的信息
    function chances(state, seat) {
      const view = viewOf(state, seat), mem = mems[seat]; observe(view, mem);
      return odds(view, mem, context(view, mem, PERSONAS[view.players[seat].persona]));
    }
    // 参谋：凭公开言行，猜每位表亲最念什么
    function guessFor(state, seat) {
      const view = viewOf(state, seat), mem = mems[seat]; observe(view, mem);
      return ALL.map(i => { const d = estimate(mem.w[i]).deep, p = Math.max(...d); return { tag: TAGS[d.indexOf(p)], p }; });
    }
    return { next, decideFor, guessFor, preview, sound, chances, save, mems, speech };
  }
  function closing(state) {
    const st = { rngState: G.hashSeed('end|' + state.seed) }, rng = () => G.rand(st), sp = D.createSpeech(), rk = state.result.ranking;
    return ALL.map(i => D.pick(state.result.winners.includes(i) ? 'end_win' : rk.indexOf(i) >= 3 ? 'end_low' : 'end_mid', { seat: i, persona: state.players[i].persona, emotion: 'calm', slots: {} }, sp, rng));
  }

  NS.ai = { createMemory, observe, decide, createTable, closing, searchProposals, estimate, TUNE, LEVEL };
})(typeof window !== 'undefined' ? window : globalThis);
