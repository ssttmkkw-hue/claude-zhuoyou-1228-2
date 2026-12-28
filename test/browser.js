/* 真浏览器自测：node test/browser.js [截图目录]
   用本机 Chrome（可用环境变量 CHROME 指定）打开 index.html，不装任何依赖。
   依次检查：无人操作自动开席、全 AI 打完、kk 从头打完、中途入座、刷新续局、手机宽度不横向溢出、全程无报错。 */
const { spawn } = require('child_process'), fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const shots = process.argv[2], dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fenjia-'));
const url = 'file://' + path.resolve(__dirname, '../index.html'), wait = ms => new Promise(r => setTimeout(r, ms));
const chrome = spawn(process.env.CHROME || 'google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=0', '--user-data-dir=' + dir, 'about:blank'], { stdio: 'ignore' });
const errors = [];
let ws, seq = 0; const pend = {};
const send = (method, params) => new Promise((ok, no) => { const id = ++seq; pend[id] = [ok, no]; ws.send(JSON.stringify({ id, method, params: params || {} })); });
async function js(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception ? r.exceptionDetails.exception.description : r.exceptionDetails.text);
  return r.result.value;
}
async function until(expr, what, ms) { const end = Date.now() + (ms || 90000); while (!await js(expr)) { if (Date.now() > end) throw new Error('等不到：' + what); await wait(60); } }
const size = (width, height) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 900 });
async function shot(name) { if (!shots) return; fs.mkdirSync(shots, { recursive: true }); await wait(300); fs.writeFileSync(path.join(shots, name + '.png'), Buffer.from((await send('Page.captureScreenshot')).data, 'base64')); }
const click = (text, scope) => js(`(() => { const b = [...document.querySelectorAll('${scope || 'body'} button')].find(x => !x.disabled && x.offsetParent && x.textContent.includes(${JSON.stringify(text)})); if (!b) return false; b.click(); return true; })()`);
async function must(text, scope) { assert(await click(text, scope), '点不到按钮：' + text); }
async function load() { await send('Page.navigate', { url }); await wait(300); await until(`!!(window.FenJia && FenJia.ui && document.querySelector('#dlg[open]'))`, '开局页'); }
const fast = () => js(`(() => { for (let k = 0; k < 5 && document.getElementById('btnSpeed').textContent !== '极速'; k++) document.getElementById('btnSpeed').click(); })()`);
const noOverflow = async w => assert(await js('document.documentElement.scrollWidth <= innerWidth'), '横向溢出：' + w);

// kk 逐步操作到终局；每种操作都走真按钮
async function human(seen) {
  for (let n = 0; n < 200; n++) {
    await until(`FenJia.ui.S.awaiting || FenJia.ui.S.ended`, '轮到 kk 或终局');
    if (await js('FenJia.ui.S.ended')) return;
    const ph = await js('FenJia.ui.S.state.phase');
    await noOverflow(ph);
    if (!seen[ph]) { seen[ph] = 0; await shot('kk-' + ph); }
    const k = seen[ph]++;
    if (ph === 'speak') await must('说出口', '#dock');
    else if (ph === 'propose') { await must('帮我起草', '#dock'); if (!k) await shot('kk-draft'); await must('提交', '#dlg'); }
    else if (ph === 'haggle') await must(k % 2 ? '不还价' : '就赞成', '#dock');
    else if (ph === 'deal') await must(k % 2 ? '都不答应' : '答应', '#dock');
    else if (ph === 'vote') {
      const can = await js('FenJia.ui.S.state.slams[FenJia.ui.S.human]');
      assert.strictEqual(await js(`!!document.querySelector('.slambox')`), can, '拍过桌子就不该再有按钮');
      if (k && can) { await must('拍桌子反对', '#dock'); seen.slam = (seen.slam || 0) + 1; assert.strictEqual(await js('FenJia.ui.S.state.slams[FenJia.ui.S.human]'), false); }
      else await must(k % 2 ? '反对' : '赞成', '#dock');
    }
    else await must('替我决定', '#dock');
  }
  throw new Error('kk 的一局打不完');
}

(async () => {
  const pf = path.join(dir, 'DevToolsActivePort');
  for (let k = 0; k < 200 && !(fs.existsSync(pf) && fs.readFileSync(pf, 'utf8').includes('\n')); k++) await wait(100);
  const port = fs.readFileSync(pf, 'utf8').split('\n')[0];
  const tab = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === 'page');
  ws = new WebSocket(tab.webSocketDebuggerUrl); await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
  ws.onmessage = m => {
    const d = JSON.parse(m.data);
    if (d.id) { const [ok, no] = pend[d.id]; delete pend[d.id]; d.error ? no(new Error(d.error.message)) : ok(d.result); }
    else if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception ? d.params.exceptionDetails.exception.description : d.params.exceptionDetails.text);
    else if (d.method === 'Runtime.consoleAPICalled' && d.params.type === 'error') errors.push('console.error');
  };
  await send('Page.enable'); await send('Runtime.enable'); await size(390, 844);

  // 1. 没人动手也会自动开席，全 AI 打到结算
  await load(); await shot('start'); await noOverflow('开局页');
  await until('!!FenJia.ui.S.state', '自动开席', 20000);
  await js(`document.querySelectorAll('.seat')[2].click()`); await must('押小曼赢', '#dlg'); await noOverflow('押宝'); await shot('bet');
  assert.strictEqual(await js('FenJia.ui.S.bet.seat'), 2); await fast();
  await until('FenJia.ui.S.ended', '全 AI 终局'); await noOverflow('结算'); await shot('result');
  assert(await js(`document.getElementById('dlg').textContent.includes('押小曼赢')`), '结算要揭晓押宝');
  assert.strictEqual(await js(`localStorage.getItem('fenjia.save')`), 'null', '终局后不留存档');
  console.log('自动开席，观战押宝，全 AI 打完一局');

  // 2. kk 从头坐到尾，中间刷新一次
  await must('换座位', '#dlg'); await must('知夏', '#dlg'); await must('开始', '#dlg');
  await until('FenJia.ui.S.awaiting', '轮到 kk'); await must('说出口', '#dock');
  await until('FenJia.ui.S.awaiting', '再轮到 kk');
  const snap = `JSON.stringify([FenJia.ui.S.state, FenJia.ui.S.human])`, before = await js(snap);
  await load(); await shot('resume'); await must('接着上一局', '#dlg');
  await until('FenJia.ui.S.awaiting', '续局后轮到 kk'); assert.strictEqual(await js(snap), before, '续局后局面应一致');
  console.log('刷新后接着打，局面一致');
  await must('笔记', '#ctrl'); await must('问问参谋', '#notes'); await shot('notes'); await must('收起', '#notes .row');
  const seen = {}; await js(`document.getElementById('notes').classList.remove('open')`); await human(seen);
  assert(seen.slam, 'kk 应拍过一次桌子'); console.log('kk 打完一局，走过的操作：' + Object.entries(seen).map(x => x.join('×')).join(' '));

  // 3. 观战途中入座、离席、再入座（桌面宽度）
  await size(1280, 800); await must('换座位', '#dlg'); await must('我只观战', '#dlg'); await must('开始', '#dlg');
  await until('FenJia.ui.S.state.round >= 2', '第二轮'); await must('入座', '#ctrl'); await must('建国', '#dlg');
  assert.strictEqual(await js('FenJia.ui.S.human'), 1); await until('FenJia.ui.S.awaiting || FenJia.ui.S.ended', '入座后轮到 kk'); await noOverflow('桌面'); await shot('desktop');
  await js(`document.querySelectorAll('.seat')[1].click()`); await must('离席', '#dlg'); assert.strictEqual(await js('FenJia.ui.S.human'), -1);
  await must('入座', '#ctrl'); await must('阿杰', '#dlg'); await human(seen); console.log('中途入座、离席、再入座，打完一局');

  // 4. 坏存档不该卡死
  await js(`localStorage.setItem('fenjia.save', JSON.stringify({ v: 2, state: { players: [], log: [], round: 1 }, table: {}, human: -1 }))`);
  await load(); await must('接着上一局', '#dlg'); await until('!!FenJia.ui.S.state && FenJia.ui.S.state.players.length === 5', '坏存档改开新局'); console.log('坏存档会改开新局');
  // 5. 旧版本的存档缺字段，不该拿来续
  await js(`FenJia.ui.S.ended = true; localStorage.setItem('fenjia.save', JSON.stringify({ v: 1, state: { players: [1], log: [1], round: 1 }, table: {}, human: -1 }))`);
  await load(); assert(!await js(`document.getElementById('dlg').textContent.includes('接着上一局')`), '旧版存档应作废'); console.log('旧版存档不会误续');
  assert.deepStrictEqual(errors, []); console.log('全程无报错');
})().catch(e => { console.error(e, errors); process.exitCode = 1; }).finally(() => { chrome.kill(); setTimeout(() => { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); process.exit(); }, 500); });
