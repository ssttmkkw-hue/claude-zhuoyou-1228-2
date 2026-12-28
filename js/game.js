/* 规则引擎：纯函数，不碰 DOM、不碰 AI */
(function (root) {
  const NS = root.FenJia = root.FenJia || {};
  const { TAGS, MODS, ITEMS, RULES, setPts, ROUNDS, N } = NS.data;
  const ALL = [0, 1, 2, 3, 4];
  const clone = o => JSON.parse(JSON.stringify(o));

  // mulberry32，状态存在对象里，便于序列化与复现
  function rand(s) {
    s.rngState = (s.rngState + 0x6D2B79F5) | 0;
    let t = s.rngState;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  function shuffle(s, arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand(s) * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  }
  function hashSeed(seed) {
    let h = 2166136261;
    for (const c of String(seed)) h = Math.imul(h ^ c.codePointAt(0), 16777619);
    return h | 0;
  }

  function log(s, seat, kind, text, data, reason) {
    s.log.push({ id: s.log.length + 1, round: s.round, phase: s.phase, seat, kind, text, data: data || {}, reason: reason || '', visibleTo: 'all' });
  }
  const nm = (s, i) => s.players[i].name;
  const modOf = (mind, tag) => mind.deep === tag ? MODS.deep : mind.light === tag ? MODS.light : mind.hate === tag ? MODS.hate : 0;
  const valueOf = (mind, id) => ITEMS[id].face + modOf(mind, ITEMS[id].tag);
  const ruleOf = s => RULES[s.rule] || RULES.plain;
  const tagCount = (items, tag) => items.reduce((n, id) => n + (ITEMS[id].tag === tag ? 1 : 0), 0);
  const setBonus = items => TAGS.reduce((t, g) => t + setPts(tagCount(items, g)), 0);
  // 单独得到这一件时的价值：面值 + 心思 + 成套增量 + 累赘补贴
  function worthOf(mind, owned, id, rule) {
    const n = tagCount(owned, ITEMS[id].tag);
    return valueOf(mind, id) + setPts(n + 1) - setPts(n) + (ITEMS[id].burden ? (rule || RULES.plain).haul : 0);
  }
  // 某一轮开始前各人名下的东西，只用公开历史推出
  function ownedBefore(v, round) {
    const own = ALL.map(() => []);
    v.history.forEach(r => {
      if (r.round >= round || !r.outcome) return;
      const to = r.lottery || r.drafts[r.drafts.length - 1].alloc;
      r.items.forEach((id, k) => own[to[k]].push(id));
    });
    return own;
  }
  const left = (seat, k) => (seat + (k === undefined ? 1 : k)) % N;

  function createGame(cfg) {
    const c = cfg || {};
    const seats = c.seats || NS.data.defaultSeats();
    if (seats.length !== N) throw new Error('本游戏固定五人入席');
    const s = {
      seed: String(c.seed === undefined ? 1 : c.seed), options: c.options || {}, rngState: hashSeed(c.seed === undefined ? 1 : c.seed),
      phase: 'intermission', round: 0, rule: 'plain', rules: [], draft: 0, leader: -1, turn: -1, table: [], deck: [], proposal: null,
      votes: {}, forced: {}, hagglers: [], asks: [], deal: null, asked: [], callers: [], pendingCall: null, interjected: false, spoken: 0,
      lottery: [], last: null, slams: ALL.map(() => true), guesses: {}, history: [], ledger: [], log: [], result: null
    };
    const goods = shuffle(s, ITEMS.filter(i => !i.burden).map(i => i.id));
    const bads = shuffle(s, ITEMS.filter(i => i.burden).map(i => i.id));
    for (let r = 0; r < ROUNDS; r++) s.deck.push(goods.slice(r * 3, r * 3 + 3).concat(bads[r]));
    s.rules = ['plain'].concat(shuffle(s, Object.keys(RULES).filter(k => k !== 'plain')).slice(0, ROUNDS - 1));
    s.players = seats.map(p => {
      const t = shuffle(s, TAGS);
      return { name: p.name, persona: p.persona, human: !!p.human, mind: { deep: t[0], light: t[1], hate: t[2] }, coins: 10, items: [] };
    });
    s.ious = [];
    ALL.forEach(i => { for (let k = 0; k < 2; k++) s.ious.push({ id: i * 2 + k, signer: i, holder: i, since: 0 }); });
    s.firstLeader = Math.floor(rand(s) * N);
    log(s, -1, 'system', '老宅月底就拆。五个表亲围着八仙桌坐下，外婆的旧物一件件搬上来。', { type: 'start' });
    return s;
  }

  function pay(s, seat, delta, why) {
    if (!delta) return;
    s.players[seat].coins += delta;
    s.ledger.push({ round: s.round, seat, delta, why });
  }

  /* —— 提案 —— coins 为五人净增减，合计为零；负数即付出方 */
  function payersOf(p, ious) {
    return ALL.filter(i => p.coins[i] < 0 || p.ious.some(t => { const u = ious.find(x => x.id === t.id); return u && u.holder === i; }));
  }
  function validateProposal(s, p) {
    if (!p || !Array.isArray(p.alloc) || p.alloc.length !== 4 || p.alloc.some(x => !ALL.includes(x))) return '四件物品都要有归属';
    if (!Array.isArray(p.coins) || p.coins.length !== N || p.coins.some(x => !Number.isInteger(x))) return '铜钱增减必须是整数';
    if (p.coins.reduce((a, b) => a + b, 0) !== 0) return '铜钱收支合计必须为零';
    const poor = ALL.find(i => s.players[i].coins + p.coins[i] < 0);
    if (poor !== undefined) return nm(s, poor) + '的铜钱不够付';
    if (!Array.isArray(p.ious)) return '人情条格式不对';
    const seen = {};
    for (const t of p.ious) {
      const u = s.ious.find(x => x.id === (t && t.id));
      if (!u) return '这张人情条已经不在了';
      if (seen[t.id]) return '同一张人情条不能转两次';
      seen[t.id] = 1;
      if (!ALL.includes(t.to) || t.to === u.holder) return '人情条要转给另一个人';
    }
    return null;
  }

  function eligibleCalls(s, seat) {
    if (!s.proposal) return [];
    const p = s.proposal;
    return s.ious.filter(u => u.holder === seat && u.signer !== seat && u.signer !== p.seat && !s.asked.includes(u.signer) && !s.forced[u.signer] &&
      !p.ious.some(t => t.id === u.id) && p.coins[u.signer] >= -3);
  }

  /* —— 还价 —— 表决前每人可以开口要提案人再添几枚；提案人最多答应一位，答应了那人就必投赞成 */
  const MAX_ASK = 5;
  const askCap = s => s.proposal ? Math.max(0, Math.min(MAX_ASK, s.players[s.proposal.seat].coins + s.proposal.coins[s.proposal.seat])) : 0;
  function advanceHaggle(s) {
    if (ruleOf(s).fixed) s.hagglers = [];
    if (s.hagglers.length && askCap(s) > 0) { s.phase = 'haggle'; s.turn = s.hagglers[0]; return; }
    s.hagglers = [];
    if (s.asks.length) { s.phase = 'deal'; s.turn = s.proposal.seat; return; }
    advanceCallers(s);
  }

  function advanceCallers(s) {
    while (s.callers.length && !eligibleCalls(s, s.callers[0]).length) s.callers.shift();
    if (s.callers.length) { s.phase = 'call'; s.turn = s.callers[0]; return; }
    s.phase = 'vote'; s.turn = -1; s.votes = {};
    ALL.forEach(i => { if (s.forced[i]) s.votes[i] = { yes: true, say: '', reason: s.deal && s.deal.seat === i ? '价钱谈妥了，必须赞成' : '还人情，必须赞成' }; });
    maybeResolve(s);
  }
  const voters = s => ALL.filter(i => i !== s.proposal.seat);
  const waitingVotes = s => voters(s).filter(i => !s.votes[i]);

  function maybeResolve(s) {
    if (waitingVotes(s).length) return;
    const p = s.proposal, payers = payersOf(p, s.ious);
    const order = [1, 2, 3, 4].map(k => left(p.seat, k));
    const votes = ALL.map(i => i === p.seat ? true : s.votes[i].yes);
    order.forEach(i => {
      const v = s.votes[i];
      log(s, i, 'say', v.say || (s.deal && s.deal.seat === i ? '说好的价钱，我赞成。' : s.forced[i] ? `${nm(s, i)}说话算话，按条子投赞成。` : v.yes ? '我赞成。' : '我反对。'),
        { type: 'vote', yes: v.yes, slam: !!v.slam, forced: !!s.forced[i], draft: s.draft, payer: payers.includes(i) }, v.reason);
    });
    // 拍桌子：赞成算两票，反对则再抵掉一票；亮票时才公开，不管成不成都用掉
    const slams = order.filter(i => s.votes[i].slam), heads = votes.filter(Boolean).length;
    const yes = Math.max(0, heads + slams.reduce((t, i) => t + (votes[i] ? 1 : -1), 0));
    slams.forEach(i => { s.slams[i] = false; });
    const blockers = payers.filter(i => !votes[i]);
    const broke = ALL.filter(i => s.players[i].coins + p.coins[i] < 0), rule = ruleOf(s);
    const passed = yes >= rule.need && !blockers.length && !broke.length;
    const unanimous = passed && heads === N && !s.deal; // 加钱谈来的票不算家和
    let text;
    if (passed) {
      s.table.forEach((id, k) => s.players[p.alloc[k]].items.push(id));
      ALL.forEach(i => pay(s, i, p.coins[i], '方案转移'));
      p.ious.forEach(t => { const u = s.ious.find(x => x.id === t.id); u.holder = t.to; u.since = s.round; });
      text = `${s.draft === 1 ? '一稿' : '二稿'}通过，${yes} 票赞成，当场照办。`;
      if (unanimous) {
        ALL.forEach(i => pay(s, i, rule.uni, '家和奖'));
        pay(s, p.seat, 3, '家和奖·提案人');
        text += `五人都点了头，家和奖：每人 ${rule.uni} 枚，${nm(s, p.seat)}再得 3 枚。`;
      }
      else if (heads === N) text += '五票里有一票是加钱谈来的，没有家和奖。';
      text += haul(s, p.alloc);
      if (rule.bare) {
        const none = ALL.filter(i => !p.alloc.includes(i)); none.forEach(i => pay(s, i, rule.bare, rule.name));
        text += `${none.map(i => nm(s, i)).join('、')}空着手，得红包 ${rule.bare} 枚。`;
      }
      if (rule.first && s.draft === 1) { pay(s, p.seat, rule.first, rule.name); text += `赶上了饭点，${nm(s, p.seat)}得 ${rule.first} 枚。`; }
    } else if (blockers.length) text = `${blockers.map(i => nm(s, i)).join('、')}要付出却不肯画押，方案作废。`;
    else if (broke.length) text = `${broke.map(i => nm(s, i)).join('、')}付不出方案里的钱，方案作废。`;
    else text = `只有 ${yes} 票赞成，不到${rule.need === 4 ? '四' : '三'}票，${s.draft === 1 ? '一稿' : '二稿'}没过。`;
    if (slams.length) text = slams.map(i => `${nm(s, i)}拍了桌子，${votes[i] ? '赞成算两票' : '抵掉一票赞成'}。`).join('') + text;
    const rec = s.history[s.history.length - 1];
    rec.drafts.push({ seat: p.seat, alloc: p.alloc, coins: p.coins, ious: p.ious, votes, slams, yes, need: rule.need, forced: ALL.filter(i => s.forced[i]), asks: s.asks, deal: s.deal, payers, passed, unanimous, text });
    log(s, -1, 'result', text, { type: 'result', passed, unanimous, yes, votes, slams, draft: s.draft, seat: p.seat, blockers });
    s.last = { passed, unanimous, draft: s.draft };
    s.turn = -1;
    if (passed) { rec.outcome = s.draft === 1 ? 'draft1' : 'draft2'; s.phase = 'intermission'; }
    else if (s.draft === 1) { startDraft(s, 2, left(s.leader)); }
    else { s.phase = 'lottery'; s.lottery = []; }
  }
  function haul(s, alloc) {
    const n = ruleOf(s).haul, k = s.table.findIndex(id => ITEMS[id].burden);
    if (!n || k < 0) return '';
    pay(s, alloc[k], n, ruleOf(s).name);
    return `${nm(s, alloc[k])}领走${ITEMS[s.table[k]].name}，得补贴 ${n} 枚。`;
  }
  function startDraft(s, d, seat) { s.draft = d; s.phase = 'propose'; s.turn = seat; }

  /* —— 合法行动 —— */
  function legalActions(s, seat) {
    if (s.phase === 'intermission' || s.phase === 'lottery') return seat === -1 ? [{ type: 'advance' }] : [];
    if (s.phase === 'speak' && s.turn === seat) return [{ type: 'speak', params: { claims: [1, 2], kinds: CLAIMS, items: s.table, maxCoins: s.players[seat].coins } }];
    if (s.phase === 'propose' && s.turn === seat) return [{ type: 'propose', params: { items: s.table, coins: s.players.map(p => p.coins), ious: s.ious } }];
    if (s.phase === 'haggle' && s.turn === seat) return Array.from({ length: askCap(s) + 1 }, (_, n) => ({ type: 'haggle', coins: n }));
    if (s.phase === 'deal' && s.turn === seat) return [{ type: 'deal', with: -1 }].concat(s.asks.map(x => ({ type: 'deal', with: x.seat })));
    if (s.phase === 'call' && s.turn === seat) return [{ type: 'call', iou: null }].concat(eligibleCalls(s, seat).map(u => ({ type: 'call', iou: u.id })));
    if (s.phase === 'answer' && s.turn === seat) return [{ type: 'answer', honor: true }, { type: 'answer', honor: false }];
    if (s.phase === 'vote' && seat !== s.proposal.seat && ALL.includes(seat) && !s.votes[seat]) return [{ type: 'vote', yes: true }, { type: 'vote', yes: false }].concat(s.slams[seat] ? [{ type: 'vote', yes: true, slam: true }, { type: 'vote', yes: false, slam: true }] : []);
    if (s.phase === 'guess' && ALL.includes(seat) && !s.guesses[seat]) return [{ type: 'guess', params: { targets: ALL.filter(i => i !== seat), tags: TAGS } }];
    return [];
  }
  const CLAIMS = ['want', 'nowant', 'offer', 'promise', 'expose', 'chat'];

  function checkClaims(s, seat, claims) {
    if (!Array.isArray(claims) || claims.length < 1 || claims.length > 2) throw new Error('每次开口要有一到两个表态');
    return claims.map(c => {
      if (!c || !CLAIMS.includes(c.kind)) throw new Error('没有这种表态');
      const o = { kind: c.kind };
      if (['want', 'nowant', 'offer'].includes(c.kind)) {
        if (!s.table.includes(c.item)) throw new Error('只能谈桌上的物件');
        o.item = c.item;
      }
      if (c.kind === 'offer') {
        if (!Number.isInteger(c.coins) || c.coins < 1 || c.coins > s.players[seat].coins) throw new Error('出价必须在自己的铜钱范围内');
        o.coins = c.coins;
      }
      if (c.kind === 'promise' || c.kind === 'expose') {
        if (!ALL.includes(c.target) || c.target === seat) throw new Error('要选一位别的表亲');
        o.target = c.target;
      }
      if (c.kind === 'expose') { if (!TAGS.includes(c.tag)) throw new Error('要选一个标签'); o.tag = c.tag; }
      return o;
    });
  }
  function plain(s, claims) {
    return claims.map(c => {
      const it = c.item !== undefined ? ITEMS[c.item].name : '';
      return { want: `我想要${it}。`, nowant: `${it}我不想要。`, offer: `${it}给我，我愿出 ${c.coins} 枚。`, promise: c.target !== undefined ? `${nm(s, c.target)}，你下回提的方案我投赞成。` : '', expose: c.target !== undefined ? `${nm(s, c.target)}心里惦记的是${c.tag}吧。` : '', chat: '都是一家人，慢慢说。' }[c.kind];
    }).join('');
  }

  function applyAction(state, a) {
    if (!a || !a.type) throw new Error('行动格式不对');
    if (state.phase === 'over') throw new Error('这一局已经结束');
    const s = clone(state), seat = a.seat === undefined ? -1 : a.seat;
    const say = typeof a.say === 'string' ? a.say.slice(0, 120) : '';

    if (a.type === 'interject') {
      if (s.phase !== 'speak' || s.interjected || !s.spoken) throw new Error('现在不能插话');
      if (!ALL.includes(seat) || seat === s.turn || !say) throw new Error('插话的人不对');
      s.interjected = true;
      log(s, seat, 'say', say, { type: 'interject' }, a.reason);
      return s;
    }
    if (!legalActions(s, seat).some(x => x.type === a.type)) throw new Error('现在轮不到这一步');

    switch (a.type) {
      case 'advance':
        if (s.phase === 'lottery') drawOne(s, a, say); else nextRound(s);
        break;
      case 'speak': {
        const claims = checkClaims(s, seat, a.claims);
        log(s, seat, 'say', say || plain(s, claims), { type: 'speak', claims }, a.reason);
        s.spoken++;
        if (seat === s.leader) startDraft(s, 1, s.leader); else s.turn = left(seat);
        break;
      }
      case 'propose': {
        const p = a.proposal, err = validateProposal(s, p);
        if (err) throw new Error(err);
        s.proposal = { seat, alloc: p.alloc.slice(), coins: p.coins.map(x => x || 0), ious: p.ious.map(t => { const u = s.ious.find(x => x.id === t.id); return { id: t.id, from: u.holder, to: t.to, signer: u.signer }; }) };
        s.asked = []; s.forced = {}; s.asks = []; s.deal = null; s.votes = {}; s.pendingCall = null; s.last = null;
        log(s, seat, 'action', say || '我提个方案，大家看看。', { type: 'propose', draft: s.draft, seat, items: s.table.slice(), proposal: clone(s.proposal), next: s.draft === 1 ? left(s.leader) : -1 }, a.reason);
        s.callers = ALL.map(k => left(seat, k));
        s.hagglers = [1, 2, 3, 4].map(k => left(seat, k));
        advanceHaggle(s);
        break;
      }
      case 'haggle': {
        const n = a.coins || 0;
        if (!Number.isInteger(n) || n < 0 || n > askCap(s)) throw new Error('提案人添不起这么多');
        s.hagglers.shift();
        if (n) { s.asks.push({ seat, coins: n }); log(s, seat, 'say', say || `再添我 ${n} 枚，这票就赞成。`, { type: 'haggle', coins: n }, a.reason); }
        advanceHaggle(s);
        break;
      }
      case 'deal': {
        const w = a.with === undefined ? -1 : a.with, x = s.asks.find(y => y.seat === w);
        if (w !== -1 && !x) throw new Error('这个人没有还价');
        if (x) { s.proposal.coins[w] += x.coins; s.proposal.coins[seat] -= x.coins; s.forced[w] = true; s.deal = { seat: w, coins: x.coins }; }
        log(s, seat, 'say', say || (x ? `好，给${nm(s, w)}再添 ${x.coins} 枚。` : '价钱就这样，不添了。'), { type: 'deal', with: w, coins: x ? x.coins : 0, asks: s.asks.slice(), after: s.proposal.coins.slice() }, a.reason);
        advanceCallers(s);
        break;
      }
      case 'call': {
        if (a.iou === null || a.iou === undefined) { s.callers.shift(); advanceCallers(s); break; }
        const u = eligibleCalls(s, seat).find(x => x.id === a.iou);
        if (!u) throw new Error('这张人情条现在不能用');
        s.asked.push(u.signer);
        s.pendingCall = { iou: u.id, holder: seat, signer: u.signer, since: u.since };
        log(s, seat, 'action', say || `${nm(s, u.signer)}，条子在我这儿，这次请你点头。`, { type: 'call', signer: u.signer, holder: seat }, a.reason);
        s.phase = 'answer'; s.turn = u.signer;
        break;
      }
      case 'answer': {
        const c = s.pendingCall, honor = a.honor === true;
        if (typeof a.honor !== 'boolean') throw new Error('请选择履约或赖账');
        s.ious = s.ious.filter(x => x.id !== c.iou);
        let paid = 0;
        if (honor) s.forced[seat] = true;
        else { paid = Math.min(ruleOf(s).pen, s.players[seat].coins); pay(s, seat, -paid, '赖账赔付'); pay(s, c.holder, paid, '赖账赔付'); }
        log(s, seat, 'action', say || (honor ? '行，人情我还。' : '这回不行，钱你拿着。'), { type: 'answer', honor, paid, signer: seat, holder: c.holder }, a.reason);
        log(s, -1, 'system', honor ? `${nm(s, seat)}履约，本次必投赞成，条子撕掉。` : `${nm(s, seat)}赖账，赔给${nm(s, c.holder)} ${paid} 枚，条子撕掉。`, { type: 'note' });
        s.pendingCall = null;
        advanceCallers(s);
        break;
      }
      case 'vote':
        if (typeof a.yes !== 'boolean') throw new Error('请选择赞成或反对');
        if (a.slam && !s.slams[seat]) throw new Error('桌子只能拍一次，已经拍过了');
        s.votes[seat] = { yes: a.yes, slam: a.slam === true, say, reason: a.reason || '' };
        maybeResolve(s);
        break;
      case 'guess': {
        const g = {};
        ALL.forEach(i => { if (i !== seat) { if (!a.guess || !TAGS.includes(a.guess[i])) throw new Error('四位表亲都要猜一个标签'); g[i] = a.guess[i]; } });
        s.guesses[seat] = g;
        if (ALL.every(i => s.guesses[i])) finish(s);
        break;
      }
      default: throw new Error('没有这种行动');
    }
    return s;
  }

  function nextRound(s) {
    s.proposal = null; s.last = null; s.lottery = []; s.draft = 0; s.asks = []; s.deal = null; s.forced = {};
    if (s.round >= ROUNDS) {
      s.phase = 'guess'; s.turn = -1; s.table = [];
      log(s, -1, 'system', '东西分完了。最后一件事：各自写下另外四人最放不下的是什么，猜中一个得 2 分。', { type: 'guess' });
      return;
    }
    s.round++; s.rule = s.rules[s.round - 1];
    s.leader = left(s.firstLeader, s.round - 1);
    s.table = s.deck[s.round - 1].slice();
    s.phase = 'speak'; s.turn = left(s.leader); s.interjected = false; s.spoken = 0;
    s.history.push({ round: s.round, rule: s.rule, leader: s.leader, items: s.table.slice(), drafts: [], outcome: '', lottery: null });
    log(s, -1, 'system', `第 ${s.round} 轮，${nm(s, s.leader)}主事。桌上是${s.table.map(i => ITEMS[i].name).join('、')}。`, { type: 'round', items: s.table.slice(), leader: s.leader });
    if (s.rule !== 'plain') log(s, -1, 'system', `今天的家规：${ruleOf(s).name}。${ruleOf(s).desc}`, { type: 'rule', rule: s.rule });
  }

  function drawOne(s, a, say) {
    const k = s.lottery.length;
    if (k === 0) {
      s.proposal = null; s.last = null; s.asks = []; s.deal = null; s.forced = {};
      if (say && ALL.includes(a.sayer)) log(s, a.sayer, 'say', say, { type: 'draw' });
    }
    const who = Math.floor(rand(s) * N), id = s.table[k];
    s.lottery.push(who); s.players[who].items.push(id);
    log(s, -1, 'result', `抓阄：${ITEMS[id].name}，归${nm(s, who)}。`, { type: 'lot', item: id, seat: who });
    if (s.lottery.length === 4) {
      ALL.forEach(i => pay(s, i, -Math.min(ruleOf(s).tea, s.players[i].coins), '茶水钱'));
      log(s, -1, 'system', `阄抓完了，每人付 ${ruleOf(s).tea} 枚茶水钱，不够的有多少付多少。${haul(s, s.lottery)}`, { type: 'tea' });
      const rec = s.history[s.history.length - 1];
      rec.outcome = 'lottery'; rec.lottery = s.lottery.slice();
      s.phase = 'intermission';
    }
  }

  function finish(s) {
    const scores = s.players.map((p, i) => {
      const items = p.items.map(id => ({ id, face: ITEMS[id].face, mod: modOf(p.mind, ITEMS[id].tag), value: valueOf(p.mind, id) }));
      const itemPts = items.reduce((t, x) => t + x.value, 0);
      const sets = TAGS.map(tag => ({ tag, n: tagCount(p.items, tag) })).filter(x => x.n > 1).map(x => ({ tag: x.tag, n: x.n, pts: setPts(x.n) }));
      const setsPts = sets.reduce((t, x) => t + x.pts, 0);
      const ious = s.ious.filter(u => u.holder === i && u.signer !== i).length;
      const hits = ALL.filter(j => j !== i && s.guesses[i][j] === s.players[j].mind.deep);
      return { seat: i, items, itemPts, sets, setsPts, coins: p.coins, ious, hits, insight: hits.length * 2, total: itemPts + setsPts + p.coins + ious + hits.length * 2 };
    });
    const cmp = (a, b) => b.total - a.total || b.insight - a.insight || b.items.length - a.items.length;
    const rank = scores.slice().sort(cmp);
    const winners = rank.filter(x => cmp(x, rank[0]) === 0).map(x => x.seat);
    s.phase = 'over'; s.turn = -1;
    s.result = { winners, scores, ranking: rank.map(x => x.seat), reason: `${winners.map(i => nm(s, i)).join('、')}以 ${rank[0].total} 分${winners.length > 1 ? '并列' : ''}得胜` };
    log(s, -1, 'result', `分家完毕。${s.result.reason}。`, { type: 'over', winners });
  }

  /* —— 视图：只给有权看到的信息 —— */
  function viewFor(s, seat) {
    const all = seat === 'god' || s.phase === 'over';
    const me = typeof seat === 'number' ? seat : -1;
    const v = clone({
      phase: s.phase, round: s.round, rule: s.rule, draft: s.draft, leader: s.leader, turn: s.turn, table: s.table, proposal: s.proposal, forced: s.forced,
      asks: s.asks, deal: s.deal, askCap: askCap(s), asked: s.asked, pendingCall: s.pendingCall, interjected: s.interjected, spoken: s.spoken, lottery: s.lottery, last: s.last, slams: s.slams,
      ious: s.ious, history: s.history, ledger: s.ledger, result: s.result, options: s.options
    });
    v.me = me;
    v.players = s.players.map((p, i) => ({ name: p.name, persona: p.persona, coins: p.coins, items: p.items.slice(), mind: all || i === me ? clone(p.mind) : null }));
    v.voted = s.phase === 'vote' ? Object.keys(s.votes).map(Number) : [];
    v.votes = {}; if (s.phase === 'vote') Object.keys(s.votes).forEach(k => { if (all || +k === me) v.votes[k] = s.votes[k].yes; });
    v.guesses = {}; Object.keys(s.guesses).forEach(k => { if (all || +k === me) v.guesses[k] = clone(s.guesses[k]); });
    v.log = s.log.filter(e => all || e.visibleTo === 'all' || e.visibleTo.includes(me)).map(e => {
      const c = clone(e); if (!all) delete c.reason; return c;
    });
    v.legal = ALL.includes(me) ? clone(legalActions(s, me)) : [];
    return v;
  }

  const isOver = s => s.phase === 'over' ? clone(s.result) : null;
  // 当前需要谁行动；-1 表示由桌面自动推进
  function waiting(s) {
    if (s.phase === 'over') return [];
    if (s.phase === 'intermission' || s.phase === 'lottery') return [-1];
    if (s.phase === 'vote') return waitingVotes(s);
    if (s.phase === 'guess') return ALL.filter(i => !s.guesses[i]);
    return [s.turn];
  }

  NS.game = { createGame, legalActions, applyAction, viewFor, isOver, waiting, validateProposal, payersOf, eligibleCalls, askCap, ruleOf, setBonus, worthOf, ownedBefore, modOf, valueOf, left, hashSeed, rand, ALL };
})(typeof window !== 'undefined' ? window : globalThis);
