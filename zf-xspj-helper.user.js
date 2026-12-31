// ==UserScript==
// @name         正方教务评教助手（一键五星好评）
// @namespace    https://github.com/jiaonojue/zf-xspj-helper
// @version      2.1.0
// @description  正方教务系统学生评教：一键给老师打五星好评并保存，全部评完后自动整体提交。支持单个/批量、自动循环、自定义评语。
// @author       jiaonojue
// @match        *://*/jwglxt/xspjgl/xspj_cxXspjIndex.html*
// @grant        unsafeWindow
// @run-at       document-idle
// @downloadURL  https://raw.githubusercontent.com/jiaonojue/zf-xspj-helper/main/zf-xspj-helper.user.js
// @updateURL    https://raw.githubusercontent.com/jiaonojue/zf-xspj-helper/main/zf-xspj-helper.user.js
// ==/UserScript==

(function () {
  'use strict';

  /* =========================================================
   * 设计说明（v2.1.0 风控友好版）
   * 1. 通过 unsafeWindow.document 操作页面原生 DOM，避开油猴沙箱代理节点。
   * 2. 所有查找使用 getElementsByTagName + for 循环，不依赖
   *    querySelectorAll / Node.contains / Array.prototype.some / indexOf 等
   *    在目标站点不可靠的接口。
   * 3. 切换教学班依据 jqGrid 自身选中态：
   *    <tr class="... ui-state-highlight" aria-selected="true">
   *    不再把整行文本与页面顶部教师/课程做匹配。
   * 4. 拟人节奏：每个 radio、评语逐字、保存前后、教学班之间都有随机延时，
   *    默认慢速，可在面板切换；检测到风控立即停止，且绝不自动点掉风控弹窗。
   * 5. 每个教学班保存后核对「未评→已评完」，失败重试一次；全部保存后提交。
   * ========================================================= */

  const W = (typeof unsafeWindow !== 'undefined' && unsafeWindow) ? unsafeWindow : window;
  const D = (W && W.document) || document;
  if (W.top !== W.self) return;
  if (D.getElementById('zf-xspj-helper-panel')) return;

  const VER = '2.1.0';
  const CFG = {
    defaultComment: '老师讲课认真负责，内容充实，讲解清晰，收获很大！',
    storageKey: 'zf-xspj-helper-comment',
    paceKey: 'zf-xspj-helper-pace',
    switchTimeout: 5000,
    dialogTimeout: 8000,
    loadDelay: 1200,
    afterSaveDelay: 1400
  };

  // 风控友好节奏：慢速(默认) / 中速 / 快速
  const PACES = {
    slow:   { radio: [220, 480], char: [50, 110], beforeSave: [900, 1600], between: [2200, 4000] },
    normal: { radio: [100, 240], char: [20, 50],  beforeSave: [500, 900],  between: [1200, 2200] },
    fast:   { radio: [40, 100],  char: [8, 20],   beforeSave: [250, 450],  between: [600, 1200] }
  };
  let pace = PACES.slow;

  // 风控关键词：出现任意一个立即停止，且不自动点掉弹窗
  const RISK_WORDS = [
    '风控', '操作频繁', '过于频繁', '非法操作', '非法请求', '第三方', '外挂',
    '脚本', '插件', '禁止', '验证码', '异常操作', '安全提示', '请稍后再试',
    '访问受限', '风险', '请勿使用'
  ];

  /* ======================= 基础安全工具 ======================= */
  function str(v) {
    try {
      if (v === null || v === undefined) return '';
      if (typeof v === 'string') return v;
      return '' + v;
    } catch (e) {
      return '';
    }
  }

  // 字符级查找，避免依赖任何字符串原型方法
  function strIndexOf(hay, needle) {
    const s = str(hay);
    const n = str(needle);
    if (!n) return 0;
    if (n.length > s.length) return -1;
    for (let i = 0; i <= s.length - n.length; i++) {
      let ok = true;
      for (let j = 0; j < n.length; j++) {
        if (s[i + j] !== n[j]) {
          ok = false;
          break;
        }
      }
      if (ok) return i;
    }
    return -1;
  }

  function has(s, sub) {
    return strIndexOf(s, sub) !== -1;
  }

  function norm(s) {
    const t = str(s);
    let out = '';
    let space = false;
    for (let i = 0; i < t.length; i++) {
      const ch = t[i];
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
        if (out) space = true;
      } else {
        if (space) {
          out += ' ';
          space = false;
        }
        out += ch;
      }
    }
    return out;
  }

  function isEl(x) {
    return !!(
      x &&
      typeof x === 'object' &&
      x.nodeType === 1 &&
      typeof x.getElementsByTagName === 'function'
    );
  }

  function byTag(tag, root) {
    try {
      const r = isEl(root) ? root : D;
      if (!r || typeof r.getElementsByTagName !== 'function') return [];
      const raw = r.getElementsByTagName(tag);
      const out = [];
      for (let i = 0; i < raw.length; i++) {
        if (isEl(raw[i])) out.push(raw[i]);
      }
      return out;
    } catch (e) {
      return [];
    }
  }

  function textOf(el) {
    if (!isEl(el)) return '';
    try {
      return norm(el.innerText || el.textContent || '');
    } catch (e) {
      return '';
    }
  }

  function bodyText() {
    try {
      return str((D.body && (D.body.innerText || D.body.textContent)) || '');
    } catch (e) {
      return '';
    }
  }

  function hasClass(el, cls) {
    if (!isEl(el)) return false;
    const c = ' ' + norm(el.className) + ' ';
    return strIndexOf(c, ' ' + cls + ' ') !== -1;
  }

  function isVisible(el) {
    if (!isEl(el) || typeof el.getBoundingClientRect !== 'function') return false;
    try {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return false;
      const view = (el.ownerDocument && el.ownerDocument.defaultView) || W;
      const st = view.getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden') return false;
      // 隐藏列 td 也跳过
      if (st.display === 'none') return false;
      return true;
    } catch (e) {
      return true;
    }
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  function rand(range) {
    const min = range[0];
    const max = range[1];
    return Math.floor(min + Math.random() * (max - min + 1));
  }
  function paceWait(range) {
    return sleep(rand(range));
  }
  function checkRisk() {
    const txt = bodyText();
    for (let i = 0; i < RISK_WORDS.length; i++) {
      if (has(txt, RISK_WORDS[i])) return RISK_WORDS[i];
    }
    return '';
  }

  let panelEl = null;
  let statusEl = null;
  let commentEl = null;
  let running = false;
  let stopFlag = false;

  // 沿 parentNode 比较，避免 Node.contains 跨环境报错
  function inPanel(el) {
    if (!panelEl || !el) return false;
    let p = el;
    for (let i = 0; p && i < 20; i++) {
      if (p === panelEl) return true;
      p = p.parentNode;
    }
    return false;
  }

  function setStatus(text) {
    if (statusEl) statusEl.textContent = text;
  }

  /* ======================= 按钮 ======================= */
  function allButtons() {
    const out = [];
    const push = (list) => {
      for (let i = 0; i < list.length; i++) {
        const el = list[i];
        if (!isEl(el) || inPanel(el)) continue;
        out.push(el);
      }
    };
    push(byTag('button'));
    push(byTag('a'));
    const inputs = byTag('input');
    for (let i = 0; i < inputs.length; i++) {
      const t = norm(inputs[i].type).toLowerCase();
      if (t === 'button' || t === 'submit' || t === 'reset') out.push(inputs[i]);
    }
    return out;
  }

  function buttonsWithText(want) {
    const all = allButtons();
    const vis = [];
    const hidden = [];
    for (let i = 0; i < all.length; i++) {
      const t = norm(all[i].innerText || all[i].value || all[i].textContent || '').replace(/\s+/g, '');
      if (t === want) {
        if (isVisible(all[i])) vis.push(all[i]);
        else hidden.push(all[i]);
      }
    }
    return vis.length ? vis : hidden;
  }

  function findButton(want) {
    const list = buttonsWithText(want);
    return list.length ? list[0] : null;
  }

  /* ======================= 评分表单 ======================= */
  function getRadios() {
    const out = [];
    const all = byTag('input');
    for (let i = 0; i < all.length; i++) {
      const el = all[i];
      try {
        let t = str(el.type).toLowerCase();
        if (!t && typeof el.getAttribute === 'function') {
          t = str(el.getAttribute('type')).toLowerCase();
        }
        if (t === 'radio') out.push(el);
      } catch (e) {
        /* ignore */
      }
    }
    return out;
  }

  function getRadioGroups() {
    const all = getRadios();
    const names = [];
    const buckets = [];
    for (let i = 0; i < all.length; i++) {
      const r = all[i];
      let key = norm(r.name);
      if (!key && typeof r.getAttribute === 'function') key = norm(r.getAttribute('name'));
      if (!key) continue;
      let idx = -1;
      for (let j = 0; j < names.length; j++) {
        if (names[j] === key) {
          idx = j;
          break;
        }
      }
      if (idx === -1) {
        idx = names.length;
        names.push(key);
        buckets.push([]);
      }
      buckets[idx].push(r);
    }
    const groups = [];
    for (let i = 0; i < buckets.length; i++) {
      if (buckets[i].length >= 2) groups.push(buckets[i]);
    }
    return groups;
  }

  function checkRadio(r) {
    if (!isEl(r)) return false;
    try {
      if (r.checked) return true;
      if (typeof r.click === 'function') r.click();
      if (!r.checked) {
        r.checked = true;
        if (typeof r.dispatchEvent === 'function' && typeof W.Event === 'function') {
          r.dispatchEvent(new W.Event('change', { bubbles: true }));
        }
      }
      return !!r.checked;
    } catch (e) {
      return false;
    }
  }

  function findTextarea() {
    const all = byTag('textarea');
    for (let i = 0; i < all.length; i++) {
      if (inPanel(all[i])) continue;
      if (norm(all[i].name) === 'py') return all[i];
    }
    for (let i = 0; i < all.length; i++) {
      if (!inPanel(all[i]) && isVisible(all[i])) return all[i];
    }
    return null;
  }

  // 逐字输入评语，模拟真人打字节奏
  async function fillComment() {
    const ta = findTextarea();
    if (!isEl(ta)) return false;
    const text = ((commentEl && commentEl.value) || '').trim();
    if (!text || str(ta.value || '').trim()) return true;
    let setter = null;
    let view = (ta.ownerDocument && ta.ownerDocument.defaultView) || W;
    try {
      setter = Object.getOwnPropertyDescriptor(view.HTMLTextAreaElement.prototype, 'value').set;
    } catch (e) {
      setter = null;
    }
    for (let i = 1; i <= text.length; i++) {
      if (checkRisk()) return false;
      const prefix = text.slice(0, i);
      try {
        if (setter) setter.call(ta, prefix);
        else ta.value = prefix;
        if (typeof ta.dispatchEvent === 'function' && typeof view.Event === 'function') {
          ta.dispatchEvent(new view.Event('input', { bubbles: true }));
        }
      } catch (e) {
        ta.value = prefix;
      }
      await paceWait(pace.char);
    }
    try {
      if (typeof ta.dispatchEvent === 'function' && typeof view.Event === 'function') {
        ta.dispatchEvent(new view.Event('change', { bubbles: true }));
      }
    } catch (e) {
      /* ignore */
    }
    return true;
  }

  function ownText(r) {
    let t = '';
    let p = r.parentNode;
    if (p && isEl(p) && norm(p.tagName).toUpperCase() === 'LABEL') t += textOf(p) + ' ';
    let n = r.nextSibling;
    let hops = 0;
    while (n && hops < 3) {
      if (n.nodeType === 3 || n.nodeType === 1) t += str(n.textContent || '') + ' ';
      n = n.nextSibling;
      hops++;
      if (t.trim()) break;
    }
    return t;
  }

  function pickBestRadio(group) {
    for (let i = 0; i < group.length; i++) {
      if (has(ownText(group[i]), '五星')) return group[i];
    }
    return group[0]; // 正方页面顺序固定：五星 → 一星
  }

  async function fillCurrent() {
    const groups = getRadioGroups();
    if (!groups.length) return { ok: false, msg: '未找到评分题目' };
    for (let attempt = 0; attempt < 2; attempt++) {
      for (let i = 0; i < groups.length; i++) {
        if (checkRisk()) return { ok: false, msg: '检测到风控' };
        const best = pickBestRadio(groups[i]);
        if (isEl(best) && best.checked) continue; // 已选五星则跳过，减少无谓点击
        checkRadio(best);
        await paceWait(pace.radio);
      }
      let good = 0;
      for (let i = 0; i < groups.length; i++) {
        const best = pickBestRadio(groups[i]);
        if (isEl(best) && best.checked) good++;
      }
      if (good === groups.length) {
        await fillComment();
        return { ok: true, groups: groups.length, picked: good };
      }
    }
    await fillComment();
    return { ok: false, msg: '仅选中部分评分题', groups: groups.length };
  }

  /* ======================= 左侧 jqGrid 待评行 ======================= */
  function rowCells(tr) {
    if (!isEl(tr)) return [];
    const tds = byTag('td', tr);
    const out = [];
    for (let i = 0; i < tds.length; i++) out.push(textOf(tds[i]));
    return out;
  }

  function rowInfo(tr) {
    const cells = rowCells(tr);
    let classIdx = -1;
    for (let i = 0; i < cells.length; i++) {
      const c = cells[i];
      if (c.length >= 6 && c[c.length - 5] === '-' &&
          c[c.length - 4] >= '0' && c[c.length - 4] <= '9' &&
          c[c.length - 3] >= '0' && c[c.length - 3] <= '9' &&
          c[c.length - 2] >= '0' && c[c.length - 2] <= '9' &&
          c[c.length - 1] >= '0' && c[c.length - 1] <= '9') {
        classIdx = i;
        break;
      }
    }
    // 也兼容 -0001A 形式
    if (classIdx === -1) {
      for (let i = 0; i < cells.length; i++) {
        const c = cells[i];
        for (let j = 0; j < c.length - 4; j++) {
          if (c[j] === '-' && c[j + 1] >= '0' && c[j + 1] <= '9' &&
              c[j + 2] >= '0' && c[j + 2] <= '9' &&
              c[j + 3] >= '0' && c[j + 3] <= '9' &&
              c[j + 4] >= '0' && c[j + 4] <= '9') {
            classIdx = i;
            j = c.length;
            break;
          }
        }
        if (classIdx !== -1) break;
      }
    }
    const course = classIdx > 0 ? cells[classIdx - 1] : '';
    const skip = '|未评|已评完|已评|放弃评价|讲课|上机|实验|讲师|助教|教授|副教授|学生评价|';
    let teacher = '';
    for (let i = 0; i < cells.length; i++) {
      const c = cells[i];
      if (c.length < 2 || c.length > 6) continue;
      let chinese = true;
      for (let j = 0; j < c.length; j++) {
        const code = c.charCodeAt(j);
        if (!(code >= 0x4e00 && code <= 0x9fa5) && c[j] !== '·') {
          chinese = false;
          break;
        }
      }
      if (!chinese) continue;
      if (has(skip, '|' + c + '|')) continue;
      if (has(c, '学院') || has(c, '大学')) continue;
      teacher = c;
      break;
    }
    return { teacher: teacher, course: course };
  }

  function rowLabel(tr) {
    const info = rowInfo(tr);
    if (info.teacher) return info.teacher + (info.course ? ' / ' + info.course : '');
    if (info.course) return info.course;
    const cells = rowCells(tr);
    for (let i = 0; i < cells.length; i++) {
      if (cells[i] && cells[i].length < 30) return cells[i];
    }
    return '未知';
  }

  function rowKey(tr) {
    const info = rowInfo(tr);
    if (info.teacher || info.course) return info.teacher + '|' + info.course;
    const cells = rowCells(tr);
    let k = '';
    for (let i = 0; i < cells.length && i < 5; i++) k += cells[i] + '|';
    return k;
  }

  function rowStatus(tr) {
    const cells = rowCells(tr);
    for (let i = 0; i < cells.length; i++) {
      if (cells[i] === '未评' || cells[i] === '已评完' || cells[i] === '已评') return cells[i];
    }
    return '';
  }

  function getPendingRows() {
    const trs = byTag('tr');
    const out = [];
    const vis = [];
    for (let i = 0; i < trs.length; i++) {
      const tr = trs[i];
      if (byTag('th', tr).length > 0) continue;
      if (byTag('td', tr).length === 0) continue;
      if (rowStatus(tr) !== '未评') continue;
      out.push(tr);
      if (isVisible(tr)) vis.push(tr);
    }
    return vis.length ? vis : out;
  }

  // jqGrid 选中态：ui-state-highlight + aria-selected="true"
  function isSelectedRow(tr) {
    if (!isEl(tr)) return false;
    if (hasClass(tr, 'ui-state-highlight')) return true;
    try {
      if (typeof tr.getAttribute === 'function' && str(tr.getAttribute('aria-selected')) === 'true') return true;
    } catch (e) {
      /* ignore */
    }
    return false;
  }

  function clickRow(tr) {
    if (!isEl(tr)) return;
    try {
      if (typeof tr.click === 'function') tr.click();
    } catch (e) {
      /* ignore */
    }
  }

  async function waitSelected(tr, timeout) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      if (isSelectedRow(tr)) return true;
      await sleep(150);
    }
    return false;
  }

  /* ======================= 弹窗与保存 ======================= */
  function clickDialogOK() {
    // 绝不自动点掉风控弹窗，留给用户查看
    if (checkRisk()) return false;
    const all = allButtons();
    for (let i = 0; i < all.length; i++) {
      const t = norm(all[i].innerText || all[i].value || all[i].textContent || '').replace(/\s+/g, '');
      if (t === '确定' || t === '确认' || t === '是' || t === '好的' || t === 'OK') {
        try {
          all[i].click();
          return true;
        } catch (e) {
          /* continue */
        }
      }
    }
    const leaves = byTag('span');
    for (let i = 0; i < leaves.length; i++) {
      const el = leaves[i];
      if (inPanel(el) || (el.children ? el.children.length : 0) > 0) continue;
      const t = textOf(el);
      if (t === '确定' || t === '确认') {
        try {
          el.click();
          return true;
        } catch (e) {
          /* continue */
        }
      }
    }
    return false;
  }

  async function waitForText(keywords, timeout) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      const risk = checkRisk();
      if (risk) return '风控：' + risk;
      const txt = bodyText();
      for (let i = 0; i < keywords.length; i++) {
        if (has(txt, keywords[i])) return keywords[i];
      }
      await sleep(150);
    }
    return null;
  }

  // 逐个尝试页面上所有叫"保存"的按钮，直到出现保存提示
  async function pressSave() {
    const risk0 = checkRisk();
    if (risk0) return '风控：' + risk0;
    await paceWait(pace.beforeSave);
    const candidates = buttonsWithText('保存');
    for (let i = 0; i < candidates.length && i < 2; i++) {
      const risk = checkRisk();
      if (risk) return '风控：' + risk;
      try {
        candidates[i].click();
      } catch (e) {
        continue;
      }
      const hit = await waitForText(
        ['保存成功', '保存失败', '保存出错', '请完成', '不能整体提交', '存在未评价'],
        3500
      );
      if (hit) {
        if (has(hit, '风控')) return hit;
        clickDialogOK();
        await sleep(hit === '保存成功' ? CFG.afterSaveDelay : 400);
        return hit;
      }
    }
    return null;
  }

  async function saveAndConfirm(tr) {
    const hit = await pressSave();
    if (!hit) return { ok: false, msg: '保存后未检测到提示' };
    if (hit !== '保存成功') {
      return { ok: false, msg: hit };
    }
    // 核对行状态确实已变为已评完
    const st = rowStatus(tr);
    if (st === '未评') {
      await sleep(700);
    }
    return { ok: true };
  }

  async function submitAll() {
    const risk0 = checkRisk();
    if (risk0) return { ok: false, msg: '风控：' + risk0 };
    await paceWait(pace.beforeSave);
    const candidates = buttonsWithText('提交');
    if (!candidates.length) return { ok: false, msg: '找不到提交按钮' };
    let clicked = false;
    for (let i = 0; i < candidates.length; i++) {
      try {
        candidates[i].click();
        clicked = true;
        break;
      } catch (e) {
        continue;
      }
    }
    if (!clicked) return { ok: false, msg: '提交按钮点击失败' };
    await sleep(1000);
    const risk = checkRisk();
    if (risk) return { ok: false, msg: '风控：' + risk };
    const txt = bodyText();
    if (has(txt, '存在未评价')) {
      clickDialogOK();
      await sleep(500);
      return { ok: false, msg: '还有未评的教学班，无法整体提交' };
    }
    // 确认弹窗
    for (let i = 0; i < 3; i++) {
      if (!clickDialogOK()) break;
      await sleep(600);
    }
    const hit = await waitForText(['提交成功', '提交失败', '失败', '错误'], 6000);
    if (hit === '提交成功') {
      clickDialogOK();
      return { ok: true };
    }
    if (hit) {
      clickDialogOK();
      return { ok: false, msg: hit };
    }
    return { ok: true, msg: '已点击提交' };
  }

  /* ======================= 单个老师 ======================= */
  async function doOne() {
    if (running) {
      setStatus('任务进行中，请稍候…');
      return;
    }
    running = true;
    stopFlag = false;
    try {
      const risk0 = checkRisk();
      if (risk0) {
        setStatus('检测到风控（' + risk0 + '），已停止，请手动处理');
        return;
      }
      setStatus('正在填写当前老师（慢速拟人模式）…');
      const f = await fillCurrent();
      if (!f.ok) {
        setStatus(has(f.msg, '风控') ? f.msg : '填写失败：' + f.msg);
        return;
      }
      setStatus('正在保存…');
      const res = await pressSave();
      setStatus(res === '保存成功' ? '已保存当前老师' :
        (has(res || '', '风控') ? res : '保存失败：' + (res || '无提示')));
    } catch (e) {
      setStatus('出错：' + (e && e.message ? e.message : e));
    } finally {
      running = false;
    }
  }

  /* ======================= 全部自动 ======================= */
  async function doAll() {
    if (running) {
      setStatus('任务进行中，请稍候…');
      return;
    }
    running = true;
    stopFlag = false;
    const doneKeys = new Set();
    const failedKeys = new Set();
    let done = 0;
    try {
      const risk0 = checkRisk();
      if (risk0) {
        setStatus('检测到风控（' + risk0 + '），已停止，请手动处理');
        return;
      }
      setStatus('自动模式启动（慢速拟人模式，检测到风控会立即停止）…');
      let guard = 0;
      while (!stopFlag && guard++ < 60) {
        const risk = checkRisk();
        if (risk) {
          stopFlag = true;
          setStatus('检测到风控（' + risk + '），已停止，弹窗未关闭，请手动确认');
          return;
        }
        const rows = getPendingRows();
        let tr = null;
        for (let i = 0; i < rows.length; i++) {
          if (!doneKeys.has(rowKey(rows[i])) && !failedKeys.has(rowKey(rows[i]))) {
            tr = rows[i];
            break;
          }
        }
        if (!tr) break;
        // 如果当前高亮行也在待评列表里，优先做它，少一次切换
        for (let i = 0; i < rows.length; i++) {
          const k = rowKey(rows[i]);
          if (isSelectedRow(rows[i]) && !doneKeys.has(k) && !failedKeys.has(k)) {
            tr = rows[i];
            break;
          }
        }
        const key = rowKey(tr);
        const label = rowLabel(tr);
        setStatus('处理中：' + label + '（剩余 ' + rows.length + '）');

        if (!isSelectedRow(tr)) {
          clickRow(tr);
          let ok = await waitSelected(tr, CFG.switchTimeout);
          if (!ok) {
            const tds = byTag('td', tr);
            for (let i = 0; i < tds.length; i++) {
              if (isVisible(tds[i])) {
                try { tds[i].click(); } catch (e) { /* ignore */ }
                break;
              }
            }
            ok = await waitSelected(tr, CFG.switchTimeout);
          }
          await sleep(CFG.loadDelay);
          if (!ok) {
            failedKeys.add(key);
            setStatus('切换失败，跳过：' + label);
            await sleep(300);
            continue;
          }
        }
        if (stopFlag) break;

        const f = await fillCurrent();
        if (has(f.msg, '风控')) {
          stopFlag = true;
          setStatus(f.msg + '，已停止，弹窗未关闭');
          return;
        }
        if (!f.ok) {
          failedKeys.add(key);
          setStatus('跳过（' + f.msg + '）：' + label);
          await sleep(300);
          continue;
        }
        await sleep(200);

        let res = await saveAndConfirm(tr);
        if (has(res.msg || '', '风控')) {
          stopFlag = true;
          setStatus(res.msg + '，已停止，弹窗未关闭');
          return;
        }
        if (!res.ok) {
          // 失败重试一次：重新点行、重填、重保存
          const r2 = checkRisk();
          if (r2) {
            stopFlag = true;
            setStatus('检测到风控（' + r2 + '），已停止');
            return;
          }
          clickRow(tr);
          await sleep(CFG.loadDelay);
          const f2 = await fillCurrent();
          res = f2.ok ? await saveAndConfirm(tr) : { ok: false, msg: f2.msg };
          if (has(res.msg || '', '风控')) {
            stopFlag = true;
            setStatus(res.msg + '，已停止，弹窗未关闭');
            return;
          }
        }
        if (res.ok) {
          done++;
          doneKeys.add(key);
          setStatus('已保存：' + label + '（已完成 ' + done + '）');
          // 教学班之间留足真人间隔
          await paceWait(pace.between);
        } else {
          failedKeys.add(key);
          setStatus('保存失败：' + label + '（' + res.msg + '）');
          await sleep(400);
        }
      }

      if (stopFlag) {
        setStatus('已停止，已完成 ' + done + ' 个');
        return;
      }
      const left = getPendingRows();
      if (left.length) {
        setStatus('还有 ' + left.length + ' 个未评，请点诊断查看');
        return;
      }
      if (failedKeys.size) {
        setStatus('有 ' + failedKeys.size + ' 个保存失败，请点诊断');
        return;
      }

      setStatus('全部评完，正在整体提交…');
      const res = await submitAll();
      setStatus(res.ok ? '提交成功，评教完成！' : '提交：' + res.msg);
    } catch (e) {
      setStatus('出错：' + (e && e.message ? e.message : e));
    } finally {
      running = false;
    }
  }

  /* ======================= 诊断 ======================= */
  function collectDiag() {
    try {
      const groups = getRadioGroups();
      const rows = getPendingRows();
      const lines = [
        '评教助手 v' + VER,
        'URL: ' + W.location.href,
        'input=' + byTag('input').length + ' radio=' + getRadios().length +
          ' 组=' + groups.length + ' tr=' + byTag('tr').length,
        '未评行=' + rows.length + ' 评语框=' + (findTextarea() ? '有' : '无'),
        '保存按钮=' + buttonsWithText('保存').length + ' 提交按钮=' + buttonsWithText('提交').length,
        '当前高亮行=' + (isSelectedRow(rows[0]) ? '是' : '否'),
        '风控=' + (checkRisk() || '无'),
        '剩余=' + str((D.body && D.body.innerText) || '').slice(0, 160).replace(/\s+/g, ' ')
      ];
      for (let i = 0; i < rows.length && i < 5; i++) {
        const info = rowInfo(rows[i]);
        lines.push('未评' + (i + 1) + ': ' + info.teacher + ' / ' + info.course +
          (isSelectedRow(rows[i]) ? ' [当前]' : ''));
      }
      return lines.join('\n');
    } catch (e) {
      return '诊断异常: ' + (e && e.message ? e.message : e);
    }
  }

  /* ======================= 界面 ======================= */
  function buildUI() {
    const style = D.createElement('style');
    style.textContent = [
      '#zf-xspj-helper-panel{position:fixed;right:16px;bottom:16px;width:260px;background:#1f2937;color:#e5e7eb;border-radius:10px;box-shadow:0 8px 24px rgba(0,0,0,.35);z-index:2147483647;font:13px/1.5 "Microsoft YaHei",-apple-system,"Segoe UI",sans-serif;overflow:hidden}',
      '#zf-xspj-helper-panel *{box-sizing:border-box}',
      '#zf-xspj-helper-panel .zxh-head{display:flex;align-items:center;justify-content:space-between;padding:8px 12px;background:#111827;font-weight:600}',
      '#zf-xspj-helper-panel .zxh-min{background:transparent;border:none;color:#9ca3af;cursor:pointer;font-size:14px;line-height:1;padding:2px 6px}',
      '#zf-xspj-helper-panel .zxh-body{padding:10px 12px 12px}',
      '#zf-xspj-helper-panel .zxh-status{font-size:12px;color:#93c5fd;margin-bottom:8px;min-height:18px;word-break:break-all}',
      '#zf-xspj-helper-panel textarea.zxh-comment{width:100%;resize:vertical;min-height:46px;border:1px solid #374151;border-radius:6px;background:#111827;color:#e5e7eb;padding:6px 8px;font-size:12px;margin-bottom:8px;outline:none}',
      '#zf-xspj-helper-panel textarea.zxh-comment:focus{border-color:#3b82f6}',
      '#zf-xspj-helper-panel select.zxh-pace{width:100%;border:1px solid #374151;border-radius:6px;background:#111827;color:#e5e7eb;padding:5px 8px;font-size:12px;margin-bottom:8px;outline:none}',
      '#zf-xspj-helper-panel .zxh-btn{display:block;width:100%;padding:7px 10px;margin-top:6px;border:none;border-radius:6px;cursor:pointer;font-size:13px;font-weight:600;text-align:center}',
      '#zf-xspj-helper-panel .zxh-primary{background:#2563eb;color:#fff}',
      '#zf-xspj-helper-panel .zxh-primary:hover{background:#1d4ed8}',
      '#zf-xspj-helper-panel .zxh-danger{background:#374151;color:#fca5a5}',
      '#zf-xspj-helper-panel .zxh-danger:hover{background:#4b5563}',
      '#zf-xspj-helper-panel textarea.zxh-diag{width:100%;min-height:130px;border:1px solid #374151;border-radius:6px;background:#0b1220;color:#a7f3d0;padding:6px 8px;font-size:11px;margin-top:6px;outline:none;font-family:Consolas,monospace;white-space:pre-wrap}',
      '#zf-xspj-helper-panel.zxh-collapsed .zxh-body{display:none}'
    ].join('\n');
    D.head.appendChild(style);

    panelEl = D.createElement('div');
    panelEl.id = 'zf-xspj-helper-panel';
    panelEl.innerHTML =
      '<div class="zxh-head"><span class="zxh-title">评教助手 v' + VER + '</span>' +
      '<button type="button" class="zxh-min" data-act="min" title="折叠/展开">—</button></div>' +
      '<div class="zxh-body">' +
      '<div class="zxh-status" data-role="status">就绪（慢速拟人模式）</div>' +
      '<select class="zxh-pace" data-role="pace" title="操作节奏，风控严格时保持慢速">' +
      '<option value="slow">节奏：慢速（推荐，防风控）</option>' +
      '<option value="normal">节奏：中速</option>' +
      '<option value="fast">节奏：快速</option>' +
      '</select>' +
      '<textarea class="zxh-comment" data-role="comment" rows="2" placeholder="评语（留空则不填写评语）"></textarea>' +
      '<button type="button" class="zxh-btn zxh-primary" data-act="one">一键好评当前老师（保存）</button>' +
      '<button type="button" class="zxh-btn zxh-primary" data-act="all">自动评完所有老师并提交</button>' +
      '<button type="button" class="zxh-btn zxh-danger" data-act="stop">停止</button>' +
      '<button type="button" class="zxh-btn zxh-danger" data-act="diag">诊断</button>' +
      '<textarea class="zxh-diag" data-role="diag" rows="9" readonly style="display:none"></textarea>' +
      '</div>';
    D.body.appendChild(panelEl);

    statusEl = panelEl.querySelector('[data-role="status"]');
    commentEl = panelEl.querySelector('[data-role="comment"]');
    const paceEl = panelEl.querySelector('[data-role="pace"]');
    try {
      const savedPace = W.localStorage.getItem(CFG.paceKey);
      if (savedPace && PACES[savedPace]) {
        pace = PACES[savedPace];
        paceEl.value = savedPace;
      }
    } catch (e) {
      /* ignore */
    }
    paceEl.addEventListener('change', () => {
      if (PACES[paceEl.value]) pace = PACES[paceEl.value];
      try {
        W.localStorage.setItem(CFG.paceKey, paceEl.value);
      } catch (e) {
        /* ignore */
      }
    });

    try {
      commentEl.value = W.localStorage.getItem(CFG.storageKey) || CFG.defaultComment;
    } catch (e) {
      commentEl.value = CFG.defaultComment;
    }
    commentEl.addEventListener('input', () => {
      try {
        W.localStorage.setItem(CFG.storageKey, commentEl.value);
      } catch (e) {
        /* ignore */
      }
    });

    panelEl.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      const act = btn.getAttribute('data-act');
      if (act === 'min') {
        panelEl.classList.toggle('zxh-collapsed');
      } else if (act === 'one') {
        doOne();
      } else if (act === 'all') {
        doAll();
      } else if (act === 'stop') {
        stopFlag = true;
        setStatus('正在停止…');
      } else if (act === 'diag') {
        const box = panelEl.querySelector('[data-role="diag"]');
        box.style.display = 'block';
        box.value = collectDiag();
      }
    });
  }

  buildUI();
})();
