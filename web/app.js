/* 前端异常写进 shell.log：白屏时至少有线索 */
function reportErr(msg) {
  try {
    fetch('/api/log', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ msg: String(msg).slice(0, 3000) }) });
  } catch { }
}
window.addEventListener('error', (e) => {
  reportErr((e.message || 'error') + ' @ ' + (e.filename || '') + ':' + (e.lineno || 0) + '\n' + ((e.error && e.error.stack) || ''));
});
window.addEventListener('unhandledrejection', (e) => {
  const r = e.reason;
  reportErr('unhandledrejection: ' + ((r && (r.stack || r.message)) || r));
});

/* 提示词记事本 v4 —— 真目录 > 大卡片(LoRA) > 小卡片(提示词) · 无依赖 */
'use strict';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const uid = (p) => p + Math.random().toString(36).slice(2, 9);

const HIDDEN = '__hidden__';
const TAG_PAGE = '__tags__';         // 左栏「TAG 检索」独立页在 curDir 里的特殊值（同 HIDDEN 的用法）
let lastCardDir = '';               // 去 TAG 检索页之前所在的文件夹，拖文件/新建卡默认落回这里

let lib = { version: 3, root: '', cards: [], hidden: [], files: {}, civcache: {} };
let tree = { root: '', dirs: [], files: [] };
let curDir = '';
let sel = [];
let editingChild = null;
let editingCard = null;
let lastMove = null;
let saveTimer = null;

/* ---------------- 路径小工具 ---------------- */
// 有些旧数据里路径是反斜杠（Windows 原生形式），统一成正斜杠再比较，否则
// parentOf 会返回 ''，于是"移到它已经在的那个文件夹"会被当成真的移动。
const normRel = (rel) => (rel || '').replace(/\\/g, '/').replace(/\/+$/, '');
const parentOf = (rel) => { const r = normRel(rel); return r.includes('/') ? r.slice(0, r.lastIndexOf('/')) : ''; };
// 两个目录是不是同一个（忽略分隔符、尾斜杠、大小写）
const sameDir = (a, b) => normRel(a).toLowerCase() === normRel(b).toLowerCase();
const nameOf = (rel) => rel.split('/').pop();
const stemOf = (rel) => nameOf(rel).replace(/\.[^.]+$/, '');
const norm = (s) => String(s || '').toLowerCase().replace(/[\s_()（）\[\]【】·・.,，、:：;；!！?？'"`~～\-—/\\]+/g, '');
const cardByPath = (rel) => lib.cards.find((c) => c.path === rel);
const isHidden = (rel) => (lib.hidden || []).includes(rel);

/* ---------------- 读写 ---------------- */
async function loadLib() {
  const r = await fetch('/api/library');
  if (!r.ok) throw new Error(t('读取 library 失败 ') + r.status);
  const d = await r.json();
  lib.cards = Array.isArray(d.cards) ? d.cards : [];
  lib.hidden = Array.isArray(d.hidden) ? d.hidden : [];
  lib.files = d.files && typeof d.files === 'object' ? d.files : {};
  lib.civcache = d.civcache && typeof d.civcache === 'object' ? d.civcache : {};
  lib.root = d.root || '';
  lib.ui = d.ui && typeof d.ui === 'object' ? d.ui : {};
  lib.version = d.version || 2;
  lib.savedAt = d.savedAt;
}

async function loadTree() {
  const r = await fetch('/api/tree');
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || (t('目录扫描失败 ') + r.status));
  tree = { root: d.root, dirs: d.dirs || [], files: d.files || [] };
}

function touch() {
  clearTimeout(saveTimer);
  $('#saved').textContent = t('未保存…');
  saveTimer = setTimeout(() => save(), 350);
}

async function save() {
  clearTimeout(saveTimer);
  saveTimer = null;
  try {
    const r = await fetch('/api/library', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ version: 3, root: lib.root || tree.root || '', cards: lib.cards, hidden: lib.hidden, files: lib.files, civcache: lib.civcache, ui: lib.ui || {} }),
    });
    if (!r.ok) throw new Error(await r.text());
    const d = await r.json();
    $('#saved').textContent = t('已保存 ') + (d.savedAt || '').slice(11, 19);
  } catch (e) {
    $('#saved').textContent = t('保存失败');
    toast(t('保存失败：') + e.message, true);
  }
}

/* ---------------- 旧数据迁移 ---------------- */
function migrate() {
  if (lib.version >= 3) return;
  const byStem = new Map(tree.files.map((f) => [norm(f.name), f.rel]));
  let bound = 0;
  lib.cards.forEach((c) => {
    delete c.cat;
    delete c.folder;
    if (c.path) return;
    const hit = byStem.get(norm(c.title));
    if (hit) { c.path = hit; bound++; }
    else { c.path = ''; c.dir = ''; }
  });
  lib.version = 3;
  toast(t('已把 ') + bound + t(' 张卡片绑到磁盘文件'));
  touch();
}

/* 把旧数据里挂在子卡片上的「权重 0.6-1.0」标签提到卡片级别（可重复执行） */
function normalize() {
  // 把已有卡片上的匹配结果搬进按哈希的缓存，之后就不用再查了
  lib.cards.forEach((c) => {
    if (c.h && c.civitai !== undefined && !lib.civcache[c.h]) {
      lib.civcache[c.h] = { url: c.civitai, title: c.ctitle || '', at: Date.now() };
    }
  });

  let changed = false;
  lib.cards.forEach((c) => {
    const kids = c.children || [];
    // 单图 → 多图
    kids.forEach((k) => {
      if (k.img !== undefined) {
        const arr = Array.isArray(k.imgs) ? k.imgs : [];
        if (k.img && !arr.includes(k.img)) arr.unshift(k.img);
        k.imgs = arr.filter(Boolean);
        delete k.img;
        changed = true;
      } else if (!Array.isArray(k.imgs)) {
        k.imgs = [];
      }
    });
    if (!c.w) {
      for (const k of kids) {
        const t = (k.tags || []).find((x) => String(x).startsWith('权重'));
        if (t) { c.w = String(t).replace(/^权重\s*/, '').trim(); changed = true; break; }
      }
    }
    kids.forEach((k) => {
      if (k.tags) {
        const before = k.tags.length;
        k.tags = k.tags.filter((x) => !String(x).startsWith('权重'));
        if (k.tags.length !== before) changed = true;
      }
    });
  });
  if (changed) touch();
}


/* ---------------- 主题：跟随系统 / 亮色 / 暗色 ---------------- */
const THEME_KEY = 'lora.theme';
const THEME_ORDER = ['auto', 'light', 'dark'];
const HILITE_KEY = 'lora.highlight';   // 提示词语法高亮开关（功能后续接入，先存偏好）
const THEME_LABEL = () => ({ auto: t('🌗 跟随'), light: t('☀ 亮色'), dark: t('🌙 暗色') });
const mql = window.matchMedia ? window.matchMedia('(prefers-color-scheme: light)') : null;

function themeMode() {
  const m = localStorage.getItem(THEME_KEY) || 'auto';
  return THEME_ORDER.includes(m) ? m : 'auto';
}

function applyTheme(mode) {
  const effective = mode === 'auto' ? (mql && mql.matches ? 'light' : 'dark') : mode;
  document.documentElement.dataset.theme = effective;
  const lab = $('#theme-label');
  if (lab) lab.textContent = THEME_LABEL()[mode];
  const btn = $('#btn-theme');
  if (btn) {
    btn.title = mode === 'auto'
      ? t('跟随系统（当前') + (effective === 'light' ? t('亮色') : t('暗色')) + '）'
      : t('主题：') + THEME_LABEL()[mode].slice(2);
  }
}

function cycleTheme() {
  const cur = themeMode();
  const next = THEME_ORDER[(THEME_ORDER.indexOf(cur) + 1) % THEME_ORDER.length];
  localStorage.setItem(THEME_KEY, next);
  applyTheme(next);
  persistUi();
  toast(t('主题：') + (next === 'auto' ? t('跟随系统') : next === 'light' ? t('亮色') : t('暗色')));
}

/* ---------------- 提示词语法高亮 / LoRA 元数据 ---------------- */
const metaCache = new Map();      // rel -> {triggers:[], title, ...}
const META_PENDING = new Set();

function hlEnabled() {
  try { return (localStorage.getItem('lora.highlight') || '0') === '1'; } catch { return false; }
}

/* 卡片的触发词（来自 LoRA 元数据）：先返回缓存，没缓存就后台拉一次再重画 */
function triggersOf(rel) {
  if (!rel) return [];
  const hit = metaCache.get(rel);
  if (hit) return hit.triggers || [];
  if (!META_PENDING.has(rel)) {
    META_PENDING.add(rel);
    postJson('/api/lora-meta', { rel })
      .then((d) => {
        metaCache.set(rel, d || { triggers: [] });
        if (hlEnabled() && (d?.triggers || []).length) {
          render();
          renderEditorHl();
          if (pvState && !$('#modal-preview').hidden) openPreview(pvState.cardId, pvState.childId);
        }
      })
      .catch(() => metaCache.set(rel, { triggers: [] }))
      .finally(() => META_PENDING.delete(rel));
  }
  return [];
}

const reEsc = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/* danbooru 词表：cat 0 一般 / 1 画师 / 3 版权 / 4 角色 / 5 元数据 */
let TAGMAP = null, TAG_LOADING = false, TAG_ROWS = [], TAG_LOAD_PROMISE = null;
function loadTags(force) {
  if (!force && TAGMAP && TAG_ROWS.length) return Promise.resolve(TAG_ROWS);
  if (!force && TAG_LOAD_PROMISE) return TAG_LOAD_PROMISE;
  TAG_LOADING = true;
  TAG_LOAD_PROMISE = fetch('/api/tags')
    .then((r) => {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.text();
    })
    .then((txt) => {
      const m = new Map();
      const rows = [];
      txt.split('\n').forEach((line) => {
        const parts = line.split('\t');
        if (parts.length < 2 || !parts[1]) return;
        const key = normTag(parts[1]);
        const zh = (parts[2] || '').trim();
        m.set(key, { c: parts[0], zh });
        rows.push({ tag: parts[1], key, nkey: key.replace(/_/g, ''), zh, cat: parts[0] });
      });
      if (!m.size) throw new Error('empty');
      qualityTagRows().forEach((qr) => { if (!m.has(qr.key)) rows.push(qr); });
      TAGMAP = m;
      TAG_ROWS = rows;
      if (hlEnabled()) render();     // 高亮那边要上色；render 内部若当前在 TAG 页也会顺带刷页面
      refreshTagSearchViews(false);
      return rows;
    })
    .catch((e) => {
      TAGMAP = null;                 // 失败别记成空表，下次还能重试
      TAG_ROWS = [];
      TAG_LOAD_PROMISE = null;
      reportErr('tags load failed: ' + (e && e.message));
      refreshTagSearchViews(true);
      return [];                     // 吞掉拒绝，boot 里直接调也不会变 unhandledrejection
    })
    .finally(() => { TAG_LOADING = false; if (TAG_LOAD_PROMISE && TAGMAP) TAG_LOAD_PROMISE = null; });
  return TAG_LOAD_PROMISE;
}

/* 质量词不在 booru 词表里，但提示词里天天用，单独给一色 */
const QUALITY = new Set(['masterpiece', 'best_quality', 'good_quality', 'normal_quality',
  'worst_quality', 'low_quality', 'bad_quality', 'high_quality', 'great_quality',
  'score_7', 'score_8', 'score_9', 'very_aesthetic', 'aesthetic']);

const normTag = (s) => s.replace(/\\([()])/g, '$1').replace(/\s+/g, '_').trim().toLowerCase();

/* 一段（逗号之间）是不是已知的 booru tag / @画师；返回 {cls, zh} */
function segInfo(raw) {
  const core = raw.trim()
    .replace(/^[([{]+/, '').replace(/[)\]}{]+$/, '')
    .replace(/:\s*[\d.]+\s*$/, '').trim();
  if (!core) return { cls: '', zh: '' };
  const isAt = core.startsWith('@');
  const key = normTag(isAt ? core.slice(1) : core);
  const hit = TAGMAP ? TAGMAP.get(key) : null;
  const zh = hit ? hit.zh : '';
  if (isAt) return { cls: 'hl-artist', zh };
  if (QUALITY.has(key)) return { cls: 'hl-qual', zh };
  if (!hit) return { cls: '', zh: '' };
  const cat = hit.c;
  return { cls: cat === '1' ? 'hl-artist' : cat === '4' ? 'hl-char' : cat === '3' ? 'hl-copy'
    : cat === '5' ? 'hl-meta' : 'hl-tag', zh };
}

function hlSegEscaped(seg, trigRe, slots) {
  let s = seg;
  if (trigRe) s = s.replace(trigRe, (m) => { slots.push(m); return '\u0001' + (slots.length - 1) + '\u0002'; });
  if (/[()\[\]<>_|:]/.test(seg)) {
    s = s.replace(/&lt;lora:([^&]*?)&gt;/gi, '<span class="hl-lora">&lt;lora:$1&gt;</span>');
    s = s.replace(/__([\w\-\/]+)__/g, '<span class="hl-wild">__$1__</span>');
    for (let i = 0; i < 4; i++) {
      s = s.replace(/\(([^()]*?)\s*:\s*([\d.]+)\)/g,
        '<span class="hl-w">(<span class="hl-grp">$1</span>:<span class="hl-num">$2</span>)</span>');
    }
    s = s.replace(/\[([^\[\]]*?\|[^\[\]]*?)\]/g, '<span class="hl-sel">[$1]</span>');
  }
  const info = segInfo(seg);
  if (!info.cls) return s;
  const zh = info.zh ? ' data-zh="' + esc(info.zh) + '"' : '';
  return '<span class="' + info.cls + '"' + zh + '>' + s + '</span>';
}

/* 输入是已经转义过的文本；触发词占位符由调用方最后统一还原 */
function hlEscaped(escText, trigRe, slots) {
  return escText.split(/([,，])/).map((seg) =>
    (seg === ',' || seg === '，' || !seg.trim()) ? seg : hlSegEscaped(seg, trigRe, slots)).join('');
}

function buildTrigRe(triggers) {
  const words = (triggers || []).filter(Boolean).sort((a, b) => b.length - a.length);
  if (!words.length) return null;
  return new RegExp('(?<![\\w-])(?:' + words.map((w) => reEsc(w)).join('|') + ')(?![\\w-])', 'gi');
}

function hlHTML(text, triggers) {
  if (!text) return '';
  if (!TAGMAP) loadTags();
  const slots = [];
  const out = hlEscaped(esc(text), buildTrigRe(triggers), slots);
  return out.replace(/\u0001(\d+)\u0002/g, (_, i) => '<span class="hl-trig">' + slots[+i] + '</span>');
}

/* 悬停显示中文翻译（150ms 延迟隐藏，跨逗号不闪） */
function bindHlTip() {
  const tip = $('#hl-tip');
  if (!tip) return;
  let raf = 0, hideTimer = 0;

  const place = (el, x, y) => {
    tip.textContent = el.dataset.zh || '';
    if (!tip.textContent) { tip.hidden = true; return; }
    tip.hidden = false;
    const r = tip.getBoundingClientRect();
    const left = Math.max(6, Math.min(x + 12, window.innerWidth - r.width - 8));
    const top = y - r.height - 12 < 6 ? y + 18 : y - r.height - 12;
    tip.style.left = left + 'px';
    tip.style.top = top + 'px';
  };
  const hide = () => { clearTimeout(hideTimer); hideTimer = 0; tip.hidden = true; };
  const hideSoon = () => {
    if (hideTimer) return;
    hideTimer = setTimeout(hide, 150);
  };

  document.addEventListener('mouseover', (e) => {
    const el = e.target.closest('[data-zh]');
    if (!el) { hideSoon(); return; }
    clearTimeout(hideTimer); hideTimer = 0;
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => place(el, e.clientX, e.clientY));
  });
  document.addEventListener('mousemove', (e) => {
    if (tip.hidden) return;
    const el = e.target.closest('[data-zh]');
    if (!el) { hideSoon(); return; }
    place(el, e.clientX, e.clientY);
  });
  document.addEventListener('mouseout', (e) => {
    if (!e.target.closest('[data-zh]')) return;
    const to = e.relatedTarget;
    if (to && to.closest && to.closest('[data-zh]')) return;
    hideSoon();
  });
  window.addEventListener('scroll', hide, true);
}

/* 编辑框：textarea 字透明，底下一层 div 跟着内容上色 */
function renderEditorHl() {
  const ta = $('#ed-body');
  const box = $('#ed-hl');
  const wrap = ta && ta.closest('.ed-wrap');
  if (!ta || !box || !wrap) return;
  const on = hlEnabled();
  wrap.classList.toggle('hl-on', on);
  if (!on) return;
  const card = editingChild && lib.cards.find((c) => c.id === editingChild.cardId);
  const rel = card ? card.path : (editingChild && editingChild.path) || '';
  box.innerHTML = hlHTML(ta.value || '', triggersOf(rel)) + '\n';
  box.scrollTop = ta.scrollTop;
}

/* ---------------- LoRA 信息弹窗 ---------------- */
async function openMeta(rel) {
  if (!rel) return;
  let d = null;
  try { d = await postJson('/api/lora-meta', { rel }); }
  catch (e) { return toast(e.message, true); }
  metaCache.set(rel, d);
  const rows = [];
  const row = (k, v) => rows.push(`<div class="meta-row"><b>${esc(k)}</b><span>${esc(String(v))}</span></div>`);
  row(t('文件'), rel);
  if (d.title) row(t('标题'), d.title);
  if (d.baseModel) row(t('底模'), d.baseModel);
  const nums = [];
  if (d.images) nums.push(d.images + t(' 张图'));
  if (d.epochs) nums.push(d.epochs + t(' 轮'));
  if (d.steps) nums.push(d.steps + t(' 步'));
  if (nums.length) row(t('训练'), nums.join(' · '));
  if (d.dim) row(t('维度'), d.dim + ' / α ' + (d.alpha || d.dim));
  if (d.resolution) row(t('分辨率'), d.resolution);
  const trig = d.triggers || [];
  row(t('触发词'), trig.length ? t('点一下复制单个') : t('无'));
  if (trig.length) rows.push('<div class="chips">' + trig.map((w) => `<span class="chip" data-copy-word="${esc(w)}">${esc(w)}</span>`).join('') + '</div>');
  $('#meta-body').innerHTML = rows.join('');
  $('#meta-title').textContent = d.title || rel.split('/').pop();
  $('#modal-meta').dataset.rel = rel;
  $('#modal-meta').hidden = false;
}
function closeMeta() { $('#modal-meta').hidden = true; }

/* ---------------- 设置面板 ---------------- */
/* ---------------- 字号 / 界面缩放 ---------------- */
function currentFontSize() { return (lib && lib.ui && lib.ui.fontScale) || 1; }
function currentScale() { return (lib && lib.ui && lib.ui.scale) || 'auto'; }

function applyUiFontSize(k) {
  const v = Number(k) || 1;
  if (v === 1) document.documentElement.style.removeProperty('--fs-k');
  else document.documentElement.style.setProperty('--fs-k', String(v));
}

function applyUiScale(v) {
  // 自动 = 不缩放，交给 WebView2 按显示器 DPI 渲染（文本仍是设备分辨率，不会糊）
  const z = (!v || v === 'auto') ? 1 : Number(v) || 1;
  document.documentElement.style.zoom = z === 1 ? '' : String(z);
}

/* ---------------- 界面字体 ---------------- */
const FONT_STACK = '"Microsoft YaHei UI","Microsoft YaHei",system-ui,-apple-system,"Segoe UI",sans-serif';
let FONTS_CACHE = null;

function currentFont() { return (lib && lib.ui && lib.ui.font) || ''; }

function applyUiFont(name) {
  const f = (name || '').trim();
  if (f) document.documentElement.style.setProperty('--ui-font', '"' + f.replace(/"/g, '') + '", ' + FONT_STACK);
  else document.documentElement.style.removeProperty('--ui-font');
}

async function fillFontSelect() {
  const sel = $('#set-font');
  if (!sel) return;
  if (!sel.dataset.filled) {
    let fonts = [];
    if (FONTS_CACHE) fonts = FONTS_CACHE;
    else {
      try {
        fonts = (await (await fetch('/api/fonts')).json()).fonts || [];
        FONTS_CACHE = fonts;
      } catch { fonts = []; }
    }
    sel.innerHTML = '<option value="">' + t('默认') + '</option>'
      + fonts.map((f) => `<option value="${esc(f)}">${esc(f)}</option>`).join('');
    sel.dataset.filled = '1';
  }
  const cur = currentFont();
  if (cur && ![...sel.options].some((o) => o.value === cur)) {
    sel.insertAdjacentHTML('beforeend', `<option value="${esc(cur)}">${esc(cur)}</option>`);
  }
  sel.value = cur;
}

/* 界面偏好存进 library.json：WebView2 的 localStorage 是按端口隔离的，
   每次启动端口都变，所以只存 localStorage 等于每次重启都丢 */
function persistUi() {
  lib.ui = {
    theme: themeMode(),
    lang: LANG,
    civRed: preferRed(),
    highlight: hlEnabled(),
    font: currentFont(),
    fontScale: currentFontSize(),
    scale: currentScale(),
    tagUnderscore: tagUnderscore(),
    tagAt: tagAt(),
    tagSep: ($('#tp-sep') && $('#tp-sep').value) || ', ',
  };
  touch();
}

function restoreUiFromLib() {
  const u = lib && lib.ui;
  if (!u) return;
  let changed = false;
  if (u.theme && THEME_ORDER.includes(u.theme) && u.theme !== themeMode()) {
    localStorage.setItem(THEME_KEY, u.theme);
    applyTheme(u.theme);
    changed = true;
  }
  if (u.lang && u.lang !== LANG) {
    setLang(u.lang);
    applyStaticI18n();
    applyTheme(themeMode());
    changed = true;
  }
  if (typeof u.civRed === 'boolean' && u.civRed !== preferRed()) setPreferRed(u.civRed);
  if (typeof u.highlight === 'boolean') localStorage.setItem(HILITE_KEY, u.highlight ? '1' : '0');
  if (typeof u.font === 'string') applyUiFont(u.font);
  if (u.fontScale != null) applyUiFontSize(u.fontScale);
  if (u.scale) applyUiScale(u.scale);
  if (changed) render();
  syncSettingsUI();
}

function syncSettingsUI() {
  const root = $('#set-root');
  if (root) root.value = lib.root || tree.root || '';
  const lang = $('#set-lang');
  if (lang) lang.value = LANG === 'en' ? 'en' : 'zh';
  const civ = $('#set-civ-site');
  if (civ) civ.value = preferRed() ? 'red' : 'com';
  const hl = $('#set-highlight');
  if (hl) hl.checked = (localStorage.getItem(HILITE_KEY) || '0') === '1';
  const fs = $('#set-font');
  if (fs && fs.dataset.filled) fs.value = currentFont();
  const fz = $('#set-fontsize');
  if (fz) fz.value = String(currentFontSize());
  const sc = $('#set-scale');
  if (sc) sc.value = String(currentScale());
  syncTagFormatChecks();
}

async function refreshTagsInfo() {
  const el = $('#set-tags-info');
  if (!el) return;
  try {
    const d = await (await fetch('/api/tags/info')).json();
    if (d.error) { el.textContent = d.error; return; }
    const when = d.updatedAt ? new Date(d.updatedAt).toLocaleString() : '';
    el.textContent = (d.source === 'cache' ? t('已更新') : t('随包内置'))
      + ' · ' + (d.count || 0).toLocaleString() + t(' 条')
      + (d.source === 'cache' && when ? ' · ' + when : '');
  } catch (e) { el.textContent = e.message; }
}

async function updateTagsDb() {
  const btn = $('#set-tags-update');
  const old = btn.textContent;
  btn.disabled = true;
  btn.textContent = t('更新中…');
  try {
    const d = await postJson('/api/tags/update', {});
    loadTags(true);
    await refreshTagsInfo();
    toast(t('词表已更新：') + (d.rows || 0).toLocaleString() + t(' 条'));
  } catch (e) {
    toast(t('更新失败：') + e.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = old;
  }
}

function openSettings() {
  syncSettingsUI();
  fillFontSelect();
  refreshTagsInfo();
  $('#modal-settings').hidden = false;
}
function closeSettings() {
  $('#modal-settings').hidden = true;
}

/* ---------------- 小工具 ---------------- */
function toast(msg, err) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast' + (err ? ' err' : '');
  t.hidden = false;
  clearTimeout(t._t);
  t._t = setTimeout(() => (t.hidden = true), 2200);
}

async function copyText(s) {
  try {
    await navigator.clipboard.writeText(s);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = s;
    ta.style.cssText = 'position:fixed;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
  toast(t('已复制 ') + s.length + t(' 字符'));
}

function filesIn(dir) {
  return tree.files.filter((f) => parentOf(f.rel) === dir && !isHidden(f.rel));
}
function dirsIn(dir) {
  return tree.dirs.filter((d) => d.parent === dir).sort((a, b) => a.name.localeCompare(b.name, 'zh'));
}
function cardsIn(dir) {
  return lib.cards.filter((c) => (c.path ? parentOf(c.path) === dir && !isHidden(c.path) : (c.dir || '') === dir));
}
/* 左栏：本层没有卡片就用子树的，别显示 0 */
function treeCardCount(rel) {
  const direct = dirCards(rel);
  if (direct) return direct;
  let n = 0;
  subtreeDirs(rel).forEach((d) => { n += dirCards(d); });
  return n;
}

/* 当前层没有、子文件夹里有时，用这个给出递归数量，别让文件夹看着像空的 */
function countsText(dir) {
  const direct = { lo: filesIn(dir).length, cd: cardsIn(dir).length };
  if (direct.lo || direct.cd || !dirsIn(dir).length) {
    return direct.lo + t('个 LoRA · ') + direct.cd + t(' 张卡');
  }
  const dirs = subtreeDirs(dir);
  let lo = 0, cd = 0;
  dirs.forEach((d) => {
    lo += tree.files.filter((f) => parentOf(f.rel) === d && !isHidden(f.rel)).length;
    cd += lib.cards.filter((c) => (c.path ? parentOf(c.path) === d && !isHidden(c.path) : (c.dir || '') === d)).length;
  });
  return t('含子文件夹 ') + lo + t('个 LoRA · ') + cd + t(' 张卡');
}

function dirLabel(rel) { return rel ? rel.split('/').pop() : t('根目录'); }
/* 当前若停在隐藏页或 TAG 检索页，返回最后一个正常文件夹路径（给新建/导入等兜底用） */
function curFolderDir() {
  return (curDir === HIDDEN || curDir === TAG_PAGE) ? (lastCardDir || '') : curDir;
}
function dirCards(rel) { return cardsIn(rel).length; }
/* ---------------- 滚动按钮 ---------------- */
function updateScrollBtns() {
  const sc = $('#scroller');
  const box = $('#scroller-btns');
  if (!sc || !box) return;
  box.hidden = sc.scrollHeight - sc.clientHeight < 40;   // 内容不够高就不显示
}

function scrollTop() { const w = $('#scroller'); if (w) w.scrollTop = 0; }

/* ---------------- 右键菜单 ---------------- */
function showMenu(ev, items) {
  ev.preventDefault();
  ev.stopPropagation();
  const list = items.filter((it) => it.sep || it.show !== false);
  // 去掉连着/结尾的分隔
  const cleaned = [];
  list.forEach((it) => {
    if (it.sep) { if (cleaned.length && !cleaned[cleaned.length - 1].sep) cleaned.push(it); }
    else cleaned.push(it);
  });
  while (cleaned.length && cleaned[cleaned.length - 1].sep) cleaned.pop();

  const menu = $('#menu');
  menu.innerHTML = cleaned
    .map((it, i) => (it.sep ? '<div class="msep"></div>' : `<button class="mi ${it.danger ? 'danger' : ''}" data-i="${i}">${esc(it.label)}</button>`))
    .join('');
  menu.hidden = false;
  menu.style.left = '0px';
  menu.style.top = '0px';
  const w = menu.offsetWidth, h = menu.offsetHeight;
  let x = ev.clientX, y = ev.clientY;
  if (x + w > window.innerWidth - 8) x = window.innerWidth - w - 8;
  if (y + h > window.innerHeight - 8) y = window.innerHeight - h - 8;
  menu.style.left = Math.max(4, x) + 'px';
  menu.style.top = Math.max(4, y) + 'px';
  menu._items = cleaned;
}

function hideMenu() {
  const menu = $('#menu');
  menu.hidden = true;
  menu._items = null;
}

/* ---------------- 文件操作 ---------------- */
async function postJson(url, body) {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || ('HTTP ' + r.status));
  return d;
}

/* 文件或文件夹改名/移动后，把 lib 里所有引用旧路径的数据一并改到新路径。
   前缀匹配忽略大小写（Windows 下只改大小写也算改名），返回替换的卡片数。 */
function remapPaths(oldRel, newRel) {
  oldRel = normRel(oldRel);
  newRel = normRel(newRel);
  if (!oldRel || !newRel || oldRel === newRel) return 0;
  const lo = oldRel.toLowerCase();
  const mapRel = (p) => {
    const np = normRel(p);
    if (!np) return null;
    const lp = np.toLowerCase();
    if (lp === lo) return newRel;
    if (lp.startsWith(lo + '/')) return newRel + np.slice(oldRel.length);
    return null;
  };

  let touched = 0;
  lib.cards.forEach((c) => {
    if (c.path) {
      const np = mapRel(c.path);
      if (np !== null && np !== c.path) { c.path = np; touched++; }
    } else if (c.dir) {
      const nd = mapRel(c.dir);
      if (nd !== null) { c.dir = nd; touched++; }
    }
  });

  if (lib.files) {
    const nf = {};
    Object.keys(lib.files).forEach((k) => {
      const nk = mapRel(k) ?? normRel(k);
      nf[nk] = lib.files[k];
    });
    lib.files = nf;
  }

  if (Array.isArray(lib.hidden)) {
    lib.hidden = [...new Set(lib.hidden.map((p) => mapRel(p) ?? normRel(p)))];
  }

  if (lastMove) {
    if (lastMove.kind === 'dir') {
      lastMove.fromDir = mapRel(lastMove.fromDir) ?? lastMove.fromDir;
    } else {
      lastMove.from = mapRel(lastMove.from) ?? lastMove.from;
      lastMove.to = mapRel(lastMove.to) ?? lastMove.to;
    }
  }

  if (curDir && curDir !== HIDDEN && curDir !== TAG_PAGE) {
    const nc = mapRel(curDir);
    if (nc !== null && nc !== curDir) {
      curDir = nc;
      try { history.replaceState({ dir: curDir }, '', '?dir=' + encodeURIComponent(curDir)); } catch (_) {}
    }
  }
  return touched;
}

async function renamePath(rel) {
  const isDir = tree.dirs.some((d) => normRel(d.rel) === normRel(rel));
  const old = isDir ? nameOf(rel) : stemOf(rel);
  const name = await askText(isDir ? t('重命名文件夹：') : t('重命名 LoRA 文件（不含扩展名）：'), old);
  if (!name || !name.trim() || name.trim() === old) return;
  try {
    const d = await postJson('/api/rename', { from: rel, name: name.trim() });
    if (!isDir) {
      const c = cardByPath(rel);
      if (c && c.title === old) c.title = name.trim();
    }
    remapPaths(d.from || rel, d.to);
    await loadTree();
    touch();
    save();                 // 路径映射立即落盘，别等 350ms 防抖
    render();
    toast(t('已改名'));
  } catch (e) {
    toast(t('改名失败：') + e.message, true);
  }
}

function hidePath(rel) {
  if (!rel) return;
  if (!isHidden(rel)) lib.hidden.push(rel);
  touch();
  render();
  toast(t('已隐藏（左侧「隐藏」里能找到）'));
}

function unhidePath(rel) {
  lib.hidden = lib.hidden.filter((x) => x !== rel);
  touch();
  render();
  toast(t('已取消隐藏'));
}

async function revealPath(rel) {
  try { await postJson('/api/reveal-file', { path: rel }); }
  catch (e) { toast(e.message, true); }
}

async function newFolder() {
  const name = await askText(t('新文件夹名称（会真的在磁盘上创建）：'), '', t('例如：风格 Style'));
  if (!name || !name.trim()) return;
  const base = (curDir === HIDDEN || curDir === TAG_PAGE) ? (lastCardDir || '') : curDir;
  const rel = (base ? base + '/' : '') + name.trim().replace(/[\\/:*?"<>|]/g, '_');
  try {
    const d = await postJson('/api/mkdir', { path: rel });
    await loadTree();
    curDir = d.rel;
    render();
    toast(t('已创建 ') + d.rel);
  } catch (e) {
    toast(e.message, true);
  }
}

async function deleteFolder(rel) {
  const n = filesIn(rel).length + dirsIn(rel).length;
  if (n > 0) return toast('文件夹里还有东西，先清空再删', true);
  if (!confirm(`删除空文件夹「${dirLabel(rel)}」？`)) return;
  try {
    await postJson('/api/rmdir', { path: rel });
    if (curDir === rel) curDir = parentOf(rel);
    await loadTree();
    render();
    toast(t('已删除'));
  } catch (e) {
    toast(e.message, true);
  }
}

/* ---------------- 查 Civitai 页面地址 ---------------- */
// 同一个模型在 .com / .red 都有页面，这里只决定"点开时去哪个站点"
function civPrefUrl(url) {
  if (!url) return url;
  const red = preferRed();
  if (url.includes('//civitai.com/')) return red ? url.replace('//civitai.com/', '//civitai.red/') : url;
  if (url.includes('//civitai.red/')) return red ? url : url.replace('//civitai.red/', '//civitai.com/');
  return url;
}

function openUrl(url) {
  // 交给 WebView2 的 NewWindowRequested，会落到系统浏览器
  window.open(civPrefUrl(url), '_blank');
}

async function openCivitai(rel, card) {
  if (!rel) return;
  if (card && card.civitai) return openUrl(card.civitai);
  return rematchOne(card, rel, { open: true });
}

/* tooltip：第一行 Civitai 标题（仅已匹配），第二行文件位置 */
function cardTip(card, path) {
  const st = civState(path || '', card);
  const lines = [];
  if (st.ctitle) lines.push(st.ctitle);
  lines.push(path || t('（没有绑定 LoRA 文件）'));
  return lines.join('\n');
}

/* 三态标记：未匹配 ↻ / 已匹配 ↗ / 无匹配 不显示 */
function civMarkHTML(key, state) {
  if (state === undefined) {
    return '<span class="civ todo" data-civ-refresh="' + esc(key) + '" title="' + t('未匹配：点一下查这个 LoRA') + '">↻</span>';
  }
  if (state) {
    return '<span class="civ" data-civ-open="' + esc(key) + '" title="' + t('已匹配：点开 Civitai 页面') + '">↗</span>';
  }
  return '';
}

/* 按哈希缓存的 Civitai 结果：{ "<sha256>": { url, title } } ；查不到存 { url: "" } */
/* 手动切换某条 LoRA 的 Civitai 域名（com ↔ red），切换后「在 Civitai 打开」就用它 */
function toggleCivHost(rel, card) {
  const st = civState(rel, card);
  const url = st && st.civitai;
  if (!url) return;
  const next = otherCivUrl(url);
  if (!next) return;
  setCivState(rel, card, { civitai: next }, true);
  if (st.h) cachePut(st.h, next, st.ctitle || '', next.includes('//civitai.red/') ? 'civitai.red' : 'civitai.com');
  touch();
  render();
  toast(next.includes('//civitai.red/') ? t('已切到 civitai.red') : t('已切到 civitai.com'));
}

/* 匹配结果的域名偏好：civitai.com / civitai.red */
function preferRed() {
  try {
    const v = localStorage.getItem('civPreferRed');
    return v === null ? true : v === '1';    // 默认 .red：正常模型在 .red 也能打开
  } catch { return true; }
}
function setPreferRed(on) {
  try { localStorage.setItem('civPreferRed', on ? '1' : '0'); } catch { }
}
/* 同一个模型的另一个域名链接 */
function otherCivUrl(url) {
  if (!url) return '';
  if (url.includes('//civitai.com/')) return url.replace('//civitai.com/', '//civitai.red/');
  if (url.includes('//civitai.red/')) return url.replace('//civitai.red/', '//civitai.com/');
  return '';
}
function pickCivUrl(d) {
  if (!d || !d.found) return '';
  const com = d.urlCom || (d.url || '');
  const red = d.urlRed || otherCivUrl(com);
  return preferRed() && red ? red : com;
}

function cacheGet(hash) {
  return hash ? lib.civcache[hash] : undefined;
}
function cachePut(hash, url, title, host) {
  if (!hash) return;
  lib.civcache[hash] = { url: url || '', title: title || '', host: host || '', at: Date.now() };
}

/* 旧版本缓存里没有 host 字段，可能是 .com 的隐藏页，当没缓存处理 */
function cacheGetFresh(hash) {
  const c = cacheGet(hash);
  return c && c.host !== undefined && c.host !== null && c.host !== '' ? c : undefined;
}

/* ---------------- Civitai 状态（按文件记录，和有没有卡片无关） ---------------- */
function civState(rel, card) {
  if (card) return { h: card.h, civitai: card.civitai, ctitle: card.ctitle };
  return lib.files[rel] || {};
}

function setCivState(rel, card, patch, silent) {
  if (card) {
    Object.assign(card, patch);
  } else {
    lib.files[rel] = Object.assign({}, lib.files[rel] || {}, patch);
  }
  if (!silent) touch();
}

/* 建卡时把文件上已有的匹配结果搬进卡片 */
function adoptFileState(rel, card) {
  const st = lib.files[rel];
  if (!st || !card) return;
  if (st.h && !card.h) card.h = st.h;
  if (st.civitai !== undefined && card.civitai === undefined) card.civitai = st.civitai;
  delete lib.files[rel];
}

/* ---------------- 批量匹配 Civitai ---------------- */
/* card.civitai 三种状态：
     undefined  -> 还没查过
     ""         -> 查过，Civitai 上没有（下架/非 Civitai 来源）
     "https://…" -> 查到了 */
let matchRun = null;

/* 所有需要匹配的 LoRA（含没有卡片的） */
function matchTargets() {
  return tree.files
    .filter((f) => !isHidden(f.rel))
    .map((f) => {
      const card = cardByPath(f.rel);
      return { rel: f.rel, card, st: civState(f.rel, card) };
    })
    .filter((x) => x.st.civitai === undefined || (x.st.civitai && !x.st.ctitle));
}

function setMatchLabel(txt) {
  const el = $('#set-match-label');
  if (el && el.textContent !== txt) el.textContent = txt;
}

/* 空闲时按钮上直接显示还有多少"未匹配" */
/* 匹配按钮的悬停提示（全部重匹配用旁边的「全部重新匹配」按钮，不再用 Shift 切换） */
function refreshMatchTitle() {
  const btn = $('#set-match');
  if (!btn) return;
  if (matchRun) { btn.title = t('正在匹配，再点一次可停止'); return; }
  const n = matchTargets().length;
  const next = n ? t('给还没匹配过的 LoRA 查 Civitai 页面') + ' · ' + t('还剩 ') + n + t(' 个未匹配')
                 : t('全部匹配过了');
  if (btn.title !== next) btn.title = next;   // 值没变就别重设，否则会把 tooltip 计时器重置掉
}

function updateMatchButton() {
  if (matchRun) return;
  setMatchLabel(t('匹配 Civitai'));
  refreshMatchTitle();
}

/* 清掉已有匹配结果，全部重新查（用于域名/信息变更后刷新） */
async function rematchEverything() {
  if (matchRun) return toast('正在匹配中，请稍候', true);
  lib.civcache = {};
  lib.cards.forEach((c) => { delete c.civitai; delete c.ctitle; });
  Object.keys(lib.files || {}).forEach((k) => {
    if (lib.files[k]) { delete lib.files[k].civitai; delete lib.files[k].ctitle; }
  });
  touch();
  render();
  toast(t('已清空匹配结果，开始重新匹配'));
  return matchAll();
}

async function matchAll() {
  if (matchRun) { matchRun.cancelled = true; return; }   // 再点一次 = 停

  const todo = matchTargets();
  if (!todo.length) return toast(t('没有需要匹配的 LoRA 了'));

  const run = { cancelled: false, total: todo.length, done: 0, ok: 0, none: 0 };
  matchRun = run;
  setMatchLabel(t('检测连通…'));

  try {
    const p = await postJson('/api/civitai/ping', {});
    if (!p.ok) {
      toast(t('连不上 Civitai（3 秒超时），已停止'), true);
      return;
    }

    // 一次把缺的哈希都算出来
    const needHash = todo.filter((x) => !x.st.h).map((x) => x.rel);
    if (needHash.length) {
      setMatchLabel(t('计算哈希…'));
      const r = await postJson('/api/hash', { paths: needHash });
      Object.keys(r.hashes || {}).forEach((rel) => {
        setCivState(rel, cardByPath(rel), { h: r.hashes[rel] }, true);
      });
      touch();
    }

    for (const item of todo) {
      if (run.cancelled) break;
      setMatchLabel(t('匹配中 ') + (run.done + 1) + '/' + run.total);

      // 本地缓存里有结果就直接用，不联网
      const cached = cacheGetFresh(item.st.h);
      if (cached && (item.st.civitai === undefined || cached.title)) {
        setCivState(item.rel, cardByPath(item.rel), { civitai: cached.url || '', ctitle: cached.title || '' }, true);
        cached.url ? run.ok++ : run.none++;
        run.done++;
        if (run.done % 10 === 0) touch();
        continue;
      }

      try {
        const d = await postJson('/api/civitai/lookup', { hash: item.st.h, path: item.rel });
        const url = pickCivUrl(d);
        const h = d.hash || item.st.h;
        cachePut(h, url, d.title, d.host);
        setCivState(item.rel, cardByPath(item.rel),
          { civitai: url, ctitle: d.title || '', h }, true);
        url ? run.ok++ : run.none++;
      } catch (e) {
        setCivState(item.rel, cardByPath(item.rel), { civitai: '' }, true);
        run.none++;
      }
      run.done++;
      if (run.done % 10 === 0) touch();   // 每 10 条存一次，别刷屏也别丢数据
      await new Promise((r2) => setTimeout(r2, 250));
    }

    touch();
    render();
    const tail = run.cancelled ? t('（已中断）') : '';
    toast(t('匹配完成：') + run.ok + t(' 个有页面，') + run.none + t(' 个没有') + tail);
  } catch (e) {
    toast(t('匹配失败：') + e.message, true);
  } finally {
    matchRun = null;
    updateMatchButton();
  }
}

/* 单个强制重查。opts.open=true 时顺便打开页面（"在 Civitai 打开"没缓存时用） */
async function rematchOne(card, rel, opts) {
  const target = card || cardByPath(rel);
  const path = rel || (target && target.path);
  if (!path) return;
  toast(t('正在查 Civitai…'));
  try {
    const d = await postJson('/api/civitai/lookup', { path });
    const picked = pickCivUrl(d);
    cachePut(d.hash, picked, (d.found && d.title) || '', d.host);
    setCivState(path, target, {
      civitai: picked,
      ctitle: (d.found && d.title) || '',
      ...(d.hash ? { h: d.hash } : {}),
    });
    render();
    if (picked) {
      if (opts && opts.open) { openUrl(picked); toast(t('已打开模型页')); }
      else toast(t('已匹配'));
    } else {
      toast(t('无匹配：Civitai 上没有这个模型'), true);
    }
  } catch (e) {
    toast(t('查询失败：') + e.message, true);
  }
}

/* ---------------- 删除 LoRA 文件 / 导入 ---------------- */
let importDir = '';

async function deleteLoraFile(rel) {
  const name = nameOf(rel);
  if (!confirm(t('删除 LoRA 文件「') + name + t('」？会进回收站（可恢复）；这张卡片会变成不绑定文件的文本卡，提示词保留。'))) return;
  try {
    await postJson('/api/delete', { path: rel });
    const card = cardByPath(rel);
    if (card) {
      card.path = '';
      card.dir = parentOf(rel);
    }
    lib.hidden = lib.hidden.filter((x) => x !== rel);
    delete lib.files[rel];
    sel = sel.filter((k) => !k.startsWith(card ? card.id : '\u0000'));
    touch();
    await loadTree();
    render();
    toast(t('已删除 ') + name);
  } catch (e) {
    toast(t('删除失败：') + e.message, true);
  }
}

function importLora(dir) {
  importDir = dir === undefined ? curFolderDir() : dir;
  $('#file-lora').value = '';
  $('#file-lora').click();
}

/* ---------------- 拖放上传 ---------------- */
function anyModalOpen() {
  return !$('#modal').hidden || !$('#modal-card').hidden || !$('#modal-move').hidden || !$('#modal-preview').hidden || !$('#modal-tags').hidden;
}
const LORA_EXT = /\.(safetensors|sft|ckpt|pt|pth|bin)$/i;

function dropTargetDir(ev) {
  const tile = ev.target && ev.target.closest ? ev.target.closest('.tile[data-dir]') : null;
  if (tile) return tile.dataset.dir;
  if (curDir === HIDDEN || curDir === TAG_PAGE) return lastCardDir || '';
  return curDir;
}

async function uploadFiles(files, dir) {
  const list = files.filter((f) => LORA_EXT.test(f.name));
  if (!list.length) return toast('只接受 .safetensors / .ckpt 这类 LoRA 文件', true);
  let ok = 0;
  const fails = [];
  for (const f of list) {
    toast(t('正在复制 ') + f.name + ' …');
    try {
      const r = await fetch('/api/upload?dir=' + encodeURIComponent(dir) + '&name=' + encodeURIComponent(f.name), {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: f,
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || ('HTTP ' + r.status));
      ok++;
    } catch (e) {
      fails.push(f.name + '：' + e.message);
    }
  }
  await loadTree();
  render();
  toast(fails.length ? `${ok} / ${fails.length} · ${fails[0]}` : t('已复制 ') + ok + ' → ' + dirLabel(dir), fails.length > 0);
}

/* ---------------- 侧栏目录树 ---------------- */
/* ---------------- 左栏目录树：可折叠 ---------------- */
const EXPAND_KEY = 'lora.treeExpanded';
const ROOT_OPEN_KEY = 'lora.treeRootOpen';
let treeExpanded = new Set(JSON.parse(localStorage.getItem(EXPAND_KEY) || '[]'));
let rootOpen = localStorage.getItem(ROOT_OPEN_KEY) !== '0';   // 根目录默认展开

function saveExpand() {
  localStorage.setItem(EXPAND_KEY, JSON.stringify([...treeExpanded]));
  localStorage.setItem(ROOT_OPEN_KEY, rootOpen ? '1' : '0');
}
/* 进入某个目录时，把它的所有上级都展开，免得看不见自己 */
function expandPath(dir) {
  let p = parentOf(dir);
  while (p) { treeExpanded.add(p); p = parentOf(p); }
  saveExpand();
}
function toggleExpand(rel) {
  if (rel === '') rootOpen = !rootOpen;
  else if (treeExpanded.has(rel)) treeExpanded.delete(rel);
  else treeExpanded.add(rel);
  saveExpand();
  renderTree();
}

function renderTree() {
  // 一律不缩进：层级用图标的深浅表示（--lv），这样再深也不会跑出侧栏
  const row = (key, icon, name, lv, cnt, extra = '') =>
    `<div class="cat ${curDir === key ? 'active' : ''} ${extra}" data-dir="${esc(key)}">
       ${icon}<span class="dname">${esc(name)}</span><span class="cnt">${cnt}</span>
     </div>`;
  // 层级数字 + 分组颜色：同一个父目录下的子目录用同一种颜色，多了就循环用
  const PALETTE = ['#e0a458', '#6aa9e9', '#7ec98a', '#c58ae0', '#e07a7a'];
  const parentIdx = new Map();
  const badge = (rel, lv) => {
    if (lv < 1) return '';
    const pi = parentIdx.get(parentOf(rel)) ?? 0;
    return `<i class="lv" style="--lv-color:${PALETTE[pi % PALETTE.length]}">${lv}</i>`;
  };
  // 第一级在收起时不标数字；更深的层级一直标
  const iconHTML = (rel, kids, open, lv) => {
    const num = (lv >= 2 || (lv === 1 && open)) ? badge(rel, lv) : '';
    return kids
      ? `<span class="ic" data-tw="${esc(rel)}" title="${open ? t('收起') : t('展开')}">${open ? '📂' : '📁'}${num}</span>`
      : `<span class="ic plain">📁${num}</span>`;
  };

  const dirs = [...tree.dirs].sort((a, b) => a.rel.localeCompare(b.rel, 'zh'));
  [...new Set(dirs.map((d) => parentOf(d.rel)))].sort().forEach((p, i) => parentIdx.set(p, i));
  const hasChild = new Set();
  dirs.forEach((d) => { const p = parentOf(d.rel); if (p) hasChild.add(p); });
  const depthOf = (rel) => (rel ? rel.split('/').length : 0);

  // 该显示哪些（只看展开状态）
  const shown = new Set(['']);
  dirs.forEach((d) => {
    const p = parentOf(d.rel);
    const open = p === '' ? rootOpen : treeExpanded.has(p);
    if (shown.has(p) && open) shown.add(d.rel);
  });

  let html = row('', '<span class="ic" data-tw="" title="' + t('展开') + ' / ' + t('收起') + '">🗂</span>',
                 t('根目录'), 0, treeCardCount(''));

  dirs.forEach((d) => {
    if (!shown.has(d.rel)) return;
    const lv = depthOf(d.rel);
    html += row(d.rel, iconHTML(d.rel, hasChild.has(d.rel), treeExpanded.has(d.rel), lv),
                d.name, lv, treeCardCount(d.rel));
  });

  const tagCnt = TAG_ROWS.length ? (TAG_ROWS.length >= 10000 ? (TAG_ROWS.length / 1000).toFixed(0) + 'k' : TAG_ROWS.length) : '';
  const tagFoot = `<div class="cat ${curDir === TAG_PAGE ? 'active' : ''}" data-dir="${TAG_PAGE}">
       <span class="ic plain">🔍</span><span class="dname">${esc(t('TAG 检索'))}</span><span class="cnt">${tagCnt}</span>
     </div>`;
  const foot = tagFoot + row(HIDDEN, '<span class="ic plain">🙈</span>', t('隐藏'), 0, lib.hidden.length);

  const cats = $('#cats-list');
  if (!cats) { $('#cats').innerHTML = html + foot; return; }
  const keep = cats.scrollTop;
  cats.innerHTML = html;
  cats.scrollTop = keep;
  $('#cats-foot').innerHTML = foot;
}






/* ---------------- 主区 ---------------- */
function childHTML(card, k) {
  const key = card.id + '|' + k.id;
  const n = sel.indexOf(key);
  const tags = (k.tags || []).length ? '<span class="tagm">' + (k.tags || []).map(esc).join(' · ') + '</span>' : '';
  const imgs = imgsOf(k);
  const img = imgs.length
    ? `<div class="cimgs">` + imgs.map((u) => `<img class="cimg" src="${esc(u)}" loading="lazy" alt="">`).join('') + `</div>`
    : '';
  const titleTxt = (k.title || '').trim();
  const bodyTxt = (k.body || '').trim();
  const head = (titleTxt || n >= 0 || tags)
    ? `<div class="ct">${titleTxt ? `<span class="tt">${esc(titleTxt)}</span>` : ''}${n >= 0 ? `<span class="selno">${n + 1}</span>` : ''}${tags}</div>`
    : '';
  return `<div class="child ${n >= 0 ? 'selected' : ''}" draggable="true" data-child="${esc(key)}">
    <div class="mid">
      ${head}
      ${bodyTxt ? `<div class="cb">${hlEnabled() ? hlHTML(k.body || '', triggersOf(card.path)) : esc(k.body || '')}</div>` : ''}
      ${img}
    </div>
    <div class="acts">
      <button class="icon" data-copy-child="${esc(key)}" title="${t('复制这条')}">⧉</button>
      <button class="icon" data-edit-child="${esc(key)}" title="${t('编辑')}">✎</button>
    </div>
  </div>`;
}

function cardHTML(card) {
  const kids = card.children || [];
  const whole = sel.indexOf(card.id);
  return `<div class="card ${whole >= 0 ? 'has-sel' : ''}" data-card="${card.id}">
    <div class="card-head" draggable="true" data-whole="${card.id}" title="${esc(cardTip(card, card.path))}">
      <span class="title">${esc(card.title || t('(无标题)'))}${card.w ? ` <span class="wbadge">${esc(card.w)}</span>` : ''}${whole >= 0 ? ' ⑂' + (whole + 1) : ''}</span>
      <span class="n">${kids.length}</span>
      ${card.path ? civMarkHTML('c:' + card.id, civState(card.path, card).civitai) : ''}
      <span class="acts">
        <button class="icon" data-add-child="${card.id}" title="${t('新建小卡片')}">＋</button>
        <button class="icon" data-edit-card="${card.id}" title="${t('编辑大卡片 / 移动')}">✎</button>
      </span>
    </div>
    ${kids.length
      ? kids.map((k) => childHTML(card, k)).join('')
      : `<div class="child empty-hint"><div class="mid"><div class="cb">${t('还没有内容，点标题右边的 ＋ 新建小卡片。')}</div></div></div>`}
  </div>`;
}

/* 拖动排序用：按 order 再按标题 */
function byOrder(a, b) {
  const ao = a.order == null ? 1e9 : a.order;
  const bo = b.order == null ? 1e9 : b.order;
  return ao - bo || String(a.title || '').localeCompare(String(b.title || ''), 'zh');
}
/* 这个目录里所有"有自己的卡片"的条目（有内容没内容都算），按手动顺序排 */
function orderedCards(dir) {
  return lib.cards
    .filter((c) => (c.path ? parentOf(c.path) === dir && !isHidden(c.path) : (c.dir || '') === dir))
    .sort(byOrder);
}

/* 把没排过序的卡片按"现在看到的样子"补上序号，返回当前最大序号 */
function ensureOrder(dir) {
  const list = orderedCards(dir);
  const missing = list.some((c) => c.order == null);
  if (missing) list.forEach((c, i) => { c.order = i + 1; });
  return list.reduce((m, c) => Math.max(m, c.order || 0), 0);
}

/* 新卡片一律排到最后：前面手动排过的一个都不动 */
function nextOrder(dir) {
  return ensureOrder(dir) + 1;
}

/* 按规则排一次：有提示词的在前、空的在后，各自按名字 */
function autoSort() {
  const list = orderedCards(curDir);
  if (!list.length) return;
  const byName = (a, b) => String(a.title || '').localeCompare(String(b.title || ''), 'zh');
  const withKids = list.filter((c) => (c.children || []).length).sort(byName);
  const empty = list.filter((c) => !(c.children || []).length).sort(byName);
  [...withKids, ...empty].forEach((c, i) => { c.order = i + 1; });
  touch();
  render();
  toast(t('已按规则排序：有提示词 ') + withKids.length + t(' 张在前，空 ') + empty.length + t(' 张在后'));
}

function ghostHTML(file, hiddenView) {
  const card = cardByPath(file.rel);
  if (card && !hiddenView) return cardHTML(card);
  const btn = hiddenView
    ? `<button class="icon" data-unhide="${esc(file.rel)}" title="${t('取消隐藏')}">↩</button>`
    : `<button class="icon" data-claim="${esc(file.rel)}" title="${t('新建小卡片')}">＋</button>`;
  const hint = hiddenView ? t('已隐藏，右键或点 ↩ 恢复。') : t('还没有小卡片，点 ＋ 新建（右键也有）');
  const inner = card ? kidsOf(card) : `<div class="child"><div class="mid"><div class="cb">${hint}</div></div></div>`;
  return `<div class="card ghost" data-path="${esc(file.rel)}" title="${esc(cardTip(cardByPath(file.rel), file.rel))}">
    <div class="card-head" draggable="true" data-ghost="${esc(file.rel)}">
      <span class="title">${esc(file.name)}</span>
      <span class="n">${hiddenView ? t('隐藏') : t('空')}</span>
      ${civMarkHTML('f:' + file.rel, civState(file.rel, cardByPath(file.rel)).civitai)}
      <span class="acts">${btn}</span>
    </div>
    ${inner}
  </div>`;
}

function kidsOf(card) {
  return (card.children || []).map((k) => childHTML(card, k)).join('');
}

/* 当前目录 + 它下面所有层级的目录 */
function subtreeDirs(dir) {
  const out = new Set([dir]);
  const queue = [dir];
  while (queue.length) {
    const d = queue.shift();
    dirsIn(d).forEach((x) => {
      if (!out.has(x.rel)) { out.add(x.rel); queue.push(x.rel); }
    });
  }
  return out;
}

function dirOfCard(c) {
  return c.path ? parentOf(c.path) : (c.dir || '');
}

/* ---------------- 目录前进 / 后退（鼠标侧键、Alt+←/→） ----------------
   直接借浏览器的历史记录：goDir 里 pushState，popstate 里回放。
   这样无论侧键是被宿主窗口转发过来，还是 Chromium 自己处理，走的都是同一条路。 */
function navApply(dir) {
  expandPath(dir);
  curDir = dir;
  if (dir !== HIDDEN && dir !== TAG_PAGE) lastCardDir = dir;
  sel = [];
  $('#search').value = '';
  render();
  if (dir === TAG_PAGE) setTimeout(() => { const q = $('#tp-q'); if (q) q.focus(); }, 30);
  scrollTop();
}

function navBack() { history.back(); }
function navForward() { history.forward(); }

window.__navBack = navBack;
window.__navForward = navForward;

window.addEventListener('popstate', (e) => {
  const d = (e.state && typeof e.state.dir === 'string') ? e.state.dir : '';
  navApply(d);
});

function renderMain() {
  if (curDir !== TAG_PAGE) {
    const tp = $('#tagpage'); if (tp) tp.hidden = true;
    $('#scroller').hidden = false;
  }
  if (curDir === TAG_PAGE) {
    if (curDir !== HIDDEN) sel = [];
    renderSel();
    $('#tagpage').hidden = false;
    $('#scroller').hidden = true;
    $('#scroller-btns').hidden = true;
    const metaN = TAG_ROWS.length ? t('共 {n} 个词条', { n: TAG_ROWS.length.toLocaleString() }) : t('词表加载中…');
    $('#crumb').innerHTML = `🔍 ${esc(t('TAG 检索'))} <span class="sep">·</span> ${esc(metaN)}`;
    renderTagPage();
    return;
  }
  if (curDir !== HIDDEN) lastCardDir = curDir;
  const q = $('#search').value.trim().toLowerCase();

  if (curDir === HIDDEN) {
    const files = lib.hidden.filter((rel) => {
      if (!q) return true;
      const c = cardByPath(rel);
      const hay = (rel + ' ' + (c ? (c.title || '') + ' ' + (c.children || []).map((k) => (k.title || '') + ' ' + (k.body || '')).join(' ') : '')).toLowerCase();
      return hay.includes(q);
    }).map((rel) => ({ rel, name: stemOf(rel) }));
    const hidLabel = '🙈 ' + t('隐藏');
    $('#crumb').innerHTML = q
      ? `${hidLabel} · ${files.length}`
      : `${hidLabel} · ${files.length}`;
    $('#folders').innerHTML = '';
    paint(files.map((f) => ghostHTML(f, true)));
    return;
  }

  if (q) {
    // 只在"当前目录 + 下级"里搜；没有下级就只搜当前目录
    const scope = subtreeDirs(curDir);
    const items = lib.cards.filter((c) => {
      if (c.path && isHidden(c.path)) return false;
      if (!scope.has(dirOfCard(c))) return false;
      const hay = (c.title + '\n' + (c.children || []).map((k) => (k.title || '') + ' ' + (k.body || '')).join('\n')).toLowerCase();
      return hay.includes(q);
    });
    const scopeLabel = curDir
      ? dirLabel(curDir) + (dirsIn(curDir).length ? t('及下级') : '')
      : t('全部');
    $('#crumb').innerHTML = `${t('搜索')}「${esc($('#search').value.trim())}」· ${esc(scopeLabel)} · ${items.length}${t(' 张卡')}`;
    $('#folders').innerHTML = '';
    paint(items.map(cardHTML));
    return;
  }

  const subs = dirsIn(curDir);
  $('#folders').innerHTML = subs
    .map((d) => `<div class="tile" data-dir="${esc(d.rel)}" draggable="true">
        <div class="tname">📁 ${esc(d.name)}</div>
        <div class="tmeta">${countsText(d.rel)}</div>
      </div>`)
    .join('');

  const crumbs = [''];
  if (curDir) {
    const parts = curDir.split('/');
    for (let i = 0; i < parts.length; i++) crumbs.push(parts.slice(0, i + 1).join('/'));
  }
  $('#crumb').innerHTML =
    crumbs.map((p) => `<a href="#" data-dir="${esc(p)}">${esc(p ? dirLabel(p) : t('🗂 根目录'))}</a>`).join(' <span class="sep">/</span> ') +
    ` <span class="sep">·</span> ${countsText(curDir)}`;

  const items = orderedCards(curDir).map(cardHTML);
  const ghostFiles = filesIn(curDir)
    .filter((f) => !cardByPath(f.rel))
    .sort((a, b) => a.name.localeCompare(b.name, 'zh'));
  ghostFiles.forEach((f) => items.push(ghostHTML(f, false)));
  paint(items);
}

function paint(items) {
  // 重排会把内容清空一次，滚动位置会跳回顶部；这里先记下来、排完再放回去
  const scroller = $('#scroller');
  const keepTop = scroller.scrollTop;
  const wasTop = keepTop <= 0;

  // 有子文件夹时不算空：提示层是绝对定位的，会压在文件夹磁贴上面
  const hasFolders = dirsIn(curDir).length > 0;
  $('#empty').hidden = items.length > 0 || hasFolders || !!$('#search').value.trim();
  const el = $('#cards');
  el.innerHTML = items.join('');
  layoutColumns(el);

  if (!wasTop) {
    scroller.scrollTop = keepTop;
    // 内容高度还在变（图片/字体）时再补一次
    requestAnimationFrame(() => { scroller.scrollTop = keepTop; });
  }
}

function layoutColumns(el) {
  const cards = Array.from(el.children);
  if (!cards.length) return;
  const width = el.clientWidth || 900;
  const n = Math.max(1, Math.floor((width + 12) / 312));
  el.innerHTML = '';
  const cols = [];
  for (let i = 0; i < n; i++) {
    const c = document.createElement('div');
    c.className = 'col';
    el.appendChild(c);
    cols.push(c);
  }
  const h = new Array(n).fill(0);
  cards.forEach((node) => {
    let k = 0;
    for (let i = 1; i < n; i++) if (h[i] < h[k]) k = i;
    cols[k].appendChild(node);
    h[k] += node.offsetHeight + 12;
  });
}

function renderSel() {
  $('#selbar').hidden = sel.length === 0;
  $('#seln').textContent = sel.length;
  const lbl = { 'sel-label': '已选', 'sep-label': '分隔', 'dedup-label': '去重' };
  Object.keys(lbl).forEach((id) => { const el = document.getElementById(id); if (el) el.textContent = t(lbl[id]); });
  const names = sel.map((key) => {
    const [cid, kid] = key.split('|');
    const c = lib.cards.find((x) => x.id === cid);
    if (!c) return '?';
    if (!kid) return c.title || t('(无标题)');
    const k = (c.children || []).find((x) => x.id === kid);
    return (c.title || '') + (k && k.title ? ' / ' + k.title : '');
  });
  $('#selorder').textContent = sel.length > 1 ? names.join(' → ') : names[0] || '';
}

function render() {
  queueMicrotask(() => markMissingImages(document));
  updateMatchButton();
  renderTree();
  renderMain();
  renderSel();
  $('#btn-undo').hidden = !lastMove;
  requestAnimationFrame(updateScrollBtns);   // 内容高度变了，按钮显隐跟着变
}

/* ---------------- 拖动排序 ---------------- */
let dragKey = null;

async function undoMove() {
  if (!lastMove) return;
  try {
    if (lastMove.kind === 'dir') {
      // 纯文本卡只是换了位置，没有文件要挪
      const c = lib.cards.find((x) => x.id === lastMove.cardId);
      if (c) c.dir = lastMove.fromDir;
    } else {
      await moveFile(lastMove.to, parentOf(lastMove.from));
      const c = cardByPath(lastMove.to);
      if (c) c.path = lastMove.from;
    }
    toast(t('已撤销'));
    lastMove = null;                 // 撤完就没有可撤销的了
    touch();
    try { await loadTree(); } catch { }
    render();
  } catch (e) { toast(t('撤销失败：') + e.message, true); }
}

/* 把一张卡片（连同它的 LoRA 文件）移动到某个目录 */
/* 给还没建卡的文件补一张空卡（拖动排序时需要它有个 order） */
function ensureCardForPath(rel) {
  const exist = cardByPath(rel);
  if (exist) return exist;
  const card = {
    id: uid('g_'),
    path: rel,
    dir: '',
    title: stemOf(rel),
    w: '',
    children: [],
    updated: Date.now(),
  };
  adoptFileState(card.path, card);
  lib.cards.push(card);
  card.order = nextOrder(curDir);
  return card;
}

async function moveCardTo(cardId, dir) {
  const c = lib.cards.find((x) => x.id === cardId);
  if (!c) return;
  const from = c.path ? parentOf(c.path) : (c.dir || '');
  if (sameDir(from, dir)) return;
  if (c.path) {
    try {
      const d = await moveFile(c.path, dir);
      lastMove = { from: d.from, to: d.to };
      c.path = d.to;
    } catch (e) { return toast(e.message, true); }
  } else {
    lastMove = { kind: 'dir', cardId: c.id, fromDir: from };
    c.dir = dir;
  }
  touch();
  try { await loadTree(); } catch { }
  render();
  toast(t('已移动到 ') + dirLabel(dir));
}


/* ---------------- 把卡片拖到文件夹上 = 移动 ---------------- */
function bindMoveDrop() {
  const mark = (el) => {
    document.querySelectorAll('.drop-target').forEach((x) => x.classList.remove('drop-target'));
    if (el) el.classList.add('drop-target');
  };
  const wire = (box, pick) => {
    if (!box) return;
    box.addEventListener('dragover', (e) => {
      if (!dragKey || (dragKey.type !== 'card' && dragKey.type !== 'ghost' && dragKey.type !== 'dir')) return;
      const el = pick(e.target);
      if (!el) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'move';
      mark(el);
    });
    box.addEventListener('dragleave', (e) => {
      if (!box.contains(e.relatedTarget)) mark(null);
    });
    box.addEventListener('drop', async (e) => {
      if (!dragKey || (dragKey.type !== 'card' && dragKey.type !== 'ghost' && dragKey.type !== 'dir')) return;
      const el = pick(e.target);
      if (!el) return;
      e.preventDefault();
      e.stopPropagation();
      mark(null);
      const key = dragKey;
      dragKey = null;
      const dir = el.dataset.dir ?? '';
      if (key.type === 'ghost') {
        if (sameDir(parentOf(key.rel), dir)) return;
        try {
          const d = await moveFile(key.rel, dir);
          lastMove = { from: d.from, to: d.to };
          await loadTree();
          render();
          toast(t('已移动到 ') + dirLabel(dir));
        } catch (err) { toast(err.message, true); }
      } else if (key.type === 'dir') {
        // 拖到自己身上，或拖进自己的子目录：前端直接忽略，不用惊动后端
        if (sameDir(key.rel, dir) || normRel(dir).startsWith(normRel(key.rel) + '/')) return;
        try {
          const d = await postJson('/api/move', { from: key.rel, to: dir });
          lastMove = null;
          remapPaths(d.from || key.rel, d.to);
          await loadTree();
          touch();
          save();
          render();
          toast(t('已移动到 ') + dirLabel(d.to || (dir ? dir + '/' + nameOf(key.rel) : nameOf(key.rel))));
        } catch (err) { toast(err.message, true); }
      } else {
        moveCardTo(key.id, dir);
      }
    });
  };
  wire($('#folders'), (t) => t.closest('.tile[data-dir]'));
  wire($('#cats-list'), (t) => t.closest('.cat[data-dir]'));
  wire($('#crumb'), (t) => t.closest('[data-dir]'));
}

/* ---------------- 卡片拖动：状态 / FLIP / 边缘滚动 ---------------- */
let dragH = 0;
let scrollRaf = 0;
let scrollDir = 0;

function stopEdgeScroll() {
  scrollDir = 0;
  if (scrollRaf) cancelAnimationFrame(scrollRaf);
  scrollRaf = 0;
}

function startEdgeScroll(scroller, dir) {
  if (scrollDir === dir && scrollRaf) return;
  stopEdgeScroll();
  scrollDir = dir;
  const step = () => {
    if (!scrollDir || !scroller.isConnected) { stopEdgeScroll(); return; }
    scroller.scrollTop += scrollDir * 14;
    scrollRaf = requestAnimationFrame(step);
  };
  scrollRaf = requestAnimationFrame(step);
}

function snapCards() {
  const m = new Map();
  document.querySelectorAll('.cards-wrap [data-card], .cards-wrap [data-child]').forEach((el) => {
    const key = el.dataset.card ? 'c:' + el.dataset.card : 'k:' + el.dataset.child;
    m.set(key, el.getBoundingClientRect());
  });
  return m;
}

function playFlip(snap) {
  document.querySelectorAll('.cards-wrap [data-card], .cards-wrap [data-child]').forEach((el) => {
    const key = el.dataset.card ? 'c:' + el.dataset.card : 'k:' + el.dataset.child;
    const b = snap.get(key);
    if (!b) return;
    const a = el.getBoundingClientRect();
    const dx = Math.round(b.left - a.left), dy = Math.round(b.top - a.top);
    if (!dx && !dy) return;
    el.style.transition = 'none';
    el.style.transform = 'translate(' + dx + 'px,' + dy + 'px)';
    void el.offsetWidth;
    requestAnimationFrame(() => {
      el.style.transition = 'transform .16s cubic-bezier(.2,.7,.3,1)';
      el.style.transform = '';
    });
  });
}

function renderWithFlip() {
  const snap = snapCards();
  render();
  playFlip(snap);
}

/* 小卡片：绝对定位的虚线浮层 + 用 transform 把后面的条目挤开
   —— 既占住真实空间，又不触发布局重排，所以跟手且不抖 */
let childSlot = null;
let shiftedEls = [];

function showChildSlot(cardEl, top, height) {
  cardEl.style.paddingBottom = Math.round(height + 6) + 'px';
  if (!childSlot) {
    childSlot = document.createElement('div');
    childSlot.className = 'drop-slot-child';
  }
  if (childSlot.parentNode !== cardEl) cardEl.appendChild(childSlot);
  childSlot.style.top = Math.max(0, Math.round(top)) + 'px';
  childSlot.style.height = Math.max(24, Math.round(height)) + 'px';
  childSlot.hidden = false;
}

function hideChildSlot() {
  if (childSlot) {
    if (childSlot.parentNode) childSlot.parentNode.style.paddingBottom = '';
    childSlot.hidden = true;
  }
  clearShifts();
}

function clearShifts() {
  shiftedEls.forEach((el) => { el.style.transition = ''; el.style.transform = ''; });
  shiftedEls = [];
}

/* 把落点之后的条目下移 height，腾出真实空隙 */
function shiftAfter(cardEl, domPos, height) {
  // 落点及之后的条目整体下移；被拖的那条如果落在范围内也同样下移，
  // 否则它会停在原地、被下移的卡片压住
  const els = [...cardEl.querySelectorAll(':scope > [data-child]')];
  const want = els.slice(domPos);
  // 复用已有元素，避免每帧重设 transition
  const same = want.length === shiftedEls.length && want.every((el, i) => el === shiftedEls[i]);
  if (same) {
    want.forEach((el) => { el.style.transform = 'translateY(' + height + 'px)'; });
    return;
  }
  clearShifts();
  want.forEach((el) => {
    el.style.transition = 'transform .12s ease';
    el.style.transform = 'translateY(' + height + 'px)';
    shiftedEls.push(el);
  });
}

/* 返回 { cardEl, card, at, top, noop } */
function resolveChildDrop(e, srcKey) {
  const cardEl = e.target.closest('[data-card]');
  if (!cardEl) return null;
  const card = lib.cards.find((c) => c.id === cardEl.dataset.card);
  if (!card) return null;

  const [srcCardId, srcKid] = srcKey.split('|');
  const kids = card.children || [];

  // 用 offsetTop 量（不受 transform 影响），所以判定结果稳定
  const cardRect = cardEl.getBoundingClientRect();
  const y = e.clientY - cardRect.top + cardEl.scrollTop;

  const els = [...cardEl.querySelectorAll(':scope > [data-child]')];
  const headEl = cardEl.querySelector(':scope > .card-head');
  const headBottom = headEl ? headEl.offsetTop + headEl.offsetHeight : 0;
  let domPos = els.length;
  let top = els.length
    ? els[els.length - 1].offsetTop + els[els.length - 1].offsetHeight + 2
    : headBottom + 2;
  for (let i = 0; i < els.length; i++) {
    if (y < els[i].offsetTop + els[i].offsetHeight / 2) {
      domPos = i;
      top = els[i].offsetTop - 2;
      break;
    }
  }

  const draggedEl = els.find((el) => (el.dataset.child || '').split('|')[1] === srcKid);
  const draggedDom = draggedEl ? els.indexOf(draggedEl) : -1;

  let at = domPos;
  if (draggedDom >= 0 && domPos > draggedDom) at -= 1;

  const origAt = kids.findIndex((k) => k.id === srcKid);
  const noop = srcCardId === cardEl.dataset.card && origAt >= 0 && at === origAt;

  return { cardEl, card, at, top, noop, domPos };
}

function clearDropMarks() {
  document.querySelectorAll('.dragging').forEach((x) => x.classList.remove('dragging'));
  document.querySelectorAll('.drop-above,.drop-below,.drop-before,.drop-after')
    .forEach((x) => x.classList.remove('drop-above', 'drop-below', 'drop-before', 'drop-after'));
  hideChildSlot();
  clearShifts();
  stopEdgeScroll();
  dragH = 0;
}

function bindDrag() {
  const box = $('#cards');

  box.addEventListener('dragstart', (e) => {
    // 在正文上按下时不要抢：那是想选文字
    if (e.target.closest('.cb') || e.target.closest('.acts') || e.target.closest('.cimg')) {
      e.preventDefault();
      return;
    }
    const child = e.target.closest('[data-child]');
    if (child) {
      dragKey = { type: 'child', key: child.dataset.child };
      dragH = child.getBoundingClientRect().height;
      child.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
      try { e.dataTransfer.setData('text/plain', child.dataset.child); } catch (_) {}
      return;
    }
    const ghostHead = e.target.closest('.card-head[data-ghost]');
    if (ghostHead) {                              // 还没建卡的 LoRA：也能拖
      if (e.target.closest('.acts')) { e.preventDefault(); return; }
      const ghost = ghostHead.closest('.card.ghost');
      // data-ghost 在 .card-head 上；.card.ghost 上是 data-path。以前取错对象，rel 成了 undefined，
      // 请求就发成 from=""，服务端把"根目录"当源，于是任何目标都报"不能移动到它自己里面"。
      const rel = ghostHead.dataset.ghost || (ghost && ghost.dataset.path) || '';
      dragKey = { type: 'ghost', rel };
      dragH = ghost.getBoundingClientRect().height;
      ghost.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
      try { e.dataTransfer.setData('text/plain', rel); } catch (_) {}
      return;
    }

    const head = e.target.closest('.card-head[data-whole]');
    if (!head) return;
    const card = head.closest('[data-card]');
    if (!card) return;
    dragKey = { type: 'card', id: card.dataset.card };
    dragH = card.getBoundingClientRect().height;
    card.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
    try { e.dataTransfer.setData('text/plain', card.dataset.card); } catch (_) {}
  });

  box.addEventListener('dragend', () => { clearDropMarks(); dragKey = null; });

  box.addEventListener('dragover', (e) => {
    if (!dragKey) return;

    // 靠近滚动区上下边缘时自动滚动
    const scroller = $('#scroller') || box.parentNode;
    if (scroller && scroller.getBoundingClientRect) {
      const sr = scroller.getBoundingClientRect();
      const EDGE = 70;
      if (e.clientY < sr.top + EDGE) startEdgeScroll(scroller, -1);
      else if (e.clientY > sr.bottom - EDGE) startEdgeScroll(scroller, 1);
      else stopEdgeScroll();
    }

    if (dragKey.type === 'child') {
      // 小卡片：可以拖到任意大卡片里，用虚线占位表示落点
      // 先摘掉占位再测量：否则占位把自己撑开，位置每次都在变 → 抖动
      const info = resolveChildDrop(e, dragKey.key);
      if (!info) { hideChildSlot(); return; }
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      if (info.noop) hideChildSlot();
      else {
        showChildSlot(info.cardEl, info.top, dragH);
        shiftAfter(info.cardEl, info.domPos, dragH);
      }
      return;
    }

    const target = e.target.closest('[data-card]');
    if (!target) return;
    if (dragKey.type === 'card' && target.dataset.card === dragKey.id) return;

    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';

    const r = target.getBoundingClientRect();
    const before = e.clientY < r.top + r.height / 2;

    // 放这里会不会真的改变顺序？不会就不高亮
    const ids = orderedCards(curDir).map((c) => c.id);
    const fromIdx = dragKey.type === 'card' ? ids.indexOf(dragKey.id) : -1;
    const restIds = dragKey.type === 'card' ? ids.filter((x) => x !== dragKey.id) : ids;
    const noop = (restIds.indexOf(target.dataset.card) + (before ? 0 : 1)) === fromIdx;

    document.querySelectorAll('.drop-above,.drop-below')
      .forEach((x) => x.classList.remove('drop-above', 'drop-below'));
    if (noop) return;

    target.classList.add(before ? 'drop-above' : 'drop-below');
    if (dragKey.type === 'card') target.dataset.dropWord = before ? '放到这张卡片之前' : '放到这张卡片之后';
    else target.dataset.dropWord = before ? '排在这一条之前' : '排在这一条之后';
  });

  box.addEventListener('drop', (e) => {
    if (!dragKey) return;
    const target = e.target.closest('[data-card]');
    if (!target) { clearDropMarks(); dragKey = null; return; }
    e.preventDefault();

    const r = target.getBoundingClientRect();
    const before = e.clientY < r.top + r.height / 2;
    const key = dragKey;

    if (key.type === 'ghost') {
      const card = ensureCardForPath(key.rel);
      const list = orderedCards(curDir).filter((c) => c.id !== card.id);
      const idx = list.findIndex((c) => c.id === target.dataset.card);
      if (idx >= 0) {
        list.splice(idx + (before ? 0 : 1), 0, card);
        list.forEach((c, i) => { c.order = i + 1; });
        touch();
      }
    } else if (key.type === 'card') {
      const moved = lib.cards.find((c) => c.id === key.id);
      const list = orderedCards(curDir).filter((c) => c.id !== key.id);
      const idx = list.findIndex((c) => c.id === target.dataset.card);
      if (moved && idx >= 0) {
        list.splice(idx + (before ? 0 : 1), 0, moved);
        list.forEach((c, i) => { c.order = i + 1; });
        touch();
      }
    } else {
      const info = resolveChildDrop(e, key.key);
      if (info) {
        const [srcCardId, kid] = key.key.split('|');
        const src = lib.cards.find((c) => c.id === srcCardId);
        const from = (src.children || []).findIndex((k) => k.id === kid);
        if (from >= 0) {
          const moved = src.children.splice(from, 1)[0];
          const dst = info.card === src ? src : info.card;
          dst.children = dst.children || [];
          const restLen = dst.children.length;
          const at = Math.max(0, Math.min(restLen, info.at));
          dst.children.splice(at, 0, moved);
          src.updated = Date.now();
          dst.updated = Date.now();
          touch();
        }
      }
    }

    clearDropMarks();
    dragKey = null;
    renderWithFlip();
  });
}


/* ---------------- 通用输入弹窗（替代浏览器 prompt） ---------------- */
let inputResolver = null;

function askText(title, value, placeholder) {
  return new Promise((resolve) => {
    inputResolver = resolve;
    $('#inp-title').textContent = title || '';
    const inp = $('#inp-text');
    inp.value = value == null ? '' : String(value);
    inp.placeholder = placeholder || '';
    $('#modal-input').hidden = false;
    setTimeout(() => { inp.focus(); inp.select(); }, 30);
  });
}

function closeInput(value) {
  $('#modal-input').hidden = true;
  const r = inputResolver;
  inputResolver = null;
  if (r) r(value);
}

function bindInputModal() {
  $('#inp-ok').addEventListener('click', () => closeInput($('#inp-text').value));
  $('#inp-cancel').addEventListener('click', () => closeInput(null));
  $('#inp-close').addEventListener('click', () => closeInput(null));
  $('#inp-text').addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'Enter') { e.preventDefault(); closeInput($('#inp-text').value); }
    if (e.key === 'Escape') { e.preventDefault(); closeInput(null); }
  });
}

/* ---------------- 选择 / 复制 ---------------- */
const pendingClick = new Map();   // key -> timer，用来区分单击和快速双击

function queueToggle(key, onDouble) {
  if (pendingClick.has(key)) {          // 同一个目标在 220ms 内又被点：算双击
    clearTimeout(pendingClick.get(key));
    pendingClick.delete(key);
    onDouble();
    return;
  }
  const timer = setTimeout(() => {
    pendingClick.delete(key);
    toggleSel(key);
  }, 220);
  pendingClick.set(key, timer);
}

function toggleSel(key) {
  const i = sel.indexOf(key);
  if (i >= 0) {
    sel.splice(i, 1);
  } else {
    const [cid, kid] = key.split('|');
    if (kid) {
      // 选中小卡片：把"整张大卡"的选中去掉，避免同一段内容被算两次
      const whole = sel.indexOf(cid);
      if (whole >= 0) sel.splice(whole, 1);
    } else {
      // 选中整张大卡：把它下面所有小卡片的选中去掉
      sel = sel.filter((k) => k.split('|')[0] !== cid);
    }
    sel.push(key);
  }
  renderMain();
  renderSel();
}

function bodiesOf(key) {
  const [cid, kid] = key.split('|');
  const c = lib.cards.find((x) => x.id === cid);
  if (!c) return [];
  if (!kid) return (c.children || []).map((k) => (k.body || '').trim()).filter(Boolean);
  const k = (c.children || []).find((x) => x.id === kid);
  return k && (k.body || '').trim() ? [k.body.trim()] : [];
}

function mergedText() {
  const sep = $('#sep').value.replace('\\n', '\n');
  let out = [];
  sel.forEach((key) => out.push(...bodiesOf(key)));
  if (!$('#dedup').checked) return out.join(sep);
  const seen = new Set();
  const uniq = [];
  out.forEach((b) =>
    b.split(/[,，\n]/).map((t) => t.trim()).filter(Boolean).forEach((t) => {
      const k = t.toLowerCase();
      if (!seen.has(k)) { seen.add(k); uniq.push(t); }
    })
  );
  return uniq.join(sep);
}

/* ---------------- 迷你 markdown 渲染（够用就好，不引外部库） ---------------- */
function md(src, triggers) {
  let t = String(src || '');
  t = t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  const inline = (x) => x
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/~~([^~]+)~~/g, '<del>$1</del>')
    .replace(/(^|[^*\w])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');

  // 逐行染色：md 里的文本已经转义过，直接用 hlEscaped，避免二次转义
  const slots = [];
  const trigRe = (hlEnabled() && triggers && triggers.length) ? buildTrigRe(triggers) : null;
  const paint = (x) => (hlEnabled() && !/[*`~]/.test(x)) ? hlEscaped(x, trigRe, slots) : x;
  const inlineHl = (x) => inline(paint(x));

  const out = [];
  let list = null;
  let table = [];

  const closeList = () => { if (list) { out.push('</' + list + '>'); list = null; } };
  const flushTable = () => {
    if (!table.length) return;
    const rows = table.filter((r) => !/^\|?[\s:|-]+\|[\s:|-]*$/.test(r));
    if (rows.length) {
      out.push('<table>');
      rows.forEach((r, i) => {
        const cells = r.replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
        const tag = i === 0 ? 'th' : 'td';
        out.push('<tr>' + cells.map((c) => `<${tag}>${inlineHl(c)}</${tag}>`).join('') + '</tr>');
      });
      out.push('</table>');
    }
    table = [];
  };

  String(t).split(/\r?\n/).forEach((raw) => {
    const line = raw.replace(/\s+$/, '');
    if (/^\s*\|.*\|\s*$/.test(line)) { table.push(line.trim()); return; }
    flushTable();
    if (!line.trim()) { closeList(); out.push(''); return; }

    let m;
    if ((m = line.match(/^(#{1,6})\s+(.*)$/))) {
      closeList();
      const n2 = m[1].length;
      out.push(`<h${n2}>${inlineHl(m[2])}</h${n2}>`);
      return;
    }
    if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) { closeList(); out.push('<hr>'); return; }
    if ((m = line.match(/^\s*[-*+]\s+(.*)$/))) {
      if (list !== 'ul') { closeList(); out.push('<ul>'); list = 'ul'; }
      out.push('<li>' + inlineHl(m[1]) + '</li>');
      return;
    }
    if ((m = line.match(/^\s*\d+[.)]\s+(.*)$/))) {
      if (list !== 'ol') { closeList(); out.push('<ol>'); list = 'ol'; }
      out.push('<li>' + inlineHl(m[1]) + '</li>');
      return;
    }
    closeList();
    out.push('<p>' + inlineHl(line) + '</p>');
  });
  closeList();
  flushTable();
  return out.join('\n').replace(/\u0001(\d+)\u0002/g,
    (_, i) => '<span class="hl-trig">' + slots[+i] + '</span>');
}

/* ---------------- 提示词格式化 ---------------- */
function formatPrompt(src) {
  const stats = { punct: 0, newline: 0, space: 0, comma: 0 };
  let t = String(src || '');

  // 1) 全角标点 → 半角（中文括号、顿号、全角空格都在内）
  const MAP = { '，': ',', '、': ',', '；': ';', '：': ':', '（': '(', '）': ')', '【': '[', '】': ']', '　': ' ' };
  t = t.replace(/[，、；：（）【】　]/g, (c) => { stats.punct++; return MAP[c]; });

  // 2) 换行 / 制表符 → 逗号分隔
  t = t.replace(/[\r\n\t]+/g, () => { stats.newline++; return ', '; });

  // 3) 按逗号切段，逐段 trim，丢空段（顺带处理重复逗号和首尾逗号）
  const parts = t.split(',');
  const kept = [];
  parts.forEach((p) => {
    let x = p.replace(/\s+/g, ' ').trim();
    if (x !== p.trim().replace(/\s+/g, ' ')) stats.space++;
    if (!x) { if (p.trim() !== '' || kept.length) stats.comma++; return; }
    kept.push(x);
  });
  const before = parts.length;
  const after = kept.length;
  if (before !== after) stats.comma += before - after;

  return { text: kept.join(', '), stats };
}

/* ---------------- 预览 ---------------- */
let pvState = null;

function openPreview(cardId, childId) {
  const card = lib.cards.find((x) => x.id === cardId);
  if (!card) return;
  let title, raw, html;

  if (childId) {
    const k = (card.children || []).find((x) => x.id === childId);
    if (!k) return;
    title = (card.title || '') + ' · ' + (k.title || t('正文'));
    raw = k.body || '';
    html = imgsOf(k).map((u) => `<img class="pv-img" src="${esc(u)}" alt="">`).join('') + md(raw, triggersOf(card.path));
  } else {
    const kids = card.children || [];
    title = card.title || t('(无标题)');
    raw = kids.map((k) => (k.body || '')).filter(Boolean).join('\n\n');
    html = kids.length
      ? kids.map((k) => `<h3>${esc(k.title || t('正文'))}</h3>` +
          imgsOf(k).map((u) => `<img class="pv-img" src="${esc(u)}" alt="">`).join('') +
          md(k.body || '', triggersOf(card.path))).join('<hr class="pv-sep">')
      : `<p class="pv-empty">${t('这张卡还没有提示词。')}</p>`;
  }

  pvState = { cardId, childId, raw };
  $('#pv-title').textContent = title;
  $('#pv-body').innerHTML = html;
  $('#pv-body').scrollTop = 0;
  $('#modal-preview').hidden = false;
}

function closePreview() { $('#modal-preview').hidden = true; pvState = null; }

/* ---------------- 小卡片编辑 ---------------- */
function openChild(cardId, childId) {
  const card = lib.cards.find((x) => x.id === cardId);
  if (!card) return;
  editingChild = { cardId, childId: childId || null };
  const k = childId ? card.children.find((x) => x.id === childId) : null;
  $('#ed-title').placeholder = t('标题（可留空），例如：提示词 / 备忘');
  $('#ed-title').value = k ? k.title || '' : '';
  $('#ed-body').value = k ? k.body || '' : '';
  edOriginals = imgsOf(k).slice();
  edPending.clear();
  setThumbs(edOriginals);
  $('#ed-del').style.display = childId ? '' : 'none';
  const fbtn = $('#ed-format');
  if (fbtn) { fbtn.dataset.undo = ''; fbtn.dataset.before = ''; fbtn.dataset.selpos = ''; fbtn.textContent = t('格式化'); }
  $('#ed-del').dataset.draft = '';
  $('#modal').hidden = false;
  updateSaveState();
  renderEditorHl();
  setTimeout(() => (k ? $('#ed-body') : $('#ed-title')).focus(), 30);
}

async function recycleImages(urls) {
  const names = (urls || []).map((u) => String(u).split('/').pop()).filter(Boolean);
  if (!names.length) return 0;
  try {
    const d = await postJson('/api/image/recycle', { names });
    return d.moved || 0;
  } catch { return 0; }
}

async function removeImageFiles(urls, recycle) {
  const names = (urls || [])
    .map((u) => String(u).split('/').pop())
    .filter(Boolean);
  if (!names.length) return 0;
  try {
    const d = await postJson('/api/image/remove', { names, recycle: !!recycle });
    return d.removed || 0;
  } catch { return 0; }
}

function markMissingImages(root) {
  (root || document).querySelectorAll('img:not([data-missing])').forEach((img) => {
    const replace = () => {
      if (img.dataset.missing) return;
      img.dataset.missing = '1';
      const box = document.createElement('div');
      const cls = img.className || '';
      box.className = 'img-broken ' + cls;
      box.dataset.idx = img.dataset.idx || '';
      const inner = document.createElement('span');
      inner.textContent = t('图片已丢失');
      box.appendChild(inner);
      box.title = img.getAttribute('src') || '';
      img.replaceWith(box);
    };
    img.addEventListener('error', replace, { once: true });
    if (img.complete && img.naturalWidth === 0 && img.src) replace();
  });
}

/* ---------------- 失效图片引用 ---------------- */
let missingImgs = new Set();

function imgNameOf(u) {
  try { return decodeURIComponent(String(u).split('/').pop() || ''); }
  catch { return String(u).split('/').pop() || ''; }
}

async function refreshMissing() {
  try {
    const r = await fetch('/api/images/list');
    if (!r.ok) throw new Error('list failed');
    const d = await r.json();
    const have = new Set(d.names || []);
    const miss = new Set();
    lib.cards.forEach((c) => (c.children || []).forEach((k) => {
      imgsOf(k).forEach((u) => { const n = imgNameOf(u); if (n && !have.has(n)) miss.add(u); });
    }));
    missingImgs = miss;
  } catch {
    missingImgs = new Set();
  }
  renderMissingBar();
}

function renderMissingBar() {
  const bar = document.querySelector('#missing-bar');
  if (!bar) return;
  const n = missingImgs.size;
  bar.hidden = n === 0;
  bar.innerHTML = n
    ? `<span class="mb-text">${t('有 ')}${n}${t(' 张图片已丢失')}</span>` +
      `<button class="btn ghost mb-btn" id="btn-clean-missing">${t('清理引用')}</button>`
    : '';
}

function cleanMissingRefs() {
  const n = missingImgs.size;
  if (!n) return;
  lib.cards.forEach((c) => (c.children || []).forEach((k) => {
    if (Array.isArray(k.imgs)) k.imgs = k.imgs.filter((u) => !missingImgs.has(u));
  }));
  missingImgs = new Set();
  touch();
  render();
  renderMissingBar();
  toast(t('已清理 ') + n + t(' 条失效图片引用'));
}

function openImageByUrl(url) {
  const name = String(url || '').split('/').pop();
  if (!name) return;
  postJson('/api/open', { name })
    .then((d) => { if (d && d.error) toast(d.error, true); })
    .catch(() => toast('打开失败', true));
}

/* ---------------- 编辑弹窗：拖动排序 ---------------- */
let imgDragFrom = -1;          // 正在拖第几张
let imgDropAt = -1;            // 打算插到哪个位置
let internalImgDrag = false;   // 标记「这是内部拖动」，别当成文件导入
let autoScrollRaf = 0;
let autoScrollDir = 0;

function stopAutoScroll() {
  autoScrollDir = 0;
  if (autoScrollRaf) cancelAnimationFrame(autoScrollRaf);
  autoScrollRaf = 0;
}

function startAutoScroll(box, dir) {
  if (autoScrollDir === dir && autoScrollRaf) return;
  stopAutoScroll();
  autoScrollDir = dir;
  const step = () => {
    if (!autoScrollDir || !box.isConnected) { stopAutoScroll(); return; }
    box.scrollLeft += autoScrollDir * 14;
    autoScrollRaf = requestAnimationFrame(step);
  };
  autoScrollRaf = requestAnimationFrame(step);
}

let dropSlot = null;
let fileDropAt = null;      // 外部拖文件时的插入位置
let fileReplaceAt = null;   // 拖到占位图上时的替换位置
let pickReplaceAt = null;   // 双击占位图后选图要替换的位置

/* FLIP：改动 DOM 前记位置，改完让图从旧位置滑到新位置 */
function withFlip(box, mutate) {
  const cells = [...box.querySelectorAll('.imgcell')];
  const first = new Map(cells.map((c) => [c, c.getBoundingClientRect().left]));
  mutate();
  for (const c of cells) {
    const dx = first.get(c) - c.getBoundingClientRect().left;
    if (!Math.round(dx)) continue;
    c.style.transition = 'none';
    c.style.transform = 'translateX(' + dx + 'px)';
    void c.offsetWidth;
    requestAnimationFrame(() => {
      c.style.transition = 'transform .14s cubic-bezier(.2,.7,.3,1)';
      c.style.transform = '';
    });
  }
}

function setEdHint(on) {
  const el = $('#ed-drop-hint');
  if (el) el.hidden = !on;
}

function indexFromX(box, clientX) {
  const cells = [...box.querySelectorAll('.imgcell')];
  for (let i = 0; i < cells.length; i++) {
    const r = cells[i].getBoundingClientRect();
    if (clientX < r.left + r.width / 2) return i;
  }
  return cells.length;
}

function showDropSlot(box, at) {
  const cells = [...box.querySelectorAll('.imgcell')];
  const ref = cells[at] || null;
  if (dropSlot && dropSlot.parentNode === box && dropSlot.nextSibling === ref) return;  // 位置没变
  if (!dropSlot) {
    dropSlot = document.createElement('div');
    dropSlot.className = 'drop-slot';
  }
  withFlip(box, () => box.insertBefore(dropSlot, ref));
}

function hideDropSlot() {
  if (!dropSlot || !dropSlot.parentNode) return;
  const box = dropSlot.parentNode;
  withFlip(box, () => box.removeChild(dropSlot));
}

function clearImgDropMarks() {
  document.querySelectorAll('#ed-imgs .imgcell').forEach((c) => {
    c.classList.remove('drag-src');
  });
  hideDropSlot();
}

function bindImgDrag() {
  const box = $('#ed-imgs');
  if (!box || box.dataset.dragBound) return;
  box.dataset.dragBound = '1';

  box.addEventListener('dragstart', (e) => {
    const cell = e.target.closest('.imgcell');
    if (!cell) return;
    internalImgDrag = true;
    e.stopPropagation();                          // 别让全局导入逻辑接管这次拖动
    imgDragFrom = Number(cell.dataset.idx);
    cell.classList.add('drag-src');
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move';
      try { e.dataTransfer.setData('text/x-img-idx', String(imgDragFrom)); } catch { }
      try { e.dataTransfer.setData('text/plain', ''); } catch { }
    }
  });

  box.addEventListener('dragover', (e) => {
    if (!internalImgDrag) return;                 // 外部拖文件交给导入逻辑
    e.preventDefault();
    e.stopPropagation();                          // 关键：别让上层把 dropEffect 改回 copy
    if (e.dataTransfer) { try { e.dataTransfer.dropEffect = 'move'; } catch { } }

    const cells = [...box.querySelectorAll('.imgcell')];
    const r = box.getBoundingClientRect();
    const EDGE = 48;
    if (e.clientX < r.left + EDGE) startAutoScroll(box, -1);
    else if (e.clientX > r.right - EDGE) startAutoScroll(box, 1);
    else stopAutoScroll();

    // 插入位置：落在哪张的左半边就插在它前面
    let at = cells.length;
    for (let i = 0; i < cells.length; i++) {
      const c = cells[i].getBoundingClientRect();
      if (e.clientX < c.left + c.width / 2) { at = i; break; }
    }
    // 落在自己身上（前/后）顺序不会变 → 不显示占位
    if (at === imgDragFrom || at === imgDragFrom + 1) {
      imgDropAt = -1;
      hideDropSlot();
    } else {
      imgDropAt = at;
      showDropSlot(box, at);
    }
  });

  box.addEventListener('dragleave', (e) => {
    if (!internalImgDrag) return;
    e.stopPropagation();
    if (!box.contains(e.relatedTarget)) { stopAutoScroll(); clearImgDropMarks(); }
  });

  box.addEventListener('drop', (e) => {
    if (!internalImgDrag) return;
    e.preventDefault();
    e.stopPropagation();                          // 别让全局 drop 当成图片导入
    stopAutoScroll();
    clearImgDropMarks();

    const from = imgDragFrom;
    let at = imgDropAt;
    if (from >= 0 && at >= 0) {
      if (at > from) at -= 1;                     // 移除自身后位置前移
      if (at !== from) {
        const moved = edImgs.splice(from, 1)[0];
        edImgs.splice(at, 0, moved);
        setThumbs(edImgs);
      }
    }
    imgDragFrom = -1; imgDropAt = -1;
    setTimeout(() => { internalImgDrag = false; }, 0);
  });

  box.addEventListener('dblclick', (e) => {
    const broken = e.target.closest('.img-broken');
    if (broken) {                                  // 双击占位图 → 选一张替换
      pickReplaceAt = Number(broken.dataset.idx);
      $('#file').click();
      return;
    }
    const img = e.target.closest('img');
    if (img) openImageByUrl(img.getAttribute('src'));
  });

  box.addEventListener('dragend', () => {
    stopAutoScroll();
    clearImgDropMarks();
    imgDragFrom = -1; imgDropAt = -1;
    setTimeout(() => { internalImgDrag = false; }, 0);
  });
}

/* ---------------- 多图 ---------------- */
let edImgs = [];
let edOriginals = [];              // 打开时卡片上的图
let edPending = new Set();         // 本次编辑中新复制进来的图（未保存前去删要清掉）

function imgsOf(k) {
  if (!k) return [];
  if (Array.isArray(k.imgs)) return k.imgs.filter(Boolean);
  return k.img ? [k.img] : [];
}

function setThumbs(list) {
  edImgs = (list || []).filter(Boolean).slice();
  const box = $('#ed-imgs');
  if (!edImgs.length) { box.hidden = true; box.innerHTML = ''; updateSaveState(); return; }
  box.innerHTML = edImgs.map((u, i) =>
    `<div class="imgcell" draggable="true" data-idx="${i}"><img src="${esc(u)}" alt="" data-idx="${i}" title="${t('双击用默认程序打开')}" loading="lazy">
       <button class="icon rm" data-rm-img="${i}" title="${t('移除图片')}">✕</button>
     </div>`).join('');
  box.hidden = false;
  markMissingImages(box);
  updateSaveState();
}

function edHasContent() {
  return !!($('#ed-title').value.trim() || $('#ed-body').value.trim() || edImgs.length);
}

function updateSaveState() {
  const btn = $('#ed-save');
  if (!btn) return;
  btn.disabled = !edHasContent();
}

function closeChild(saved) {
  setEdHint(false);
  if (!$('#modal-tags').hidden) closeTagPick(false);
  if (!saved) {
    // 没保存就关窗：把本次新复制进来的图删掉，原图不动
    if (edPending.size) removeImageFiles([...edPending], false);   // 未保存的新图：直接删

  }
  edPending.clear();
  edOriginals = [];
  $('#modal').hidden = true;
  editingChild = null;
}

function saveChild() {
  if (!editingChild) return;
  const title = $('#ed-title').value.trim();
  const body = $('#ed-body').value;
  const imgs = edImgs.slice();
  if (!title && !body.trim() && !imgs.length) {
    toast('标题、正文、图片至少要有一项', true);
    return;                                   // 不关窗，让用户继续填或点取消
  }

  let card = editingChild.cardId ? lib.cards.find((x) => x.id === editingChild.cardId) : null;
  if (!card) {
    card = {
      id: uid('g_'),
      path: editingChild.path || '',
      dir: '',
      title: editingChild.path ? stemOf(editingChild.path) : '新大卡片',
      w: '',
      children: [],
      updated: Date.now(),
    };
    adoptFileState(card.path, card);
    lib.cards.push(card);
    card.order = nextOrder(curDir);
    editingChild = { cardId: card.id, childId: null };
  }
  if (editingChild.childId) {
    const k = card.children.find((x) => x.id === editingChild.childId);
    if (k) Object.assign(k, { title, body, imgs });
    else card.children.push({ id: uid('k_'), title, body, imgs, tags: [] });
  } else {
    card.children.push({ id: uid('k_'), title, body, imgs, tags: [] });
  }
  card.updated = Date.now();
  const keep = new Set(imgs);
  const removedSaved = edOriginals.filter((u) => !keep.has(u));        // 已保存过的 → 回收站
  const removedFresh = [...edPending].filter((u) => !keep.has(u));     // 本次新传又删掉的 → 直接删
  if (removedSaved.length) recycleImages(removedSaved);
  if (removedFresh.length) removeImageFiles(removedFresh, false);
  touch();
  closeChild(true);
  render();
  refreshMissing();
}

/* 上传前统一成 PNG：JPG/WebP 等静态图用浏览器解码画到 canvas 导出无损 PNG（WebP 在后端 GDI+ 未必能解）；
   已是 PNG 的原样传不重复编码；GIF 动图保留原格式免得丢动画。 */
async function fileToPngBlob(file) {
  const rawName = (file && file.name) || 'paste.png';
  const mime = ((file && file.type) || '').toLowerCase();
  if (mime === 'image/gif' || /\.gif$/i.test(rawName)) return file;
  const outName = rawName.replace(/\.[^.]+$/, '') + '.png';
  if (mime === 'image/png' || /\.png$/i.test(rawName)) {
    return new File([file], outName, { type: 'image/png' });
  }
  let src = null, tmpUrl = null;
  try {
    try {
      src = await createImageBitmap(file);
    } catch (_) {
      tmpUrl = URL.createObjectURL(file);
      src = await new Promise((res, rej) => {
        const im = new Image();
        im.onload = () => res(im);
        im.onerror = () => rej(new Error('图片解码失败'));
        im.src = tmpUrl;
      });
    }
    const w = src.width || src.naturalWidth, h = src.height || src.naturalHeight;
    if (!w || !h) throw new Error('empty image');
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    canvas.getContext('2d').drawImage(src, 0, 0, w, h);
    const blob = await new Promise((res) => canvas.toBlob(res, 'image/png'));
    if (!blob) throw new Error('PNG 编码失败');
    return new File([blob], outName, { type: 'image/png' });
  } finally {
    if (src && src.close) src.close();
    if (tmpUrl) URL.revokeObjectURL(tmpUrl);
  }
}

async function uploadImages(files, opts) {
  const list = Array.from(files || []).filter(Boolean);
  if (!list.length) return;
  const at = opts && Number.isInteger(opts.at) ? opts.at : null;
  const replaceAt = opts && Number.isInteger(opts.replace) ? opts.replace : null;
  let added = 0, reused = 0, dup = 0;
  const fresh = [];
  for (const file of list) {
    let payload = file;
    try { payload = await fileToPngBlob(file); } catch (e) { console.warn('PNG 转换失败，改由后端兜底:', e); }
    const rawName = (payload && payload.name) || (file.name || 'paste.png');
    const name = rawName && rawName !== 'image.png' ? rawName : 'paste.png';
    const r = await fetch('/api/image?name=' + encodeURIComponent(name), {
      method: 'POST',
      headers: { 'Content-Type': payload.type || 'application/octet-stream' },
      body: payload,
    });
    if (!r.ok) { toast('图片上传失败', true); continue; }
    const d = await r.json();
    if (replaceAt === null && edImgs.includes(d.url)) { dup++; continue; }  // 已经有了
    fresh.push(d.url);
    if (d.dedup) {
      reused++;
    } else {
      added++;
      edPending.add(d.url);                            // 真正新落盘的，取消时要删掉
    }
  }

  if (replaceAt !== null && fresh.length) {
    edImgs[replaceAt] = fresh[0];                      // 替换掉指定位置（占位图）
    edImgs.splice(replaceAt + 1, 0, ...fresh.slice(1));
  } else if (at !== null && fresh.length) {
    edImgs.splice(at, 0, ...fresh);                    // 插到指定位置
  } else {
    edImgs.push(...fresh);
  }
  setThumbs(edImgs);
  const bits = [];
  if (added) bits.push(t('新增 ') + added);
  if (reused) bits.push(t('复用 ') + reused);
  if (dup) bits.push(t('已存在 ') + dup);
  if (bits.length) toast(bits.join(' · ') + t(' 张（保存后生效）'));
}

/* ---------------- 大卡片编辑 / 移动 ---------------- */
function fillFolderSelect(el, want) {
  el.innerHTML = ['<option value="">根目录</option>']
    .concat(tree.dirs.slice().sort((a, b) => a.rel.localeCompare(b.rel, 'zh')).map((d) => `<option value="${esc(d.rel)}">${esc(d.rel)}</option>`))
    .join('');
  el.value = tree.dirs.some((d) => d.rel === want) ? want : '';
}

function openCard(cardId) {
  editingCard = cardId ? { cardId } : { cardId: null, path: '', draftTitle: '' };
  const c = cardId ? lib.cards.find((x) => x.id === cardId) : null;
  $('#cd-title').value = c ? c.title || '' : '';
  $('#cd-w').value = c ? c.w || '' : '';
  $('#cd-del').style.display = cardId ? '' : 'none';
  $('#cd-tip').textContent = c && c.path
    ? '换文件夹会把 LoRA 文件真的挪过去（旧工作流里存的路径会失效，挪完要重启 ComfyUI）。'
    : '这张卡没绑定 LoRA 文件，换文件夹只是换个位置放卡片。';
  fillFolderSelect($('#cd-folder'), c ? (c.path ? parentOf(c.path) : c.dir || '') : curFolderDir());
  $('#modal-card').hidden = false;
  setTimeout(() => $('#cd-title').focus(), 30);
}

function closeCard() { $('#modal-card').hidden = true; editingCard = null; }

async function moveFile(from, toDir) {
  const d = await postJson('/api/move', { from, to: toDir });
  return d;
}

async function saveCard() {
  if (!editingCard) return;
  const title = $('#cd-title').value.trim();
  const folder = $('#cd-folder').value;

  if (editingCard.cardId) {
    const c = lib.cards.find((x) => x.id === editingCard.cardId);
    const oldDir = c.path ? parentOf(c.path) : (c.dir || '');
    c.title = title || c.title;
    c.w = ($('#cd-w').value || '').trim();
    if (oldDir !== folder) {
      if (c.path) {
        try {
          const d = await moveFile(c.path, folder);
          lastMove = { from: d.from, to: d.to };
          c.path = d.to;
        } catch (e) { return toast(e.message, true); }
      } else {
        lastMove = { kind: 'dir', cardId: c.id, fromDir: oldDir };
        c.dir = folder;
      }
    }
    c.updated = Date.now();
    try { await loadTree(); } catch { }
  } else {
    const boundPath = editingCard.path || '';
    const c = {
      id: uid('g_'),
      path: boundPath,
      dir: boundPath ? '' : folder,
      title: title || (boundPath ? stemOf(boundPath) : '新卡片'),
      w: ($('#cd-w').value || '').trim(),
      children: [],
      updated: Date.now(),
    };
    lib.cards.push(c);
    c.order = nextOrder(curDir);
  }
  touch(); closeCard(); render();
}

/* 为一个还没卡的 LoRA 直接建一张空的大卡片（不写内容） */
function createEmptyCard(rel) {
  const exist = cardByPath(rel);
  if (exist) return openCard(exist.id);
  const c = {
    id: uid('g_'),
    path: rel,
    dir: '',
    title: stemOf(rel),
    w: '',
    children: [],
    order: nextOrder(curDir),
    updated: Date.now(),
  };
  adoptFileState(rel, c);
  lib.cards.push(c);
  touch();
  render();
  toast(t('已创建 ') + (c.title || ''));
}

function claimFile(rel) {
  // 已经有卡：直接加一条
  const exist = cardByPath(rel);
  if (exist) return openChild(exist.id, null);

  // 还没建卡：直接写第一条提示词，保存时才连带建出 LoRA 大卡；取消则什么都不留
  editingChild = { cardId: null, path: rel, childId: null };
  $('#ed-title').placeholder = '给「' + stemOf(rel) + '」写一条（标题可留空）';
  $('#ed-title').value = '';
  $('#ed-body').value = '';
  edOriginals = [];
  edPending.clear();
  setThumbs([]);
  $('#ed-del').style.display = 'none';
  $('#modal').hidden = false;
  renderEditorHl();
  setTimeout(() => $('#ed-body').focus(), 30);
}


/* ---------------- 批量移动 ---------------- */
function openMove() {
  const ids = [...new Set(sel.map((k) => k.split('|')[0]))];
  if (!ids.length) return;
  $('#mv-head').innerHTML = t('把选中的 ') + '<b>' + ids.length + '</b>' + t('项移到');
  fillFolderSelect($('#mv-folder'), '');
  $('#modal-move').hidden = false;
  delete $('#modal-move').dataset.dirRel;
  delete $('#modal-move').dataset.fileRel;
  $('#modal-move').dataset.ids = ids.join(',');
}

/* 文件版：移动单个还没有卡片的 LoRA 文件 */
function openMoveFile(rel) {
  $('#mv-head').innerHTML = t('把文件 ') + '<b>' + esc(nameOf(rel)) + '</b> ' + t('移到');
  fillFolderSelect($('#mv-folder'), '');
  $('#modal-move').hidden = false;
  delete $('#modal-move').dataset.dirRel;
  delete $('#modal-move').dataset.ids;
  $('#modal-move').dataset.fileRel = rel;
}

/* 文件夹版：移动整个目录 */
function openMoveDir(rel) {
  $('#mv-head').innerHTML = t('把文件夹 ') + '<b>' + esc(nameOf(rel)) + '</b> ' + t('移到');
  fillFolderSelect($('#mv-folder'), '');
  $('#modal-move').hidden = false;
  delete $('#modal-move').dataset.fileRel;
  $('#modal-move').dataset.ids = '';
  $('#modal-move').dataset.dirRel = rel;
}

async function doMove() {
  const fileRel = $('#modal-move').dataset.fileRel;
  if (fileRel) {                                  // 单个文件模式（没有卡片的 LoRA）
    const folder = $('#mv-folder').value;
    $('#modal-move').hidden = true;
    delete $('#modal-move').dataset.fileRel;
    if (sameDir(parentOf(fileRel), folder)) return;   // 已经在那个文件夹里
    try {
      const d = await postJson('/api/move', { from: fileRel, to: folder });
      lastMove = { from: d.from, to: d.to };
      await loadTree();
      touch();
      render();
      toast(t('已移动到 ') + dirLabel(folder));
    } catch (e) { toast(e.message, true); }
    return;
  }

  const dirRel = $('#modal-move').dataset.dirRel;
  if (dirRel) {                                   // 文件夹模式
    const folder = $('#mv-folder').value;
    $('#modal-move').hidden = true;
    delete $('#modal-move').dataset.dirRel;
    if (sameDir(parentOf(dirRel), folder)) return;
    if (normRel(folder).startsWith(normRel(dirRel) + '/')) return toast(t('不能移动到它自己的子目录里'), true);
    try {
      const d = await postJson('/api/move', { from: dirRel, to: folder });
      lastMove = null;
      remapPaths(d.from || dirRel, d.to);
      await loadTree();
      touch();
      save();
      render();
      toast(t('已移动到 ') + dirLabel(d.to || folder));
    } catch (e) { toast(e.message, true); }
    return;
  }

  const ids = ($('#modal-move').dataset.ids || '').split(',').filter(Boolean);
  const folder = $('#mv-folder').value;
  let ok = 0, fail = 0;
  for (const id of ids) {
    const c = lib.cards.find((x) => x.id === id);
    if (!c) continue;
    if (!c.path) {
      lastMove = { kind: 'dir', cardId: c.id, fromDir: c.dir || '' };
      c.dir = folder; ok++; continue;
    }
    if (sameDir(parentOf(c.path), folder)) { ok++; continue; }
    try {
      const d = await moveFile(c.path, folder);
      lastMove = { from: d.from, to: d.to };
      c.path = d.to;
      ok++;
    } catch { fail++; }
  }
  touch();
  $('#modal-move').hidden = true;
  sel = [];
  try { await loadTree(); } catch { }   // 文件真的挪了位置，目录树必须跟着刷新
  render();
  toast(fail ? `${ok} ok / ${fail} failed` : t('已移动 ') + ok + t(' 项'), fail > 0);
}

/* ---------------- TAG 中英文检索：独立页 + 编辑器 Tab 弹窗 ---------------- */
const TAG_CATS = [
  { id: '', key: '全部分类' },
  { id: '0', key: '一般 tag' },
  { id: 'q', key: '质量词' },
  { id: '1', key: '画师' },
  { id: '4', key: '角色' },
  { id: '3', key: '版权' },
  { id: '5', key: '元数据' },
];
const TAG_CAT_KEY = { '0': '一般 tag', '1': '画师', '4': '角色', '3': '版权', '5': '元数据', 'q': '质量词' };
const QUALITY_ZH = {
  masterpiece: '杰作', best_quality: '最高质量', great_quality: '极佳质量',
  good_quality: '优质', normal_quality: '普通质量', high_quality: '高质量',
  low_quality: '低质量', worst_quality: '最差质量', bad_quality: '劣质',
  score_7: '评分7', score_8: '评分8', score_9: '评分9',
  very_aesthetic: '极具美感', aesthetic: '美感',
};
function qualityTagRows() {
  return [...QUALITY].map((tag) => {
    const key = tag.toLowerCase();
    return { tag, key, nkey: key.replace(/_/g, ''), zh: QUALITY_ZH[key] || '质量词', cat: 'q' };
  });
}
const TAG_PAGE_LIMIT = 150;
const TAG_PICK_LIMIT = 120;

let tagTray = [];                    // 暂存区 [{ tag, zh, cat }]，会话内保留，切页不丢
let tagPageCat = '';                 // TAG 页当前分类筛选（'' = 全部）
let tagPageItems = [];               // 当前页面结果（供点击按索引取回）
let tagPrefsInit = false;
let tpTimer = null, tpkTimer = null;
const tagPick = { s: 0, e: 0, active: 0, items: [], lastText: '' };

function tagCatLabel(cat) { return t(TAG_CAT_KEY[cat] || '一般 tag'); }
function tagUnderscore() { return !!(lib && lib.ui && lib.ui.tagUnderscore); }
function tagAt() { return !lib || !lib.ui || lib.ui.tagAt === undefined ? true : !!lib.ui.tagAt; }

function syncTagFormatChecks() {
  const us = tagUnderscore(), at = tagAt();
  ['#tp-underscore', '#set-tag-underscore'].forEach((s) => { const el = $(s); if (el) el.checked = us; });
  ['#tp-at', '#set-tag-at'].forEach((s) => { const el = $(s); if (el) el.checked = at; });
}
function setTagFormatPref(key, val) {
  if (!lib.ui) lib.ui = {};
  lib.ui[key] = !!val;
  persistUi();
  syncTagFormatChecks();
  if (curDir === TAG_PAGE) renderTray();
  if (!$('#modal-tags').hidden) renderTagPickList(false);
}

/* 转成实际写进提示词的形式：普通 tag 默认下划线换空格（质量分 score_* 除外）；画师默认带 @ */
function tagToPrompt(tag, cat) {
  if (cat === '1') return (tagAt() ? '@' : '') + tag;
  if (cat === 'q') return tag;             // 质量词（best_quality / score_9 等）保留下划线才有效
  return (tagUnderscore() || /^(score_|rating_)/.test(tag)) ? tag : tag.replace(/_/g, ' ');
}

/* 中英文搜索：精确 > 前缀 > 词首 > 子串 > 去空格连写；中文按译名精确/前缀/包含匹配 */
function searchTags(query, catFilter, limit) {
  const raw = String(query || '').trim();
  if (!raw) return { items: [], total: 0 };
  const qLower = raw.toLowerCase();
  const qUnder = qLower.replace(/^@+/, '').replace(/\s+/g, '_');
  const qCompact = qUnder.replace(/_/g, '');
  const hasNonAscii = /[^\x00-\x7f]/.test(raw);
  const scored = [];

  for (let i = 0; i < TAG_ROWS.length; i++) {
    const r = TAG_ROWS[i];
    if (catFilter && r.cat !== catFilter) continue;
    const key = r.key;
    let s = Infinity;
    if (qUnder) {
      if (key === qUnder) s = 0;
      else if (key.startsWith(qUnder)) s = 10 + key.length * 0.01;
      else if (key.includes('_' + qUnder)) s = 22 + key.length * 0.01;
      else if (key.includes(qUnder)) s = 35 + key.length * 0.01;
      else if (qCompact.length >= 3 && r.nkey.includes(qCompact)) s = 55 + key.length * 0.01;
    }
    if (hasNonAscii && r.zh) {
      let zs = Infinity;
      if (r.zh === raw) zs = 1;
      else if (r.zh.startsWith(raw)) zs = 11 + r.zh.length * 0.03;
      else if (r.zh.includes(raw)) zs = 28 + r.zh.length * 0.03;
      if (zs < s) s = zs;
    }
    if (s !== Infinity) scored.push({ r, s });
  }
  scored.sort((a, b) => a.s - b.s || a.r.key.length - b.r.key.length || (a.r.key < b.r.key ? -1 : a.r.key > b.r.key ? 1 : 0));
  const cap = limit || 120;
  return { items: scored.slice(0, cap).map((x) => x.r), total: scored.length };
}

function tpSepValue() {
  const sel = $('#tp-sep');
  return (sel ? sel.value : ', ').replace('\\n', '\n');
}

function refreshTagSearchViews(failed) {
  renderTree();
  if (curDir === TAG_PAGE) renderTagPage(!!failed);
  if (!$('#modal-tags').hidden) renderTagPickList(false, !!failed);
}

function renderTagCats() {
  const box = $('#tp-cats');
  if (!box) return;
  box.innerHTML = TAG_CATS.map((c) =>
    `<button type="button" class="tp-catpill ${tagPageCat === c.id ? 'active' : ''}" data-tpcat="${esc(c.id)}">${esc(t(c.key))}</button>`
  ).join('');
}

function renderTagPage(failed) {
  if (curDir !== TAG_PAGE || !$('#tagpage')) return;
  if (!tagPrefsInit) {
    tagPrefsInit = true;
    const sepSel = $('#tp-sep');
    if (lib.ui && lib.ui.tagSep && Array.from(sepSel.options).some((o) => o.value === lib.ui.tagSep)) {
      sepSel.value = lib.ui.tagSep;
    }
  }
  syncTagFormatChecks();
  renderTagCats();

  const res = $('#tp-results');
  if (!TAG_ROWS.length) {
    res.innerHTML = `<div class="tp-empty">${failed
      ? `${esc(t('词表加载失败，请重试'))}<br><button type="button" class="btn" id="tp-retry">${esc(t('重试'))}</button>`
      : esc(t('词表加载中…'))}</div>`;
    $('#tp-meta').textContent = '';
    if (!failed) loadTags().then((rows) => { if (rows && rows.length) renderTagPage(false); });
    renderTray();
    return;
  }

  const q = $('#tp-q').value;
  const { items, total } = searchTags(q, tagPageCat, TAG_PAGE_LIMIT);
  tagPageItems = items;

  if (!q.trim()) {
    $('#tp-meta').textContent = `${t('输入中文或英文关键词开始搜索（如「长发」「blue hair」）')} · ${t('共 {n} 个词条', { n: TAG_ROWS.length.toLocaleString() })} · ${t('右键词条复制单个')}`;
  } else {
    $('#tp-meta').textContent = total > items.length
      ? t('共命中 {n} 个，显示前 {m} 个', { n: total, m: items.length })
      : t('共命中 {n} 个', { n: total });
  }

  if (!items.length) {
    res.innerHTML = `<div class="tp-empty">${q.trim() ? `${esc(t('没有找到相关 tag'))}：${esc(q)}` : esc(t('输入中文或英文关键词开始搜索（如「长发」「blue hair」）'))}</div>`;
  } else {
    res.innerHTML = items.map((r, i) => {
      const inTray = tagTray.some((x) => x.tag === r.tag);
      const tip = (r.zh ? r.zh + '\n' : '') + r.tag + '\n' + t('点上面词条加入/移除 · 下面词签拖动排序');
      return `<div class="tp-card ${inTray ? 'in-tray' : ''}" data-ti="${i}" title="${esc(tip)}">
        <div class="tc-top"><span class="tc-tag tpc-${esc(r.cat)}">${esc(r.tag)}</span>${r.zh ? `<span class="tc-zh">${esc(r.zh)}</span>` : ''}</div>
        <div class="tc-bottom"><span class="tc-badge">${esc(tagCatLabel(r.cat))}</span><span class="tc-mark">${inTray ? '✓' : '＋'}</span></div>
      </div>`;
    }).join('');
  }
  renderTray();
}

/* 只刷新结果卡片的「已选」标记，不重排网格、不动滚动位置 */
function syncResultTrayMarks() {
  const inSet = new Set(tagTray.map((x) => x.tag));
  document.querySelectorAll('#tp-results .tp-card').forEach((el) => {
    const r = tagPageItems[Number(el.dataset.ti)];
    if (!r) return;
    const on = inSet.has(r.tag);
    el.classList.toggle('in-tray', on);
    const m = el.querySelector('.tc-mark');
    if (m) m.textContent = on ? '✓' : '＋';
  });
}

function renderTray() {
  const chips = $('#tp-chips');
  if (!chips) return;
  const keepTop = chips.scrollTop;
  $('#tp-tray-n').textContent = String(tagTray.length);
  chips.dataset.empty = t('还没有选择 tag，点上面词条加入');
  chips.innerHTML = tagTray.map((x, i) => {
    const txt = tagToPrompt(x.tag, x.cat);
    return `<span class="tp-chip" draggable="true" data-ci="${i}" title="${esc(x.tag)}">
      <span class="ch-txt tpc-${esc(x.cat)}">${esc(txt)}</span>${x.zh && x.zh !== txt ? `<span class="ch-zh">${esc(x.zh)}</span>` : ''}<button type="button" class="ch-x" data-rm="${i}" title="${esc(t('删除'))}">✕</button>
    </span>`;
  }).join('');
  chips.scrollTop = keepTop;
  const joined = tagTray.map((x) => tagToPrompt(x.tag, x.cat)).join(tpSepValue());
  $('#tp-preview').textContent = joined;
  syncResultTrayMarks();
}

function toggleTagInTray(row) {
  const i = tagTray.findIndex((x) => x.tag === row.tag);
  if (i >= 0) tagTray.splice(i, 1);
  else tagTray.push({ tag: row.tag, zh: row.zh, cat: row.cat });
  renderTray();
}

/* ---------------- 编辑器 Tab 快速查询弹窗 ---------------- */
/* 搜索框默认一行高，内容折行到两行/三行时自动长高向结果列表借空间（封顶 ~7 行后内部滚动） */
function autoSizeTagPickInput() {
  const ta = $('#tpk-q');
  if (!ta || $('#modal-tags').hidden) return;
  const maxH = 168;
  const borderY = Math.max(2, ta.offsetHeight - ta.clientHeight);
  ta.style.height = 'auto';
  const contentH = ta.scrollHeight + borderY;
  ta.style.height = Math.max(42, Math.min(maxH, contentH)) + 'px';
  ta.style.overflowY = contentH > maxH + 1 ? 'auto' : 'hidden';
}

function openTagPick() {
  if ($('#modal').hidden) return;
  const ta = $('#ed-body');
  tagPick.s = ta.selectionStart;
  tagPick.e = ta.selectionEnd;
  tagPick.lastText = '';
  tagPick.active = 0;

  // 用光标所在的这一段（逗号/换行分隔）预填搜索词：输入 half 个词按 Tab 最顺手
  let pre = '';
  const val = ta.value;
  if (tagPick.e > tagPick.s) {
    pre = val.slice(tagPick.s, tagPick.e).trim();
  } else {
    const a = Math.max(val.lastIndexOf(',', tagPick.s - 1), val.lastIndexOf('，', tagPick.s - 1), val.lastIndexOf('\n', tagPick.s - 1)) + 1;
    const ends = [val.indexOf(',', tagPick.e), val.indexOf('，', tagPick.e), val.indexOf('\n', tagPick.e)].filter((x) => x >= 0);
    const b = ends.length ? Math.min.apply(null, ends) : val.length;
    pre = val.slice(a, b).trim();
  }
  pre = pre.replace(/^[([{]+/, '').replace(/[)\]}]+$/, '').replace(/:\s*[\d.]+\s*$/, '').trim();
  if (pre.length > 30 || /[,，\n<>]/.test(pre)) pre = '';

  $('#tpk-q').value = pre;
  $('#tpk-cat').value = '';
  $('#modal-tags').hidden = false;
  autoSizeTagPickInput();
  renderTagPickList(true);
  loadTags().then(() => { if (!$('#modal-tags').hidden) renderTagPickList(false); });
  setTimeout(() => {
    if ($('#modal-tags').hidden) return;
    const q = $('#tpk-q');
    q.focus();
    q.select();
    autoSizeTagPickInput();
  }, 20);
}

function closeTagPick(refocus) {
  $('#modal-tags').hidden = true;
  if (refocus !== false && !$('#modal').hidden) {
    const ta = $('#ed-body');
    ta.focus();
    try { ta.setSelectionRange(tagPick.s, tagPick.e); } catch (_) {}
  }
}

function renderTagPickList(resetActive, failed) {
  const list = $('#tpk-list');
  if (!list || $('#modal-tags').hidden) return;
  if (!TAG_ROWS.length) {
    tagPick.items = [];
    $('#tpk-meta').textContent = failed ? t('词表加载失败，请重试') : t('词表加载中…');
    list.innerHTML = `<div class="tp-empty">${esc($('#tpk-meta').textContent)}</div>`;
    if (!failed && !TAG_LOAD_PROMISE) loadTags().then(() => { if (!$('#modal-tags').hidden) renderTagPickList(false); });
    return;
  }
  const q = $('#tpk-q').value;
  const { items, total } = searchTags(q, $('#tpk-cat').value, TAG_PICK_LIMIT);
  tagPick.items = items;
  if (resetActive) tagPick.active = 0;
  tagPick.active = Math.max(0, Math.min(tagPick.active, items.length - 1));

  let meta = '';
  if (!q.trim()) meta = t('输入中文或英文关键词开始搜索');
  else meta = total > items.length ? t('共命中 {n} 个，显示前 {m} 个', { n: total, m: items.length }) : t('共命中 {n} 个', { n: total });
  $('#tpk-meta').innerHTML = `${esc(meta)}<span id="tpk-last" style="color:var(--hl-trig);font-weight:600"></span>`;
  updateTagPickFeedback();

  if (!items.length) {
    list.innerHTML = `<div class="tp-empty" style="padding:22px 10px">${q.trim() ? esc(t('没有找到相关 tag')) : esc(t('输入中文或英文关键词开始搜索'))}</div>`;
    return;
  }
  list.innerHTML = items.map((r, i) => {
    const txt = tagToPrompt(r.tag, r.cat);
    return `<div class="tpk-item ${i === tagPick.active ? 'active' : ''}" data-pi="${i}" title="${esc(r.tag)}">
      <span class="tk-tag tpc-${esc(r.cat)}">${esc(txt)}</span>${r.zh && r.zh !== txt ? `<span class="tk-zh">${esc(r.zh)}</span>` : ''}<span class="tk-cat">${esc(tagCatLabel(r.cat))}</span>
    </div>`;
  }).join('');
}

function updateTagPickFeedback() {
  const el = $('#tpk-last');
  if (el) el.textContent = tagPick.lastText ? `${t('上次填入：')}${tagPick.lastText}` : '';
}

function tagPickMove(delta) {
  const n = tagPick.items.length;
  if (!n) return;
  tagPick.active = (tagPick.active + delta + n) % n;
  const list = $('#tpk-list');
  list.querySelectorAll('.tpk-item').forEach((el, i) => el.classList.toggle('active', i === tagPick.active));
  const cur = list.querySelector('.tpk-item.active');
  if (cur) cur.scrollIntoView({ block: 'nearest' });
}

/* 在 [s, e] 插入文本并自动补齐两侧逗号，不动其它已有文字；返回插入后的光标位置 */
function insertTagTextAtCursor(text, s, e) {
  const ta = $('#ed-body');
  const val = ta.value;
  s = Math.max(0, Math.min(val.length, s));
  e = Math.max(s, Math.min(val.length, e));
  const leftBase = val.slice(0, s).replace(/[ \t]+$/, '');
  const rightBase = val.slice(e).replace(/^[ \t]+/, '');
  let pre = '', post = '';
  if (!leftBase) pre = '';
  else if (/[,，]$/.test(leftBase)) pre = ' ';
  else if (leftBase.endsWith('\n')) pre = '';
  else pre = ', ';

  if (!rightBase || /^[,，\n]/.test(rightBase)) post = '';
  else post = ', ';

  ta.value = leftBase + pre + text + post + rightBase;
  const pos = (leftBase + pre + text).length;
  ta.focus();
  ta.setSelectionRange(pos, pos);
  const hl = $('#ed-hl');
  if (hl) { hl.scrollTop = ta.scrollTop; hl.scrollLeft = ta.scrollLeft; }
  const fbtn = $('#ed-format');
  if (fbtn && fbtn.dataset.undo === '1') { fbtn.dataset.undo = ''; fbtn.dataset.before = ''; fbtn.textContent = t('格式化'); }
  renderEditorHl();
  updateSaveState();
  return pos;
}

function insertFromTagPick(row, keepOpen) {
  if (!row) return;
  const ptag = tagToPrompt(row.tag, row.cat);
  const pos = insertTagTextAtCursor(ptag, tagPick.s, tagPick.e);
  tagPick.s = tagPick.e = pos;
  tagPick.lastText = ptag;
  if (keepOpen) {
    updateTagPickFeedback();
    const q = $('#tpk-q');
    q.focus();
    q.select();
  } else {
    closeTagPick(true);
  }
}

/* 词签拖动排序：与编辑器图片同款手感——源变淡、虚线空位插进流里、其它词签 FLIP 滑开、
   悬停自己原位不出占位、靠近上下边缘自动滚动。支持多行折行。 */
function bindTrayDrag() {
  const box = $('#tp-chips');
  if (!box || box.dataset.dragBound) return;
  box.dataset.dragBound = '1';

  let active = false, from = -1, at = -1, slot = null;
  let slotW = 80, slotH = 28;
  let raf = 0, autoDir = 0, lastX = 0, lastY = 0;

  function makeSlot() {
    const el = document.createElement('div');
    el.className = 'tp-drop-slot';
    el.style.width = slotW + 'px';
    el.style.height = slotH + 'px';
    return el;
  }

  function flipChips(mutate) {
    const chips = [...box.querySelectorAll('.tp-chip')];
    const first = new Map(chips.map((c) => { const r = c.getBoundingClientRect(); return [c, [r.left, r.top]]; }));
    mutate();
    for (const c of chips) {
      const old = first.get(c);
      if (!old || !c.isConnected) continue;
      const r = c.getBoundingClientRect();
      const dx = old[0] - r.left, dy = old[1] - r.top;
      if (!Math.round(dx) && !Math.round(dy)) continue;
      c.style.transition = 'none';
      c.style.transform = `translate(${dx}px, ${dy}px)`;
      void c.offsetWidth;
      requestAnimationFrame(() => {
        c.style.transition = 'transform .15s cubic-bezier(.2,.7,.3,1)';
        c.style.transform = '';
      });
    }
  }

  /* 多行流式布局里的插入下标：按行的上下位置、行内左右中线比较 */
  function calcInsertAt(x, y) {
    const chips = box.querySelectorAll('.tp-chip');
    for (let i = 0; i < chips.length; i++) {
      const r = chips[i].getBoundingClientRect();
      if (y < r.top) return i;
      if (y <= r.bottom && x < r.left + r.width / 2) return i;
    }
    return chips.length;
  }

  function hideSlot() {
    if (slot && slot.parentNode) {
      const s = slot;
      slot = null;
      flipChips(() => { if (s.parentNode) s.parentNode.removeChild(s); });
    } else {
      slot = null;
    }
  }

  function updatePosition(x, y) {
    lastX = x; lastY = y;
    if (!active) return;
    let idx = calcInsertAt(x, y);
    if (idx === from || idx === from + 1) {      // 落在自己身上，顺序不会变
      at = -1;
      hideSlot();
      return;
    }
    at = idx;
    const ref = box.querySelectorAll('.tp-chip')[idx] || null;
    if (!slot) slot = makeSlot();
    if (slot.parentNode === box && slot.nextSibling === ref) return;  // 位置没变
    flipChips(() => box.insertBefore(slot, ref));
  }

  function stopAuto() {
    autoDir = 0;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  }
  function startAuto(dir) {
    if (autoDir === dir && raf) return;
    stopAuto();
    autoDir = dir;
    const step = () => {
      if (!autoDir || !active || !box.isConnected) { stopAuto(); return; }
      const before = box.scrollTop;
      box.scrollTop += autoDir * 12;
      if (box.scrollTop !== before) updatePosition(lastX, lastY);
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
  }

  function cleanup() {
    stopAuto();
    active = false;
    from = -1; at = -1;
    if (slot && slot.parentNode) slot.parentNode.removeChild(slot);
    slot = null;
    box.querySelectorAll('.tp-chip.drag-src').forEach((c) => c.classList.remove('drag-src'));
  }

  box.addEventListener('dragstart', (e) => {
    const chip = e.target.closest('.tp-chip');
    if (!chip) { e.preventDefault(); return; }
    const r = chip.getBoundingClientRect();
    cleanup();
    active = true;
    from = Number(chip.dataset.ci);
    at = -1;
    chip.classList.add('drag-src');
    slotW = Math.max(48, Math.round(r.width));
    slotH = Math.round(r.height);
    slot = makeSlot();
    e.stopPropagation();
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move';
      try { e.dataTransfer.setData('text/x-tag-idx', String(from)); } catch (_) {}
      try { e.dataTransfer.setData('text/plain', ''); } catch (_) {}
    }
  });

  box.addEventListener('dragover', (e) => {
    if (!active) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) { try { e.dataTransfer.dropEffect = 'move'; } catch (_) {} }

    const r = box.getBoundingClientRect();
    const EDGE = 34;
    if (e.clientY < r.top + EDGE && box.scrollTop > 0) startAuto(-1);
    else if (e.clientY > r.bottom - EDGE && box.scrollTop + box.clientHeight < box.scrollHeight - 1) startAuto(1);
    else stopAuto();

    updatePosition(e.clientX, e.clientY);
  });

  box.addEventListener('dragleave', (e) => {
    if (!active) return;
    e.stopPropagation();
    if (!box.contains(e.relatedTarget)) {
      stopAuto();
      at = -1;
      hideSlot();
    }
  });

  box.addEventListener('drop', (e) => {
    if (!active) return;
    e.preventDefault();
    e.stopPropagation();
    const f = from, dest = at;
    cleanup();
    if (f >= 0 && dest >= 0 && tagTray[f]) {
      let to = dest > f ? dest - 1 : dest;
      if (to !== f) {
        const [moved] = tagTray.splice(f, 1);
        tagTray.splice(to, 0, moved);
        renderTray();
        return;
      }
    }
    syncResultTrayMarks();
  });

  box.addEventListener('dragend', () => cleanup());
}

function bindTagSearchUI() {
  /* 独立页 */
  $('#tp-q').addEventListener('input', () => {
    clearTimeout(tpTimer);
    tpTimer = setTimeout(() => renderTagPage(false), 80);
  });
  $('#tp-q').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
      // 回车把第一个结果放进暂存区，省得换鼠标
      if (tagPageItems.length) { e.preventDefault(); toggleTagInTray(tagPageItems[0]); }
    } else if (e.key === 'ArrowDown') {
      const first = $('#tp-results .tp-card');
      if (first) { e.preventDefault(); first.focus(); }
    }
  });
  $('#tp-cats').addEventListener('click', (e) => {
    const b = e.target.closest('[data-tpcat]');
    if (!b) return;
    tagPageCat = b.dataset.tpcat;
    renderTagPage(false);
  });
  $('#tp-results').addEventListener('click', (e) => {
    if (e.target.closest('#tp-retry')) { loadTags(true); return; }
    const card = e.target.closest('.tp-card[data-ti]');
    if (!card) return;
    const r = tagPageItems[Number(card.dataset.ti)];
    if (r) toggleTagInTray(r);
  });
  $('#tp-results').addEventListener('contextmenu', (e) => {
    const card = e.target.closest('.tp-card[data-ti]');
    if (!card) return;
    e.preventDefault();
    e.stopPropagation();
    const r = tagPageItems[Number(card.dataset.ti)];
    if (r) copyText(tagToPrompt(r.tag, r.cat));
  });
  $('#tp-underscore').addEventListener('change', (e) => {
    setTagFormatPref('tagUnderscore', e.target.checked);
  });
  $('#tp-at').addEventListener('change', (e) => {
    setTagFormatPref('tagAt', e.target.checked);
  });
  $('#set-tag-underscore').addEventListener('change', (e) => {
    setTagFormatPref('tagUnderscore', e.target.checked);
  });
  $('#set-tag-at').addEventListener('change', (e) => {
    setTagFormatPref('tagAt', e.target.checked);
  });
  $('#tp-sep').addEventListener('change', () => {
    if (!lib.ui) lib.ui = {};
    lib.ui.tagSep = $('#tp-sep').value;
    persistUi();
    renderTray();
  });
  $('#tp-clear').addEventListener('click', () => {
    if (!tagTray.length) return;
    tagTray = [];
    renderTray();
  });
  $('#tp-copy').addEventListener('click', () => {
    if (!tagTray.length) return toast(t('还没有选择 tag，点上面词条加入'), true);
    copyText(tagTray.map((x) => tagToPrompt(x.tag, x.cat)).join(tpSepValue()));
  });

  /* 暂存区词签：点 ✕ 移除 + 图片同款拖动排序 */
  $('#tp-chips').addEventListener('click', (e) => {
    const b = e.target.closest('[data-rm]');
    if (!b) return;
    tagTray.splice(Number(b.dataset.rm), 1);
    renderTray();
  });
  bindTrayDrag();

  /* 编辑器 Tab 呼出弹窗 + 弹窗内部键盘/鼠标 */
  $('#ed-tagpick').addEventListener('click', () => openTagPick());
  $('#ed-body').addEventListener('keydown', (e) => {
    if (e.key === 'Tab' && !e.ctrlKey && !e.altKey && !e.metaKey && !e.isComposing) {
      e.preventDefault();
      openTagPick();
    }
  });
  $('#tpk-close').addEventListener('click', () => closeTagPick(true));
  $('#modal-tags').addEventListener('click', (e) => {
    if (e.target === $('#modal-tags')) closeTagPick(true);
  });
  $('#tpk-q').addEventListener('input', () => {
    autoSizeTagPickInput();
    clearTimeout(tpkTimer);
    tpkTimer = setTimeout(() => renderTagPickList(true), 70);
  });
  window.addEventListener('resize', () => {
    if (!$('#modal-tags').hidden) autoSizeTagPickInput();
  });
  $('#tpk-cat').addEventListener('change', () => renderTagPickList(true));
  $('#tpk-list').addEventListener('mousemove', (e) => {
    const item = e.target.closest('.tpk-item[data-pi]');
    if (!item) return;
    const idx = Number(item.dataset.pi);
    if (idx !== tagPick.active && tagPick.items[idx]) {
      tagPick.active = idx;
      $('#tpk-list').querySelectorAll('.tpk-item').forEach((el, i) => el.classList.toggle('active', i === tagPick.active));
    }
  });
  $('#tpk-list').addEventListener('click', (e) => {
    const item = e.target.closest('.tpk-item[data-pi]');
    if (!item) return;
    const r = tagPick.items[Number(item.dataset.pi)];
    if (r) insertFromTagPick(r, e.shiftKey || e.ctrlKey || e.metaKey);
  });

  // 捕获阶段拦截弹窗按键，确保 Esc 只关 tag 弹窗、不会把底下编辑器一起关掉
  document.addEventListener('keydown', (e) => {
    if ($('#modal-tags').hidden) return;
    if (e.isComposing || e.keyCode === 229) return;   // 中文输入法选词/上屏键别抢
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeTagPick(true);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      e.stopPropagation();
      tagPickMove(1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      tagPickMove(-1);
    } else if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      e.stopPropagation();
      insertFromTagPick(tagPick.items[tagPick.active], false);
    } else if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      e.stopPropagation();
      insertFromTagPick(tagPick.items[tagPick.active], true);   // 连续填入：留在弹窗里接着挑下一个
    }
  }, true);
}

/* ---------------- 事件 ---------------- */
function bind() {
  bindTagSearchUI();
  $('#search').addEventListener('input', () => {
    // 在 TAG 检索页输入顶栏搜索时，回到之前的文件夹里搜卡片
    if (curDir === TAG_PAGE) {
      curDir = lastCardDir || '';
      try { history.replaceState({ dir: curDir }, '', '?dir=' + encodeURIComponent(curDir)); } catch (_) {}
    }
    renderMain();
  });

  let rz = null;
  window.addEventListener('resize', () => {
    updateScrollBtns();
    clearTimeout(rz);
    rz = setTimeout(() => { renderMain(); updateScrollBtns(); }, 180);
  });

  // Alt+← / Alt+→ 也能前进后退
  window.addEventListener('keydown', (e) => {
    if (!$('#modal-tags').hidden) return;
    if (!e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === 'ArrowLeft') { e.preventDefault(); navBack(); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); navForward(); }
  });

  const goDir = (dir) => {
    if (dir !== curDir) history.pushState({ dir }, '', '?dir=' + encodeURIComponent(dir));
    expandPath(dir);
    curDir = dir;
    if (dir !== HIDDEN && dir !== TAG_PAGE) lastCardDir = dir;
    sel = [];
    $('#search').value = '';        // 点分类/文件夹/面包屑 = 退出搜索
    render();
    if (dir === TAG_PAGE) setTimeout(() => { const q = $('#tp-q'); if (q) q.focus(); }, 30);
    scrollTop();
  };

  $('#cats').addEventListener('click', (e) => {
    const tw = e.target.closest('[data-tw]');
    if (tw) { e.stopPropagation(); toggleExpand(tw.dataset.tw); return; }   // 三角只折叠，不导航
    const r = e.target.closest('[data-dir]');
    if (r) goDir(r.dataset.dir);
  });
  $('#folders').addEventListener('click', (e) => { const t = e.target.closest('.tile'); if (t) goDir(t.dataset.dir); });
  $('#crumb').addEventListener('click', (e) => { const a = e.target.closest('[data-dir]'); if (a) { e.preventDefault(); goDir(a.dataset.dir); } });

  /* 右键菜单 */
  $('#cards').addEventListener('contextmenu', (e) => {
    const child = e.target.closest('[data-child]');
    if (child) {
      const [cid, kid] = child.dataset.child.split('|');
      return showMenu(e, [
        { label: t('预览'), run: () => openPreview(cid, kid) },
        { label: t('复制这一条'), run: () => copyText(bodiesOf(child.dataset.child).join('\n')) },
        { label: t('编辑'), run: () => openChild(cid, kid) },
        { sep: true },
        { label: t('删除这一条'), danger: true, run: () => { const c = lib.cards.find((x) => x.id === cid); c.children = c.children.filter((x) => x.id !== kid); touch(); render(); } },
      ]);
    }
    const card = e.target.closest('[data-card]');
    if (card) {
      const c = lib.cards.find((x) => x.id === card.dataset.card);
      if (!c) return;
      // 顺序：新建 -> 查看/编辑 -> 文件操作 -> 删除，和空卡片的菜单对齐
      return showMenu(e, [
        { label: t('新建小卡片'), run: () => openChild(c.id, null) },
        { sep: true },
        { label: t('预览'), run: () => openPreview(c.id, null) },
        { label: t('编辑大卡片'), run: () => openCard(c.id) },
        { label: t('复制全部提示词'), run: () => copyText(bodiesOf(c.id).join(', ')) },
        { sep: true },
        { label: t('移动到…'), run: () => { sel = [c.id]; renderSel(); openMove(); } },
        { label: t('LoRA 信息…'), show: !!c.path, run: () => openMeta(c.path) },
        { label: t('重命名 LoRA 文件…'), show: !!c.path, run: () => renamePath(c.path) },
        { label: t('隐藏这个 LoRA'), show: !!c.path, run: () => hidePath(c.path) },
        { label: t('在资源管理器中显示'), show: !!c.path, run: () => revealPath(c.path) },
        { label: t('在 Civitai 打开'), show: !!(c.path && civState(c.path, c).civitai), run: () => openCivitai(c.path, c) },
        {
          label: (civState(c.path, c).civitai || '').includes('//civitai.red/')
            ? t('切换至 civitai.com 域名') : t('切换至 civitai.red 域名'),
          show: !!(c.path && civState(c.path, c).civitai),
          run: () => toggleCivHost(c.path, c),
        },
        { label: t('刷新 Civitai 信息'), show: !!c.path, run: () => rematchOne(c, null) },
        { label: t('删除 LoRA 文件…'), danger: true, show: !!c.path, run: () => deleteLoraFile(c.path) },
        { sep: true, show: !!c.path },
        { label: t('删除大卡片'), danger: true, run: () => { lib.cards = lib.cards.filter((x) => x.id !== c.id); sel = sel.filter((k) => k.split('|')[0] !== c.id); touch(); render(); } },
        { sep: true, show: !!lastMove },
        { label: t('撤销移动'), show: !!lastMove, run: () => undoMove() },
      ]);
    }
    const ghost = e.target.closest('.card.ghost[data-path]');
    if (ghost) {
      const rel = ghost.dataset.path;
      // 和"有卡片"的右键保持一致的说法与顺序
      return showMenu(e, [
        { label: t('取消隐藏'), show: isHidden(rel), run: () => unhidePath(rel) },
        { label: t('新建小卡片'), show: !isHidden(rel), run: () => claimFile(rel) },
        { label: t('新建大卡片'), show: !isHidden(rel), run: () => createEmptyCard(rel) },
        { sep: true, show: !isHidden(rel) },
        { label: t('LoRA 信息…'), run: () => openMeta(rel) },
        { label: t('重命名 LoRA 文件…'), run: () => renamePath(rel) },
        { label: t('移动到…'), run: () => openMoveFile(rel) },
        { label: t('隐藏这个 LoRA'), show: !isHidden(rel), run: () => hidePath(rel) },
        { label: t('在资源管理器中显示'), run: () => revealPath(rel) },
        { label: t('在 Civitai 打开'), show: !!civState(rel, cardByPath(rel)).civitai, run: () => openCivitai(rel, cardByPath(rel)) },
        {
          label: (civState(rel, cardByPath(rel)).civitai || '').includes('//civitai.red/')
            ? t('切换至 civitai.com 域名') : t('切换至 civitai.red 域名'),
          show: !!civState(rel, cardByPath(rel)).civitai,
          run: () => toggleCivHost(rel, cardByPath(rel)),
        },
        { label: t('刷新 Civitai 信息'), run: () => rematchOne(null, rel) },
        { sep: true },
        { label: t('删除 LoRA 文件…'), danger: true, run: () => deleteLoraFile(rel) },
      ]);
    }
    // 没命中卡片：不处理，冒泡给空白菜单
  });

  $('#folders').addEventListener('contextmenu', (e) => {
    const tileEl = e.target.closest('.tile');   // 注意别用 t：那是翻译函数
    if (!tileEl) { sidebarBlankMenu(e); return; }
    const rel = tileEl.dataset.dir;
    showMenu(e, [
      { label: t('打开'), run: () => goDir(rel) },
      { sep: true },
      { label: t('重命名文件夹…'), run: () => renamePath(rel) },
      { label: t('移动到…'), run: () => openMoveDir(rel) },
      { label: t('新建子文件夹…'), run: () => { curDir = rel; newFolder(); } },
      { label: t('导入 LoRA 到这里…'), run: () => importLora(rel) },
      { label: t('删除文件夹'), danger: true, run: () => deleteFolder(rel) },
      { sep: true },
      { label: t('在资源管理器中显示'), run: () => revealPath(rel) },
    ]);
  });

  $('#folders').addEventListener('dragstart', (e) => {
    const tile = e.target.closest('.tile[data-dir]');
    if (!tile) return;
    dragKey = { type: 'dir', rel: tile.dataset.dir };
    tile.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
    try { e.dataTransfer.setData('text/plain', tile.dataset.dir); } catch (_) {}
  });
  $('#folders').addEventListener('dragend', () => { clearDropMarks(); dragKey = null; });

  const sidebarBlankMenu = (e) => showMenu(e, [
    { label: t('新建文件夹…'), run: () => newFolder() },
    { label: t('刷新目录树'), run: async () => { await loadTree(); render(); toast(t('已刷新')); } },
    { label: t('回到根目录'), run: () => goDir('') },
    { sep: true },
    { label: t('重新匹配全部 Civitai'), run: () => rematchEverything() },
    { label: t('在资源管理器中打开'), run: () => revealPath(curFolderDir()) },
  ]);

  $('#cats').addEventListener('contextmenu', (e) => {
    const r = e.target.closest('[data-dir]');
    if (r && r.dataset.dir === TAG_PAGE) return;
    if (!r || r.dataset.dir === '' || r.dataset.dir === HIDDEN) { sidebarBlankMenu(e); return; }
    const rel = r.dataset.dir;
    showMenu(e, [
      { label: t('重命名文件夹…'), run: () => renamePath(rel) },
      { label: t('删除文件夹'), danger: true, run: () => deleteFolder(rel) },
      { label: t('在资源管理器中显示'), run: () => revealPath(rel) },
    ]);
  });

  $('#scroller').addEventListener('contextmenu', (e) => {
    if (e.defaultPrevented) return;
    showMenu(e, [
      { label: t('新建大卡片'), run: () => openCard(null) },
      { label: t('新建文件夹…'), run: () => newFolder() },
      { label: t('导入 LoRA 文件…'), run: () => importLora(curDir) },
      { sep: true },
      { label: t('按规则排序（有提示词的在前）'), run: () => autoSort() },
      { sep: true },
      { label: t('撤销移动'), show: !!lastMove, run: () => undoMove() },
      { sep: true, show: !!lastMove },
      { label: t('刷新这个目录'), run: async () => { await loadTree(); render(); toast(t('已刷新')); } },
      { label: t('重新匹配全部 Civitai（清空缓存）'), run: () => rematchEverything() },
      { label: t('在资源管理器中打开'), run: () => revealPath(curDir) },
    ]);
  });

  bindDrag();
  bindMoveDrop();
  bindHlTip();
  bindInputModal();

  $('#pv-close').addEventListener('click', closePreview);
  $('#pv-copy').addEventListener('click', () => {
    if (pvState) copyText(pvState.raw || '');
  });
  $('#pv-edit').addEventListener('click', () => {
    if (!pvState) return;
    const st = pvState;
    closePreview();
    if (st.childId) openChild(st.cardId, st.childId);
    else openCard(st.cardId);
  });

  $('#menu').addEventListener('click', (e) => {
    const b = e.target.closest('.mi');
    if (!b) return;
    const it = $('#menu')._items[+b.dataset.i];
    hideMenu();
    if (it && it.run) it.run();
  });

  document.addEventListener('click', (e) => { if (!e.target.closest('#menu')) hideMenu(); });
  document.addEventListener('contextmenu', (e) => { if (!e.target.closest('#menu')) hideMenu(); });
  $('#scroller').addEventListener('scroll', hideMenu, { passive: true });

  /* 卡片区点击 */
  $('#cards').addEventListener('click', (e) => {
    const t = e.target;

    const unhide = t.closest('[data-unhide]');
    if (unhide) { e.stopPropagation(); return unhidePath(unhide.dataset.unhide); }

    const claim = t.closest('[data-claim]');
    if (claim) { e.stopPropagation(); return claimFile(claim.dataset.claim); }

    const keyOf = (el) => {
      const k = el.dataset.civOpen || el.dataset.civRefresh || '';
      const i = k.indexOf(':');
      return { kind: k.slice(0, i), val: k.slice(i + 1) };
    };
    const openEl = t.closest('[data-civ-open]');
    if (openEl) {
      e.stopPropagation();
      const { kind, val } = keyOf(openEl);
      const card = kind === 'c' ? lib.cards.find((x) => x.id === val) : cardByPath(val);
      const url = civState(kind === 'c' ? (card && card.path) || '' : val, card).civitai;
      if (url) openUrl(url);
      return;
    }
    const refEl = t.closest('[data-civ-refresh]');
    if (refEl) {
      e.stopPropagation();
      const { kind, val } = keyOf(refEl);
      rematchOne(kind === 'c' ? lib.cards.find((x) => x.id === val) : null,
                 kind === 'f' ? val : null);
      return;
    }

    const addChild = t.closest('[data-add-child]');
    if (addChild) { e.stopPropagation(); return openChild(addChild.dataset.addChild, null); }

    const editCard = t.closest('[data-edit-card]');
    if (editCard) { e.stopPropagation(); return openCard(editCard.dataset.editCard); }

    const editChild = t.closest('[data-edit-child]');
    if (editChild) { const [cid, kid] = editChild.dataset.editChild.split('|'); return openChild(cid, kid); }

    const copyChild = t.closest('[data-copy-child]');
    if (copyChild) return copyText(bodiesOf(copyChild.dataset.copyChild).join('\n'));

    const child = t.closest('[data-child]');
    if (child) {
      const key = child.dataset.child;
      return queueToggle(key, () => openPreview(key.split('|')[0], key.split('|')[1]));
    }

    const whole = t.closest('[data-whole]');
    if (whole) {
      const id = whole.dataset.whole;
      return queueToggle(id, () => openPreview(id, null));
    }
  });

  /* 顶部按钮 */
  $('#btn-theme').addEventListener('click', cycleTheme);

  $('#set-lang').addEventListener('change', (e) => {
    setLang(e.target.value === 'en' ? 'en' : 'zh');
    applyStaticI18n();
    applyTheme(themeMode());      // 主题按钮文案也要跟着换语言
    syncSettingsUI();
    persistUi();
    render();
    renderEditorHl();
    refreshMatchTitle();     // 换了语言，tooltip 也要跟着换
  });

  if (mql) {
    const onScheme = () => { if (themeMode() === 'auto') applyTheme('auto'); };
    if (mql.addEventListener) mql.addEventListener('change', onScheme);
    else if (mql.addListener) mql.addListener(onScheme);
  }


  $('#btn-undo').addEventListener('click', () => undoMove());

  $('#meta-close').addEventListener('click', closeMeta);
  $('#meta-done').addEventListener('click', closeMeta);
  $('#modal-meta').addEventListener('click', (e) => { if (e.target === $('#modal-meta')) closeMeta(); });
  $('#meta-body').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-copy-word]');
    if (!chip) return;
    copyText(chip.dataset.copyWord);
    toast(t('已复制 ') + chip.dataset.copyWord);
  });
  $('#meta-copy').addEventListener('click', () => {
    const rel = $('#modal-meta').dataset.rel || '';
    const d = metaCache.get(rel);
    const list = (d && d.triggers) || [];
    if (!list.length) return toast(t('没有触发词可复制'), true);
    copyText(list.join(', '));
    toast(t('已复制 ') + list.length + t(' 个触发词'));
  });

  $('#set-fontsize').addEventListener('change', (e) => {
    lib.ui = lib.ui || {};
    lib.ui.fontScale = Number(e.target.value) || 1;
    applyUiFontSize(lib.ui.fontScale);
    persistUi();
    renderEditorHl();
  });
  $('#set-scale').addEventListener('change', (e) => {
    lib.ui = lib.ui || {};
    lib.ui.scale = e.target.value;
    applyUiScale(lib.ui.scale);
    persistUi();
  });
  $('#set-font').addEventListener('change', (e) => {
    lib.ui = lib.ui || {};
    lib.ui.font = e.target.value || '';
    applyUiFont(lib.ui.font);
    persistUi();
    toast(lib.ui.font ? t('字体：') + lib.ui.font : t('字体：') + t('默认'));
  });
  $('#set-tags-update').addEventListener('click', updateTagsDb);
  $('#btn-settings').addEventListener('click', openSettings);
  $('#set-close').addEventListener('click', closeSettings);
  $('#set-done').addEventListener('click', closeSettings);
  $('#modal-settings').addEventListener('click', (e) => {
    if (e.target === $('#modal-settings')) closeSettings();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('#modal-settings').hidden) { e.preventDefault(); closeSettings(); }
  });
  $('#set-highlight').addEventListener('change', (e) => {
    try { localStorage.setItem(HILITE_KEY, e.target.checked ? '1' : '0'); } catch { }
    persistUi();
    render();
    toast(e.target.checked ? t('已开启提示词高亮') : t('已关闭提示词高亮'));
  });
  $('#set-civ-site').addEventListener('change', (e) => {
    const red = e.target.value === 'red';
    setPreferRed(red);
    persistUi();
    toast(red ? t('以后新匹配的用 civitai.red（已有的不会自动改）')
              : t('以后新匹配的用 civitai.com（已有的不会自动改）'));
  });

  $('#btn-top').addEventListener('click', () => $('#scroller').scrollTo({ top: 0, behavior: 'smooth' }));
  $('#btn-bottom').addEventListener('click', () => {
    const sc = $('#scroller');
    sc.scrollTo({ top: sc.scrollHeight, behavior: 'smooth' });
  });
  $('#scroller').addEventListener('scroll', updateScrollBtns, { passive: true });
  if (window.ResizeObserver) {
    new ResizeObserver(() => updateScrollBtns()).observe($('#scroller'));
  }

  /* 鼠标在可横滚的图片区上时，滚轮转成横向滚动 */
  document.addEventListener('wheel', (e) => {
    const box = e.target.closest('.cimgs, #ed-imgs');
    if (!box || box.scrollWidth <= box.clientWidth + 1) return;
    const d = Math.abs(e.deltaY) > Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
    if (!d) return;
    const max = box.scrollWidth - box.clientWidth;
    const next = Math.max(0, Math.min(max, box.scrollLeft + d));
    if (next === box.scrollLeft) return;     // 到头了，把滚动还给页面
    e.preventDefault();
    box.scrollLeft = next;
  }, { passive: false });

  /* 侧栏宽度拖动 */
  const SIDE_KEY = 'lora.sideW';
  let sideW = parseInt(localStorage.getItem(SIDE_KEY) || '172', 10);
  if (!(sideW >= 140 && sideW <= 460)) sideW = 172;
  $('#cats').style.width = sideW + 'px';
  const grip = $('#sidegrip');
  if (grip) {
    grip.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const startX = e.clientX;
      const startW = $('#cats').getBoundingClientRect().width;
      const move = (ev) => {
        const w = Math.max(140, Math.min(460, startW + ev.clientX - startX));
        sideW = Math.round(w);
        $('#cats').style.width = sideW + 'px';
      };
      const up = () => {
        window.removeEventListener('mousemove', move);
        window.removeEventListener('mouseup', up);
        localStorage.setItem(SIDE_KEY, String(sideW));
        renderMain();
      };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
    });
  }

  $('#set-match').addEventListener('click', () => matchAll());
  $('#set-rematch').addEventListener('click', () => rematchEverything());

  $('#set-root-change').addEventListener('click', async () => {
    const cur = lib.root || tree.root;
    let picked = '';
    try {
      const r = await postJson('/api/pick-folder', {});
      if (!r || r.cancelled) return;
      picked = (r.path || '').trim();
    } catch (e) {
      // 老版本后端没有这个接口时退回手输
      picked = ((await askText(t('LoRA 根目录（改完会重新扫描）：'), cur)) || '').trim();
    }
    if (!picked || picked === cur) return;
    lib.root = picked;
    await save();
    try { await loadTree(); curDir = ''; render(); toast(t('根目录已切换')); }
    catch (e) { toast(e.message, true); }
  });

  $('#set-reveal').addEventListener('click', () => fetch('/api/reveal', { method: 'POST' }).catch(() => {}));

  $('#btn-merge').addEventListener('click', () => {
    const t = mergedText();
    if (!t) return toast('选中的没有正文', true);
    copyText(t);
    // 复制完清空选择并退出选中态，方便直接选下一批
    sel = [];
    renderMain();
    renderSel();
  });
  $('#btn-move').addEventListener('click', openMove);
  $('#btn-clearsel').addEventListener('click', () => { sel = []; renderMain(); renderSel(); });

  /* 拖放 */
  let dragDepth = 0;
  document.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer || !Array.from(e.dataTransfer.types).includes('Files')) return;
    if (anyModalOpen()) { e.preventDefault(); return; }   // 编辑界面里拖图，别弹遮罩
    dragDepth++;
    $('#dropmask').hidden = false;
    $('#dropdir').textContent = dirLabel(dropTargetDir(e));
  });
  document.addEventListener('dragover', (e) => {
    if (!e.dataTransfer || !Array.from(e.dataTransfer.types).includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    if (anyModalOpen()) {                       // 只给"可放下"的光标，不显示目录提示
      if ($('#modal').hidden) return;
      const box = $('#ed-imgs');
      const hasImgs = box && !box.hidden && box.querySelector('.imgcell, .img-broken');
      if (hasImgs) {
        const r = box.getBoundingClientRect();
        const inside = e.clientX >= r.left - 6 && e.clientX <= r.right + 6 &&
                       e.clientY >= r.top - 12 && e.clientY <= r.bottom + 12;
        if (inside) {
          const el = document.elementFromPoint(e.clientX, e.clientY);
          const broken = el && el.closest ? el.closest('.img-broken') : null;
          document.querySelectorAll('#ed-imgs .drop-target').forEach((x) => x.classList.remove('drop-target'));
          setEdHint(false);                     // 精确落在图片区：不用整框提示
          if (broken && broken.dataset.idx !== '') {
            fileReplaceAt = Number(broken.dataset.idx);   // 拖到占位图上 = 直接替换它
            fileDropAt = null;
            hideDropSlot();
            broken.classList.add('drop-target');
          } else {
            fileReplaceAt = null;
            fileDropAt = indexFromX(box, e.clientX);
            showDropSlot(box, fileDropAt);
          }
          return;
        }
      }
      hideDropSlot();
      document.querySelectorAll('#ed-imgs .drop-target').forEach((x) => x.classList.remove('drop-target'));
      fileDropAt = null; fileReplaceAt = null;
      setEdHint(true);                          // 没拖到图片区（或还没有图片）→ 整框虚线
      return;
    }
    $('#dropdir').textContent = dirLabel(dropTargetDir(e));
    document.querySelectorAll('.tile.drop').forEach((x) => x.classList.remove('drop'));
    const tile = e.target.closest && e.target.closest('.tile');
    if (tile) tile.classList.add('drop');
  });
  document.addEventListener('dragleave', (e) => {
    if (anyModalOpen() && !e.relatedTarget) {
      $('#modal').classList.remove('dropping');
      hideDropSlot();
      setEdHint(false);
      document.querySelectorAll('#ed-imgs .drop-target').forEach((x) => x.classList.remove('drop-target'));
      fileDropAt = null; fileReplaceAt = null;
    }
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) {
      $('#dropmask').hidden = true;
      document.querySelectorAll('.tile.drop').forEach((x) => x.classList.remove('drop'));
    }
  });
  document.addEventListener('drop', async (e) => {
    if (internalImgDrag) return;                  // 内部拖动排序，不当作导入
    dragDepth = 0;
    $('#dropmask').hidden = true;
    document.querySelectorAll('.tile.drop').forEach((x) => x.classList.remove('drop'));
    $('#modal').classList.remove('dropping');
    if (!e.dataTransfer || !e.dataTransfer.files || !e.dataTransfer.files.length) return;
    e.preventDefault();

    const files = Array.from(e.dataTransfer.files);

    // 编辑界面开着：拖进来的是图片就设为配图，不是图片就不当成导入 LoRA
    if (anyModalOpen()) {
      const at = fileDropAt, rep = fileReplaceAt;
      hideDropSlot();
      setEdHint(false);
      document.querySelectorAll('#ed-imgs .drop-target').forEach((x) => x.classList.remove('drop-target'));
      fileDropAt = null; fileReplaceAt = null;
      const img = files.find((f) => (f.type || '').startsWith('image/'));
      if (img && !$('#modal').hidden) return uploadImages([img], { at, replace: rep });
      if (img) return toast(t('这张卡片不放图片，图片请加在小卡片上'), true);
      return toast(t('编辑界面里只能拖图片进来；导入 LoRA 请在卡片区拖放'), true);
    }

    const dir = dropTargetDir(e);
    await uploadFiles(files, dir);
  });

  /* 小卡片编辑 */
  $('#ed-close').addEventListener('click', closeChild);
  $('#ed-save').addEventListener('click', saveChild);
  $('#ed-del').addEventListener('click', () => {
    if (!editingChild || !editingChild.childId) return closeChild();
    if (!confirm(t('删除这一条？'))) return;
    const c = lib.cards.find((x) => x.id === editingChild.cardId);
    c.children = c.children.filter((x) => x.id !== editingChild.childId);
    sel = sel.filter((k) => k !== editingChild.cardId + '|' + editingChild.childId);
    touch(); closeChild(); render();
  });
  $('#ed-copy').addEventListener('click', () => copyText($('#ed-body').value));

  $('#ed-format').addEventListener('click', () => {
    const ta = $('#ed-body');
    const btn = $('#ed-format');

    if (btn.dataset.undo === '1') {           // 再点一次 = 撤销
      ta.value = btn.dataset.before || '';
      try {
        const pos = JSON.parse(btn.dataset.selpos || 'null');
        if (pos) ta.setSelectionRange(pos[0], pos[1]);
      } catch (_) {}
      btn.dataset.undo = '';
      btn.dataset.before = '';
      btn.dataset.selpos = '';
      btn.textContent = '格式化';
      renderEditorHl();          // 程序改 value 不会触发 input，得手动刷新高亮层
      toast(t('已撤销'));
      return;
    }

    // 有选区就只格式化选区（比如一段纯标签，绕开旁边的说明文字）
    const s0 = ta.selectionStart;
    const s1 = ta.selectionEnd;
    const picked = s1 > s0 ? ta.value.slice(s0, s1) : '';
    const partial = !!picked.trim();

    const src = partial ? picked : ta.value;
    const res = formatPrompt(src);

    if (partial) {
      if (res.text === picked) return toast(t('选中的这段已经规整了'));
      const nv = ta.value.slice(0, s0) + res.text + ta.value.slice(s1);
      btn.dataset.before = ta.value;
      btn.dataset.selpos = JSON.stringify([s0, s1]);
      btn.dataset.undo = '1';
      btn.textContent = '撤销';
      ta.value = nv;
      ta.focus();
      ta.setSelectionRange(s0, s0 + res.text.length);
      renderEditorHl();
    } else {
      if (res.text === ta.value) return toast(t('已经是规整的了'));
      btn.dataset.before = ta.value;
      btn.dataset.selpos = '';
      btn.dataset.undo = '1';
      btn.textContent = '撤销';
      ta.value = res.text;
      renderEditorHl();
    }

    const bits = [];
    if (res.stats.punct) bits.push(t('全角标点 ') + res.stats.punct);
    if (res.stats.newline) bits.push(t('换行 ') + res.stats.newline);
    if (res.stats.space) bits.push(t('多余空格 ') + res.stats.space);
    if (res.stats.comma) bits.push(t('逗号 ') + res.stats.comma);
    const head = partial ? t('已格式化选中 ') + picked.length + t(' 字符：') : t('已格式化：');
    toast(head + (bits.join(' · ') || t('微调')));
  });

  $('#ed-body').addEventListener('input', () => {
    const btn = $('#ed-format');
    if (btn.dataset.undo === '1') { btn.dataset.undo = ''; btn.textContent = '格式化'; }
  });
  $('#ed-img').addEventListener('click', () => $('#file').click());
  $('#file').addEventListener('change', (e) => {
    const files = e.target.files;
    if (pickReplaceAt !== null) {
      uploadImages(files, { replace: pickReplaceAt });
      pickReplaceAt = null;
    } else {
      uploadImages(files);
    }
    e.target.value = '';
  });
  $('#file-lora').addEventListener('change', async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length) await uploadFiles(files, importDir);
  });
  document.addEventListener('click', (e) => {
    if (e.target.closest('#btn-clean-missing')) cleanMissingRefs();
  });

  bindImgDrag();

  $('#pv-body').addEventListener('dblclick', (e) => {
    const img = e.target.closest('img');
    if (img) openImageByUrl(img.getAttribute('src'));
  });

  $('#ed-title').addEventListener('input', updateSaveState);
  $('#ed-body').addEventListener('input', updateSaveState);
  $('#ed-body').addEventListener('input', renderEditorHl);
  $('#ed-body').addEventListener('scroll', () => {
    const box = $('#ed-hl');
    if (box) box.scrollTop = $('#ed-body').scrollTop;
  });

  $('#ed-imgs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-rm-img]');
    if (!b) return;
    const i = Number(b.dataset.rmImg);
    if (Number.isFinite(i)) { edImgs.splice(i, 1); setThumbs(edImgs); }
  });
  $('#ed-body').addEventListener('paste', (e) => {
    const item = Array.from(e.clipboardData.items).find((i) => i.type.startsWith('image/'));
    if (item) { e.preventDefault(); uploadImages([item.getAsFile()]); }
  });
  $('#ed-body').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing) return;
    if (e.shiftKey) {                  // 回车 = 换行（当笔记写）；Shift+回车 = 保存
      e.preventDefault();
      saveChild();
    }
  });
  $('#ed-title').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); $('#ed-body').focus(); }
  });
  $('#cd-title').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); saveCard(); }
  });

  /* 大卡片编辑 */
  $('#cd-close').addEventListener('click', closeCard);
  $('#cd-save').addEventListener('click', saveCard);
  $('#cd-del').addEventListener('click', () => {
    if (!editingCard || !editingCard.cardId) return closeCard();
    if (!confirm(t('删除这张卡？里面的提示词会一起删掉（磁盘上的 LoRA 文件不动）。'))) return;
    lib.cards = lib.cards.filter((x) => x.id !== editingCard.cardId);
    sel = sel.filter((k) => k.split('|')[0] !== editingCard.cardId);
    touch(); closeCard(); render();
  });

  /* 批量移动 */
  $('#mv-close').addEventListener('click', () => ($('#modal-move').hidden = true));
  $('#mv-ok').addEventListener('click', doMove);

  $('#modal-preview').addEventListener('mousedown', (e) => {
    if (e.target.classList && e.target.classList.contains('modal')) e.preventDefault();
  });

  // 点背景不再关闭：编辑时很容易手滑点到框外，一关内容就没了。只用 ✕ / Esc 关闭。

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!$('#modal-tags').hidden) return closeTagPick(true);
      if (!$('#modal-preview').hidden) return closePreview();
      if (!$('#menu').hidden) return hideMenu();
      if (!$('#modal').hidden) return closeChild();
      if (!$('#modal-card').hidden) return closeCard();
      if (!$('#modal-move').hidden) return ($('#modal-move').hidden = true);
      if (sel.length) { sel = []; renderMain(); renderSel(); return; }
      if ($('#search').value) { $('#search').value = ''; renderMain(); return; }
    }
    // 大卡片编辑里的单行输入框：直接回车就保存（文本域仍留给换行）
    if (e.key === 'Enter' && !e.shiftKey && !e.defaultPrevented && !$('#modal-card').hidden) {
      const el = e.target;
      if (el && el.tagName === 'INPUT' && $('#modal-card').contains(el)) {
        e.preventDefault();
        saveCard();
        return;
      }
    }

    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      if (!$('#modal').hidden && $('#modal-tags').hidden) { e.preventDefault(); saveChild(); }
      else if (!$('#modal-card').hidden) { e.preventDefault(); saveCard(); }
    }
  });

  window.addEventListener('beforeunload', (e) => {
    if (!$('#modal-tags').hidden) closeTagPick(false);
    if (saveTimer) { save(); e.preventDefault(); e.returnValue = ''; }
  });
}

/* ---------------- 启动 ---------------- */
(async function boot() {
  const usp = new URLSearchParams(location.search);
  const qlang = usp.get('lang');
  if (qlang === 'en' || qlang === 'zh') setLang(qlang);
  applyStaticI18n();
  syncSettingsUI();
  const qp = usp.get('theme');
  if (qp && THEME_ORDER.includes(qp)) localStorage.setItem(THEME_KEY, qp);
  applyTheme(themeMode());
  try { await loadLib(); }
  catch (e) {
    document.body.innerHTML = '<div style="padding:40px;color:#e88">读取数据失败：' + esc(e.message) + '</div>';
    return;
  }
  try { restoreUiFromLib(); } catch (e) { console.warn(e); }
  loadTags();
  try { await loadTree(); }
  catch (e) {
    tree = { root: '', dirs: [], files: [] };
    toast(e.message, true);
    $('#empty').textContent = t('还没有设置 LoRA 目录 —— 点顶栏「⚙ 根目录」选一个 ComfyUI 的 models\\loras。');
    $('#empty').hidden = false;
  }
  if (!lib.root) lib.root = tree.root;
  const qpv = usp.get('preview');   // 调试用：?preview=卡片标题 直接开预览
  if (qpv) {
    const hit = lib.cards.find((c) => (c.title || '') === qpv);
    if (hit) setTimeout(() => openPreview(hit.id, null), 250);
  }
  const qsel = usp.get('q');          // 调试/收藏用：?q=关键词 直接带搜索
  if (qsel) $('#search').value = qsel;
  const qdir = usp.get('dir');
  if (qdir && (qdir === HIDDEN || qdir === TAG_PAGE || tree.dirs.some((d) => d.rel === qdir))) curDir = qdir;
  if (curDir !== HIDDEN && curDir !== TAG_PAGE) lastCardDir = curDir;

  bind();
  migrate();
  normalize();
  expandPath(curDir);
  render();
  history.replaceState({ dir: curDir }, '', '?dir=' + encodeURIComponent(curDir));
  scrollTop();
  if (curDir === TAG_PAGE) setTimeout(() => { const q = $('#tp-q'); if (q) q.focus(); }, 60);
  if (lib.savedAt) $('#saved').textContent = t('已保存 ') + lib.savedAt.slice(11, 19);
  refreshMissing();
})();
