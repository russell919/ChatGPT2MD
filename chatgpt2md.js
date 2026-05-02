// ==UserScript==
// @name         ChatGPT 对话一键/自动导出 Markdown（API简洁版：去思考代码+合并回答+标题降级）
// @namespace    https://chatgpt.com/
// @version      2.3.0
// @description  通过 ChatGPT 会话 API 导出当前对话为 Markdown，仅保留正文、代码和正文中的链接；自动删除思考过程中的工具调用代码，合并被打断的 GPT 回复，并将消息正文标题整体降一级。
// @author       OpenAI
// @match        https://chatgpt.com/*
// @match        https://chat.openai.com/*
// @run-at       document-idle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_addStyle
// ==/UserScript==

(function () {
  'use strict';

  /******************************************************************
   * 配置
   ******************************************************************/
  const KEY = {
    autoSave: 'cgpt_md_auto_save_v23',
    lastSigPrefix: 'cgpt_md_last_sig_v23_',
    deviceId: 'cgpt_md_device_id_v23'
  };

  const SELECTORS = {
    stopButtons: [
      'button[aria-label*="Stop"]',
      'button[aria-label*="停止"]',
      'button[data-testid*="stop"]'
    ]
  };

  const TOOL_ROOT_KEYS = new Set([
    'search_query', 'open', 'click', 'find', 'screenshot', 'image_query', 'product_query',
    'user_location_query', 'sports', 'finance', 'weather', 'calculator', 'time',
    'queries', 'source_filter', 'file_type_filter', 'time_frame_filter', 'intent',
    'pointers', 'start_date', 'end_date',
    'query', 'tags', 'max_results', 'next_page_token',
    'message_ids', 'label_names', 'add_label_names', 'remove_label_names', 'create_missing_labels',
    'to', 'subject', 'body', 'cc', 'bcc', 'reply_message_id',
    'prompt', 'title', 'schedule', 'dtstart_offset_json', 'jawbone_id',
    'time_min', 'time_max', 'timezone_str', 'calendar_id',
    'event_id', 'response_status', 'reason', 'notify',
    'attendees', 'start_time', 'end_time', 'description',
    'setting_name', 'setting_value'
  ]);

  const TOOL_META_KEYS = new Set([
    'response_length', 'domains', 'q', 'recency',
    'ref_id', 'lineno', 'id', 'pattern', 'pageno',
    'ticker', 'type', 'market',
    'location', 'start', 'duration',
    'expression', 'prefix', 'suffix',
    'utc_offset',
    'tool', 'fn', 'league', 'team', 'opponent', 'date_from', 'date_to', 'num_games', 'locale',
    'display_description', 'is_enabled',
    'use_default', 'overrides',
    'visibility', 'transparency', 'event_type',
    'auto_decline_mode', 'decline_message', 'chat_status', 'add_google_meet'
  ]);

  const state = {
    panel: null,
    autoTimer: null,
    lastUrl: location.href,
    observer: null
  };

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  /******************************************************************
   * 基础工具
   ******************************************************************/
  function getCfg() {
    return {
      autoSave: Boolean(GM_getValue(KEY.autoSave, false))
    };
  }

  function setCfg(name, value) {
    GM_setValue(name, value);
    syncPanel();
  }

  function sanitizeFilename(name) {
    return String(name || 'ChatGPT_Conversation')
      .replace(/[\\/:*?"<>|]+/g, '_')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120) || 'ChatGPT_Conversation';
  }

  function yamlQuote(str) {
    return '"' + String(str ?? '')
      .replace(/\\/g, '\\\\')
      .replace(/"/g, '\\"')
      .replace(/\n/g, '\\n') + '"';
  }

  function cleanCompactText(str) {
    return String(str || '')
      .replace(/\u00A0/g, ' ')
      .replace(/\u200B/g, '')
      .replace(/\r/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function cleanupMarkdown(md) {
    return String(md || '')
      .replace(/\u00A0/g, ' ')
      .replace(/\u200B/g, '')
      .replace(/\r/g, '')
      .replace(/【\d+†[^】]+】/g, '')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function hashString(str) {
    let h = 5381;
    for (let i = 0; i < str.length; i++) {
      h = ((h << 5) + h) ^ str.charCodeAt(i);
    }
    return (h >>> 0).toString(16);
  }

  function getTimestampForFilename() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return [
      d.getFullYear(),
      pad(d.getMonth() + 1),
      pad(d.getDate())
    ].join('-') + '_' + [
      pad(d.getHours()),
      pad(d.getMinutes()),
      pad(d.getSeconds())
    ].join('-');
  }

  function isConversationPage() {
    return /\/c\/[a-z0-9-]+/i.test(location.pathname);
  }

  function getConversationId() {
    const m = location.pathname.match(/\/c\/([a-z0-9-]+)/i);
    return m ? m[1] : '';
  }

  function getConversationTitleFallback() {
    const h1 = $('main h1');
    if (h1 && h1.textContent.trim()) return h1.textContent.trim();

    const t = document.title
      .replace(/\s*-\s*ChatGPT.*$/i, '')
      .replace(/\s*\|\s*ChatGPT.*$/i, '')
      .trim();

    return t || 'ChatGPT Conversation';
  }

  function buildFilename(title, conversationId) {
    const cleanTitle = sanitizeFilename(title || getConversationTitleFallback());
    const shortId = (conversationId || getConversationId() || 'no-id').slice(0, 8);
    const ts = getTimestampForFilename();
    return `${cleanTitle}_${shortId}_${ts}.md`;
  }

  function downloadText(filename, text) {
    const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function notify(msg, type = 'info') {
    const existing = $('#cgpt-md-exporter-toast');
    if (existing) existing.remove();

    const toast = document.createElement('div');
    toast.id = 'cgpt-md-exporter-toast';
    toast.className = `cgpt-md-toast ${type}`;
    toast.textContent = msg;
    document.body.appendChild(toast);

    requestAnimationFrame(() => toast.classList.add('show'));
    setTimeout(() => {
      toast.classList.remove('show');
      setTimeout(() => toast.remove(), 220);
    }, 2600);
  }

  function isProbablyStreaming() {
    for (const sel of SELECTORS.stopButtons) {
      if ($(sel)) return true;
    }
    return $$('button').some((btn) => {
      const txt = `${btn.textContent || ''} ${btn.getAttribute('aria-label') || ''}`.trim();
      return /stop generating|stop streaming|停止生成|停止输出|停止回答/i.test(txt);
    });
  }

  function generateUuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
      const r = (Math.random() * 16) | 0;
      const v = c === 'x' ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  }

  function getDeviceId() {
    const existing = GM_getValue(KEY.deviceId, '');
    if (existing) return existing;

    const localCandidates = [
      localStorage.getItem('oai-did'),
      localStorage.getItem('oai/device_id'),
      localStorage.getItem('oai-device-id')
    ].filter(Boolean);

    const did = localCandidates[0] || generateUuid();
    GM_setValue(KEY.deviceId, did);
    return did;
  }

  /******************************************************************
   * 识别并删除思考过程中的工具调用代码
   ******************************************************************/
  function stripOuterCodeFence(text) {
    const s = String(text || '').trim();
    const m = s.match(/^```(?:json|javascript|js|text|txt)?\s*([\s\S]*?)\s*```$/i);
    return m ? m[1].trim() : s;
  }

  function tryParseJson(text) {
    const inner = stripOuterCodeFence(text);
    if (!/^[\[{]/.test(inner)) return null;
    try {
      return JSON.parse(inner);
    } catch {
      return null;
    }
  }

  function isPlainObject(obj) {
    return !!obj && typeof obj === 'object' && !Array.isArray(obj);
  }

  function isLikelyToolInvocationObject(obj) {
    if (!isPlainObject(obj)) return false;
    const keys = Object.keys(obj);
    if (!keys.length) return false;

    const toolKeys = keys.filter((k) => TOOL_ROOT_KEYS.has(k));
    const otherKeys = keys.filter((k) => !TOOL_ROOT_KEYS.has(k) && !TOOL_META_KEYS.has(k));

    if (toolKeys.length === 0) return false;
    if (otherKeys.length === 0) return true;

    return false;
  }

  function isLikelyThoughtToolCode(text) {
    const raw = String(text || '').trim();
    if (!raw) return false;

    const inner = stripOuterCodeFence(raw);

    if (/^\{\s*"(search_query|open|click|find|screenshot|image_query|product_query|user_location_query|sports|finance|weather|calculator|time|queries|pointers|message_ids|query|prompt|title|schedule|setting_name|event_id)"\s*:/.test(inner)) {
      const parsed = tryParseJson(raw);
      return isLikelyToolInvocationObject(parsed);
    }

    const parsed = tryParseJson(raw);
    return isLikelyToolInvocationObject(parsed);
  }

  function isLikelyThoughtMessage(message, text) {
    const cleaned = cleanupMarkdown(text);
    if (!cleaned) return true;

    if (isLikelyThoughtToolCode(cleaned)) return true;

    const metadata = message && message.metadata ? message.metadata : {};
    const modelSlug = String(metadata.model_slug || metadata.default_model_slug || '');
    const recipient = String(metadata.recipient || metadata.command || '');

    if (/search_query|web\.run|file_search|open|click|find|screenshot/i.test(recipient)) {
      return true;
    }

    if (isLikelyThoughtToolCode(modelSlug)) {
      return true;
    }

    return false;
  }

  /******************************************************************
   * 标题降级
   ******************************************************************/
  function demoteMarkdownHeadings(text, shift = 1) {
    const lines = String(text || '').replace(/\r/g, '').split('\n');
    const out = [];
    let inFence = false;

    for (const line of lines) {
      if (/^\s*```/.test(line)) {
        inFence = !inFence;
        out.push(line);
        continue;
      }

      if (!inFence) {
        const m = line.match(/^(\s{0,3})(#{1,6})([ \t]+.*)$/);
        if (m) {
          const indent = m[1];
          const hashes = m[2];
          const rest = m[3];
          const newLevel = Math.min(6, hashes.length + shift);
          out.push(indent + '#'.repeat(newLevel) + rest);
          continue;
        }
      }

      out.push(line);
    }

    return out.join('\n');
  }

  /******************************************************************
   * UI
   ******************************************************************/
  function addStyles() {
    GM_addStyle(`
      #cgpt-md-exporter-panel {
        position: fixed;
        right: 18px;
        bottom: 18px;
        z-index: 2147483647;
        display: flex;
        gap: 8px;
        align-items: center;
        flex-wrap: wrap;
        max-width: min(92vw, 720px);
        padding: 10px;
        border-radius: 16px;
        background: rgba(18,18,20,.88);
        backdrop-filter: blur(10px);
        box-shadow: 0 10px 30px rgba(0,0,0,.25);
        border: 1px solid rgba(255,255,255,.10);
      }
      #cgpt-md-exporter-panel button {
        border: 0;
        outline: none;
        border-radius: 999px;
        padding: 8px 12px;
        cursor: pointer;
        font-size: 13px;
        line-height: 1;
        color: #fff;
        background: rgba(255,255,255,.12);
        transition: transform .15s ease, background .15s ease, opacity .15s ease;
      }
      #cgpt-md-exporter-panel button:hover {
        transform: translateY(-1px);
        background: rgba(255,255,255,.18);
      }
      #cgpt-md-exporter-panel .primary {
        background: #10a37f;
      }
      #cgpt-md-exporter-panel .primary:hover {
        background: #14926f;
      }
      #cgpt-md-exporter-toast {
        position: fixed;
        left: 50%;
        bottom: 90px;
        transform: translateX(-50%) translateY(12px);
        z-index: 2147483647;
        background: rgba(18,18,20,.94);
        color: #fff;
        padding: 10px 14px;
        border-radius: 12px;
        border: 1px solid rgba(255,255,255,.10);
        box-shadow: 0 10px 30px rgba(0,0,0,.25);
        font-size: 13px;
        opacity: 0;
        transition: all .2s ease;
        max-width: 80vw;
        word-break: break-word;
      }
      #cgpt-md-exporter-toast.show {
        opacity: 1;
        transform: translateX(-50%) translateY(0);
      }
      #cgpt-md-exporter-toast.error { background: rgba(120, 32, 32, .95); }
      #cgpt-md-exporter-toast.success { background: rgba(24, 90, 62, .95); }
    `);
  }

  function ensurePanel() {
    if (state.panel && state.panel.isConnected) return state.panel;

    const panel = document.createElement('div');
    panel.id = 'cgpt-md-exporter-panel';
    panel.innerHTML = `
      <button class="primary" data-act="export">导出 MD</button>
      <button data-act="auto"></button>
    `;

    panel.addEventListener('click', async (ev) => {
      const btn = ev.target.closest('button');
      if (!btn) return;
      const act = btn.dataset.act;

      try {
        if (act === 'export') {
          btn.disabled = true;
          btn.textContent = '导出中...';
          await exportCurrentConversation({ manual: true });
          btn.disabled = false;
          btn.textContent = '导出 MD';
        } else if (act === 'auto') {
          const next = !getCfg().autoSave;
          setCfg(KEY.autoSave, next);
          notify(`自动保存已${next ? '开启' : '关闭'}`, 'success');
        }
      } catch (err) {
        console.error(err);
        notify(`操作失败：${err.message || err}`, 'error');
        syncPanel();
      }
    });

    document.body.appendChild(panel);
    state.panel = panel;
    syncPanel();
    return panel;
  }

  function syncPanel() {
    const panel = ensurePanel();
    const cfg = getCfg();

    panel.style.display = isConversationPage() ? 'flex' : 'none';

    const autoBtn = $('button[data-act="auto"]', panel);
    if (autoBtn) autoBtn.textContent = `自动保存：${cfg.autoSave ? '开' : '关'}`;
  }

  function registerMenus() {
    if (typeof GM_registerMenuCommand !== 'function') return;

    GM_registerMenuCommand('导出当前会话为 Markdown', () => {
      exportCurrentConversation({ manual: true }).catch((err) => {
        console.error(err);
        notify(`导出失败：${err.message || err}`, 'error');
      });
    });

    GM_registerMenuCommand('切换自动保存', () => {
      const next = !getCfg().autoSave;
      setCfg(KEY.autoSave, next);
      notify(`自动保存已${next ? '开启' : '关闭'}`, 'success');
    });
  }

  function bindHotkeys() {
    document.addEventListener('keydown', (ev) => {
      if ((ev.ctrlKey || ev.metaKey) && ev.altKey && ev.key.toLowerCase() === 's') {
        ev.preventDefault();
        exportCurrentConversation({ manual: true }).catch((err) => {
          console.error(err);
          notify(`导出失败：${err.message || err}`, 'error');
        });
      }

      if ((ev.ctrlKey || ev.metaKey) && ev.altKey && ev.key.toLowerCase() === 'a') {
        ev.preventDefault();
        const next = !getCfg().autoSave;
        setCfg(KEY.autoSave, next);
        notify(`自动保存已${next ? '开启' : '关闭'}`, 'success');
      }
    });
  }

  /******************************************************************
   * API
   ******************************************************************/
  async function getAccessToken() {
    const resp = await fetch('/api/auth/session', {
      method: 'GET',
      credentials: 'include',
      cache: 'no-store'
    });

    if (!resp.ok) {
      throw new Error(`获取会话凭证失败（${resp.status}）`);
    }

    const data = await resp.json().catch(() => ({}));
    return data.accessToken || data.access_token || '';
  }

  async function fetchConversation(conversationId) {
    const token = await getAccessToken();
    const headers = {
      accept: 'application/json',
      'content-type': 'application/json',
      'oai-device-id': getDeviceId()
    };

    if (token) {
      headers.authorization = `Bearer ${token}`;
    }

    const resp = await fetch(`/backend-api/conversation/${conversationId}`, {
      method: 'GET',
      credentials: 'include',
      headers
    });

    if (!resp.ok) {
      throw new Error(`读取会话失败（${resp.status}）`);
    }

    return await resp.json();
  }

  /******************************************************************
   * 内容解析
   ******************************************************************/
  function partToMarkdown(part) {
    if (part == null) return '';

    if (typeof part === 'string') {
      return cleanupMarkdown(part);
    }

    if (Array.isArray(part)) {
      return cleanupMarkdown(
        part.map((x) => partToMarkdown(x)).filter(Boolean).join('\n\n')
      );
    }

    if (typeof part === 'object') {
      if (typeof part.text === 'string') {
        return cleanupMarkdown(part.text);
      }

      if (typeof part.content === 'string') {
        return cleanupMarkdown(part.content);
      }

      if (part.content && (typeof part.content === 'object' || Array.isArray(part.content))) {
        return cleanupMarkdown(partToMarkdown(part.content));
      }

      if (Array.isArray(part.parts)) {
        return cleanupMarkdown(
          part.parts.map((x) => partToMarkdown(x)).filter(Boolean).join('\n\n')
        );
      }

      return '';
    }

    return '';
  }

  function contentToMarkdown(content) {
    if (content == null) return '';

    if (typeof content === 'string') {
      return cleanupMarkdown(content);
    }

    if (Array.isArray(content)) {
      return cleanupMarkdown(
        content.map((x) => contentToMarkdown(x)).filter(Boolean).join('\n\n')
      );
    }

    if (typeof content === 'object') {
      if (Array.isArray(content.parts)) {
        return cleanupMarkdown(
          content.parts.map((part) => partToMarkdown(part)).filter(Boolean).join('\n\n')
        );
      }

      if (typeof content.text === 'string') {
        return cleanupMarkdown(content.text);
      }

      if (Array.isArray(content.text)) {
        return cleanupMarkdown(
          content.text.map((x) => partToMarkdown(x)).filter(Boolean).join('\n\n')
        );
      }

      if (content.result) {
        return cleanupMarkdown(contentToMarkdown(content.result));
      }

      if (content.answer) {
        return cleanupMarkdown(contentToMarkdown(content.answer));
      }

      if (content.summary) {
        return cleanupMarkdown(contentToMarkdown(content.summary));
      }

      if (Array.isArray(content.items)) {
        return cleanupMarkdown(
          content.items.map((x) => partToMarkdown(x)).filter(Boolean).join('\n\n')
        );
      }
    }

    return '';
  }

  function composeMessageMarkdown(message) {
    const body = contentToMarkdown(message.content);
    return cleanupMarkdown(body);
  }

  function mergeAdjacentTurns(messages) {
    const merged = [];

    for (const item of messages) {
      const text = cleanupMarkdown(item.text);
      if (!text) continue;

      const last = merged[merged.length - 1];
      if (last && last.role === item.role) {
        if (last.text === text) continue;
        last.text = cleanupMarkdown(last.text + '\n\n' + text);
        continue;
      }

      merged.push({
        role: item.role,
        text
      });
    }

    return merged;
  }

  function parseConversationPayload(payload) {
    const mapping = payload && payload.mapping ? payload.mapping : {};
    const items = [];
    let seq = 0;

    for (const node of Object.values(mapping)) {
      const message = node && node.message;
      if (!message) continue;

      const role = message.author && message.author.role ? message.author.role : '';
      if (!['user', 'assistant'].includes(role)) continue;

      if (message.metadata && message.metadata.is_visually_hidden_from_conversation) {
        continue;
      }

      const text = composeMessageMarkdown(message);
      if (!text) continue;

      if (role === 'assistant' && isLikelyThoughtMessage(message, text)) {
        continue;
      }

      items.push({
        role,
        text,
        create_time: typeof message.create_time === 'number' ? message.create_time : Number.MAX_SAFE_INTEGER,
        seq: seq++
      });
    }

    items.sort((a, b) => {
      if (a.create_time !== b.create_time) return a.create_time - b.create_time;
      return a.seq - b.seq;
    });

    const deduped = [];
    for (const item of items) {
      const prev = deduped[deduped.length - 1];
      if (prev && prev.role === item.role && prev.text === item.text) continue;
      deduped.push(item);
    }

    return mergeAdjacentTurns(deduped);
  }

  function buildMarkdownDocument(payload, messages) {
    const title = payload && payload.title ? payload.title : getConversationTitleFallback();
    const conversationId = getConversationId();
    const exportedAt = new Date().toISOString();

    const lines = [
      '---',
      `title: ${yamlQuote(title)}`,
      `conversation_id: ${yamlQuote(conversationId)}`,
      `url: ${yamlQuote(location.href)}`,
      `exported_at: ${yamlQuote(exportedAt)}`,
      `exporter: ${yamlQuote('Tampermonkey ChatGPT API Markdown Exporter')}`,
      '---',
      '',
      `# ${title}`,
      '',
      `> 导出时间：${exportedAt}`,
      '',
      `> 原始页面：${location.href}`,
      ''
    ];

    messages.forEach((msg, idx) => {
      lines.push(`## ${msg.role === 'user' ? 'User' : 'Assistant'}`);
      lines.push('');
      lines.push(demoteMarkdownHeadings(msg.text || '_[空内容]_', 1));
      lines.push('');

      if (idx !== messages.length - 1) {
        lines.push('---');
        lines.push('');
      }
    });

    return cleanupMarkdown(lines.join('\n')) + '\n';
  }

  /******************************************************************
   * 导出逻辑
   ******************************************************************/
  async function exportCurrentConversation({ manual = false } = {}) {
    if (!isConversationPage()) {
      notify('请先打开一个具体会话页面，再导出。', 'error');
      return;
    }

    const conversationId = getConversationId();
    if (!conversationId) {
      notify('未识别到会话 ID。', 'error');
      return;
    }

    const payload = await fetchConversation(conversationId);
    const messages = parseConversationPayload(payload);

    if (!messages.length) {
      notify('没有找到可导出的对话内容。', 'error');
      return;
    }

    const markdown = buildMarkdownDocument(payload, messages);
    const sigKey = KEY.lastSigPrefix + conversationId;
    const sig = hashString(markdown);
    const lastSig = GM_getValue(sigKey, '');

    if (!manual && sig === lastSig) {
      return;
    }

    const filename = buildFilename(payload.title || getConversationTitleFallback(), conversationId);
    downloadText(filename, markdown);
    GM_setValue(sigKey, sig);

    notify(`已导出：${filename}`, 'success');
  }

  function scheduleAutoSave(delay = 5000) {
    if (!getCfg().autoSave) return;
    if (!isConversationPage()) return;

    clearTimeout(state.autoTimer);
    state.autoTimer = setTimeout(async () => {
      try {
        if (isProbablyStreaming()) {
          scheduleAutoSave(2500);
          return;
        }
        await exportCurrentConversation({ manual: false });
      } catch (err) {
        console.error(err);
      }
    }, delay);
  }

  /******************************************************************
   * SPA 监听
   ******************************************************************/
  function startObservers() {
    if (state.observer) return;

    state.observer = new MutationObserver(() => {
      ensurePanel();
      syncPanel();
      scheduleAutoSave(5000);
    });

    state.observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      characterData: true
    });

    setInterval(() => {
      if (location.href !== state.lastUrl) {
        state.lastUrl = location.href;
        ensurePanel();
        syncPanel();
        scheduleAutoSave(1600);
      }
    }, 1000);
  }

  /******************************************************************
   * 初始化
   ******************************************************************/
  function init() {
    addStyles();
    ensurePanel();
    registerMenus();
    bindHotkeys();
    startObservers();
    syncPanel();
  }

  init();
})();