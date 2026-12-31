// ==UserScript==
// @name         正方教务评教助手（一键五星好评）
// @namespace    https://github.com/jiaonojue/zf-xspj-helper
// @version      1.0.4
// @description  正方教务系统学生评教：一键给老师打五星好评并保存，全部评完后自动整体提交。支持单个/批量、自动循环、自定义评语。
// @author       jiaonojue
// @match        *://*/jwglxt/xspjgl/xspj_cxXspjIndex.html*
// @grant        none
// @run-at       document-idle
// @downloadURL  https://raw.githubusercontent.com/jiaonojue/zf-xspj-helper/main/zf-xspj-helper.user.js
// @updateURL    https://raw.githubusercontent.com/jiaonojue/zf-xspj-helper/main/zf-xspj-helper.user.js
// ==/UserScript==

(function () {
  'use strict';

  if (document.getElementById('zf-xspj-helper-panel')) return;
  // 只在顶层页面运行：iframe 里的评教表单/列表由顶层脚本统一遍历处理，避免出现两个面板
  if (window.top !== window.self) return;

  /* ======================= 配置 ======================= */
  const VER = '1.0.4';
  const CFG = {
    defaultComment: '老师讲课认真负责，内容充实，讲解清晰，收获很大！',
    storageKey: 'zf-xspj-helper-comment',
    switchTimeout: 7000, // 切换老师后等待表单加载的最长时间
    dialogTimeout: 6000, // 点击保存后等待弹窗的最长时间
    stepDelay: 300
  };

  /* ======================= 基础工具 ======================= */
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function isVisible(el) {
    if (!el || !el.getClientRects) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return false;
    const view = (el.ownerDocument && el.ownerDocument.defaultView) || window;
    const st = view.getComputedStyle(el);
    return st.display !== 'none' && st.visibility !== 'hidden';
  }

  const BTN_SEL = 'button, a, input[type="button"], input[type="submit"], [role="button"], .btn, .l-btn';

  // 主文档 + 同源 iframe（正方评教表单/弹窗可能在 iframe 里）
  function collectDocs(doc, out) {
    out.push(doc);
    let frames = [];
    try {
      frames = doc.querySelectorAll('iframe, frame');
    } catch (e) {
      return;
    }
    for (const f of frames) {
      try {
        const d = f.contentDocument;
        if (d && d.body) collectDocs(d, out);
      } catch (e) {
        /* 跨域 iframe 忽略 */
      }
    }
  }

  function allDocs() {
    const out = [];
    collectDocs(document, out);
    return out;
  }

  function allQuery(sel) {
    const out = [];
    for (const doc of allDocs()) {
      try {
        const list = doc.querySelectorAll(sel);
        for (let i = 0; i < list.length; i++) {
          const el = list[i];
          if (el && el.nodeType === 1) out.push(el);
        }
      } catch (e) {
        /* ignore */
      }
    }
    return out;
  }

  function allText() {
    let txt = '';
    for (const doc of allDocs()) {
      txt += '\n' + ((doc.body && doc.body.innerText) || '');
    }
    return txt;
  }

  /* ======================= 页面读取 ======================= */
  // 当前评价教师（页面右上角"评价教师：XXX"）
  function getCurrentTeacher() {
    const m = allText().match(/评价教师[:：]\s*([^\s\n]+)/);
    return m ? m[1].trim() : '';
  }

  // 当前评价课程（页面顶部"当前评价课程为：XXX,上课时间..."）
  function getCurrentCourse() {
    const m = allText().match(/当前评价课程为[:：]\s*([^\n,，]+)/);
    return m ? m[1].trim() : '';
  }

  // 所有评分题（radio 按 name 分组，每组即一道题；没有 name 时按所在行容器分组）
  function getRadioGroups() {
    const all = allQuery('input[type="radio"]');
    const map = new Map();
    let seq = 0;
    for (const r of all) {
      if (!r || typeof r.closest !== 'function') continue;
      let key = r.name || '';
      if (!key) {
        const row = r.closest('tr, li, p, div');
        if (!row) continue;
        if (!row.dataset.zxhKey) row.dataset.zxhKey = 'g' + ++seq;
        key = row.dataset.zxhKey;
      }
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(r);
    }
    return Array.from(map.values()).filter((g) => g.length >= 2);
  }

  // 取某个 radio 自身紧跟的文字（用于识别"五星"）
  function ownText(r) {
    let t = '';
    const lab = r.closest('label');
    if (lab) t += lab.textContent || '';
    let n = r.nextSibling;
    let hops = 0;
    while (n && hops < 3) {
      if (n.nodeType === 3) t += n.textContent || '';
      else if (n.nodeType === 1) t += n.textContent || '';
      n = n.nextSibling;
      hops++;
      if (t.trim()) break;
    }
    return t;
  }

  // 每组选"五星"：优先按文字识别，找不到就取组内第一个（正方页面顺序：五星→一星）
  function pickBestRadio(group) {
    for (const r of group) {
      if (/五星/.test(ownText(r))) return r;
    }
    return group[0];
  }

  function checkRadio(r) {
    if (!r) return false;
    if (r.checked) return true;
    r.click();
    if (!r.checked) {
      r.checked = true;
      r.dispatchEvent(new Event('input', { bubbles: true }));
      r.dispatchEvent(new Event('change', { bubbles: true }));
    }
    return r.checked;
  }

  // 填写评语（已有内容不覆盖）
  function findTextarea() {
    for (const doc of allDocs()) {
      const ta = doc.querySelector('textarea[name="py"]');
      if (ta) return ta;
      const any = Array.from(doc.querySelectorAll('textarea')).find(isVisible);
      if (any) return any;
    }
    return null;
  }

  function fillComment() {
    const ta = findTextarea();
    if (!ta) return;
    const text = ((commentEl && commentEl.value) || '').trim();
    if (!text || ta.value.trim()) return;
    const view = (ta.ownerDocument && ta.ownerDocument.defaultView) || window;
    const setter = Object.getOwnPropertyDescriptor(view.HTMLTextAreaElement.prototype, 'value').set;
    setter.call(ta, text);
    ta.dispatchEvent(new view.Event('input', { bubbles: true }));
    ta.dispatchEvent(new view.Event('change', { bubbles: true }));
  }

  // 填满当前表单：所有题选五星 + 评语
  function fillCurrent() {
    const groups = getRadioGroups();
    if (!groups.length) return { ok: false, msg: '未找到评分题目' };
    let picked = 0;
    for (const g of groups) {
      if (checkRadio(pickBestRadio(g))) picked++;
    }
    fillComment();
    return { ok: picked > 0, groups: groups.length, picked };
  }

  // 左侧待评行（含"未评"状态的行）
  function getPendingRows() {
    const out = [];
    for (const doc of allDocs()) {
      let trs;
      try {
        trs = doc.querySelectorAll('tr');
      } catch (e) {
        continue;
      }
      for (let i = 0; i < trs.length; i++) {
        const tr = trs[i];
        if (!tr || typeof tr.querySelector !== 'function') continue;
        try {
          if (tr.querySelector('th')) continue;
          const text = tr.innerText || tr.textContent || '';
          if (text.indexOf('未评') === -1) continue;
          if (tr.querySelectorAll('td').length === 0) continue;
          out.push(tr);
        } catch (e) {
          /* ignore */
        }
      }
    }
    const vis = out.filter(isVisible);
    return vis.length ? vis : out;
  }

  function rowInfo(tr) {
    const tds = $$('td', tr)
      .map((td) => (td.innerText || '').replace(/\s+/g, ' ').trim())
      .filter((t) => t);
    const idx = tds.findIndex((t) => /未评/.test(t));
    return {
      teacher: idx >= 0 ? tds[idx + 1] || '' : '',
      course: idx >= 0 ? tds[idx + 2] || '' : ''
    };
  }

  function rowKey(tr) {
    const info = rowInfo(tr);
    return (info.teacher || '') + '|' + (info.course || '');
  }

  function isCurrentClass(info) {
    const c = getCurrentCourse();
    const t = getCurrentTeacher();
    if (info.course && c) {
      return c === info.course || c.indexOf(info.course) === 0 || info.course.indexOf(c) === 0;
    }
    return !!t && t === info.teacher;
  }

  async function waitClass(info, timeout) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      if (isCurrentClass(info)) return true;
      await sleep(200);
    }
    return false;
  }

  /* ======================= 按钮 / 弹窗 ======================= */
  function findButton(texts) {
    const all = allQuery(BTN_SEL).filter((el) => !(panelEl && panelEl.contains(el)));
    const pick = (list) => {
      for (const want of texts) {
        for (const el of list) {
          const t = (el.innerText || el.value || el.textContent || '').replace(/\s+/g, '');
          if (t === want) return el;
        }
      }
      return null;
    };
    const vis = all.filter(isVisible);
    return pick(vis) || pick(all);
  }

  // 点击弹窗里的"确定/确认/是/好的"（主文档 + iframe）
  function clickDialogOK() {
    for (const doc of allDocs()) {
      const list = Array.from(doc.querySelectorAll(BTN_SEL)).filter(
        (el) => isVisible(el) && !(panelEl && panelEl.contains(el))
      );
      for (const el of list) {
        const t = (el.innerText || el.value || el.textContent || '').trim();
        if (/^(确定|确认|是|好的|OK)$/.test(t)) {
          el.click();
          return true;
        }
      }
      // 兜底：最内层 span/div 文本为"确定/确认"
      const spans = Array.from(doc.querySelectorAll('span, div')).filter(
        (el) => isVisible(el) && el.children.length === 0 && !(panelEl && panelEl.contains(el))
      );
      for (const el of spans) {
        const t = (el.textContent || '').trim();
        if (/^(确定|确认)$/.test(t)) {
          el.click();
          return true;
        }
      }
    }
    return false;
  }

  async function waitForText(keywords, timeout) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      for (const doc of allDocs()) {
        const txt = (doc.body && doc.body.innerText) || '';
        for (const k of keywords) {
          if (txt.includes(k)) return k;
        }
      }
      await sleep(120);
    }
    return null;
  }

  /* ======================= 诊断 ======================= */
  function collectDiag() {
    const lines = [];
    lines.push('评教助手 v' + VER);
    lines.push('URL: ' + location.href);
    lines.push(
      '顶层: radio=' + document.querySelectorAll('input[type="radio"]').length +
        ' tr=' + document.querySelectorAll('tr').length +
        ' button=' + document.querySelectorAll('button').length
    );
    let frames = [];
    try {
      frames = Array.from(document.querySelectorAll('iframe, frame'));
    } catch (e) {
      /* ignore */
    }
    lines.push('iframe数: ' + frames.length);
    frames.forEach((f, i) => {
      let info = 'iframe[' + i + '] id=' + (f.id || '-') + ' src=' + (f.src || f.getAttribute('src') || '-');
      try {
        const d = f.contentDocument;
        if (d && d.body) {
          const trs = Array.from(d.querySelectorAll('tr'));
          info +=
            ' | 可访问 radio=' + d.querySelectorAll('input[type="radio"]').length +
            ' tr=' + trs.length +
            ' 未评tr=' + trs.filter((t) => (t.innerText || '').includes('未评')).length +
            ' btn=[' + Array.from(d.querySelectorAll('button')).map((b) => (b.innerText || '').trim()).join(',') + ']';
        } else {
          info += ' | contentDocument=null';
        }
      } catch (e) {
        info += ' | 异常:' + e.name;
      }
      lines.push(info);
    });
    try {
      lines.push(
        'allDocs=' + allDocs().length +
          ' allQuery: radio=' + allQuery('input[type="radio"]').length +
          ' tr=' + allQuery('tr').length +
          ' button=' + allQuery('button').length
      );
    } catch (e) {
      lines.push('allQuery 异常: ' + e.message);
    }
    try {
      const r0 = document.querySelector('input[type="radio"]');
      if (r0) {
        lines.push('radio0: name=[' + r0.name + '] disabled=' + r0.disabled + ' checked=' + r0.checked + ' vis=' + isVisible(r0));
      } else {
        lines.push('radio0: 无');
      }
    } catch (e) {
      lines.push('radio0 异常: ' + e.message);
    }
    try {
      const trs = allQuery('tr');
      lines.push(
        'tr: raw=' + trs.length + ' vis=' + trs.filter(isVisible).length +
          ' 含未评=' + trs.filter((t) => (t.innerText || '').includes('未评')).length +
          ' 有td=' + trs.filter((t) => t.querySelectorAll('td').length > 0).length
      );
      const t0 = trs.find((t) => (t.innerText || '').includes('未评'));
      if (t0) lines.push('tr0=[' + (t0.innerText || '').replace(/\s+/g, ' ').slice(0, 100) + ']');
    } catch (e) {
      lines.push('tr 异常: ' + e.message);
    }
    try {
      const btns = allQuery('button');
      lines.push('button=[' + btns.map((b) => (b.innerText || '').trim()).join('|') + '] vis=' + btns.filter(isVisible).length);
    } catch (e) {
      lines.push('button 异常: ' + e.message);
    }
    lines.push('radio组=' + getRadioGroups().length + ' 未评行=' + getPendingRows().length);
    lines.push('教师=[' + getCurrentTeacher() + ']');
    lines.push('保存按钮=' + (findButton(['保存']) ? '有' : '无') + ' 提交按钮=' + (findButton(['提交']) ? '有' : '无'));
    return lines.join('\n');
  }

  /* ======================= 核心动作 ======================= */
  // 点击"保存"并处理"保存成功"弹窗
  async function saveAndConfirm() {
    const btn = findButton(['保存']);
    if (!btn) return { ok: false, msg: '找不到保存按钮' };
    btn.click();
    const hit = await waitForText(['保存成功', '保存失败', '保存出错', '请完成', '不能'], CFG.dialogTimeout);
    if (!hit) return { ok: false, msg: '保存后未检测到提示' };
    if (hit === '保存成功') {
      clickDialogOK();
      await sleep(900);
      return { ok: true };
    }
    clickDialogOK();
    await sleep(400);
    return { ok: false, msg: hit };
  }

  // 全部评完后整体提交
  async function submitAll() {
    const btn = findButton(['提交']);
    if (!btn) return { ok: false, msg: '找不到提交按钮' };
    btn.click();
    await sleep(1000);
    let hasUnrated = false;
    for (const doc of allDocs()) {
      const t = (doc.body && doc.body.innerText) || '';
      if (t.includes('存在未评价')) {
        hasUnrated = true;
        break;
      }
    }
    if (hasUnrated) {
      clickDialogOK();
      await sleep(500);
      return { ok: false, msg: '还有未评的教学班，无法整体提交' };
    }
    // 可能是确认弹窗：点确定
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

  /* ======================= 状态 ======================= */
  let running = false;
  let stopFlag = false;
  const doneKeys = new Set();
  const failedKeys = new Set();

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
      if (!getRadioGroups().length) {
        setStatus('未找到评分题目，请确认已打开评教页面');
        return;
      }
      setStatus('正在填写当前老师…');
      const f = fillCurrent();
      if (!f.ok) {
        setStatus('填写失败：未找到评分题目');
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
    doneKeys.clear();
    failedKeys.clear();
    let done = 0;
    try {
      setStatus('自动模式启动…');
      while (!stopFlag) {
        const rows = getPendingRows().filter((tr) => {
          const k = rowKey(tr);
          return !doneKeys.has(k) && !failedKeys.has(k);
        });
        if (!rows.length) break;

        const tr = rows[0];
        const info = rowInfo(tr);
        const key = rowKey(tr);
        setStatus('处理中：' + (info.teacher || '未知') + '（剩余 ' + rows.length + '）');

        if (!isCurrentClass(info)) {
          tr.click();
          let ok = await waitClass(info, 3000);
          if (!ok) {
            const td = tr.querySelector('td');
            if (td) td.click();
            ok = await waitClass(info, 4000);
          }
          await sleep(600);
          if (!ok) {
            failedKeys.add(key);
            setStatus('切换失败，跳过：' + info.teacher);
            await sleep(300);
            continue;
          }
        }
        if (stopFlag) break;

        const f = fillCurrent();
        if (!f.ok) {
          failedKeys.add(key);
          setStatus('跳过（未找到题目）：' + info.teacher);
          await sleep(300);
          continue;
        }
        await sleep(250);

        const res = await saveAndConfirm();
        if (res.ok) {
          done++;
          doneKeys.add(key);
          setStatus('已保存：' + info.teacher + '（已完成 ' + done + '）');
          await sleep(700);
        } else {
          failedKeys.add(key);
          setStatus('保存失败：' + info.teacher + '（' + res.msg + '）');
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
        setStatus('还有 ' + left.length + ' 个未能自动完成，请手动处理');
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
  let panelEl = null;
  let statusEl = null;
  let commentEl = null;

  function setStatus(text) {
    if (statusEl) statusEl.textContent = text;
  }

  function buildUI() {
    const style = document.createElement('style');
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
      '#zf-xspj-helper-panel textarea.zxh-diag{width:100%;min-height:90px;border:1px solid #374151;border-radius:6px;background:#0b1220;color:#a7f3d0;padding:6px 8px;font-size:11px;margin-top:6px;outline:none;font-family:Consolas,monospace}',
      '#zf-xspj-helper-panel.zxh-collapsed .zxh-body{display:none}'
    ].join('\n');
    document.head.appendChild(style);

    panelEl = document.createElement('div');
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
      '<textarea class="zxh-diag" data-role="diag" rows="6" readonly style="display:none"></textarea>' +
      '</div>';
    document.body.appendChild(panelEl);

    statusEl = $('[data-role="status"]', panelEl);
    commentEl = $('[data-role="comment"]', panelEl);

    try {
      commentEl.value = localStorage.getItem(CFG.storageKey) || CFG.defaultComment;
    } catch (e) {
      commentEl.value = CFG.defaultComment;
    }
    commentEl.addEventListener('input', () => {
      try {
        localStorage.setItem(CFG.storageKey, commentEl.value);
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
        const box = $('[data-role="diag"]', panelEl);
        box.style.display = 'block';
        box.value = collectDiag();
      }
    });
  }

  buildUI();
})();
