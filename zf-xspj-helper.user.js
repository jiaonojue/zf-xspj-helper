// ==UserScript==
// @name         正方教务评教助手（一键五星好评）
// @namespace    https://github.com/jiaonojue/zf-xspj-helper
// @version      1.1.0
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

  // 关键：通过 unsafeWindow 拿到页面原生 DOM，避免油猴沙箱代理节点缺少
  // getAttribute / innerText 为字符串等属性导致各种 is not a function 报错
  const W = (typeof unsafeWindow !== 'undefined' && unsafeWindow) ? unsafeWindow : window;
  const D = (W && W.document) || document;

  if (W.top !== W.self) return;
  if (D.getElementById('zf-xspj-helper-panel')) return;

  /* ======================= 配置 ======================= */
  const VER = '1.1.0';
  const CFG = {
    defaultComment: '老师讲课认真负责，内容充实，讲解清晰，收获很大！',
    storageKey: 'zf-xspj-helper-comment',
    switchTimeout: 6000,
    dialogTimeout: 8000,
    stepDelay: 300
  };

  /* ======================= 安全 DOM 层 ======================= */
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
      return Array.prototype.slice.call(r.getElementsByTagName(tag));
    } catch (e) {
      return [];
    }
  }

  // 强制返回原始字符串，避免页面/沙箱把值包成非字符串对象
  function str(v) {
    try {
      if (v === null || v === undefined) return '';
      if (typeof v === 'string') return v;
      return '' + v;
    } catch (e) {
      return '';
    }
  }

  // 手写字符级查找，不依赖 String.prototype.indexOf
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

  function startsWithStr(hay, needle) {
    return strIndexOf(hay, needle) === 0 && !!str(needle);
  }

  function norm(s) {
    const t = str(s);
    try {
      return t.replace(/\s+/g, ' ').trim();
    } catch (e) {
      return t;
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

  function has(s, sub) {
    return strIndexOf(s, sub) !== -1;
  }

  function isVisible(el) {
    if (!isEl(el) || typeof el.getBoundingClientRect !== 'function') return false;
    try {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return false;
      const view = (el.ownerDocument && el.ownerDocument.defaultView) || W;
      const st = view.getComputedStyle(el);
      return st.display !== 'none' && st.visibility !== 'hidden';
    } catch (e) {
      return true;
    }
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // 沿 parentNode 逐级比较，避免跨环境对象调用 Node.contains 报错
  function inPanel(el) {
    if (!panelEl || !el) return false;
    let p = el;
    for (let i = 0; p && i < 20; i++) {
      if (p === panelEl) return true;
      p = p.parentNode;
    }
    return false;
  }

  function allButtons() {
    const out = [];
    const push = (list) => {
      for (let i = 0; i < list.length; i++) {
        const el = list[i];
        if (!isEl(el)) continue;
        if (inPanel(el)) continue;
        out.push(el);
      }
    };
    push(byTag('button'));
    push(byTag('a'));
    push(
      byTag('input').filter((el) => {
        const t = norm(el.type).toLowerCase();
        return t === 'button' || t === 'submit' || t === 'reset';
      })
    );
    return out;
  }

  function findButton(texts) {
    const all = allButtons();
    const pick = (list, exact) => {
      for (let i = 0; i < texts.length; i++) {
        const want = texts[i];
        for (let j = 0; j < list.length; j++) {
          const t = textOf(list[j]).replace(/\s+/g, '');
          if (exact ? t === want : (has(t, want) && t.length <= 10)) return list[j];
        }
      }
      return null;
    };
    const vis = all.filter(isVisible);
    return pick(vis, true) || pick(all, true) || pick(vis, false) || pick(all, false);
  }

  /* ======================= 页面读取 ======================= */
  function getCurrentTeacher() {
    const m = bodyText().match(/评价教师[:：]\s*([^\s\n:：]+)/);
    return m ? m[1].trim() : '';
  }

  // 课程名到分号/换行/逗号为止，避免把"上课时间/教学班组成"一并吞进去
  function getCurrentCourse() {
    const m = bodyText().match(/当前评价课程为[:：]\s*([^;\n；,，]+)/);
    return m ? m[1].trim() : '';
  }

  // 直接读 type 属性与 getAttribute，绕开 norm 可能出现的异常
  function getRadios() {
    const out = [];
    const all = byTag('input');
    for (let i = 0; i < all.length; i++) {
      const el = all[i];
      if (!isEl(el)) continue;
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

  // 按 name 分组；无 name 时用 WeakMap 按所在行容器分组（不依赖 getAttribute）
  const rowKeys = new WeakMap();
  function getRadioGroups() {
    const all = getRadios();
    const map = new Map();
    let seq = 0;
    for (let i = 0; i < all.length; i++) {
      const r = all[i];
      if (!isEl(r)) continue;
      let key = norm(r.name);
      if (!key) {
        let row = r.parentNode;
        while (row && isEl(row) && !/^(TR|LI|P|DIV)$/.test(str(row.tagName).toUpperCase())) {
          row = row.parentNode;
        }
        if (!isEl(row)) continue;
        if (!rowKeys.has(row)) rowKeys.set(row, 'g' + ++seq);
        key = rowKeys.get(row);
      }
      if (!key) continue;
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(r);
    }
    const groups = [];
    map.forEach((g) => {
      if (g.length >= 2) groups.push(g);
    });
    return groups;
  }

  function ownText(r) {
    let t = '';
    let p = r.parentNode;
    if (p && isEl(p) && /^LABEL$/i.test(str(p.tagName))) t += textOf(p) + ' ';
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

  // 五星：优先按文字识别，否则取组内第一个（正方页面顺序：五星→四星→三星→二星→一星）
  function pickBestRadio(group) {
    for (let i = 0; i < group.length; i++) {
      if (has(ownText(group[i]), '五星')) return group[i];
    }
    return group[0];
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
    const page = all.filter((ta) => !inPanel(ta));
    for (let i = 0; i < page.length; i++) {
      if (norm(page[i].name) === 'py') return page[i];
    }
    for (let i = 0; i < page.length; i++) {
      if (isVisible(page[i])) return page[i];
    }
    return page[0] || null;
  }

  function fillComment() {
    const ta = findTextarea();
    if (!isEl(ta)) return false;
    const text = ((commentEl && commentEl.value) || '').trim();
    if (!text || str(ta.value || '').trim()) return true;
    try {
      const view = (ta.ownerDocument && ta.ownerDocument.defaultView) || W;
      const setter = Object.getOwnPropertyDescriptor(view.HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, text);
      ta.dispatchEvent(new view.Event('input', { bubbles: true }));
      ta.dispatchEvent(new view.Event('change', { bubbles: true }));
      return true;
    } catch (e) {
      ta.value = text;
      return true;
    }
  }

  function fillCurrent() {
    const groups = getRadioGroups();
    if (!groups.length) return { ok: false, msg: '未找到评分题目' };
    for (let attempt = 0; attempt < 2; attempt++) {
      for (let i = 0; i < groups.length; i++) {
        checkRadio(pickBestRadio(groups[i]));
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

  /* ======================= 左侧待评行 ======================= */
  function getPendingRows() {
    const out = [];
    const trs = byTag('tr');
    for (let i = 0; i < trs.length; i++) {
      const tr = trs[i];
      if (!isEl(tr)) continue;
      try {
        if (byTag('th', tr).length > 0) continue;
        const tds = byTag('td', tr);
        if (tds.length === 0) continue;
        const text = textOf(tr) || tds.map(textOf).join(' ');
        if (!has(text, '未评')) continue;
        out.push(tr);
      } catch (e) {
        /* ignore */
      }
    }
    const vis = out.filter(isVisible);
    return vis.length ? vis : out;
  }

  // 沿 parentNode 找所属 table（不依赖 closest）
  function parentTable(tr) {
    let p = tr && tr.parentNode;
    while (p && isEl(p)) {
      if (/^TABLE$/i.test(str(p.tagName))) return p;
      p = p.parentNode;
    }
    return null;
  }

  function headerMap(tr) {
    const map = { teacher: -1, course: -1, status: -1 };
    const table = parentTable(tr);
    if (!table) return map;
    const ths = byTag('th', table).map(textOf);
    for (let i = 0; i < ths.length; i++) {
      const h = ths[i];
      if (map.teacher === -1 && /教师|任课|老师/.test(h)) map.teacher = i;
      else if (map.course === -1 && /课程|课名|教学班/.test(h)) map.course = i;
      else if (map.status === -1 && /状态|评价|评教/.test(h)) map.status = i;
    }
    return map;
  }

  function rowCells(tr) {
    if (!isEl(tr)) return [];
    return byTag('td', tr).map(textOf);
  }

  // 依据实测 jqGrid 行结构：前面是隐藏 ID 列，教学班单元格形如 "课程名-0001"，
  // 其前一格就是课程名；教师是 2-6 个汉字的姓名单元格。
  function rowInfo(tr) {
    if (!isEl(tr)) return { teacher: '', course: '' };
    const cells = rowCells(tr);
    let classIdx = -1;
    for (let i = 0; i < cells.length; i++) {
      if (/-\d{4}[A-Z]?$/.test(cells[i])) {
        classIdx = i;
        break;
      }
    }
    let course = classIdx > 0 ? cells[classIdx - 1] : '';
    const skip = /^(未评|已评完|已评|放弃评价|讲课|上机|实验|讲师|助教|教授|副教授|学生评价)$/;
    let teacher = '';
    for (let i = 0; i < cells.length; i++) {
      const c = cells[i];
      if (/^[\u4e00-\u9fa5·]{2,6}$/.test(c) && !skip.test(c) && !/学院|大学|系$/.test(c)) {
        teacher = c;
        break;
      }
    }
    if (!teacher || !course) {
      const map = headerMap(tr);
      if (!teacher && map.teacher >= 0) teacher = cells[map.teacher] || '';
      if (!course && map.course >= 0) course = cells[map.course] || '';
    }
    return { teacher: teacher.trim(), course: course.trim() };
  }

  function rowKey(tr) {
    const info = rowInfo(tr);
    if (info.teacher || info.course) return info.teacher + '|' + info.course;
    return rowCells(tr).join('|');
  }

  // 直接拿当前行的所有单元格与页面顶部"评价教师 / 当前评价课程"比对，不依赖列顺序
  function rowMatchesCurrent(tr) {
    if (!isEl(tr)) return false;
    const cells = rowCells(tr).map(str).filter(Boolean);
    if (!cells.length) return false;
    const t = getCurrentTeacher();
    const c = getCurrentCourse();
    const teacherHit = !!t && cells.some((x) => str(x) === t);
    const courseHit = !!c && cells.some((x) => {
      const s = str(x);
      return s === c || startsWithStr(s, c) || (startsWithStr(c, s) && s.length >= 4);
    });
    if (t && c) return teacherHit && courseHit;
    return teacherHit || courseHit;
  }

  async function waitClass(tr, timeout) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      if (rowMatchesCurrent(tr)) return true;
      await sleep(200);
    }
    return false;
  }

  /* ======================= 弹窗 ======================= */
  function clickDialogOK() {
    const all = allButtons();
    for (let i = 0; i < all.length; i++) {
      const t = textOf(all[i]).replace(/\s+/g, '');
      if (/^(确定|确认|是|好的|OK)$/.test(t) && isVisible(all[i])) {
        all[i].click();
        return true;
      }
    }
    const leaves = byTag('span').concat(byTag('div'));
    for (let i = 0; i < leaves.length; i++) {
      const el = leaves[i];
      if (!isEl(el) || (el.children ? el.children.length : 0) > 0) continue;
      if (inPanel(el)) continue;
      if (/^(确定|确认)$/.test(textOf(el)) && isVisible(el)) {
        el.click();
        return true;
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

  /* ======================= 核心动作 ======================= */
  async function saveAndConfirm() {
    const btn = findButton(['保存']);
    if (!isEl(btn)) return { ok: false, msg: '找不到保存按钮' };
    btn.click();
    const hit = await waitForText(['保存成功', '保存失败', '保存出错', '请完成', '不能'], CFG.dialogTimeout);
    if (!hit) return { ok: false, msg: '保存后未检测到提示' };
    clickDialogOK();
    await sleep(hit === '保存成功' ? 900 : 400);
    return hit === '保存成功' ? { ok: true } : { ok: false, msg: hit };
  }

  async function submitAll() {
    const btn = findButton(['提交']);
    if (!isEl(btn)) return { ok: false, msg: '找不到提交按钮' };
    btn.click();
    await sleep(1000);
    if (has(bodyText(), '存在未评价')) {
      clickDialogOK();
      await sleep(500);
      return { ok: false, msg: '还有未评的教学班，无法整体提交' };
    }
    if (clickDialogOK()) await sleep(1500);
    const hit = await waitForText(['提交成功', '提交失败', '失败', '错误'], 5000);
    if (hit === '提交成功') {
      clickDialogOK();
      await sleep(400);
      return { ok: true };
    }
    if (hit) {
      clickDialogOK();
      return { ok: false, msg: hit };
    }
    return { ok: true, msg: '已点击提交' };
  }

  /* ======================= 诊断 ======================= */
  function collectDiag() {
    try {
      const groups = getRadioGroups();
      const rows = getPendingRows();
      const rawInputs = byTag('input');
      const r0 = getRadios()[0] || rawInputs[0];
      const lines = [
        '评教助手 v' + VER,
        'URL: ' + W.location.href,
        'unsafeWindow=' + (typeof unsafeWindow !== 'undefined' ? '有' : '无') +
          ' D===document:' + (D === document) +
          ' input0: tag=' + (r0 ? str(r0.tagName) : '-') +
          ' type=' + (r0 ? str(r0.type) : '-') +
          ' getAttribute=' + (r0 ? typeof r0.getAttribute : '-') +
          ' instanceofNode=' + (r0 && typeof Node === 'function' ? (r0 instanceof Node) : '-'),
        'input=' + rawInputs.length + ' radio=' + getRadios().length + ' 组=' + groups.length + ' tr=' + byTag('tr').length,
        '首行匹配当前=' + (rows[0] ? rowMatchesCurrent(rows[0]) : '-'),
        '未评行=' + rows.length + ' 评语框=' + (findTextarea() ? '有' : '无'),
        '保存按钮=' + (findButton(['保存']) ? '有' : '无') + ' 提交按钮=' + (findButton(['提交']) ? '有' : '无'),
        '教师=[' + getCurrentTeacher() + ']',
        '课程=[' + getCurrentCourse() + ']',
        '按钮=[' + allButtons().map(textOf).filter(Boolean).join('|') + ']'
      ];
      rows.slice(0, 3).forEach((tr, i) => {
        const info = rowInfo(tr);
        lines.push('未评' + (i + 1) + ': ' + info.teacher + ' / ' + info.course);
        lines.push('  单元格=[' + rowCells(tr).join(' | ') + ']');
      });
      if (rows[0] && rows[0].outerHTML) {
        lines.push('首行源码: ' + str(rows[0].outerHTML).slice(0, 600));
      }
      return lines.join('\n');
    } catch (e) {
      return '诊断异常: ' + (e && e.message ? e.message : e);
    }
  }

  /* ======================= 状态 ======================= */
  let panelEl = null;
  let statusEl = null;
  let commentEl = null;
  let running = false;
  let stopFlag = false;

  function setStatus(text) {
    if (statusEl) statusEl.textContent = text;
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
      const teacher = getCurrentTeacher();
      setStatus('正在填写当前老师…');
      const f = fillCurrent();
      if (!f.ok) {
        setStatus('填写失败：' + f.msg);
        return;
      }
      await sleep(250);
      setStatus('正在保存…');
      const res = await saveAndConfirm();
      setStatus(res.ok ? '已保存：' + (teacher || '当前老师') : '保存失败：' + res.msg);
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
      setStatus('自动模式启动…');
      while (!stopFlag) {
        const rows = getPendingRows().filter((tr) => {
          const k = rowKey(tr);
          return !doneKeys.has(k) && !failedKeys.has(k);
        });
        if (!rows.length) break;

        let tr = rows[0];
        for (let i = 0; i < rows.length; i++) {
          if (rowMatchesCurrent(rows[i])) {
            tr = rows[i];
            break;
          }
        }
        const info = rowInfo(tr);
        const label = info.teacher || rowCells(tr).filter(Boolean).join(' ').slice(0, 24) || '未知';
        const key = rowKey(tr);
        setStatus('处理中：' + label + '（剩余 ' + rows.length + '）');

        if (!rowMatchesCurrent(tr)) {
          try {
            tr.click();
          } catch (e) {
            /* ignore */
          }
          let ok = await waitClass(tr, 3000);
          if (!ok) {
            const td = byTag('td', tr)[0];
            if (isEl(td)) td.click();
            ok = await waitClass(tr, CFG.switchTimeout);
          }
          await sleep(600);
          if (!ok) {
            failedKeys.add(key);
            setStatus('切换失败，跳过：' + label);
            await sleep(300);
            continue;
          }
        }
        if (stopFlag) break;

        const f = fillCurrent();
        if (!f.ok) {
          failedKeys.add(key);
          setStatus('跳过（' + f.msg + '）：' + label);
          await sleep(300);
          continue;
        }
        await sleep(250);

        const res = await saveAndConfirm();
        if (res.ok) {
          done++;
          doneKeys.add(key);
          setStatus('已保存：' + label + '（已完成 ' + done + '）');
          await sleep(700);
        } else {
          failedKeys.add(key);
          setStatus('保存失败：' + label + '（' + res.msg + '）');
          await sleep(500);
        }
      }

      if (stopFlag) {
        setStatus('已停止，已完成 ' + done + ' 个');
        return;
      }
      const left = getPendingRows().filter((tr) => {
        const k = rowKey(tr);
        return !doneKeys.has(k) && !failedKeys.has(k);
      });
      if (left.length) {
        setStatus('还有 ' + left.length + ' 个未能自动完成，请点诊断查看');
        return;
      }
      if (failedKeys.size) {
        setStatus('有 ' + failedKeys.size + ' 个保存失败，已停止，请检查后重试');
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

  /* ======================= 界面 ======================= */
  function buildUI() {
    const style = D.createElement('style');
    style.textContent = [
      '#zf-xspj-helper-panel{position:fixed;right:16px;bottom:16px;width:252px;background:#1f2937;color:#e5e7eb;border-radius:10px;box-shadow:0 8px 24px rgba(0,0,0,.35);z-index:2147483647;font:13px/1.5 "Microsoft YaHei",-apple-system,"Segoe UI",sans-serif;overflow:hidden}',
      '#zf-xspj-helper-panel *{box-sizing:border-box}',
      '#zf-xspj-helper-panel .zxh-head{display:flex;align-items:center;justify-content:space-between;padding:8px 12px;background:#111827;font-weight:600}',
      '#zf-xspj-helper-panel .zxh-min{background:transparent;border:none;color:#9ca3af;cursor:pointer;font-size:14px;line-height:1;padding:2px 6px}',
      '#zf-xspj-helper-panel .zxh-body{padding:10px 12px 12px}',
      '#zf-xspj-helper-panel .zxh-status{font-size:12px;color:#93c5fd;margin-bottom:8px;min-height:18px;word-break:break-all}',
      '#zf-xspj-helper-panel textarea.zxh-comment{width:100%;resize:vertical;min-height:46px;border:1px solid #374151;border-radius:6px;background:#111827;color:#e5e7eb;padding:6px 8px;font-size:12px;margin-bottom:8px;outline:none}',
      '#zf-xspj-helper-panel textarea.zxh-comment:focus{border-color:#3b82f6}',
      '#zf-xspj-helper-panel .zxh-btn{display:block;width:100%;padding:7px 10px;margin-top:6px;border:none;border-radius:6px;cursor:pointer;font-size:13px;font-weight:600;text-align:center}',
      '#zf-xspj-helper-panel .zxh-primary{background:#2563eb;color:#fff}',
      '#zf-xspj-helper-panel .zxh-primary:hover{background:#1d4ed8}',
      '#zf-xspj-helper-panel .zxh-danger{background:#374151;color:#fca5a5}',
      '#zf-xspj-helper-panel .zxh-danger:hover{background:#4b5563}',
      '#zf-xspj-helper-panel textarea.zxh-diag{width:100%;min-height:110px;border:1px solid #374151;border-radius:6px;background:#0b1220;color:#a7f3d0;padding:6px 8px;font-size:11px;margin-top:6px;outline:none;font-family:Consolas,monospace;white-space:pre-wrap}',
      '#zf-xspj-helper-panel.zxh-collapsed .zxh-body{display:none}'
    ].join('\n');
    D.head.appendChild(style);

    panelEl = D.createElement('div');
    panelEl.id = 'zf-xspj-helper-panel';
    panelEl.innerHTML =
      '<div class="zxh-head"><span class="zxh-title">评教助手 v' + VER + '</span>' +
      '<button type="button" class="zxh-min" data-act="min" title="折叠/展开">—</button></div>' +
      '<div class="zxh-body">' +
      '<div class="zxh-status" data-role="status">就绪，点击下方按钮开始</div>' +
      '<textarea class="zxh-comment" data-role="comment" rows="2" placeholder="评语（留空则不填写评语）"></textarea>' +
      '<button type="button" class="zxh-btn zxh-primary" data-act="one">一键好评当前老师（保存）</button>' +
      '<button type="button" class="zxh-btn zxh-primary" data-act="all">自动评完所有老师并提交</button>' +
      '<button type="button" class="zxh-btn zxh-danger" data-act="stop">停止</button>' +
      '<button type="button" class="zxh-btn zxh-danger" data-act="diag">诊断</button>' +
      '<textarea class="zxh-diag" data-role="diag" rows="8" readonly style="display:none"></textarea>' +
      '</div>';
    D.body.appendChild(panelEl);

    statusEl = panelEl.querySelector('[data-role="status"]');
    commentEl = panelEl.querySelector('[data-role="comment"]');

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
