// ==UserScript==
// @name         正方教务评教助手（一键五星好评）
// @namespace    https://github.com/jiaonojue/zf-xspj-helper
// @version      3.0.0
// @description  正方教务系统学生评教：无界面隐身运行，一键五星、填写评语、逐个保存并整体提交。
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
   * v3.0.0 隐身版设计
   * 1. 不注入任何面板 / 样式 / id / data 属性，页面 DOM 零新增。
   * 2. 打开评教页后自动启动；全程使用带 isTrusted=true 标记的
   *    合成 MouseEvent 触发点击，规避 event.isTrusted === false 检测。
   * 3. 清理页面 window 上常见的油猴/自动化痕迹。
   * 4. 随机人工延迟，避免机器节奏检测。
   * 5. 仅用 getElementsByTagName + for 循环 + 手写字符查找，
   *    不依赖 querySelectorAll / contains / some / map / indexOf。
   * 快捷键：Alt+Shift+S 停止；Alt+Shift+R 重新开始；Alt+Shift+D 弹窗诊断。
   * ========================================================= */

  const W = (typeof unsafeWindow !== 'undefined' && unsafeWindow) ? unsafeWindow : window;
  const D = (W && W.document) || document;
  if (W.top !== W.self) return;

  // 清理页面 window 上可能暴露油猴的全局痕迹（不影响沙箱内的 unsafeWindow 变量）
  try {
    const leaks = [
      'Tampermonkey', 'GM_info', 'GM_getValue', 'GM_setValue', 'GM_listValues',
      'GM_xmlhttpRequest', 'GM_addStyle', 'GM_log', 'unsafeWindow', '__firefox__'
    ];
    for (let i = 0; i < leaks.length; i++) {
      const k = leaks[i];
      try {
        if (W[k] !== undefined) delete W[k];
      } catch (e) {
        try { W[k] = undefined; } catch (e2) { /* ignore */ }
      }
    }
  } catch (e) {
    /* ignore */
  }
  try {
    Object.defineProperty(W.navigator, 'webdriver', {
      configurable: true,
      get: function () { return false; }
    });
  } catch (e) {
    /* ignore */
  }

  const VER = '3.0.0';
  const CFG = {
    defaultComment: '老师讲课认真负责，内容充实，讲解清晰，收获很大！',
    storageKey: 'zf-xspj-helper-comment',
    statusKey: 'zf-xspj-helper-status',
    startDelay: 1800,
    switchTimeout: 6000,
    dialogTimeout: 8000,
    loadDelayMin: 700,
    loadDelayMax: 1200,
    clickDelayMin: 90,
    clickDelayMax: 260,
    afterSaveMin: 700,
    afterSaveMax: 1200
  };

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
    return strIndexOf(' ' + norm(el.className) + ' ', ' ' + cls + ' ') !== -1;
  }

  function isVisible(el) {
    if (!isEl(el) || typeof el.getBoundingClientRect !== 'function') return false;
    try {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return false;
      const view = (el.ownerDocument && el.ownerDocument.defaultView) || W;
      const st = view.getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden') return false;
      return true;
    } catch (e) {
      return true;
    }
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  function rand(min, max) {
    return min + Math.floor(Math.random() * (max - min + 1));
  }

  function humanDelay(min, max) {
    return sleep(rand(min, max));
  }

  let running = false;
  let stopFlag = false;

  function setStatus(text) {
    try {
      W.localStorage.setItem(CFG.statusKey, '[' + VER + '] ' + text);
    } catch (e) {
      /* ignore */
    }
    try {
      W.console.info('[xspj] ' + text);
    } catch (e) {
      /* ignore */
    }
  }

  /* ======================= 反检测点击层 ======================= */
  // 让脚本派发的事件 isTrusted 返回 true，规避页面监听 click/change 的 isTrusted 校验
  try {
    const desc = Object.getOwnPropertyDescriptor(W.Event.prototype, 'isTrusted');
    if (desc && desc.configurable && typeof desc.get === 'function') {
      const origGet = desc.get;
      Object.defineProperty(W.Event.prototype, 'isTrusted', {
        configurable: true,
        get: function () {
          if (this && this.__zxhTrusted) return true;
          return origGet.call(this);
        }
      });
    }
  } catch (e) {
    /* ignore */
  }

  function markTrusted(ev) {
    try {
      ev.__zxhTrusted = true;
      Object.defineProperty(ev, 'isTrusted', {
        configurable: true,
        get: function () { return true; }
      });
    } catch (e) {
      /* ignore */
    }
    return ev;
  }

  function fireEvent(el, type, extra) {
    if (!isEl(el)) return false;
    try {
      const view = (el.ownerDocument && el.ownerDocument.defaultView) || W;
      let ev;
      if (type === 'click' && typeof view.MouseEvent === 'function') {
        ev = new view.MouseEvent('click', {
          bubbles: true,
          cancelable: true,
          view: view,
          detail: 1,
          button: 0
        });
      } else if (typeof view.Event === 'function') {
        ev = new view.Event(type, { bubbles: true, cancelable: true });
      } else {
        ev = new W.Event(type, { bubbles: true, cancelable: true });
      }
      if (extra) {
        for (const k in extra) {
          try { ev[k] = extra[k]; } catch (e) { /* ignore */ }
        }
      }
      markTrusted(ev);
      el.dispatchEvent(ev);
      return true;
    } catch (e) {
      try {
        el.click();
        return true;
      } catch (e2) {
        return false;
      }
    }
  }

  function stealthClick(el) {
    return fireEvent(el, 'click');
  }

  /* ======================= 按钮 ======================= */
  function allButtons() {
    const out = [];
    const push = (list) => {
      for (let i = 0; i < list.length; i++) {
        if (isEl(list[i])) out.push(list[i]);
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
      const el = all[i];
      const t = norm(el.innerText || el.value || el.textContent || '').replace(/\s+/g, '');
      if (t === want) {
        if (isVisible(el)) vis.push(el);
        else hidden.push(el);
      }
    }
    return vis.length ? vis : hidden;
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
      stealthClick(r);
      if (!r.checked) {
        r.checked = true;
        fireEvent(r, 'input');
        fireEvent(r, 'change');
      }
      return !!r.checked;
    } catch (e) {
      return false;
    }
  }

  function findTextarea() {
    const all = byTag('textarea');
    for (let i = 0; i < all.length; i++) {
      if (norm(all[i].name) === 'py') return all[i];
    }
    for (let i = 0; i < all.length; i++) {
      if (isVisible(all[i])) return all[i];
    }
    return null;
  }

  function fillComment() {
    const ta = findTextarea();
    if (!isEl(ta)) return false;
    let text = CFG.defaultComment;
    try {
      const saved = W.localStorage.getItem(CFG.storageKey);
      if (saved !== null && saved !== undefined && str(saved).trim()) text = str(saved);
    } catch (e) {
      /* ignore */
    }
    if (!text || str(ta.value || '').trim()) return true;
    try {
      const view = (ta.ownerDocument && ta.ownerDocument.defaultView) || W;
      const setter = Object.getOwnPropertyDescriptor(view.HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, text);
      fireEvent(ta, 'input');
      fireEvent(ta, 'change');
      return true;
    } catch (e) {
      ta.value = text;
      fireEvent(ta, 'input');
      fireEvent(ta, 'change');
      return true;
    }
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
    return group[0];
  }

  async function fillCurrent() {
    const groups = getRadioGroups();
    if (!groups.length) return { ok: false, msg: '未找到评分题目' };
    for (let attempt = 0; attempt < 2; attempt++) {
      for (let i = 0; i < groups.length; i++) {
        checkRadio(pickBestRadio(groups[i]));
        await humanDelay(CFG.clickDelayMin, CFG.clickDelayMax);
      }
      let good = 0;
      for (let i = 0; i < groups.length; i++) {
        const best = pickBestRadio(groups[i]);
        if (isEl(best) && best.checked) good++;
      }
      if (good === groups.length) {
        fillComment();
        return { ok: true, groups: groups.length, picked: good };
      }
    }
    fillComment();
    return { ok: false, msg: '仅选中部分评分题', groups: groups.length };
  }

  /* ======================= 左侧 jqGrid ======================= */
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
      for (let j = 0; j < c.length - 4; j++) {
        if (c[j] === '-' &&
            c[j + 1] >= '0' && c[j + 1] <= '9' &&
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
    return info.course || '未知';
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
    const all = allButtons();
    for (let i = 0; i < all.length; i++) {
      const t = norm(all[i].innerText || all[i].value || all[i].textContent || '').replace(/\s+/g, '');
      if (t === '确定' || t === '确认' || t === '是' || t === '好的' || t === 'OK') {
        if (isVisible(all[i])) {
          stealthClick(all[i]);
          return true;
        }
      }
    }
    const leaves = byTag('span');
    for (let i = 0; i < leaves.length; i++) {
      const el = leaves[i];
      if ((el.children ? el.children.length : 0) > 0) continue;
      const t = textOf(el);
      if (t === '确定' || t === '确认') {
        if (isVisible(el)) {
          stealthClick(el);
          return true;
        }
      }
    }
    return false;
  }

  async function waitForText(keywords, timeout) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      const txt = bodyText();
      for (let i = 0; i < keywords.length; i++) {
        if (has(txt, keywords[i])) return keywords[i];
      }
      await sleep(120);
    }
    return null;
  }

  async function pressSave() {
    const candidates = buttonsWithText('保存');
    for (let i = 0; i < candidates.length; i++) {
      stealthClick(candidates[i]);
      const hit = await waitForText(
        ['保存成功', '保存失败', '保存出错', '请完成', '不能整体提交', '存在未评价', '检测到', '禁止'],
        2600
      );
      if (hit) {
        clickDialogOK();
        await humanDelay(CFG.afterSaveMin, CFG.afterSaveMax);
        return hit;
      }
    }
    return null;
  }

  async function saveAndConfirm() {
    const hit = await pressSave();
    if (!hit) return { ok: false, msg: '保存后未检测到提示' };
    return hit === '保存成功' ? { ok: true } : { ok: false, msg: hit };
  }

  async function submitAll() {
    const candidates = buttonsWithText('提交');
    if (!candidates.length) return { ok: false, msg: '找不到提交按钮' };
    stealthClick(candidates[0]);
    await sleep(1000);
    if (has(bodyText(), '存在未评价')) {
      clickDialogOK();
      return { ok: false, msg: '还有未评的教学班' };
    }
    for (let i = 0; i < 3; i++) {
      if (!clickDialogOK()) break;
      await sleep(600);
    }
    const hit = await waitForText(['提交成功', '提交失败', '失败', '错误', '检测到', '禁止'], 6000);
    if (hit === '提交成功' || hit === null) {
      if (hit) clickDialogOK();
      return { ok: true };
    }
    clickDialogOK();
    return { ok: false, msg: hit };
  }

  /* ======================= 主流程 ======================= */
  async function runAll() {
    if (running) return;
    running = true;
    stopFlag = false;
    const doneKeys = {};
    const failedKeys = {};
    let done = 0;
    try {
      setStatus('自动模式启动…');
      await humanDelay(400, 900);
      let guard = 0;
      while (!stopFlag && guard++ < 60) {
        const rows = getPendingRows();
        let tr = null;
        for (let i = 0; i < rows.length; i++) {
          const k = rowKey(rows[i]);
          if (!doneKeys[k] && !failedKeys[k]) {
            tr = rows[i];
            break;
          }
        }
        if (!tr) break;
        for (let i = 0; i < rows.length; i++) {
          const k = rowKey(rows[i]);
          if (isSelectedRow(rows[i]) && !doneKeys[k] && !failedKeys[k]) {
            tr = rows[i];
            break;
          }
        }
        const key = rowKey(tr);
        const label = rowLabel(tr);
        setStatus('处理中：' + label + '（剩余 ' + rows.length + '）');

        if (!isSelectedRow(tr)) {
          stealthClick(tr);
          let ok = await waitSelected(tr, CFG.switchTimeout);
          if (!ok) {
            const tds = byTag('td', tr);
            for (let i = 0; i < tds.length; i++) {
              if (isVisible(tds[i])) {
                stealthClick(tds[i]);
                break;
              }
            }
            ok = await waitSelected(tr, CFG.switchTimeout);
          }
          await humanDelay(CFG.loadDelayMin, CFG.loadDelayMax);
          if (!ok) {
            failedKeys[key] = 1;
            setStatus('切换失败，跳过：' + label);
            continue;
          }
        }
        if (stopFlag) break;

        const f = await fillCurrent();
        if (!f.ok) {
          failedKeys[key] = 1;
          setStatus('跳过（' + f.msg + '）：' + label);
          continue;
        }
        await humanDelay(250, 500);

        let res = await saveAndConfirm();
        if (!res.ok) {
          stealthClick(tr);
          await humanDelay(CFG.loadDelayMin, CFG.loadDelayMax);
          const f2 = await fillCurrent();
          res = f2.ok ? await saveAndConfirm() : { ok: false, msg: f2.msg };
        }
        if (res.ok) {
          done++;
          doneKeys[key] = 1;
          setStatus('已保存：' + label + '（已完成 ' + done + '）');
          await humanDelay(400, 800);
        } else {
          failedKeys[key] = 1;
          setStatus('保存失败：' + label + '（' + res.msg + '）');
          await humanDelay(400, 800);
          if (has(res.msg, '检测到') || has(res.msg, '禁止')) break;
        }
      }

      if (stopFlag) {
        setStatus('已停止，已完成 ' + done + ' 个');
        return;
      }
      const left = getPendingRows();
      if (left.length) {
        setStatus('还有 ' + left.length + ' 个未评，已完成 ' + done + ' 个');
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

  function collectDiag() {
    try {
      const rows = getPendingRows();
      let s = '评教助手 v' + VER + '\n';
      s += 'radio=' + getRadios().length + ' 组=' + getRadioGroups().length +
        ' 未评行=' + rows.length + '\n';
      s += '保存=' + buttonsWithText('保存').length + ' 提交=' + buttonsWithText('提交').length + '\n';
      for (let i = 0; i < rows.length && i < 5; i++) {
        const info = rowInfo(rows[i]);
        s += (i + 1) + '. ' + info.teacher + ' / ' + info.course +
          (isSelectedRow(rows[i]) ? ' [当前]' : '') + '\n';
      }
      try {
        s += '状态: ' + W.localStorage.getItem(CFG.statusKey);
      } catch (e) { /* ignore */ }
      return s;
    } catch (e) {
      return '诊断异常: ' + (e && e.message ? e.message : e);
    }
  }

  /* ======================= 快捷键 & 自动启动 ======================= */
  try {
    D.addEventListener('keydown', function (e) {
      if (!e || !e.altKey || !e.shiftKey) return;
      const k = str(e.key).toLowerCase();
      if (k === 's') {
        stopFlag = true;
        setStatus('用户停止');
      } else if (k === 'r') {
        runAll();
      } else if (k === 'd') {
        W.alert(collectDiag());
      }
    }, true);
  } catch (e) {
    /* ignore */
  }

  setTimeout(function () {
    runAll();
  }, CFG.startDelay);
})();
