/**
 * Client-side script embedded in the side-chat drawer WebView shell:
 * - Tracks text selection with KaTeX `data-math-source` preservation and posts clean excerpts to RN
 *   so both Android's native ActionMode menu (`引用 / 复制 / 全选`) and the bottom selection bar work.
 * - Defers incremental streaming `innerHTML` updates while the user is actively selecting text so
 *   selection handles are never wiped mid-drag.
 * - Handles fenced code-block copy buttons and programmatic clear / select-all helpers.
 */
export const SIDE_CHAT_WEBVIEW_CLIENT_SCRIPT = `(function () {
  var root = document.getElementById('root');
  var stickToBottom = true;
  var lastPublishedSelection = '';
  var lastSelectionAnchorNode = null;
  var pendingRender = null;
  var SKIP_SEL = '.code-copy-btn,.code-header,.stream-dot,button,summary,script,style';
  var BLOCK_TAGS = { DIV: 1, P: 1, LI: 1, TR: 1, H1: 1, H2: 1, H3: 1, H4: 1, H5: 1, H6: 1, BLOCKQUOTE: 1, PRE: 1 };

  function post(payload) {
    if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
      try {
        window.ReactNativeWebView.postMessage(JSON.stringify(payload));
      } catch (_) {}
    }
  }

  function isNearBottom() {
    var doc = document.documentElement;
    var body = document.body;
    var scrollTop = window.scrollY || doc.scrollTop || body.scrollTop || 0;
    var viewH = window.innerHeight || doc.clientHeight || 0;
    var totalH = Math.max(doc.scrollHeight, body.scrollHeight);
    return (totalH - (scrollTop + viewH)) < 72;
  }

  function hasActiveSelection() {
    var sel = window.getSelection && window.getSelection();
    return Boolean(sel && !sel.isCollapsed && sel.rangeCount > 0 && (sel.toString() || '').trim().length > 0);
  }

  function extractSelectedText() {
    try {
      var sel = window.getSelection && window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount < 1) return '';
      var range = sel.getRangeAt(0);
      var common = range.commonAncestorContainer;
      var container = common && common.nodeType === 1 ? common : (common && common.parentElement);
      if (!container || !root.contains(container)) return '';
      lastSelectionAnchorNode = container;
      var directMath = container.closest ? container.closest('[data-math-source]') : null;
      if (directMath) {
        return (directMath.getAttribute('data-math-source') || '').trim();
      }
      var hasMath = container.querySelector && container.querySelector('[data-math-source]');
      if (!hasMath) {
        return (sel.toString() || '').trim();
      }
      var parts = [];
      var walkedMath = new WeakSet();
      function walk(node) {
        if (!range.intersectsNode(node)) return;
        if (node.nodeType === 3) {
          var parent = node.parentElement;
          if (!parent || (parent.closest && parent.closest(SKIP_SEL))) return;
          var start = node === range.startContainer ? range.startOffset : 0;
          var end = node === range.endContainer ? range.endOffset : node.data.length;
          if (end > start) {
            parts.push(node.data.slice(start, end));
          }
          return;
        }
        if (node.nodeType !== 1) return;
        if (node.matches && node.matches(SKIP_SEL)) return;
        var mathSource = node.getAttribute && node.getAttribute('data-math-source');
        if (mathSource !== null && mathSource !== undefined) {
          if (!walkedMath.has(node)) {
            walkedMath.add(node);
            parts.push(mathSource);
          }
          return;
        }
        if (node.tagName === 'BR') {
          parts.push('\\n');
          return;
        }
        var isBlock = Boolean(BLOCK_TAGS[node.tagName]);
        var beforeLen = parts.length;
        for (var c = node.firstChild; c; c = c.nextSibling) {
          walk(c);
        }
        if (isBlock && parts.length > beforeLen) {
          var last = parts[parts.length - 1];
          if (last && last.charAt(last.length - 1) !== '\\n') {
            parts.push('\\n');
          }
        }
      }
      walk(container);
      var joined = parts.join('').replace(/\\n{3,}/g, '\\n\\n').trim();
      return joined || (sel.toString() || '').trim();
    } catch (_) {
      var fallbackSel = window.getSelection && window.getSelection();
      return fallbackSel ? (fallbackSel.toString() || '').trim() : '';
    }
  }

  function applyRender(html, forceScroll) {
    var shouldScroll = forceScroll || stickToBottom;
    root.innerHTML = html;
    if (shouldScroll) {
      requestAnimationFrame(function () {
        window.scrollTo(0, document.documentElement.scrollHeight);
      });
    }
  }

  function flushPendingRender() {
    if (!pendingRender || hasActiveSelection()) return;
    var next = pendingRender;
    pendingRender = null;
    applyRender(next.html, next.forceScroll);
  }

  function publishSelection() {
    var text = extractSelectedText();
    if (text !== lastPublishedSelection) {
      lastPublishedSelection = text;
      post({ type: 'selectionChange', text: text });
    }
    if (!text) {
      flushPendingRender();
    }
  }

  document.addEventListener('selectionchange', publishSelection);

  window.addEventListener('scroll', function () {
    stickToBottom = isNearBottom();
  }, { passive: true });

  root.addEventListener('click', function (e) {
    var btn = e.target && e.target.closest ? e.target.closest('[data-copy-code="1"]') : null;
    if (!btn) return;
    var card = btn.closest('.code-card');
    var code = card ? card.querySelector('pre code') : null;
    if (!code) return;
    var text = code.textContent || '';
    post({ type: 'copyCode', text: text });
    btn.textContent = '已复制';
    setTimeout(function () { btn.textContent = '复制'; }, 1200);
  });

  window.__orcaSideChatRender = function (html, forceScroll) {
    if (hasActiveSelection()) {
      pendingRender = { html: html, forceScroll: forceScroll };
      return;
    }
    pendingRender = null;
    applyRender(html, forceScroll);
  };

  window.__orcaSideChatClearSelection = function () {
    try {
      var sel = window.getSelection && window.getSelection();
      if (sel) sel.removeAllRanges();
    } catch (_) {}
    if (lastPublishedSelection !== '') {
      lastPublishedSelection = '';
      post({ type: 'selectionChange', text: '' });
    }
    flushPendingRender();
  };

  window.__orcaSideChatSelectAll = function () {
    try {
      var sel = window.getSelection && window.getSelection();
      if (!sel) return;
      var target = null;
      if (lastSelectionAnchorNode && lastSelectionAnchorNode.isConnected && lastSelectionAnchorNode.closest) {
        target = lastSelectionAnchorNode.closest('.prose,.bubble-user,.reasoning-body');
      }
      if (!target) {
        var proses = root.querySelectorAll('.prose');
        target = proses.length > 0 ? proses[proses.length - 1] : root;
      }
      var range = document.createRange();
      range.selectNodeContents(target);
      sel.removeAllRanges();
      sel.addRange(range);
      publishSelection();
    } catch (_) {}
  };

  post({ type: 'ready' });
})();`
