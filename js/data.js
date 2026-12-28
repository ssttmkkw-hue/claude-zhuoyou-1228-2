/* 静态数据：物件、标签、人格 */
(function (root) {
  const NS = root.FenJia = root.FenJia || {};
  const TAGS = ['吃食', '手艺', '书信', '相片', '花木', '玩物'];
  const MODS = { deep: 4, light: 2, hate: -2 };
  const raw = [
    ['腌菜坛子', 2, '吃食', '坛底压着一块谁都不许动的石头'],
    ['手抄菜谱', 5, '吃食', '「盐少许」三个字被划掉重写了四遍'],
    ['桂花酿两坛', 6, '吃食', '埋的时候说好等人齐了再开'],
    ['缝纫机', 6, '手艺', '全家的校服都从它底下过'],
    ['木匠刨子', 3, '手艺', '外公的手印磨进了木柄'],
    ['半条毛毯', 4, '手艺', '织到一半，针还插在上面'],
    ['一捆家书', 4, '书信', '最上面那封从没拆过'],
    ['旧日记本', 5, '书信', '有一页写着你们五个的名字'],
    ['对联手稿', 3, '书信', '每年都嫌自己写得不如去年'],
    ['全家福', 7, '相片', '有个人的脸被太阳晒花了'],
    ['老相机', 5, '相片', '里面还剩三张没拍'],
    ['影集', 4, '相片', '缺了一张，胶痕还在'],
    ['百年兰花', 6, '花木', '外婆叫它「老太太」'],
    ['石榴盆景', 3, '花木', '年年开花，从不结果'],
    ['铁皮青蛙', 5, '玩物', '五个人小时候为它打过架'],
    ['会骂人的鹦鹉', -3, '花木', '只骂亲戚，不骂外人'],
    ['欠小卖部的账', -4, '吃食', '账本写着「孩子们的冰棍」'],
    ['漏雨的阁楼杂物', -4, '玩物', '清理费自理'],
    ['未还的借书', -3, '书信', '逾期三十一年'],
    ['塌了的绣架', -5, '手艺', '修它比买它贵']
  ];
  const ITEMS = raw.map((r, id) => ({ id, name: r[0], face: r[1], tag: r[2], story: r[3], burden: r[1] < 0 }));

  // honesty 只影响嘴上的话；其余参数影响提案与表决
  // fair 照顾最吃亏的人，thrift 省铜钱，sentiment 物归念它的人，rival 不愿别人拿太多
  const PERSONAS = {
    qiulan: { key: 'qiulan', title: '大表姐', name: '秋兰', face: '兰', color: '#2f6b5e', desc: '当家，讲公道', honesty: 0.8, envy: 0.1, base: 0, consensus: 2, margin: 1, ask: 1, iou: 0, own: 0, grudge: 1, promise: 0, expose: 0, fair: 0.5, thrift: 0, sentiment: 0, rival: 0 },
    jianguo: { key: 'jianguo', title: '二表哥', name: '建国', face: '国', color: '#7a4a21', desc: '精打细算', honesty: 0.7, envy: 0.2, base: 1, consensus: 0, margin: -1, ask: 3, iou: 0.3, own: 0, grudge: 1, promise: 0, expose: 0.3, fair: 0, thrift: 1.2, sentiment: 0, rival: 0 },
    xiaoman: { key: 'xiaoman', title: '三表姐', name: '小曼', face: '曼', color: '#a0413f', desc: '念旧，藏不住话', honesty: 0.95, envy: 0.15, base: 0, consensus: 0.5, margin: 1, ask: 1, iou: 0, own: 1, grudge: 1, promise: 0, expose: 0.4, fair: 0, thrift: 0, sentiment: 0.15, rival: 0 },
    ajie: { key: 'ajie', title: '四表弟', name: '阿杰', face: '杰', color: '#33598c', desc: '爱起哄，会许愿', honesty: 0.45, envy: 0.15, base: 0, consensus: 0, margin: 1, ask: 1, iou: 1.2, own: 0, grudge: 1, promise: 1.4, expose: 0.5, fair: 0, thrift: -0.05, sentiment: 0, rival: 0 },
    zhixia: { key: 'zhixia', title: '小表妹', name: '知夏', face: '夏', color: '#6b4d85', desc: '安静，记仇', honesty: 0.75, envy: 0.35, base: 0, consensus: 0, margin: 1, ask: 1, iou: 0, own: 0, grudge: 2, promise: -0.4, expose: 0, fair: 0, thrift: 0, sentiment: 0, rival: 0.35 }
  };
  const SEATS = ['qiulan', 'jianguo', 'xiaoman', 'ajie', 'zhixia'];

  NS.data = { TAGS, MODS, ITEMS, PERSONAS, SEATS, ROUNDS: 5, N: 5 };
  NS.data.defaultSeats = () => SEATS.map(k => ({ name: PERSONAS[k].name, persona: k, human: false }));
  const CN = ['零', '一', '两', '三', '四', '五', '六', '七', '八', '九', '十'];
  NS.data.cn = n => CN[n] || String(n);
})(typeof window !== 'undefined' ? window : globalThis);
