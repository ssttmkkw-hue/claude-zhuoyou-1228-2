/* 渲染、输入、对局调度 */
(function (root) {
  const NS = root.FenJia;
  const { TAGS, ITEMS, PERSONAS, setPts } = NS.data, G = NS.game, A = NS.ai, ALL = G.ALL;
  const $ = id => document.getElementById(id);
  const SPEEDS = [[0.5, '0.5×'], [1, '1×'], [2, '2×'], [4, '4×'], [0, '极速']];
  const LEVELS = [['easy', '新手'], ['normal', '普通'], ['hard', '高手']];

  /* —— 小工具 —— */
  function h(tag, props, ...kids) {
    const e = document.createElement(tag);
    Object.entries(props || {}).forEach(([k, v]) => {
      if (v === undefined || v === null || v === false) return;
      if (k === 'on') e.addEventListener('click', v);
      else if (k === 'cls') e.className = v;
      else if (k === 'c') e.style.setProperty('--c', v);
      else if (k in e && typeof v !== 'string') e[k] = v;
      else e.setAttribute(k, v);
    });
    kids.flat(3).forEach(x => { if (x !== null && x !== undefined && x !== false) e.append(x.nodeType ? x : document.createTextNode(String(x))); });
    return e;
  }
  const put = (el, ...kids) => { el.replaceChildren(...kids.flat(3).filter(x => x !== null && x !== undefined && x !== false && x !== '')); };
  const btn = (text, on, cls, extra) => h('button', Object.assign({ type: 'button', on, cls }, extra), text);
  const chip = (text, sel, on, extra) => btn(text, on, sel ? 'on' : '', Object.assign({ 'aria-pressed': String(!!sel) }, extra));
  const store = {
    get(k, d) { try { const v = JSON.parse(localStorage.getItem('fenjia.' + k)); return v === null ? d : v; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('fenjia.' + k, JSON.stringify(v)); } catch (e) { /* 无痕模式等：静默 */ } }
  };
  const sgn = n => (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(n);
  const num = n => n < 0 ? '−' + -n : String(n);
  const per = i => PERSONAS[S.state.players[i].persona];
  const nm = i => S.state.players[i].name;
  const nmk = i => nm(i) + (i === S.human ? '（kk）' : '');
  const av = i => h('span', { cls: 'av', c: per(i).color, 'aria-hidden': 'true' }, per(i).face);

  /* —— 局面 —— */
  const S = {
    id: 0, state: null, shown: null, table: null, queue: [], shownLog: 0, timer: null, paused: false, awaiting: false,
    human: -1, view: 'suspense', sawGod: false, held: false, bet: null, notes: null, form: null, stick: true, ended: false, result: false,
    speed: Math.max(0, Math.min(4, +store.get('speed', 1) || 0)), level: store.get('level', 'normal'), auto: !!store.get('auto', false), pickSeat: -1
  };
  if (!LEVELS.some(l => l[0] === S.level)) S.level = 'normal';
  const over = () => S.state && S.state.phase === 'over';
  const viewer = () => S.view === 'god' ? 'god' : S.human;

  // 唯一的定时器：任何重新排程都先清掉旧的，并核对对局编号
  function later(ms, fn) {
    clearTimeout(S.timer);
    const id = S.id;
    S.timer = setTimeout(() => { S.timer = null; if (id === S.id) fn(); }, ms);
  }
  const stopTimer = () => { clearTimeout(S.timer); S.timer = null; };

  function start(seed, human) {
    stopTimer(); S.id++; S.review = false;
    if (!seed) seed = String(Math.floor(Math.random() * 1e9));
    const seats = NS.data.defaultSeats(); if (human >= 0) seats[human].human = true;
    S.state = S.shown = G.createGame({ seed, seats, options: { difficulty: S.level } });
    S.table = A.createTable(seed); S.queue = S.state.log.slice(); S.shownLog = 0;
    S.human = human; S.view = 'suspense'; S.sawGod = false; S.paused = false; S.awaiting = false; S.form = null; S.stick = true; S.ended = false; S.held = false; S.bet = null;
    S.notes = ALL.map(() => ({}));
    $('log').replaceChildren(); $('notes').classList.remove('open'); dropDlg(); renderAll(); persist(); later(250, tick);
  }
  /* —— 续局：每走一步就存在本机，刷新或误关后能接着打 —— */
  const SAVE_V = 2; // 规则加了字段就加一，旧存档作废重开
  function persist() { if (S.state && !S.ended) store.set('save', { v: SAVE_V, state: S.state, table: S.table.save(), human: S.human, notes: S.notes, sawGod: S.sawGod, bet: S.bet }); }
  function savedGame() {
    const g = store.get('save', null);
    return g && g.v === SAVE_V && g.state && g.table && Array.isArray(g.state.players) && Array.isArray(g.state.log) ? g : null;
  }
  function restore(g) {
    stopTimer(); S.id++;
    S.state = S.shown = g.state; S.table = A.createTable(g.state.seed, { saved: g.table }); S.queue = []; S.shownLog = g.state.log.length ? g.state.log[g.state.log.length - 1].id : 0;
    Object.assign(S, { human: ALL.includes(g.human) ? g.human : -1, notes: g.notes || ALL.map(() => ({})), sawGod: !!g.sawGod, bet: g.bet || null, view: 'suspense', paused: false, awaiting: false, form: null, stick: true, ended: false, held: false, review: false });
    dropDlg(); renderAll(); later(250, tick);
  }

  function apply(a) {
    S.state = G.applyAction(S.state, a); persist();
    const max = S.queue.length ? S.queue[S.queue.length - 1].id : S.shownLog;
    S.queue.push(...S.state.log.filter(e => e.id > max));
    // 表决先逐条亮票，再盖章更新桌面
    if (!S.queue.length || (a.type !== 'vote' && a.type !== 'guess')) { S.shown = S.state; renderBoard(); }
  }
  // 推进一条可见事件；返回该事件，或 null（等人 / 结束）
  function advance() {
    for (let guard = 0; guard < 30; guard++) {
      if (S.queue.length) {
        const e = S.queue.shift(); S.shownLog = e.id; appendLog(e.id); if (e.data.slam) thump();
        if (!S.queue.length && S.shown !== S.state) { S.shown = S.state; renderBoard(); }
        return e;
      }
      if (over()) { finish(); return null; }
      const a = S.table.next(S.state, S.human);
      if (!a) { S.awaiting = true; S.shown = S.state; renderBoard(); renderDock(); return null; }
      apply(a);
    }
    return null;
  }
  // 有人拍桌子，桌面跟着震一下
  function thump() {
    const b = $('center'); b.classList.remove('thump'); void b.offsetWidth; b.classList.add('thump');
  }
  function delayOf(e) {
    const sp = SPEEDS[S.speed][0]; if (!sp) return 0;
    return Math.min(3500, 900 + 45 * e.text.length) / sp;
  }
  function tick() {
    if (S.awaiting || S.ended) return;
    const e = advance();
    if (e && !S.paused) later(delayOf(e), tick);
  }
  function resume() { if (!S.paused && !S.awaiting && !S.ended) later(60, tick); }
  function setPaused(p) { S.paused = p; if (p) stopTimer(); else resume(); renderCtrl(); }

  function humanAct(a) {
    try {
      a.seat = S.human;
      const form = S.form;
      S.awaiting = false; S.form = null; S.paused = false; S.stick = true;
      try { apply(a); } catch (err) { S.form = form; throw err; } // 没成的话，写到一半的方案要留着
      closeDlg(); renderDock(); renderCtrl(); resume();
    } catch (err) { S.awaiting = true; renderDock(); toast(err.message); }
  }
  const letAI = () => humanAct(S.table.decideFor(S.state, S.human));

  function takeSeat(i) {
    stopTimer(); S.human = i; S.bet = null; S.view = 'suspense'; S.awaiting = false; S.form = null; dropDlg(); renderAll(); persist(); setPaused(false);
  }
  function leaveSeat() {
    stopTimer(); S.human = -1; S.awaiting = false; S.form = null; $('notes').classList.remove('open'); dropDlg(); renderAll(); persist(); resume();
  }

  function finish() {
    if (S.ended) return;
    S.ended = true; stopTimer(); store.set('save', null); renderAll();
    const st = store.get('stats', {}) || {}; st.games = (st.games || 0) + 1;
    if (S.human >= 0) { st.mine = (st.mine || 0) + 1; if (S.state.result.winners.includes(S.human)) st.wins = (st.wins || 0) + 1; }
    if (S.bet) { st.bets = (st.bets || 0) + 1; if (betHit()) st.betWins = (st.betWins || 0) + 1; }
    store.set('stats', st);
    renderCtrl(); showResult(st);
    autoNext();
  }
  function autoNext() {
    if (S.ended && S.auto && !S.review) later(8000, () => start('', S.human)); else if (S.ended) stopTimer();
  }

  /* —— 押宝：观战时猜谁会赢。只能在前三轮押，看过上帝视角就不算数 —— */
  const BET_LAST = 3;
  const canBet = () => S.human < 0 && !S.ended && !S.sawGod && !S.bet && S.shown.round <= BET_LAST;
  const betHit = () => !!S.bet && S.state.result.winners.includes(S.bet.seat);
  function placeBet(i) { if (!canBet()) return; S.bet = { seat: i, round: Math.max(1, S.shown.round) }; persist(); closeDlg(); renderBoard(); toast(`押了${nm(i)}赢，终局见分晓`, true); }

  /* —— 渲染 —— */
  function renderAll() { renderBoard(); renderLog(); renderDock(); renderCtrl(); renderNotes(); }
  function renderCtrl() {
    $('btnPause').textContent = S.paused ? '继续' : '暂停'; $('btnPause').classList.toggle('on', S.paused);
    $('btnSpeed').textContent = SPEEDS[S.speed][1]; $('btnSpeed').setAttribute('aria-label', '速度 ' + SPEEDS[S.speed][1]);
    $('btnView').textContent = S.view === 'god' ? '上帝' : '悬念'; $('btnView').classList.toggle('on', S.view === 'god');
    $('btnView').disabled = S.human >= 0 && !over();
    $('btnView').setAttribute('aria-label', '切换视角，当前' + (S.view === 'god' ? '上帝' : '悬念'));
    $('btnNotes').hidden = S.human < 0;
    document.body.classList.toggle('godview', S.view === 'god');
    $('btnPause').disabled = S.ended;
    $('btnStep').textContent = S.ended ? '结算' : '单步';
    $('btnSit').hidden = S.human >= 0 || S.ended;
  }
  const PHASE = { speak: '开口', propose: '拟方案', haggle: '还价', deal: '还价', call: '还人情', answer: '还人情', vote: '表决', lottery: '抓阄', guess: '猜心事', over: '已分完' };
  function renderBoard() {
    const s = S.shown, v = G.viewFor(s, viewer());
    $('status').textContent = !s.round ? '开席' : s.phase === 'over' || s.phase === 'guess' ? PHASE[s.phase]
      : `${s.round}/5轮 ${nm(s.leader)}主事·${PHASE[s.phase] ? (s.draft === 2 && s.phase === 'propose' ? '拟二稿' : PHASE[s.phase]) : '落定'}` + (S.human >= 0 ? `·我${s.players[S.human].coins}枚` : '');
    const p = v.proposal, live = p && s.phase !== 'speak';
    const own = G.ownedBefore(v, v.round), rule = G.ruleOf(v);
    const gain = i => packWorth(v, i, v.table.filter((_, k) => p.alloc[k] === i)) + p.coins[i] + slipNet(v, p, i) + (p.alloc.includes(i) ? 0 : rule.bare);
    const rb = $('rule'); rb.hidden = !v.table.length;
    if (!rb.hidden) put(rb, h('b', {}, '家规·' + rule.name), rule.desc);
    rb.classList.toggle('hot', v.rule !== 'plain');

    $('seats').replaceChildren(...v.players.map((q, i) => {
      const god = v.players[i].mind && (S.view === 'god' || i === S.human);
      const others = v.ious.filter(u => u.holder === i && u.signer !== i);
      return h('button', { type: 'button', cls: 'seat' + (s.turn === i ? ' turn' : '') + (i === S.human ? ' me' : ''), on: () => showSeat(i), 'aria-label': `${nmk(i)}，${q.coins} 枚，${q.items.length} 件，${v.slams[i] ? '还能拍一次桌子' : '桌子已拍过'}，点开详情` },
        av(i), h('span', { cls: 'nm', style: 'color:' + per(i).color }, i === S.human ? nm(i) + '·kk' : nm(i)),
        S.bet && S.bet.seat === i && h('span', { cls: 'bet' }, '押'),
        seatMark(v, i),
        s.phase !== 'over' && h('span', { cls: 'palm' + (v.slams[i] ? '' : ' used'), title: v.slams[i] ? '还能拍一次桌子' : '桌子已经拍过了' }, '拍'),
        s.leader === i && s.phase !== 'over' && h('span', { cls: 'lead' }, '主'),
        h('span', { cls: 'sub' }, `${q.coins}枚 ${q.items.length}件` + (others.length ? ` 条${others.length}` : '')),
        h('span', { cls: 'more' }, q.items.length ? q.items.map(id => ITEMS[id].name).join('、') : '还没分到东西', others.length ? `；持${others.map(u => nm(u.signer)).join('、')}的条子` : ''),
        god && h('span', { cls: 'god' + (S.view === 'god' ? '' : ' own') }, h('i', {}, `念${q.mind.deep}`), h('i', {}, `喜${q.mind.light}`), h('i', {}, `嫌${q.mind.hate}`)),
        S.view === 'god' && s.phase !== 'over' && h('span', { cls: 'god' }, `现值 ${standing(v, i)} 分`),
        S.view === 'god' && live && s.phase !== 'lottery' && h('span', { cls: 'god' }, '此案', sgn(gain(i)) || 0));
    }));

    $('items').replaceChildren(...v.table.map((id, k) => {
      const it = ITEMS[id], to = s.phase === 'lottery' || (s.phase === 'intermission' && s.lottery.length) ? s.lottery[k] : live ? p.alloc[k] : undefined;
      return h('div', { cls: 'item' + (it.burden ? ' burden' : '') },
        h('div', { cls: 'hd' }, h('span', { cls: 'tag' }, it.tag), h('b', {}, it.name), h('span', { cls: 'face' + (it.face < 0 ? ' neg' : ''), 'aria-label': '面值' + it.face }, num(it.face))),
        h('div', { cls: 'story' }, it.story),
        h('div', { cls: 'ft' },
          to !== undefined && h('span', { cls: 'to', c: per(to).color }, '归' + nm(to)),
          S.human >= 0 && v.players[S.human].mind && S.view !== 'god' && h('span', {}, '对我 ', h('strong', {}, num(G.worthOf(v.players[S.human].mind, own[S.human], id, rule))), setTip(own[S.human], id)),
          S.view === 'god' && h('div', { cls: 'vals' }, ALL.map(i => h('span', { c: per(i).color, title: nm(i) }, per(i).face + num(G.worthOf(v.players[i].mind, own[i], id, rule)))))));
    }));
    if (!v.table.length) $('items').append(h('div', { cls: 'item', style: 'grid-column:1/-1' }, s.round ? '八仙桌空了。东西都有了去处，只剩心里那点话。' : '茶刚沏上，外婆的旧物一会儿就搬上来。'));

    if (S.tips && S.human >= 0) renderNotes();
    const box = $('plan'); box.hidden = !live || s.phase === 'lottery';
    if (!box.hidden) {
      const mine = S.human >= 0 && S.view !== 'god' ? ` 我得 ${sgn(gain(S.human)) || 0}。` : '';
      const last = s.last;
      put(box, `${nm(p.seat)}的方案：${moneyText(p)}`, mine, s.phase === 'vote' ? ` 正在表决（${v.voted.length + 1}/5）` : '',
        last && h('span', { cls: 'stamp' + (last.passed ? '' : ' bad') }, last.unanimous ? '全票' : last.passed ? '通过' : '未过'));
    }
  }
  // 还价、锁票的状态挂在座位上，表决前一眼看清
  function seatMark(v, i) {
    if (!v.proposal || !['haggle', 'deal', 'call', 'answer', 'vote'].includes(v.phase)) return null;
    const x = v.asks.find(y => y.seat === i);
    if (v.forced[i]) return h('span', { cls: 'mark ok' }, '必赞成');
    return x ? h('span', { cls: 'mark' + (v.phase === 'haggle' || v.phase === 'deal' ? '' : ' off') }, `要${x.coins}枚`) : null;
  }
  // 方案里的条子给某人带来几分：收到别人署名的 +1，交出去的 −1。照办之后条子已经易手，所以先认方案里记的 from
  function slipNet(v, p, i) {
    return p.ious.reduce((n, t) => { const u = v.ious.find(x => x.id === t.id) || t; return u.signer === i ? n : n + (t.to === i ? 1 : 0) - ((t.from === undefined ? u.holder : t.from) === i ? 1 : 0); }, 0);
  }
  // 某人一次拿到若干件的价值，含成套与补贴
  function packWorth(v, i, ids) {
    const have = G.ownedBefore(v, v.round)[i].slice(); let t = 0;
    ids.forEach(id => { t += G.worthOf(v.players[i].mind, have, id, G.ruleOf(v)); have.push(id); });
    return t;
  }
  const standing = (v, i) => { const q = v.players[i]; return q.items.reduce((t, id) => t + G.valueOf(q.mind, id), 0) + G.setBonus(q.items) + q.coins + v.ious.filter(u => u.holder === i && u.signer !== i).length; };
  function setTip(have, id) {
    const n = have.filter(x => ITEMS[x].tag === ITEMS[id].tag).length, d = setPts(n + 1) - setPts(n);
    return d ? h('span', { cls: 'set' }, `凑套+${d}`) : null;
  }
  function setText(items) {
    return TAGS.map(t => [t, items.filter(id => ITEMS[id].tag === t).length]).filter(x => x[1] > 1).map(x => `${x[0]}×${x[1]}（+${setPts(x[1])}）`).join('、');
  }
  function moneyText(p) {
    const c = ALL.filter(i => p.coins[i]).sort((a, b) => p.coins[a] - p.coins[b]).map(i => `${nm(i)}${p.coins[i] < 0 ? '出' : '得'} ${Math.abs(p.coins[i])} 枚`);
    const u = p.ious.map(t => `${nm(t.from)}给${nm(t.to)}一张${t.signer === t.from ? '自己' : nm(t.signer)}署名的人情条`);
    return c.concat(u).join('，') ? c.concat(u).join('，') + '。' : '不动铜钱。';
  }

  function entryEl(e) {
    const d = e.data, god = S.view === 'god' && e.reason;
    if (e.seat < 0) return h('div', { cls: 'sys' + (d.type === 'round' ? ' round' : e.kind === 'result' ? ' res' : '') }, e.text);
    return h('div', { cls: 'msg' + (e.seat === S.human ? ' mine' : '') + (d.slam ? ' slam' : '') }, av(e.seat), h('div', { cls: 'bd' },
      h('div', { cls: 'who' }, nmk(e.seat) + (d.type === 'interject' ? ' 插话' : d.type === 'propose' ? (d.draft === 1 ? ' 提一稿' : ' 提二稿') : d.type === 'call' ? ' 要还人情' : d.type === 'haggle' ? ` 还价 +${d.coins}` : d.type === 'deal' ? (d.with < 0 ? ' 不添' : ` 答应${nm(d.with)} +${d.coins}`) : ''),
        d.type === 'vote' && h('span', { cls: 'vote ' + (d.yes ? 'y' : 'n') }, (d.slam ? '拍桌子' : '') + (d.yes ? '赞成' + (d.slam ? ' ×2' : '') : '反对' + (d.slam ? '，再抵一票' : '')))),
      h('div', { cls: 'tx' }, e.text),
      d.type === 'propose' && h('div', { cls: 'sheet' }, d.items.map((id, k) => h('div', {}, `${ITEMS[id].name} → ${nm(d.proposal.alloc[k])}`)), h('div', {}, moneyText(d.proposal))),
      god && h('div', { cls: 'why' }, '心里想：' + e.reason)));
  }
  const entries = () => G.viewFor(S.state, viewer()).log.filter(e => e.id <= S.shownLog);
  function renderLog() { $('log').replaceChildren(...entries().map(entryEl)); scrollLog(); }
  function appendLog(id) { const e = G.viewFor(S.state, viewer()).log.find(x => x.id === id); if (e) $('log').append(entryEl(e)); scrollLog(); }
  function scrollLog() { const l = $('log'); if (S.stick) l.scrollTop = l.scrollHeight; $('btnLatest').hidden = S.stick; }

  /* —— kk 的操作区 —— */
  function renderDock() {
    const box = $('dock'), show = S.awaiting && S.human >= 0 && !S.ended;
    const was = !box.hidden;
    box.hidden = !show; document.body.classList.toggle('acting', show);
    if (!show) { scrollLog(); return; }
    const top = was ? box.scrollTop : 0;
    const v = G.viewFor(S.state, S.human);
    const body = { speak: dockSpeak, propose: dockPropose, haggle: dockHaggle, deal: dockDeal, call: dockCall, answer: dockAnswer, vote: dockVote, guess: dockGuess }[v.phase];
    put(box, body ? body(v) : []); box.scrollTop = top; scrollLog();
  }
  const aiBtn = () => btn('替我决定', letAI);
  const others = () => [1, 2, 3, 4].map(k => G.left(S.human, k));

  const KINDS = [['want', '想要'], ['nowant', '不想要'], ['offer', '出钱要'], ['promise', '许诺'], ['expose', '揭底'], ['chat', '打哈哈']];
  function dockSpeak(v) {
    const blank = () => ({ kind: 'want', item: v.table[0], coins: 1, target: others()[0], tag: TAGS[0] });
    const f = S.form = S.form && S.form.type === 'speak' ? S.form : { type: 'speak', claims: [blank()], cur: 0, salt: 0 };
    const c = f.claims[f.cur], money = v.players[S.human].coins;
    const set = o => { Object.assign(c, o); renderDock(); };
    const clean = f.claims.map(x => ({ want: { kind: 'want', item: x.item }, nowant: { kind: 'nowant', item: x.item }, offer: { kind: 'offer', item: x.item, coins: x.coins }, promise: { kind: 'promise', target: x.target }, expose: { kind: 'expose', target: x.target, tag: x.tag }, chat: { kind: 'chat' } }[x.kind]));
    const say = S.table.preview(S.state, S.human, clean, f.salt);
    return [
      h('h2', {}, '轮到你开口（说了不算数，但人家会记得）'),
      f.claims.length > 1 && h('div', { cls: 'chips' }, f.claims.map((_, i) => chip(i ? '第二句' : '第一句', f.cur === i, () => { f.cur = i; renderDock(); })), btn('去掉第二句', () => { f.claims.pop(); f.cur = 0; renderDock(); })),
      h('div', { cls: 'chips kinds' }, KINDS.map(k => chip(k[1], c.kind === k[0], () => set({ kind: k[0] }), { disabled: k[0] === 'offer' && !money }))),
      ['want', 'nowant', 'offer'].includes(c.kind) && h('div', { cls: 'chips' }, v.table.map(id => chip(ITEMS[id].name, c.item === id, () => set({ item: id })))),
      c.kind === 'offer' && stepper(c.coins, n => set({ coins: n }), 1, money, '枚'),
      (c.kind === 'promise' || c.kind === 'expose') && h('div', { cls: 'chips' }, others().map(i => chip(nm(i), c.target === i, () => set({ target: i })))),
      c.kind === 'expose' && h('div', { cls: 'chips' }, TAGS.map(t => chip(t, c.tag === t, () => set({ tag: t })))),
      h('div', { cls: 'say' }, `「${say}」`),
      h('div', { cls: 'row acts' }, btn('说出口', () => humanAct({ type: 'speak', claims: clean, say }), 'main'), btn('换个说法', () => { f.salt++; renderDock(); }),
        f.claims.length < 2 && btn('再加一句', () => { f.claims.push(blank()); f.cur = 1; renderDock(); }), aiBtn())
    ];
  }
  function stepper(n, set, lo, hi, unit) {
    return h('div', { cls: 'step' }, btn('−', () => set(n - 1), '', { disabled: n <= lo, 'aria-label': '减一' }), h('b', {}, num(n) + (unit || '')), btn('＋', () => set(n + 1), '', { disabled: n >= hi, 'aria-label': '加一' }));
  }

  function newDraft(v) { return { type: 'propose', alloc: v.table.map(() => -1), coins: [0, 0, 0, 0, 0], ious: [] }; }
  function dockPropose(v) {
    if (!S.form || S.form.type !== 'propose') S.form = newDraft(v);
    return [h('h2', {}, `轮到你提${v.draft === 1 ? '一' : '二'}稿`),
      h('p', { cls: 'hint' }, `需要${needText(v)}票赞成（含你自己），付钱付条的人必须画押。没过的话，${v.draft === 1 ? nm(G.left(v.leader)) + '来提二稿' : '就抓阄'}。`),
      h('div', { cls: 'row' }, btn('写方案', showPropose, 'main'), btn('帮我起草', () => { aiDraft(); showPropose(); }), aiBtn())];
  }
  function aiDraft() {
    const p = S.table.decideFor(S.state, S.human).proposal;
    S.form = { type: 'propose', alloc: p.alloc.slice(), coins: p.coins.slice(), ious: p.ious.slice() };
  }
  const needText = v => G.ruleOf(v).need === 4 ? '四' : '三';
  const gainLine = (v, p) => {
    const mind = v.players[S.human].mind;
    const got = v.table.filter((_, k) => p.alloc[k] === S.human);
    const have = G.ownedBefore(v, v.round)[S.human], parts = got.map(id => `${ITEMS[id].name} ${sgn(G.valueOf(mind, id)) || 0}`);
    const extra = G.setBonus(have.concat(got)) - G.setBonus(have), haul = got.some(id => ITEMS[id].burden) ? G.ruleOf(v).haul : 0, bare = got.length || p.alloc.includes(-1) ? 0 : G.ruleOf(v).bare;
    if (extra) parts.push(`成套 +${extra}`); if (haul) parts.push(`补贴 +${haul}`); if (bare) parts.push(`空手红包 +${bare}`);
    if (p.coins[S.human]) parts.push(`铜钱 ${sgn(p.coins[S.human])}`);
    const slips = slipNet(v, p, S.human); if (slips) parts.push(`人情条 ${sgn(slips)}`);
    const sum = got.reduce((t, id) => t + G.valueOf(mind, id), 0) + extra + haul + bare + p.coins[S.human] + slips;
    return { sum, text: parts.length ? parts.join('，') : '什么都没有' };
  };
  function showPropose() {
    const v = G.viewFor(S.state, S.human), f = S.form, me = S.human, mind = v.players[me].mind, own = G.ownedBefore(v, v.round);
    const draw = () => {
      const keep = $('dlg').querySelector('.db'), top = keep ? keep.scrollTop : 0;
      f.coins[me] = 0; f.coins[me] = -f.coins.reduce((a, b) => a + b, 0);
      const missing = f.alloc.includes(-1), err = missing ? '还有物件没定归属' : G.validateProposal(v, f), g = gainLine(v, f), pays = G.payersOf(f, v.ious);
      const free = v.ious.filter(u => !f.ious.some(t => t.id === u.id));
      const selU = h('select', { 'aria-label': '选哪张条子' }, free.map(u => h('option', { value: String(u.id) }, `${nm(u.holder)}手里·${u.signer === u.holder ? '自己' : nm(u.signer)}署名`)));
      const mineU = free.find(u => u.holder === me); if (mineU) selU.value = String(mineU.id);
      const selT = h('select', { 'aria-label': '条子给谁' }, others().concat(me).map(i => h('option', { value: String(i) }, '给' + nmk(i))));
      openDlg(`提${v.draft === 1 ? '一' : '二'}稿`, [
        v.table.map((id, k) => h('div', { cls: 'pitem' },
          h('div', { cls: 'phd' }, h('span', { cls: 'tag' }, ITEMS[id].tag), h('b', {}, ITEMS[id].name), h('span', { cls: 'hint' }, `面值 ${num(ITEMS[id].face)}，对我 ${num(G.worthOf(mind, own[me], id, G.ruleOf(v)))}`, setTip(own[me], id))),
          h('div', { cls: 'own' }, ALL.map(i => chip(i === me ? '我' : nm(i), f.alloc[k] === i, () => { f.alloc[k] = i; draw(); }, { c: per(i).color, 'aria-label': `${ITEMS[id].name}归${nmk(i)}` }))))),
        h('h3', {}, '铜钱（差额都由你收付）'),
        others().map(i => h('div', { cls: 'pcoin' }, av(i), h('span', { cls: 'grow' }, `${nm(i)}（有 ${v.players[i].coins} 枚）`), stepper(f.coins[i], n => { f.coins[i] = n; draw(); }, -v.players[i].coins, 50))),
        h('div', { cls: 'pcoin' }, av(me), h('b', { cls: 'grow' }, `我（有 ${v.players[me].coins} 枚）`), h('b', { cls: f.coins[me] < 0 ? 'neg' : '' }, sgn(f.coins[me]) || '0')),
        h('h3', {}, '人情条'),
        f.ious.map((t, n) => { const u = v.ious.find(x => x.id === t.id); return h('div', { cls: 'row' }, h('span', { cls: 'grow' }, `${nm(u.holder)}把${nm(u.signer)}署名的条子给${nm(t.to)}`), btn('去掉', () => { f.ious.splice(n, 1); draw(); })); }),
        free.length > 0 && h('div', { cls: 'row' }, selU, selT, btn('加上', () => {
          const u = v.ious.find(x => x.id === +selU.value), to = +selT.value;
          if (u.holder === to) { toast('条子本来就在那人手里'); return; }
          f.ious.push({ id: u.id, to }); draw();
        }))
      ], [
        h('div', {}, h('b', {}, `我得 ${sgn(g.sum) || 0}`), `（${g.text}）`),
        h('div', { cls: 'hint' }, pays.length ? '需要画押：' + pays.map(i => i === me ? '我' : nm(i)).join('、') : '没有人需要画押'),
        !err && soundLine(f),
        err && h('div', { cls: 'err', role: 'status' }, err),
        h('div', { cls: 'row' }, btn('提交', () => humanAct({ type: 'propose', say: humanLine(v, f), proposal: { alloc: f.alloc, coins: f.coins, ious: f.ious } }), 'main', { disabled: !!err }), btn('帮我起草', () => { aiDraft(); Object.assign(f, S.form); S.form = f; draw(); }), btn('先收起', closeDlg))
      ], { full: true, noClose: true });
      const nb = $('dlg').querySelector('.db'); nb.scrollTop = top;
    };
    draw();
  }
  // 探口风：按 kk 看得到的公开言行估计，不偷看心思
  function soundLine(f) {
    const r = S.table.sound(S.state, S.human, f);
    return h('div', { cls: 'sound' }, h('span', { cls: 'hint' }, '探口风：'), others().map(i => {
      const a = r.acc[i], k = a >= 0.65 ? ['y', '多半点头'] : a >= 0.4 ? ['m', '两可'] : ['n', '多半摇头'];
      return h('span', { cls: 'lean ' + k[0] }, `${nm(i)} ${k[1]}`);
    }), h('span', { cls: 'hint' }, `估计通过 ${Math.round(r.pass * 20) * 5}%`));
  }
  function humanLine(v, f) {
    const out = -f.coins[S.human];
    return out > 0 ? `单子写好了，我另添 ${out} 枚，大家看看行不行。` : '单子写好了，大家看看行不行。';
  }

  function dockHaggle(v) {
    const f = S.form = S.form && S.form.type === 'haggle' ? S.form : { type: 'haggle', n: Math.min(2, v.askCap) }, who = nm(v.proposal.seat);
    return [h('h2', {}, `要不要跟${who}还价？`), voteInfo(v),
      h('p', { cls: 'hint' }, `${who}最多答应一个人。答应了你，你就必投赞成；没答应，照常表决。`),
      h('div', { cls: 'row' }, stepper(f.n, n => { f.n = n; renderDock(); }, 1, v.askCap, '枚'), btn(`再添我 ${f.n} 枚就赞成`, () => askFor(f.n), 'main'), btn('不还价', () => askFor(0), '', { title: '快捷键 0' }), aiBtn())];
  }
  const askFor = n => humanAct({ type: 'haggle', coins: n, say: n ? `${nm(S.state.proposal.seat)}，再添我 ${n} 枚，这票我就赞成。` : '' });
  function dockDeal(v) {
    const p = v.proposal, all = v.asks.map(x => x.seat), pct = r => `估计通过 ${Math.round(r.pass * 20) * 5}%`;
    const row = (label, r, act, cls) => h('div', { cls: 'row' }, btn(label, act, cls), h('span', { cls: 'hint' }, pct(r)));
    return [h('h2', {}, '有人还价，答应谁？'),
      h('p', { cls: 'hint' }, `最多答应一位，他就必投赞成；钱等方案通过才付。照现在的单子，我得 ${sgn(gainLine(v, p).sum) || 0}。加钱谈来的票不算家和，不发家和奖。`),
      v.asks.map(x => {
        const coins = p.coins.slice(); coins[x.seat] += x.coins; coins[S.human] -= x.coins; const q = Object.assign({}, p, { coins });
        return row(`答应${nm(x.seat)}，添 ${x.coins} 枚（我得 ${sgn(gainLine(v, q).sum) || 0}）`, S.table.sound(S.state, S.human, q, { sure: [x.seat], doubt: all.filter(i => i !== x.seat) }), () => humanAct({ type: 'deal', with: x.seat, say: `好，${nm(x.seat)}，再添你 ${x.coins} 枚，说定了。` }), 'main');
      }),
      row('都不答应', S.table.sound(S.state, S.human, p, { doubt: all }), () => humanAct({ type: 'deal', with: -1, say: '单子就这样，不添了，大家表决吧。' })),
      h('div', { cls: 'row' }, aiBtn())];
  }

  function dockCall(v) {
    return [h('h2', {}, '要不要请人还人情？'),
      h('p', { cls: 'hint' }, `${nm(v.proposal.seat)}的方案就要表决。对方要么必投赞成，要么赔你 ${G.ruleOf(v).pen} 枚；条子用掉就没了。`),
      h('div', { cls: 'chips' }, v.legal.filter(a => a.iou !== null).map(a => { const u = v.ious.find(x => x.id === a.iou); return btn(`用${nm(u.signer)}的条子`, () => humanAct({ type: 'call', iou: a.iou, say: `${nm(u.signer)}，条子在我手里，这一票请你赞成。` }), 'main'); }), btn('先不用', () => humanAct({ type: 'call', iou: null })), aiBtn())];
  }
  function voteInfo(v) {
    const g = gainLine(v, v.proposal), pays = G.payersOf(v.proposal, v.ious);
    return [h('div', {}, h('b', {}, `我得 ${sgn(g.sum) || 0}`), `（${g.text}）`),
      h('div', { cls: 'hint' }, `${pays.length ? '需要画押：' + pays.map(i => i === S.human ? '我' : nm(i)).join('、') + '。' : ''}没过的话，${v.draft === 1 ? nm(G.left(v.leader)) + '来提二稿' : `就抓阄，每人付 ${G.ruleOf(v).tea} 枚`}。${G.ruleOf(v).need === 4 ? '这一轮要四票。' : ''}`)];
  }
  function dockAnswer(v) {
    const c = v.pendingCall;
    return [h('h2', {}, `${nm(c.holder)}拿出你的条子，要你赞成`), voteInfo(v),
      h('div', { cls: 'row' }, btn('履约，投赞成', () => humanAct({ type: 'answer', honor: true, say: `${nm(c.holder)}，条子我认，这票赞成。` }), 'main'), btn(`赖账，赔 ${Math.min(G.ruleOf(v).pen, v.players[S.human].coins)} 枚`, () => humanAct({ type: 'answer', honor: false, say: `${nm(c.holder)}，这回不行，铜钱你拿着。` }), 'no'), aiBtn())];
  }
  const castVote = (yes, slam) => humanAct({ type: 'vote', yes, slam: !!slam, say: slam ? (yes ? '（一拍桌子）这份单子我撑到底，赞成！' : '（一拍桌子）这么分我死活不认，反对！') : yes ? '我看可以，这字我签。' : '这个分法我不能签。' });
  function dockVote(v) {
    return [h('h2', {}, `表决${nm(v.proposal.seat)}的${v.draft === 1 ? '一' : '二'}稿，别人都写好了`), voteInfo(v),
      h('div', { cls: 'row' }, btn('赞成', () => castVote(true), 'main', { title: '快捷键 Y' }), btn('反对', () => castVote(false), 'no', { title: '快捷键 N' }), aiBtn()),
      slamRow(v)];
  }
  // 拍桌子：一局一次。胜算只按公开言行估计，和探口风是同一套
  function slamRow(v) {
    if (!v.slams[S.human]) return h('p', { cls: 'hint' }, '你这一局的桌子已经拍过了。');
    const o = S.table.chances(S.state, S.human), pc = x => `${Math.round(x * 20) * 5}%`;
    return h('div', { cls: 'slambox' }, h('div', { cls: 'hint' }, '拍桌子一局只能用一次：赞成算两票，反对则再抵掉一票。估计通过的机会：'),
      h('div', { cls: 'slamgrid' }, h('div', {}, btn('拍桌子赞成', () => castVote(true, true), 'slamy', { title: '快捷键 Shift+Y' }), h('div', { cls: 'hint' }, `${pc(o.yes)} → ${pc(o.slamYes)}`)),
        h('div', {}, btn('拍桌子反对', () => castVote(false, true), 'slamn', { title: '快捷键 Shift+N' }), h('div', { cls: 'hint' }, `${pc(o.no)} → ${pc(o.slamNo)}`))));
  }
  function dockGuess() {
    const f = S.form = S.form && S.form.type === 'guess' ? S.form : { type: 'guess', guess: Object.fromEntries(others().map(i => [i, TAGS.find(t => S.notes[i][t] === 'love')])) };
    const done = others().every(i => f.guess[i]);
    return [h('h2', {}, '猜猜他们各自最放不下什么（猜中一个 2 分）'),
      others().map(i => h('div', {}, h('b', { style: 'color:' + per(i).color }, nm(i)), h('div', { cls: 'chips' }, TAGS.map(t => chip(t, f.guess[i] === t, () => { f.guess[i] = t; renderDock(); }, { 'aria-label': `${nm(i)}深念${t}` }))))),
      h('div', { cls: 'row acts' }, btn('就这么写', () => humanAct({ type: 'guess', guess: f.guess }), 'main', { disabled: !done }), aiBtn())];
  }

  const NOTE = ['', 'love', 'hate', 'maybe'], NOTE_T = { love: '爱', hate: '厌', maybe: '？' };
  function renderNotes() {
    const box = $('notes'); box.hidden = S.human < 0; if (box.hidden) return;
    const top = box.scrollTop, m = S.state.players[S.human].mind, tips = S.tips && S.table.guessFor(S.shown, S.human);
    put(box, h('div', { cls: 'row', style: 'margin:0' }, h('h2', { cls: 'grow' }, '我的笔记'), box.classList.contains('open') && btn('收起', () => toggleNotes(false))),
      h('div', { cls: 'hint' }, `我：深念${m.deep}（+4），浅念${m.light}（+2），嫌弃${m.hate}（−2）。点标签依次标“爱 / 厌 / ？”。`),
      h('div', { cls: 'row' }, btn(S.tips ? '收起参谋' : '问问参谋', () => { S.tips = !S.tips; renderNotes(); }), h('span', { cls: 'hint' }, '只按公开言行推测，会猜错')),
      ...others().map(i => h('div', { cls: 'nrow' }, h('b', { style: 'color:' + per(i).color }, nm(i)), tips && h('span', { cls: 'hint' }, tips[i].p < 0.25 ? ' 还看不出来' : ` 多半念${tips[i].tag}（${Math.round(tips[i].p * 20) * 5}%）`), h('div', { cls: 'ntags' }, TAGS.map(t => {
        const n = S.notes[i][t] || '';
        return btn(t + (n ? NOTE_T[n] : ''), () => { S.notes[i][t] = NOTE[(NOTE.indexOf(n) + 1) % 4]; persist(); renderNotes(); }, n, { 'aria-label': `${nm(i)} ${t} ${NOTE_T[n] || '未标记'}` });
      })))));
    box.scrollTop = top;
  }
  function toggleNotes(on) { $('notes').classList.toggle('open', on); renderNotes(); }

  /* —— 弹窗 —— */
  let dlgClose = null;
  function openDlg(title, body, foot, opt) {
    const d = $('dlg'), o = opt || {}; dlgClose = o.onClose || null;
    d.className = o.full ? 'full' : ''; d.setAttribute('aria-label', title);
    put(d, h('div', { cls: 'dh' }, h('h2', {}, title), !o.noClose && btn('关闭', closeDlg)), h('div', { cls: 'db' }, body), foot && h('div', { cls: 'df' }, foot));
    if (!d.open) d.showModal();
  }
  // close 事件是异步的，会误触发下一个弹窗的回调，所以手动调用
  function closeDlg() { const d = $('dlg'), f = dlgClose; dlgClose = null; if (d.open) d.close(); if (f) f(); }
  function dropDlg() { dlgClose = null; closeDlg(); }
  $('dlg').addEventListener('cancel', e => { e.preventDefault(); closeDlg(); });
  function toast(t, ok) {
    const host = $('dlg').open ? $('dlg') : document.body, old = document.querySelector('.toast'); if (old) old.remove();
    const e = h('div', { cls: 'toast', role: 'alert', style: 'position:fixed;left:50%;top:60px;width:max-content;max-width:90vw;transform:translateX(-50%);background:' + (ok ? '#2f6b5e' : '#a8322a') + ';color:#fff;padding:8px 16px;border-radius:8px;z-index:9' }, t);
    host.append(e); setTimeout(() => e.remove(), 2600);
  }

  let seedText = '';
  let touched = false; // 有人动过手就不再自动开席
  function showStart() {
    const old = S.state ? null : savedGame();
    // 从「怎么玩」返回时会再进来一次，记住的必须是最初有没有暂停
    if (S.state && !S.ended && !S.paused) { S.held = true; setPaused(true); }
    if (S.ended) stopTimer();
    let count = S.state || touched ? 0 : 12;
    const label = () => old ? '接着上一局' + (count ? `（${count} 秒后自动继续）` : '') : count ? `开始（${count} 秒后自动开席）` : '开始';
    const go = () => { if (!old) { fresh(); return; } touched = true; try { restore(old); } catch (e) { store.set('save', null); S.state = null; fresh(); } };
    const fresh = () => { const sd = seedText.trim(); touched = true; seedText = ''; start(sd, S.pickSeat); };
    const cd = () => { if (!count) return; count--; if (!count) { go(); return; } const b = $('goBtn'); if (b) b.textContent = label(); later(1000, cd); };
    const hold = () => { touched = true; if (count) { count = 0; stopTimer(); const b = $('goBtn'); if (b) b.textContent = label(); } };
    const draw = () => {
      const seed = h('input', { type: 'text', maxlength: '20', placeholder: '可留空', 'aria-label': '随机种子', id: 'seed' }); seed.value = seedText; seed.addEventListener('input', () => { seedText = seed.value; });
      const st = store.get('stats', {}) || {};
      openDlg('老宅分家', [
        h('p', {}, '外婆的老宅要拆了，五个表亲坐下来分东西。每件旧物标价一样，在每个人心里却不一样。分法要过半数点头才算数。'),
        old && h('p', { cls: 'say' }, `上一局停在${old.state.round ? `第 ${old.state.round} 轮` : '开席'}，${ALL.includes(old.human) ? 'kk 坐' + old.state.players[old.human].name + '的位子' : '五席都是 AI'}。`),
        h('h3', {}, old ? '另开新局的话，你坐哪儿' : '你坐哪儿'),
        h('div', { cls: 'pick' }, chip('我只观战，五席都交给 AI', S.pickSeat < 0, () => { S.pickSeat = -1; draw(); }, {}),
          NS.data.SEATS.map((k, i) => { const P = PERSONAS[k], b = chip('', S.pickSeat === i, () => { S.pickSeat = i; draw(); }, { 'aria-label': `坐${P.title}${P.name}的位子` }); b.append(h('span', { cls: 'av', c: P.color }, P.face), h('span', {}, P.title + P.name, h('small', {}, P.desc))); return b; })),
        h('h3', {}, 'AI 难度'), h('div', { cls: 'chips' }, LEVELS.map(l => chip(l[1], S.level === l[0], () => { S.level = l[0]; store.set('level', l[0]); draw(); }))),
        h('h3', {}, '随机种子（同种子可重看同一局）'), seed,
        st.games && h('p', { cls: 'hint' }, `已看完 ${st.games} 局` + (st.mine ? `，kk 上桌 ${st.mine} 局，赢 ${st.wins || 0} 局` : ''))
      ], h('div', { cls: 'row' }, btn(label(), go, 'main', { id: 'goBtn' }), old && btn('另开新局', fresh), btn('怎么玩', () => showHelp(showStart)), S.state && btn('回到牌局', closeDlg)), { noClose: true, onClose: () => { if (!S.state) showStart(); else if (S.held) { S.held = false; setPaused(false); } else if (S.ended) autoNext(); } });
      const first = $('dlg').querySelector('.pick button'); if (first) first.classList.add('wide');
    };
    draw();
    if (count) { later(1000, cd); $('dlg').addEventListener('pointerdown', hold, { once: true }); $('dlg').addEventListener('keydown', hold, { once: true }); }
  }

  function showHelp(back) {
    if (!back && S.state && !S.paused && !S.ended) { setPaused(true); back = () => setPaused(false); }
    openDlg('怎么玩', [
      h('h3', {}, '目标'), h('p', {}, '五轮分完 20 件旧物，总分最高的人赢。每人私下有三种心思：深念的标签每件 +4，浅念 +2，嫌弃 −2。物件对你的价值 = 面值 + 心思。'),
      h('h3', {}, '成套'), h('p', {}, '同一标签的旧物凑到两件加 2 分，三件及以上共加 5 分，累赘也算件数。谁在凑什么，全桌都看得见。'),
      h('h3', {}, '每一轮'), h('ul', {},
        h('li', {}, '翻出 3 件好物和 1 件累赘，每人轮流开口，主事人最后说。说的话都不算数。'),
        h('li', {}, '主事人提一稿：四件东西归谁，铜钱和人情条怎么动。'),
        h('li', {}, '还价：其余四人可以开口要提案人再添 1 到 5 枚。提案人最多答应一位，答应了那人就必投赞成；钱等通过了才付。'),
        h('li', {}, '其余四人同时表决，连主事人在内满三票就通过，马上照办。'),
        h('li', {}, '拍桌子：每人一局一次，和投票一起写下，亮票时才揭晓。赞成算两票，反对则再抵掉一票赞成；不管成不成都算用掉。拍得再响，也抵不过该画押的人不肯签。'),
        h('li', {}, '谁出钱出条子谁画押：付出的人投反对，整份方案作废。'),
        h('li', {}, '一稿没过，主事人左手边的人提二稿；二稿也没过就抓阄，每人付 1 枚茶水钱。'),
        h('li', {}, '五票全数赞成有家和奖：每人 2 枚，提案人再得 3 枚。靠加钱谈来的票不算。')),
      h('h3', {}, '家规'), h('p', {}, '第一轮照常。从第二轮起每轮翻一张家规，只管这一轮：'), h('ul', {}, Object.entries(NS.data.RULES).filter(x => x[0] !== 'plain').map(x => h('li', {}, h('b', {}, x[1].name), '：' + x[1].desc))),
      h('h3', {}, '人情条'), h('p', {}, '每人开局有 10 枚铜钱和 2 张自己署名的条子，条子只能写进方案送出去。表决前，持条人可以要求署名人还人情：要么这次必投赞成，要么赔 3 枚。用过就撕。署名人在方案里要付超过 3 枚时，不能用条子逼他。'),
      h('h3', {}, '算分'), h('p', {}, '物件的个人价值 + 成套 + 每枚铜钱 1 分 + 手里别人的条子每张 1 分 + 知心奖（终局猜中一人的深念得 2 分）。平分先比知心奖，再比物件数。'),
      h('h3', {}, '观战与入座'), h('p', {}, '默认五席都是 AI，可以暂停、单步、调速、重开。“悬念 / 上帝”切换是否看见每人的心思。点“入座”或任意一位表亲可以中途接管，点自己的座位能离席交还 AI。'), h('p', {}, '光看不过瘾，可以在前三轮点开一位表亲，押 TA 赢，终局揭晓。看过上帝视角就不能押，入座后押宝作废。'), h('p', {}, '键盘：空格暂停，→ 单步，N 开关笔记；轮到你表决时 Y 赞成、N 反对，按住 Shift 就是拍桌子；轮到你还价时按 1 到 5 开价，0 不还价。牌局存在本机，刷新后能接着打。')
    ], null, { onClose: () => { if (back) back(); else if (S.ended) autoNext(); } });
  }

  function showSeat(i) {
    const v = G.viewFor(S.shown, viewer()), q = v.players[i], P = per(i), resumeAfter = !S.paused && !S.awaiting && !S.ended;
    if (resumeAfter) { S.paused = true; stopTimer(); renderCtrl(); }
    const back = () => { if (resumeAfter) setPaused(false); };
    const us = v.ious.filter(u => u.holder === i);
    openDlg(P.title + P.name + (i === S.human ? '（kk）' : ''), [
      h('p', {}, `${P.desc}。现有 ${q.coins} 枚铜钱，明面上共 ${q.coins + q.items.reduce((t, id) => t + ITEMS[id].face, 0) + G.setBonus(q.items)} 分（面值、成套加铜钱，不含心思）。`),
      q.mind && h('p', {}, `心思：深念${q.mind.deep}，浅念${q.mind.light}，嫌弃${q.mind.hate}。`),
      h('h3', {}, '分到的东西'), q.items.length ? h('ul', {}, q.items.map(id => h('li', {}, `${ITEMS[id].name}（${ITEMS[id].tag}，面值 ${num(ITEMS[id].face)}${q.mind ? '，个人价值 ' + num(G.valueOf(q.mind, id)) : ''}）`))) : h('p', {}, '还没有。'),
      setText(q.items) && h('p', {}, '成套：' + setText(q.items)),
      h('h3', {}, '手里的人情条'), h('p', {}, us.length ? us.map(u => u.signer === i ? '自己署名' : nm(u.signer) + '署名').join('、') : '没有。'),
      S.human < 0 && !S.ended && S.sawGod && h('p', { cls: 'err' }, '你已看过隐藏信息，接管后会比别人知道得多。')
    ], !S.ended && h('div', { cls: 'row' }, S.human < 0 && btn(`接管${P.name}的位子`, () => takeSeat(i), 'main'), canBet() && btn(`押${P.name}赢`, () => placeBet(i)), S.bet && S.human < 0 && h('span', { cls: 'hint' }, `这一局押了${nm(S.bet.seat)}赢。`), S.human === i && btn('离席，交还 AI', () => { if (resumeAfter) S.paused = false; leaveSeat(); renderCtrl(); }, 'no'), S.human >= 0 && S.human !== i && h('span', { cls: 'hint' }, '想换位子，先从自己的座位离席。')), { onClose: back });
  }

  function showSit() {
    const resumeAfter = !S.paused; if (resumeAfter) { S.paused = true; stopTimer(); renderCtrl(); }
    openDlg('中途入座', [
      h('p', {}, '选一个位子，接着往下打。那位表亲的东西、铜钱和心思都归你，离席时再交还 AI。'),
      h('div', { cls: 'pick' }, S.shown.players.map((q, i) => { const b = chip('', false, () => takeSeat(i), { 'aria-label': `接管${q.name}的位子` }); b.append(av(i), h('span', {}, per(i).title + q.name, h('small', {}, `${q.coins} 枚，${q.items.length} 件`))); return b; })),
      S.sawGod && h('p', { cls: 'err' }, '你已看过隐藏信息，接管后会比别人知道得多。')
    ], null, { onClose: () => { if (resumeAfter) setPaused(false); } });
  }

  const OUT = { draft1: '一稿通过', draft2: '二稿通过', lottery: '抓阄' };
  function showRecord() {
    const resumeAfter = !S.paused && !S.awaiting && !S.ended; if (resumeAfter) { S.paused = true; stopTimer(); renderCtrl(); }
    const s = S.shown;
    openDlg('分家记录', [
      s.history.length ? s.history.map(r => h('div', { cls: 'score' }, h('b', {}, `第 ${r.round} 轮，${nm(r.leader)}主事${r.outcome ? '：' + OUT[r.outcome] : ''}`), r.rule !== 'plain' && h('span', { cls: 'hint' }, ` 家规·${G.ruleOf(r).name}`),
        r.drafts.map((d, k) => h('div', { cls: 'sheet' }, h('div', {}, `${k ? '二稿' : '一稿'}（${nm(d.seat)}）：` + r.items.map((id, n) => `${ITEMS[id].name}归${nm(d.alloc[n])}`).join('，') + '。' + moneyText(d)),
          h('div', { cls: 'hint' }, '赞成：' + ALL.filter(i => d.votes[i]).map(nm).join('、') + '。反对：' + (ALL.filter(i => !d.votes[i]).map(nm).join('、') || '无') + '。' + (d.slams.length ? `拍桌子：${d.slams.map(nm).join('、')}，折合 ${d.yes} 票。` : '') + (d.deal ? `还价谈成：${nm(d.deal.seat)}多得 ${d.deal.coins} 枚。` : '')))),
        r.lottery && h('div', { cls: 'sheet' }, '抓阄：' + r.items.map((id, n) => `${ITEMS[id].name}归${nm(r.lottery[n])}`).join('，') + '。'))) : h('p', {}, '第一轮还没落定。'),
      h('h3', {}, '铜钱账'),
      h('div', { cls: 'tw' }, h('table', {}, h('tr', {}, h('th', {}, '轮'), ['谁', '增减', '缘由'].map(x => h('th', {}, x))), s.ledger.map(l => h('tr', {}, h('td', {}, l.round), h('td', {}, nm(l.seat)), h('td', {}, sgn(l.delta)), h('td', {}, l.why))))),
      !s.ledger.length && h('p', { cls: 'hint' }, '还没有铜钱进出，每人 10 枚。'),
      h('p', { cls: 'hint' }, '本局种子：' + s.seed)
    ], null, { onClose: () => { if (resumeAfter) setPaused(false); else if (S.ended) autoNext(); } });
  }

  function showResult(st) {
    st = st || store.get('stats', {}) || {};
    const s = S.state, r = s.result, end = A.closing(s);
    const ck = h('input', { type: 'checkbox' }); ck.checked = S.auto; ck.addEventListener('change', () => { S.auto = ck.checked; S.review = false; store.set('auto', S.auto); autoNext(); });
    const acts = NS.recap.recap(s);
    openDlg(r.reason, [
      S.bet && h('p', { cls: 'say' }, `你在第 ${S.bet.round} 轮押${nm(S.bet.seat)}赢：${betHit() ? '押中了！' : `没押中，${nm(S.bet.seat)}第 ${r.ranking.indexOf(S.bet.seat) + 1}。`}累计押中 ${st.betWins || 0}/${st.bets || 0} 次。`),
      acts.length > 0 && h('div', { cls: 'recap' }, h('h3', {}, '这一局的几幕'), acts.map(a => h('div', { cls: 'act' }, h('b', {}, a.title), h('span', {}, a.text)))),
      r.ranking.map((i, n) => {
        const x = r.scores[i], m = s.players[i].mind;
        return h('div', { cls: 'score' + (r.winners.includes(i) ? ' win' : '') },
          h('div', { cls: 'hd' }, av(i), `${r.winners.includes(i) ? 1 : n + 1}. ${nmk(i)}`, h('span', { cls: 'pt' }, x.total + ' 分')),
          h('div', { cls: 'hint' }, `深念${m.deep}，浅念${m.light}，嫌弃${m.hate}`),
          h('ul', {}, x.items.map(t => h('li', {}, h('span', {}, `${ITEMS[t.id].name}（${ITEMS[t.id].tag}）`), h('span', {}, `${num(t.face)}${t.mod ? ' ' + sgn(t.mod) : ''} = ${num(t.value)}`))),
            x.sets.map(t => h('li', {}, h('span', {}, `成套：${t.tag} ${t.n} 件`), h('span', {}, '+' + t.pts))),
            h('li', {}, h('span', {}, '铜钱'), h('span', {}, x.coins)), h('li', {}, h('span', {}, '别人的人情条'), h('span', {}, x.ious)),
            h('li', {}, h('span', {}, '知心奖' + (x.hits.length ? `（猜中${x.hits.map(nm).join('、')}）` : '')), h('span', {}, x.insight))),
          h('div', { cls: 'quote' }, `「${end[i]}」`));
      }),
      st && st.mine && h('p', { cls: 'hint' }, `kk 上桌 ${st.mine} 局，赢 ${st.wins || 0} 局。`)
    ], h('div', { cls: 'row' }, btn('再来一局', () => start('', S.human), 'main'), btn('换座位', showStart), btn('复盘', () => { dropDlg(); stopTimer(); S.review = true; S.view = 'god'; renderAll(); }), h('label', { cls: 'ck' }, ck, '8 秒后自动连播')), { });
  }

  /* —— 控制条 —— */
  $('btnPause').addEventListener('click', () => setPaused(!S.paused));
  $('btnStep').addEventListener('click', () => { if (!S.state) return; if (S.ended) { stopTimer(); showResult(); return; } S.paused = true; stopTimer(); renderCtrl(); tick(); });
  $('btnSpeed').addEventListener('click', () => { S.speed = (S.speed + 1) % SPEEDS.length; store.set('speed', S.speed); renderCtrl(); resume(); });
  $('btnView').addEventListener('click', () => { if (S.human >= 0 && !over()) return; S.view = S.view === 'god' ? 'suspense' : 'god'; if (S.view === 'god') S.sawGod = true; persist(); renderAll(); });
  $('btnRestart').addEventListener('click', showStart);
  $('btnSit').addEventListener('click', () => { if (S.state) showSit(); });
  // 键盘：空格暂停，→ 单步，N 笔记；轮到自己表决时 Y / N 投票
  document.addEventListener('keydown', e => {
    if (!S.state || $('dlg').open || e.ctrlKey || e.metaKey || e.altKey || e.repeat || /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) return;
    const k = e.key.toLowerCase(), voting = S.awaiting && S.human >= 0 && S.state.phase === 'vote';
    if (voting && (k === 'y' || k === 'n')) castVote(k === 'y', e.shiftKey && S.state.slams[S.human]);
    else if (S.awaiting && S.human >= 0 && S.state.phase === 'haggle' && /^[0-5]$/.test(k)) { if (+k <= G.askCap(S.state)) askFor(+k); }
    else if (k === ' ' && e.target.tagName !== 'BUTTON' && !S.ended) setPaused(!S.paused);
    else if (k === 'arrowright' && !S.ended) $('btnStep').click();
    else if (k === 'n' && S.human >= 0) toggleNotes(!$('notes').classList.contains('open'));
    else return;
    e.preventDefault();
  });
  $('btnRecord').addEventListener('click', () => { if (S.ended) stopTimer(); showRecord(); });
  $('btnHelp').addEventListener('click', () => { if (S.ended) stopTimer(); showHelp(); });
  $('btnNotes').addEventListener('click', () => toggleNotes(!$('notes').classList.contains('open')));
  $('btnLatest').addEventListener('click', () => { S.stick = true; scrollLog(); });
  $('log').addEventListener('scroll', () => { const l = $('log'); S.stick = l.scrollHeight - l.scrollTop - l.clientHeight < 40; $('btnLatest').hidden = S.stick; });
  root.addEventListener('resize', scrollLog);

  NS.ui = { S };
  showStart();
})(window);
