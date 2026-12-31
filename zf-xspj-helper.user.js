// ==UserScript==
// @name         正方教务评教助手（已停用说明）
// @namespace    https://github.com/jiaonojue/zf-xspj-helper
// @version      3.0.0
// @description  学校教务系统已明确禁止脚本注入方式自动评价，本脚本不再执行任何自动点击或填写，仅显示提醒。请手动完成评价。
// @author       jiaonojue
// @match        *://*/jwglxt/xspjgl/xspj_cxXspjIndex.html*
// @grant        none
// @run-at       document-idle
// @downloadURL  https://raw.githubusercontent.com/jiaonojue/zf-xspj-helper/main/zf-xspj-helper.user.js
// @updateURL    https://raw.githubusercontent.com/jiaonojue/zf-xspj-helper/main/zf-xspj-helper.user.js
// ==/UserScript==

(function () {
  'use strict';
  if (window.top !== window.self) return;
  if (document.getElementById('zf-xspj-notice')) return;

  const box = document.createElement('div');
  box.id = 'zf-xspj-notice';
  box.style.cssText = [
    'position:fixed', 'right:16px', 'bottom:16px', 'width:280px',
    'background:#1f2937', 'color:#e5e7eb', 'border-radius:10px',
    'box-shadow:0 8px 24px rgba(0,0,0,.35)', 'z-index:2147483647',
    'font:13px/1.6 "Microsoft YaHei",sans-serif', 'padding:12px 14px'
  ].join(';');
  box.innerHTML =
    '<div style="font-weight:600;margin-bottom:6px;color:#fca5a5">评教助手已停用</div>' +
    '<div style="font-size:12px;color:#d1d5db">学校教务系统提示「请勿使用类似脚本注入方式自动评价」，' +
    '此脚本已不再执行任何自动点击或填写。请手动完成评价。</div>' +
    '<button type="button" style="margin-top:10px;padding:5px 12px;border:none;border-radius:6px;' +
    'background:#374151;color:#e5e7eb;cursor:pointer">知道了</button>';
  document.body.appendChild(box);
  box.querySelector('button').addEventListener('click', function () {
    box.remove();
  });
})();
