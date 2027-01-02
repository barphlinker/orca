package expo.modules.orcamobilewebshell

import android.webkit.WebView
import androidx.webkit.ScriptHandler
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature

internal const val MOBILE_WEB_SHELL_SELECTION_BRIDGE_OBJECT = "__orcaLocalSelectionBridge"
internal const val MOBILE_WEB_SHELL_SELECTION_QUOTE_PATH = "/orca-selection-quote.js"

/**
 * Enables in-place free text selection in assistant replies inside Android WebView,
 * coordinates deduplicated "Ask aside / Reply / Copy" menus (Android ActionMode + bottom bar),
 * extracts reply ID & reply prose for sidebar Q&A, and preserves links, KaTeX, code scroll, and Fork.
 */
internal val MOBILE_WEB_SHELL_SELECTION_QUOTE_SCRIPT = """
(function () {
  if (globalThis.__orcaLocalSelectionQuoteInstalled) return;
  globalThis.__orcaLocalSelectionQuoteInstalled = true;

  var QUOTE_SOURCE_SEL = '[data-native-chat-quote-source]';
  var BRIDGE_NAME = '$MOBILE_WEB_SHELL_SELECTION_BRIDGE_OBJECT';
  var PROMPT_EDITOR_SEL = '[data-native-chat-prompt-editor="true"]';
  var COMPOSER_SEL = '[data-testid="native-chat-composer"]';
  var QUEUED_EDITOR_SEL = '[data-testid="queued-card-editor"]';
  var QUOTE_TAB_SEL = '[data-testid="selection-quote-tab"]';
  var PR73963_REPLY_SEL = '[data-testid="selection-quote-reply"]';
  var PR73963_QUOTE_SEL = '[data-testid="selection-quote-quote"]';
  var PR73963_COPY_SEL = '[data-testid="selection-quote-copy"]';
  var INTERACTIVE_SEL = 'button,[role="button"],input,textarea,[contenteditable="true"],summary,[data-orca-local-selection-ui]';
  var SKIP_SERIALIZE_SEL = '[data-native-chat-secret],button,[role="button"],input,textarea,script,style,svg,[hidden],.sr-only,.select-none';
  var LINE_TAGS = { DIV: 1, P: 1, LI: 1, TR: 1, H1: 1, H2: 1, H3: 1, H4: 1, H5: 1, H6: 1, BLOCKQUOTE: 1, PRE: 1 };
  var MAX_REPLY_CONTEXT_CHARS = 10000;

  var lastStateJson = '';
  var lastValidSelection = null;
  var copiedFeedbackTimer = null;
  var copiedTextValue = null;
  var enhanceScheduled = false;

  function isZhHant(lang) {
    return /^zh[-_](hant|tw|hk|mo)/i.test(lang || '');
  }

  function isZh(lang) {
    return /^zh\b/i.test(lang || '');
  }

  function detectLang() {
    var htmlLang = (document.documentElement && document.documentElement.lang) || '';
    if (htmlLang && htmlLang.toLowerCase() !== 'en') return htmlLang;
    var navLang = (navigator && navigator.language) || '';
    var copyBtn = document.querySelector('[aria-label="复制消息"],[aria-label="複製訊息"],[aria-label="更多操作"]');
    if (copyBtn) {
      var lbl = copyBtn.getAttribute('aria-label') || '';
      if (lbl.indexOf('複製') >= 0) return 'zh-Hant';
      return 'zh';
    }
    return navLang || htmlLang || 'en';
  }

  function getLabels() {
    var lang = detectLang();
    if (isZhHant(lang)) {
      return { lang: 'zh-Hant', copy: '複製', copied: '已複製', sideAsk: '側邊問', reply: '回覆' };
    }
    if (isZh(lang)) {
      return { lang: 'zh', copy: '复制', copied: '已复制', sideAsk: '侧边问', reply: '回复' };
    }
    return { lang: 'en', copy: 'Copy', copied: 'Copied', sideAsk: 'Ask aside', reply: 'Reply' };
  }

  function injectStyle() {
    if (!document.head && !document.documentElement) return;
    if (document.getElementById('orca-local-selection-quote-style')) return;
    var style = document.createElement('style');
    style.id = 'orca-local-selection-quote-style';
    style.textContent = [
      QUOTE_SOURCE_SEL + ',',
      QUOTE_SOURCE_SEL + ' div,',
      QUOTE_SOURCE_SEL + ' span,',
      QUOTE_SOURCE_SEL + ' p,',
      QUOTE_SOURCE_SEL + ' pre,',
      QUOTE_SOURCE_SEL + ' code,',
      QUOTE_SOURCE_SEL + ' li,',
      QUOTE_SOURCE_SEL + ' td,',
      QUOTE_SOURCE_SEL + ' th,',
      QUOTE_SOURCE_SEL + ' blockquote {',
      '  -webkit-user-select: text !important;',
      '  user-select: text !important;',
      '}',
      QUOTE_SOURCE_SEL + ' button,',
      QUOTE_SOURCE_SEL + ' [role="button"],',
      QUOTE_SOURCE_SEL + ' img,',
      QUOTE_SOURCE_SEL + ' svg {',
      '  -webkit-user-select: none !important;',
      '  user-select: none !important;',
      '}',
      '[data-orca-local-selection-ui="true"] {',
      '  -webkit-user-select: none !important;',
      '  user-select: none !important;',
      '}'
    ].join('\n');
    (document.head || document.documentElement).appendChild(style);
  }

  function isElementVisible(el) {
    if (!el || !el.isConnected) return false;
    var rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    var style = getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden';
  }

  function findEditableComposer() {
    var editors = document.querySelectorAll(PROMPT_EDITOR_SEL);
    for (var i = 0; i < editors.length; i++) {
      var ed = editors[i];
      if (ed.closest(QUEUED_EDITOR_SEL)) continue;
      if (ed.getAttribute('aria-readonly') === 'true') continue;
      if (ed.getAttribute('contenteditable') === 'false') continue;
      if (isElementVisible(ed)) return ed;
    }
    var composer = document.querySelector(COMPOSER_SEL);
    if (composer && isElementVisible(composer)) {
      var ta = composer.querySelector('textarea:not([readonly]):not([disabled])');
      if (ta && isElementVisible(ta)) return ta;
    }
    return null;
  }

  function findSelectTextModal(node) {
    var el = node instanceof Element ? node : (node && node.parentElement);
    if (!el) return null;
    var dialog = el.closest('[aria-modal="true"],[role="dialog"]');
    if (!dialog) return null;
    if (el.closest('input,textarea,[contenteditable="true"]')) return null;
    if (!dialog.querySelector('button,[role="button"]')) return null;
    return dialog;
  }

  function serializeElementProse(root) {
    if (!root) return '';
    try {
      var parts = [];
      var walkedMath = new WeakSet();
      function walk(node) {
        if (node.nodeType === 3) {
          var parent = node.parentElement;
          if (!parent || parent.closest(SKIP_SERIALIZE_SEL)) return;
          parts.push(node.data);
          return;
        }
        if (node.nodeType !== 1) return;
        if (node.matches && node.matches(SKIP_SERIALIZE_SEL)) return;
        var mathSource = node.getAttribute && node.getAttribute('data-math-source');
        if (mathSource !== null && mathSource !== undefined) {
          if (!walkedMath.has(node)) {
            walkedMath.add(node);
            parts.push(mathSource);
          }
          return;
        }
        if (node.tagName === 'BR') {
          parts.push('\n');
          return;
        }
        var isBlock = Boolean(LINE_TAGS[node.tagName]);
        var beforeLen = parts.length;
        for (var c = node.firstChild; c; c = c.nextSibling) {
          walk(c);
        }
        if (isBlock && parts.length > beforeLen) {
          var last = parts[parts.length - 1];
          if (last && last.charAt(last.length - 1) !== '\n') {
            parts.push('\n');
          }
        }
      }
      walk(root);
      var out = parts.join('').replace(/\n{3,}/g, '\n\n').trim();
      if (out.length > MAX_REPLY_CONTEXT_CHARS) {
        return out.slice(0, MAX_REPLY_CONTEXT_CHARS);
      }
      return out;
    } catch (_) {
      var fallback = (root.innerText || root.textContent || '').trim();
      return fallback.length > MAX_REPLY_CONTEXT_CHARS ? fallback.slice(0, MAX_REPLY_CONTEXT_CHARS) : fallback;
    }
  }

  function extractReplyId(source) {
    if (!source || !(source instanceof Element)) return '';
    var direct = source.getAttribute('data-native-chat-reply-id');
    if (direct) return direct;
    var row = source.closest('[data-testid^="chat-row:"]');
    if (row) {
      var testId = row.getAttribute('data-testid') || '';
      if (testId.indexOf('chat-row:') === 0) {
        return testId.slice('chat-row:'.length);
      }
    }
    return '';
  }

  function extractSelectedText(sel, range) {
    try {
      var common = range.commonAncestorContainer;
      var container = common instanceof Element ? common : common.parentElement;
      if (!container) return sel.toString().trim();
      var directFormula = container.closest('[data-math-source]');
      if (directFormula) {
        return (directFormula.getAttribute('data-math-source') || '').trim();
      }
      var hasSpecial = container.querySelector &&
        (container.querySelector('[data-math-source]') || container.querySelector('[data-native-chat-secret]'));
      if (!hasSpecial) {
        return sel.toString().trim();
      }
      var parts = [];
      var walkedMath = new WeakSet();
      function walk(node) {
        if (!range.intersectsNode(node)) return;
        if (node.nodeType === 3) {
          var parent = node.parentElement;
          if (!parent) return;
          if (parent.closest(SKIP_SERIALIZE_SEL)) return;
          var start = node === range.startContainer ? range.startOffset : 0;
          var end = node === range.endContainer ? range.endOffset : node.data.length;
          if (end > start) {
            parts.push(node.data.slice(start, end));
          }
          return;
        }
        if (node.nodeType !== 1) return;
        if (node.matches && node.matches(SKIP_SERIALIZE_SEL)) return;
        var mathSource = node.getAttribute && node.getAttribute('data-math-source');
        if (mathSource !== null && mathSource !== undefined) {
          if (!walkedMath.has(node)) {
            walkedMath.add(node);
            parts.push(mathSource);
          }
          return;
        }
        if (node.tagName === 'BR') {
          parts.push('\n');
          return;
        }
        var isBlock = Boolean(LINE_TAGS[node.tagName]);
        var beforeLen = parts.length;
        for (var c = node.firstChild; c; c = c.nextSibling) {
          walk(c);
        }
        if (isBlock && parts.length > beforeLen) {
          var last = parts[parts.length - 1];
          if (last && last.charAt(last.length - 1) !== '\n') {
            parts.push('\n');
          }
        }
      }
      walk(container);
      var joined = parts.join('').replace(/\n{3,}/g, '\n\n').trim();
      return joined || sel.toString().trim();
    } catch (_) {
      return (sel.toString() || '').trim();
    }
  }

  function getSelectionContext() {
    var sel = window.getSelection && window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount < 1) return null;
    var range = sel.getRangeAt(0);
    var startEl = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
    var endEl = range.endContainer instanceof Element ? range.endContainer : range.endContainer.parentElement;
    if (!startEl || !endEl) return null;
    if (startEl.closest('input,textarea,[contenteditable="true"],' + PROMPT_EDITOR_SEL)) return null;
    var source = startEl.closest(QUOTE_SOURCE_SEL);
    var modal = null;
    if (!source) {
      modal = findSelectTextModal(startEl);
      if (!modal || !modal.contains(endEl)) return null;
      source = modal;
    }
    var text = extractSelectedText(sel, range);
    if (!text) return null;
    return {
      text: text,
      source: source,
      modal: modal,
      replyId: modal ? '' : extractReplyId(source),
      replyText: serializeElementProse(source)
    };
  }

  function formatMarkdownQuote(text) {
    var lines = String(text).trim().split(/\r\n|[\r\n\u2028\u2029]/);
    return lines.map(function (line) {
      return line.trim() ? '> ' + line : '>';
    }).join('\n') + '\n\n';
  }

  function clearSelection() {
    try {
      var sel = window.getSelection && window.getSelection();
      if (sel) sel.removeAllRanges();
    } catch (_) {}
  }

  function moveCaretToEnd(composer) {
    if (!composer || !composer.isConnected) return;
    if (composer.tagName === 'TEXTAREA' || composer.tagName === 'INPUT') {
      var len = composer.value.length;
      try { composer.setSelectionRange(len, len); } catch (_) {}
      composer.scrollTop = composer.scrollHeight;
      return;
    }
    if (composer.isContentEditable) {
      try {
        var sel = window.getSelection();
        if (sel) {
          var range = document.createRange();
          range.selectNodeContents(composer);
          range.collapse(false);
          sel.removeAllRanges();
          sel.addRange(range);
        }
      } catch (_) {}
      composer.scrollTop = composer.scrollHeight;
    }
  }

  function readComposerText(composer) {
    if (!composer) return '';
    if (composer.tagName === 'TEXTAREA' || composer.tagName === 'INPUT') {
      return composer.value || '';
    }
    return (composer.innerText || composer.textContent || '').replace(/\u00a0/g, ' ');
  }

  function insertTextIntoComposerDirect(composer, textToAppend, shouldFocus) {
    if (!composer || !composer.isConnected) return false;
    var existing = readComposerText(composer);
    var prefix = existing.trim().length > 0 ? '\n\n' : '';
    var payload = prefix + textToAppend;

    if (composer.tagName === 'TEXTAREA' || composer.tagName === 'INPUT') {
      var proto = composer.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      var setter = Object.getOwnPropertyDescriptor(proto, 'value');
      var nextVal = existing.trimEnd() === '' ? textToAppend : existing.trimEnd() + '\n\n' + textToAppend;
      if (setter && setter.set) {
        setter.set.call(composer, nextVal);
      } else {
        composer.value = nextVal;
      }
      composer.dispatchEvent(new Event('input', { bubbles: true }));
      if (shouldFocus) {
        composer.focus();
        moveCaretToEnd(composer);
      }
      return true;
    }

    if (composer.isContentEditable) {
      var wasFocused = document.activeElement === composer;
      moveCaretToEnd(composer);
      var MAX_CHUNK = 24000;
      var inserted = false;
      for (var off = 0; off < payload.length; off += MAX_CHUNK) {
        var chunk = payload.slice(off, off + MAX_CHUNK);
        var dt = null;
        try {
          dt = new DataTransfer();
          dt.setData('text/plain', chunk);
        } catch (_) {}
        if (dt && typeof ClipboardEvent === 'function') {
          var evt = new ClipboardEvent('paste', {
            bubbles: true,
            cancelable: true,
            clipboardData: dt
          });
          composer.dispatchEvent(evt);
          inserted = true;
        } else {
          try {
            composer.focus();
            moveCaretToEnd(composer);
            document.execCommand('insertText', false, chunk);
            inserted = true;
          } catch (_) {}
        }
      }
      if (shouldFocus) {
        composer.focus();
        requestAnimationFrame(function () {
          composer.focus();
          moveCaretToEnd(composer);
        });
      } else if (!wasFocused && document.activeElement === composer) {
        composer.blur();
      }
      return inserted;
    }
    return false;
  }

  function closeModalIfOpen(modal) {
    if (!modal || !modal.isConnected) return;
    var buttons = modal.querySelectorAll('button,[role="button"]');
    for (var i = buttons.length - 1; i >= 0; i--) {
      var btn = buttons[i];
      if (btn.closest('[data-orca-local-selection-ui]')) continue;
      var label = (btn.getAttribute('aria-label') || '').toLowerCase();
      if (label === 'close' || label === '关闭' || label === '關閉' || btn.querySelector('svg')) {
        btn.click();
        return;
      }
    }
  }

  function performCopy(text) {
    if (!text) return;
    copiedTextValue = text;
    if (copiedFeedbackTimer) clearTimeout(copiedFeedbackTimer);
    copiedFeedbackTimer = setTimeout(function () {
      copiedTextValue = null;
      scheduleEnhanceUI();
    }, 1500);
    scheduleEnhanceUI();

    var prCopy = document.querySelector(PR73963_COPY_SEL);
    if (prCopy) {
      prCopy.click();
      return;
    }
    var bridge = globalThis[BRIDGE_NAME];
    if (bridge && typeof bridge.postMessage === 'function') {
      try {
        bridge.postMessage(JSON.stringify({ type: 'copy', text: text }));
        return;
      } catch (_) {}
    }
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text);
        return;
      }
    } catch (_) {}
    try {
      document.execCommand('copy');
    } catch (_) {}
  }

  function notifyHostFocusKeyboard() {
    var bridge = globalThis[BRIDGE_NAME];
    if (bridge && typeof bridge.postMessage === 'function') {
      try {
        bridge.postMessage(JSON.stringify({ type: 'focusKeyboard' }));
      } catch (_) {}
    }
  }

  function resolveActiveOrCachedSelection(fallback) {
    var ctx = getSelectionContext();
    if (ctx && ctx.text) return ctx;
    if (fallback && fallback.text) return fallback;
    if (lastValidSelection && (Date.now() - lastValidSelection.at) < 2500) {
      return {
        text: lastValidSelection.text,
        replyId: lastValidSelection.replyId || '',
        replyText: lastValidSelection.replyText || '',
        source: null,
        modal: lastValidSelection.modal && lastValidSelection.modal.isConnected ? lastValidSelection.modal : null
      };
    }
    return null;
  }

  function performSideAsk(fallback) {
    var ctx = resolveActiveOrCachedSelection(fallback);
    if (!ctx || !ctx.text) return false;
    var selectedText = ctx.text;
    var replyId = ctx.replyId || '';
    var replyText = ctx.replyText || '';
    var modal = ctx.modal;
    lastValidSelection = null;
    clearSelection();
    if (modal) {
      closeModalIfOpen(modal);
    }
    publishSelectionState();
    var bridge = globalThis[BRIDGE_NAME];
    if (bridge && typeof bridge.postMessage === 'function') {
      try {
        bridge.postMessage(JSON.stringify({
          type: 'sideAsk',
          text: selectedText,
          replyId: replyId,
          replyText: replyText
        }));
        return true;
      } catch (_) {}
    }
    return false;
  }

  function performReply(fallback) {
    var ctx = resolveActiveOrCachedSelection(fallback);
    if (!ctx || !ctx.text) return false;
    var selectedText = ctx.text;
    lastValidSelection = null;

    var prBtn = document.querySelector(PR73963_REPLY_SEL);
    if (prBtn && !ctx.modal) {
      prBtn.click();
      var ed = findEditableComposer();
      if (ed) {
        requestAnimationFrame(function () {
          ed.focus();
          moveCaretToEnd(ed);
        });
      }
      notifyHostFocusKeyboard();
      return true;
    }

    var legacyTab = !ctx.modal ? document.querySelector(QUOTE_TAB_SEL) : null;
    var legacyBtn = legacyTab ? legacyTab.querySelector('[role="button"]:not([data-orca-local-selection-ui])') : null;
    var composer = findEditableComposer();
    if (legacyBtn && !ctx.modal) {
      legacyBtn.click();
      clearSelection();
      requestAnimationFrame(function () {
        var liveComposer = findEditableComposer();
        if (liveComposer) {
          liveComposer.focus();
          moveCaretToEnd(liveComposer);
        }
      });
      notifyHostFocusKeyboard();
      publishSelectionState();
      return true;
    }

    var formatted = formatMarkdownQuote(selectedText);
    clearSelection();
    if (ctx.modal) {
      closeModalIfOpen(ctx.modal);
      setTimeout(function () {
        var targetComposer = findEditableComposer();
        if (targetComposer) {
          insertTextIntoComposerDirect(targetComposer, formatted, true);
          notifyHostFocusKeyboard();
        }
        publishSelectionState();
      }, 60);
      return true;
    }
    if (composer) {
      insertTextIntoComposerDirect(composer, formatted, true);
      notifyHostFocusKeyboard();
      publishSelectionState();
      return true;
    }
    return false;
  }

  function makePillButton(label, primary, onTap) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute('data-orca-local-selection-ui', 'true');
    btn.textContent = label;
    btn.style.cssText = [
      'appearance:none',
      'border:1px solid ' + (primary ? 'rgba(59,130,246,0.48)' : 'rgba(128,128,128,0.28)'),
      'background:' + (primary ? 'rgba(59,130,246,0.18)' : 'rgba(128,128,128,0.12)'),
      'color:inherit',
      'border-radius:999px',
      'padding:6px 12px',
      'min-height:32px',
      'font-size:13px',
      'font-weight:600',
      'line-height:18px',
      'cursor:pointer',
      'flex-shrink:0',
      'touch-action:manipulation'
    ].join(';');
    btn.addEventListener('mousedown', function (e) { e.preventDefault(); });
    btn.addEventListener('touchstart', function (e) { e.stopPropagation(); }, { passive: true });
    btn.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      onTap();
    });
    return btn;
  }

  function removeInjectedUi() {
    var nodes = document.querySelectorAll('[data-orca-local-selection-bar="true"]');
    for (var i = 0; i < nodes.length; i++) {
      nodes[i].remove();
    }
    var hiddenLegacy = document.querySelectorAll('[data-orca-local-hidden-legacy="true"]');
    for (var j = 0; j < hiddenLegacy.length; j++) {
      hiddenLegacy[j].style.display = '';
      hiddenLegacy[j].removeAttribute('data-orca-local-hidden-legacy');
    }
  }

  function enhanceSelectionUi() {
    enhanceScheduled = false;
    var ctx = getSelectionContext();
    if (!ctx) {
      removeInjectedUi();
      return;
    }
    var composer = findEditableComposer();
    var labels = getLabels();
    var captured = {
      text: ctx.text,
      replyId: ctx.replyId,
      replyText: ctx.replyText,
      modal: ctx.modal
    };

    // Case 1: Upgrade PR #73963 or legacy selection-quote-tab to deduplicated "侧边问 / 回复 / 复制".
    var legacyTab = !ctx.modal ? document.querySelector(QUOTE_TAB_SEL) : null;
    if (legacyTab && composer) {
      var prQuote = legacyTab.querySelector(PR73963_QUOTE_SEL);
      if (prQuote && prQuote.getAttribute('data-orca-local-hidden-legacy') !== 'true') {
        prQuote.style.display = 'none';
        prQuote.setAttribute('data-orca-local-hidden-legacy', 'true');
      }
      var hasPrReply = Boolean(legacyTab.querySelector(PR73963_REPLY_SEL));
      if (hasPrReply) {
        var existingSideBtn = legacyTab.querySelector('[data-orca-local-selection-bar="true"]');
        if (existingSideBtn) existingSideBtn.remove();
        var prReply = legacyTab.querySelector(PR73963_REPLY_SEL);
        if (prReply && prReply.parentElement) {
          var sideBtn = makePillButton(labels.sideAsk, true, function () { performSideAsk(captured); });
          sideBtn.setAttribute('data-orca-local-selection-bar', 'true');
          prReply.parentElement.insertBefore(sideBtn, prReply);
        }
        return;
      }

      var legacyInner = legacyTab.querySelector('[role="button"]:not([data-orca-local-selection-ui])');
      if (legacyInner && legacyInner.getAttribute('data-orca-local-hidden-legacy') !== 'true') {
        legacyInner.style.display = 'none';
        legacyInner.setAttribute('data-orca-local-hidden-legacy', 'true');
      }
      var existingBar = legacyTab.querySelector('[data-orca-local-selection-bar="true"]');
      if (existingBar) existingBar.remove();

      var bar = document.createElement('div');
      bar.setAttribute('data-orca-local-selection-ui', 'true');
      bar.setAttribute('data-orca-local-selection-bar', 'true');
      bar.style.cssText = [
        'display:flex',
        'flex-direction:row',
        'align-items:center',
        'gap:6px',
        'min-height:44px',
        'padding:4px 8px 4px 12px',
        'width:100%',
        'box-sizing:border-box'
      ].join(';');

      var preview = document.createElement('div');
      preview.setAttribute('data-orca-local-selection-ui', 'true');
      preview.textContent = ctx.text.replace(/\s+/g, ' ');
      preview.style.cssText = [
        'flex:1',
        'min-width:0',
        'overflow:hidden',
        'text-overflow:ellipsis',
        'white-space:nowrap',
        'font-size:13px',
        'opacity:0.72'
      ].join(';');
      bar.appendChild(preview);

      bar.appendChild(makePillButton(labels.sideAsk, true, function () { performSideAsk(captured); }));
      bar.appendChild(makePillButton(labels.reply, false, function () { performReply(captured); }));
      bar.appendChild(makePillButton(
        copiedTextValue === captured.text ? labels.copied : labels.copy,
        false,
        function () { performCopy(captured.text); }
      ));
      legacyTab.appendChild(bar);
      return;
    }

    // Case 2: Select text modal fallback (floating bar with "侧边问 / 回复 / 复制").
    if (ctx.modal && composer) {
      var existingModalBar = ctx.modal.querySelector('[data-orca-local-selection-bar="true"]');
      if (existingModalBar) existingModalBar.remove();
      var modalBar = document.createElement('div');
      modalBar.setAttribute('data-orca-local-selection-ui', 'true');
      modalBar.setAttribute('data-orca-local-selection-bar', 'true');
      modalBar.style.cssText = [
        'position:fixed',
        'left:16px',
        'right:16px',
        'bottom:24px',
        'z-index:2147483647',
        'display:flex',
        'flex-direction:row',
        'align-items:center',
        'justify-content:flex-end',
        'gap:8px',
        'padding:8px 12px',
        'border-radius:14px',
        'background:rgba(30,30,34,0.94)',
        'color:#f4f4f5',
        'box-shadow:0 8px 24px rgba(0,0,0,0.35)'
      ].join(';');
      modalBar.appendChild(makePillButton(labels.sideAsk, true, function () { performSideAsk(captured); }));
      modalBar.appendChild(makePillButton(labels.reply, false, function () { performReply(captured); }));
      modalBar.appendChild(makePillButton(
        copiedTextValue === captured.text ? labels.copied : labels.copy,
        false,
        function () { performCopy(captured.text); }
      ));
      ctx.modal.appendChild(modalBar);
      return;
    }

    removeInjectedUi();
  }

  function scheduleEnhanceUI() {
    if (enhanceScheduled) return;
    enhanceScheduled = true;
    requestAnimationFrame(enhanceSelectionUi);
  }

  function publishSelectionState() {
    var ctx = getSelectionContext();
    if (ctx && ctx.text) {
      lastValidSelection = {
        text: ctx.text,
        replyId: ctx.replyId,
        replyText: ctx.replyText,
        modal: ctx.modal,
        at: Date.now()
      };
    }
    var hasComposer = findEditableComposer() !== null;
    var labels = getLabels();
    var payload = JSON.stringify({
      type: 'selectionState',
      quotable: Boolean(ctx && hasComposer),
      lang: labels.lang
    });
    if (payload !== lastStateJson) {
      lastStateJson = payload;
      var bridge = globalThis[BRIDGE_NAME];
      if (bridge && typeof bridge.postMessage === 'function') {
        try { bridge.postMessage(payload); } catch (_) {}
      }
    }
    scheduleEnhanceUI();
  }

  globalThis.__orcaLocalSelectionAction = function (action) {
    if (action === 'sideAsk') {
      performSideAsk();
    } else if (action === 'reply') {
      performReply();
    }
  };

  function isProseTarget(target) {
    var el = target instanceof Element ? target : (target && target.parentElement);
    if (!el) return false;
    var source = el.closest(QUOTE_SOURCE_SEL);
    if (!source) return false;
    if (el.closest(INTERACTIVE_SEL)) return false;
    return (source.textContent || '').trim().length > 0;
  }

  document.addEventListener('touchstart', function (event) {
    if (event.touches && event.touches.length > 1) {
      if (getSelectionContext()) {
        event.stopPropagation();
      }
      return;
    }
    if (isProseTarget(event.target)) {
      event.stopPropagation();
    }
  }, true);

  document.addEventListener('contextmenu', function (event) {
    if (isProseTarget(event.target)) {
      event.stopPropagation();
    }
  }, true);

  // --- Workspace sidebar tab row long-press detection (for native permanent delete menu) ---
  var TAB_LONG_PRESS_MS = 480;
  var TAB_LONG_PRESS_MOVE_PX = 10;
  var tabPressTimer = null;
  var tabPressRow = null;
  var tabPressStartX = 0;
  var tabPressStartY = 0;
  var suppressTabClickUntil = 0;

  function extractCloseTabTitle(ariaLabel) {
    if (!ariaLabel) return '';
    var s = String(ariaLabel).trim();
    if (!s) return '';
    var prefixPatterns = [
      /^关闭\s+(.+)$/,
      /^關閉\s+(.+)$/,
      /^Close\s+(.+)$/i,
      /^Cerrar\s+(.+)$/i,
      /^Fermer\s+(.+)$/i,
      /^Fechar\s+(.+)$/i,
      /^Закрыть\s+(.+)$/i
    ];
    for (var i = 0; i < prefixPatterns.length; i++) {
      var m = prefixPatterns[i].exec(s);
      if (m && m[1]) return m[1].trim();
    }
    var suffixPatterns = [
      /^(.+?)\s*を閉じる$/,
      /^(.+?)\s+닫기$/,
      /^(.+?)\s+schließen$/i,
      /^(.+?)\s+sekmesini kapat$/i
    ];
    for (var j = 0; j < suffixPatterns.length; j++) {
      var sm = suffixPatterns[j].exec(s);
      if (sm && sm[1]) return sm[1].trim();
    }
    return '';
  }

  function findRowCloseButton(row) {
    if (!row || !row.querySelectorAll) return null;
    var buttons = row.querySelectorAll('button,[role="button"]');
    for (var i = 0; i < buttons.length; i++) {
      var btn = buttons[i];
      if (btn === row) continue;
      if (btn.closest && btn.closest('button,[role="button"]') !== btn) continue;
      var title = extractCloseTabTitle(btn.getAttribute('aria-label') || '');
      if (title) {
        return { button: btn, title: title };
      }
    }
    return null;
  }

  function findSidebarTabRow(target) {
    var el = target instanceof Element ? target : (target && target.parentElement);
    if (!el) return null;
    if (el.closest(QUOTE_SOURCE_SEL) || el.closest('[data-orca-local-selection-ui]')) return null;
    if (el.closest('input,textarea,[contenteditable="true"],' + PROMPT_EDITOR_SEL)) return null;
    var btn = el.closest('button,[role="button"]');
    if (!btn) return null;
    // Do not intercept holds on the inner × close button itself.
    if (extractCloseTabTitle(btn.getAttribute('aria-label') || '')) return null;
    var closeInfo = findRowCloseButton(btn);
    if (!closeInfo) return null;
    if (closeInfo.button.contains(el)) return null;
    return { row: btn, closeTitle: closeInfo.title };
  }

  function detectForkedRow(row, rowAriaLabel, closeTitle) {
    var cleanAria = String(rowAriaLabel || '').trim();
    var cleanClose = String(closeTitle || '').trim();
    var forkPrefixRe = /^(分支|Fork)\s*[·•・]/i;
    if (forkPrefixRe.test(cleanAria) && !forkPrefixRe.test(cleanClose)) {
      return true;
    }
    var rawText = (row && row.textContent ? String(row.textContent) : '').trim();
    if (forkPrefixRe.test(rawText) && !forkPrefixRe.test(cleanClose)) {
      return true;
    }
    return false;
  }

  function collectSidebarTabRowIndices(targetRow, closeTitle, isForked) {
    var domRowIndex = -1;
    var sameTitleOrdinal = 0;
    try {
      var allButtons = document.querySelectorAll('button,[role="button"]');
      var visibleIdx = 0;
      var sameCount = 0;
      for (var i = 0; i < allButtons.length; i++) {
        var candidate = allButtons[i];
        if (!isElementVisible(candidate)) continue;
        if (extractCloseTabTitle(candidate.getAttribute('aria-label') || '')) continue;
        var info = findRowCloseButton(candidate);
        if (!info) continue;
        var candAria = candidate.getAttribute('aria-label') || '';
        var candForked = detectForkedRow(candidate, candAria, info.title);
        if (candidate === targetRow) {
          domRowIndex = visibleIdx;
          sameTitleOrdinal = sameCount;
          break;
        }
        visibleIdx++;
        if (info.title === closeTitle && candForked === isForked) {
          sameCount++;
        }
      }
    } catch (_) {}
    return { domRowIndex: domRowIndex, sameTitleOrdinal: sameTitleOrdinal };
  }

  function cancelTabLongPress() {
    if (tabPressTimer !== null) {
      clearTimeout(tabPressTimer);
      tabPressTimer = null;
    }
    tabPressRow = null;
  }

  document.addEventListener('touchstart', function (event) {
    cancelTabLongPress();
    if (!event.touches || event.touches.length !== 1) return;
    var found = findSidebarTabRow(event.target);
    if (!found) return;
    var touch = event.touches[0];
    tabPressRow = found.row;
    tabPressStartX = touch.clientX;
    tabPressStartY = touch.clientY;
    var capturedCloseTitle = found.closeTitle;
    var capturedRow = found.row;
    tabPressTimer = setTimeout(function () {
      tabPressTimer = null;
      if (!capturedRow || !capturedRow.isConnected) return;
      suppressTabClickUntil = Date.now() + 700;
      clearSelection();
      var rowAriaLabel = capturedRow.getAttribute('aria-label') || '';
      var isSelected = capturedRow.getAttribute('aria-selected') === 'true';
      var isForked = detectForkedRow(capturedRow, rowAriaLabel, capturedCloseTitle);
      var indices = collectSidebarTabRowIndices(capturedRow, capturedCloseTitle, isForked);
      var bridge = globalThis[BRIDGE_NAME];
      if (bridge && typeof bridge.postMessage === 'function') {
        try {
          bridge.postMessage(JSON.stringify({
            type: 'tabLongPress',
            closeTitle: capturedCloseTitle,
            rowAriaLabel: rowAriaLabel,
            isSelected: isSelected,
            isForked: isForked,
            domRowIndex: indices.domRowIndex,
            sameTitleOrdinal: indices.sameTitleOrdinal
          }));
        } catch (_) {}
      }
    }, TAB_LONG_PRESS_MS);
  }, true);

  document.addEventListener('touchmove', function (event) {
    if (tabPressTimer === null || !event.touches || event.touches.length !== 1) {
      cancelTabLongPress();
      return;
    }
    var touch = event.touches[0];
    var dx = touch.clientX - tabPressStartX;
    var dy = touch.clientY - tabPressStartY;
    if ((dx * dx + dy * dy) > (TAB_LONG_PRESS_MOVE_PX * TAB_LONG_PRESS_MOVE_PX)) {
      cancelTabLongPress();
    }
  }, true);

  document.addEventListener('touchend', function (event) {
    cancelTabLongPress();
    if (Date.now() < suppressTabClickUntil) {
      event.preventDefault();
      event.stopPropagation();
    }
  }, true);

  document.addEventListener('touchcancel', function () {
    cancelTabLongPress();
  }, true);

  document.addEventListener('click', function (event) {
    if (Date.now() < suppressTabClickUntil) {
      event.preventDefault();
      event.stopPropagation();
    }
  }, true);

  document.addEventListener('contextmenu', function (event) {
    if (tabPressRow !== null || Date.now() < suppressTabClickUntil) {
      event.preventDefault();
      event.stopPropagation();
    }
  }, true);

  document.addEventListener('selectionchange', function () {
    publishSelectionState();
  });

  function onReady() {
    injectStyle();
    var bridge = globalThis[BRIDGE_NAME];
    if (bridge && typeof bridge.addEventListener === 'function') {
      bridge.addEventListener('message', function (event) {
        var data = event && event.data;
        if (data === 'sideAsk') {
          performSideAsk();
        } else if (data === 'reply') {
          performReply();
        }
      });
    }
    var observer = new MutationObserver(function () {
      if (getSelectionContext()) {
        scheduleEnhanceUI();
      }
    });
    if (document.body) {
      observer.observe(document.body, { childList: true, subtree: true });
    }
    publishSelectionState();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', onReady, { once: true });
  } else {
    onReady();
  }
})();
""".trimIndent()

internal val MOBILE_WEB_SHELL_SELECTION_QUOTE_BYTES =
  MOBILE_WEB_SHELL_SELECTION_QUOTE_SCRIPT.toByteArray(Charsets.UTF_8)

private val LEADING_DOCTYPE_FOR_SELECTION =
  Regex("^\uFEFF?\\s*<!doctype[^>]*>", RegexOption.IGNORE_CASE)

internal fun withMobileWebShellSelectionQuoteScript(document: ByteArray): ByteArray {
  val html = document.toString(Charsets.UTF_8)
  val insertAt = LEADING_DOCTYPE_FOR_SELECTION.find(html)?.range?.last?.plus(1) ?: 0
  val tag = "<script src=\"$MOBILE_WEB_SHELL_SELECTION_QUOTE_PATH\"></script>"
  return (html.substring(0, insertAt) + tag + html.substring(insertAt)).toByteArray(Charsets.UTF_8)
}

/** Restricts injection strictly to this shell session's private origin (not sandboxed visual iframes). */
internal fun installMobileWebShellSelectionQuoteScript(
  webView: WebView,
  origin: String
): ScriptHandler? {
  if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return null
  return runCatching {
    WebViewCompat.addDocumentStartJavaScript(
      webView,
      MOBILE_WEB_SHELL_SELECTION_QUOTE_SCRIPT,
      setOf(origin)
    )
  }.getOrNull()
}
