'use strict';

/* =========================================================================
 * SideTOCer Web — ブラウザ版
 * Markdown → 目次付きHTML変換 / 編集 / HTMLからの復元
 * ========================================================================= */

/* ── 定数 ── */
const SOURCE_ELEMENT_ID = 'sidetocer-source';
const IMAGE_SOURCE_ATTR = 'data-sidetocer-src';
const SETTINGS_KEY = 'sidetocer.web.settings.v1';
const DRAFT_KEY = 'sidetocer.web.draft.v1';
const IMAGE_EXT_RE = /\.(png|jpe?g|gif|bmp|webp|svg|avif|ico)$/i;
const RENDER_DELAY = 260;
const DRAFT_DELAY = 800;

/* ── 設定 ── */
const DEFAULTS = {
    accordion: true,
    backToTop: true,
    autoNumber: false,
    h2Base: false,
    darkMode: false,
    htmlLight: false,
    halfImage: false,
    tocWidth: 240
};
const settings = Object.assign({}, DEFAULTS);

/* ── 状態 ── */
const state = {
    fileName: null,
    sourceHtmlName: null,
    restoredFromHtml: false,
    mdHandle: null,
    dirty: false,
    isSearching: false,
    renderTimer: 0,
    draftTimer: 0,
    assets: new Map(),      // 正規化パス -> Blob
    assetUrls: new Map(),   // 正規化パス -> objectURL
    basenames: new Map(),   // ファイル名 -> 正規化パス
    tocEntries: [],
    activeTocId: '',
    searchIndex: -1
};

let els = {};

/* =========================================================================
 * 共有ビューア関数（プレビューとエクスポートHTMLの両方で使用）
 * これらは文字列化してエクスポートするため、外部変数を参照しないこと。
 * ========================================================================= */

function setAllDetails(open) {
    document.querySelectorAll('details').forEach(function (d) { d.open = !!open; });
}

function copyCodeBlock(button) {
    const wrapper = button.closest('.code-block-wrapper');
    const pre = wrapper ? wrapper.querySelector('pre') : null;
    if (!pre) return;

    const code = pre.querySelector('code');
    const text = code ? code.textContent : pre.textContent;
    if (!text) return;

    const flashState = function (label, disabled, timeout) {
        timeout = timeout === undefined ? 1200 : timeout;
        const previous = button.textContent;
        button.textContent = label;
        button.disabled = disabled;
        if (timeout > 0) {
            window.setTimeout(function () {
                button.textContent = previous;
                button.disabled = false;
            }, timeout);
        }
    };

    const copyWithFallback = function () {
        const textarea = document.createElement('textarea');
        textarea.value = text;
        textarea.setAttribute('readonly', '');
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        textarea.style.left = '-9999px';
        document.body.appendChild(textarea);
        textarea.select();
        textarea.setSelectionRange(0, textarea.value.length);
        let copied = false;
        try { copied = document.execCommand('copy'); } catch (e) { copied = false; }
        document.body.removeChild(textarea);
        return copied;
    };

    Promise.resolve()
        .then(function () {
            if (navigator.clipboard && window.isSecureContext) {
                return navigator.clipboard.writeText(text).then(function () { return true; });
            }
            return copyWithFallback();
        })
        .then(function (copied) {
            flashState(copied ? 'コピー済み' : 'コピー失敗', copied, copied ? 1200 : 1600);
        })
        .catch(function () {
            flashState('コピー失敗', false, 1600);
        });
}

function decorateCodeBlocks() {
    const root = document.getElementById('markdown-body') || document.querySelector('main') || document.body;
    if (!root) return;

    root.querySelectorAll('pre').forEach(function (pre) {
        if (pre.closest('.code-block-wrapper')) return;
        if (pre.classList.contains('mermaid') || pre.querySelector('code.language-mermaid')) return;
        if (pre.closest('.mermaid')) return;
        if (!pre.parentNode) return;

        const wrapper = document.createElement('div');
        wrapper.className = 'code-block-wrapper';

        const toolbar = document.createElement('div');
        toolbar.className = 'code-block-toolbar';

        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'code-copy-btn';
        button.textContent = 'コピー';
        button.addEventListener('click', function () { copyCodeBlock(button); });

        toolbar.appendChild(button);
        pre.parentNode.insertBefore(wrapper, pre);
        wrapper.appendChild(toolbar);
        wrapper.appendChild(pre);
    });
}

function ensureLightbox() {
    let overlay = document.getElementById('image-lightbox-overlay');
    if (overlay) return overlay;

    overlay = document.createElement('div');
    overlay.id = 'image-lightbox-overlay';
    overlay.className = 'lightbox-overlay';
    overlay.innerHTML =
        '<div class="lightbox-panel" role="dialog" aria-modal="true" aria-label="画像の拡大表示">' +
        '<button type="button" class="lightbox-close" aria-label="閉じる">×</button>' +
        '<img class="lightbox-image" alt="">' +
        '<div class="lightbox-caption"></div>' +
        '</div>';
    document.body.appendChild(overlay);

    const close = function () { closeLightbox(); };
    overlay.addEventListener('click', function (e) {
        if (e.target === overlay) close();
    });
    const closeButton = overlay.querySelector('.lightbox-close');
    if (closeButton) closeButton.addEventListener('click', close);
    document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') close();
    });
    return overlay;
}

function openLightbox(img) {
    const overlay = ensureLightbox();
    const panelImg = overlay.querySelector('.lightbox-image');
    const caption = overlay.querySelector('.lightbox-caption');
    if (!panelImg || !caption) return;

    panelImg.src = img.currentSrc || img.src;
    panelImg.alt = img.alt || '';
    caption.textContent = img.alt || img.title || '';
    panelImg.style.width = (img.naturalWidth * 2) + 'px';
    panelImg.style.height = (img.naturalHeight * 2) + 'px';
    overlay.classList.add('is-open');
    document.body.style.overflow = 'hidden';
}

function closeLightbox() {
    const overlay = document.getElementById('image-lightbox-overlay');
    if (!overlay) return;
    overlay.classList.remove('is-open');
    document.body.style.overflow = '';
    const panelImg = overlay.querySelector('.lightbox-image');
    if (panelImg) {
        panelImg.style.width = '';
        panelImg.style.height = '';
    }
}

function decorateImages() {
    const root = document.getElementById('markdown-body') || document.querySelector('main') || document.body;
    if (!root) return;

    root.querySelectorAll('img').forEach(function (img) {
        let retries = 0;
        const setHalfWidth = function () {
            if (img.naturalWidth) {
                img.style.setProperty('--natural-half-width', (img.naturalWidth / 2) + 'px');
            } else if (retries < 20) {
                retries++;
                setTimeout(setHalfWidth, 50);
            }
        };
        img.addEventListener('load', setHalfWidth);
        setHalfWidth();

        if (img.closest('a[href]')) return;

        img.classList.add('lightbox-enabled');
        if (img.dataset.lightboxBound === '1') return;
        img.dataset.lightboxBound = '1';
        img.addEventListener('click', function () { openLightbox(img); });
    });

    ensureLightbox();
}

function initMermaid() {
    if (typeof mermaid === 'undefined') return;
    const isDark = document.documentElement.classList.contains('dark-mode') ||
        (document.body && document.body.classList.contains('dark-mode'));
    mermaid.initialize({
        startOnLoad: false,
        theme: isDark ? 'dark' : 'default',
        securityLevel: 'loose'
    });
}

async function renderMermaidDiagrams() {
    if (typeof mermaid === 'undefined') return;
    try {
        document.querySelectorAll('pre.mermaid, pre>code.language-mermaid').forEach(function (el) {
            let text = '';
            let target = el;
            if (el.tagName === 'CODE') {
                text = el.textContent;
                target = el.parentElement;
            } else {
                text = el.textContent;
            }
            if (!target || !target.parentNode) return;

            let replacementTarget = target;
            if (target.parentNode && target.parentNode.classList.contains('code-block-wrapper')) {
                replacementTarget = target.parentNode;
            }

            const div = document.createElement('div');
            div.className = 'mermaid';
            div.textContent = text;
            if (replacementTarget.parentNode) {
                replacementTarget.parentNode.replaceChild(div, replacementTarget);
            }
        });

        document.querySelectorAll('.mermaid').forEach(function (m) {
            const wrapper = m.closest('.code-block-wrapper');
            if (wrapper && wrapper.parentNode) {
                wrapper.parentNode.replaceChild(m, wrapper);
            }
            m.querySelectorAll('.code-block-toolbar, .code-copy-btn').forEach(function (tb) {
                tb.remove();
            });
        });

        initMermaid();
        await mermaid.run({
            querySelector: '.mermaid',
            suppressErrors: true
        });
    } catch (e) {
        console.error('Mermaid render error:', e);
    }
}

/* ── エクスポートHTML専用の補助関数（ここでも外部変数を参照しない） ── */
function setupExportTocScrollSpy() {
    const nav = document.querySelector('nav');
    if (!nav) return;
    const links = Array.from(nav.querySelectorAll('a[data-toc-id]'));
    const entries = links.map(function (link) {
        const rawId = link.getAttribute('data-toc-id') || '';
        const target = document.getElementById(rawId);
        return target ? { id: rawId, link: link, target: target } : null;
    }).filter(Boolean);
    if (entries.length === 0) return;

    let activeId = '';
    const setActive = function (id) {
        if (!id || id === activeId) return;
        const prev = links.find(function (link) { return (link.getAttribute('data-toc-id') || '') === activeId; });
        if (prev) { prev.classList.remove('toc-active'); prev.removeAttribute('aria-current'); }
        const next = links.find(function (link) { return (link.getAttribute('data-toc-id') || '') === id; });
        if (!next) return;
        next.classList.add('toc-active');
        next.setAttribute('aria-current', 'location');
        activeId = id;
        next.scrollIntoView({ block: 'nearest' });
    };

    let ticking = false;
    const update = function () {
        ticking = false;
        const threshold = 140;
        let current = entries[0];
        for (const entry of entries) {
            const top = entry.target.getBoundingClientRect().top;
            if (top <= threshold) current = entry; else break;
        }
        setActive(current ? current.id : '');
    };
    const requestUpdate = function () {
        if (ticking) return;
        ticking = true;
        requestAnimationFrame(update);
    };
    window.addEventListener('scroll', requestUpdate, { passive: true });
    window.addEventListener('resize', requestUpdate);
    window.addEventListener('hashchange', requestUpdate);
    requestUpdate();
}

function setupBackToTopButton() {
    const btn = document.getElementById('btn-back-to-top');
    if (!btn) return;
    const update = function () {
        const top = window.scrollY || document.documentElement.scrollTop || document.body.scrollTop || 0;
        btn.style.display = top > 100 ? 'flex' : 'none';
    };
    window.addEventListener('scroll', update, { passive: true });
    update();
}

function setupPreviewLinkHandling() {
    if (window.__sidetocerLinkHandlerBound) return;
    window.__sidetocerLinkHandlerBound = true;

    document.addEventListener('click', function (e) {
        if (e.defaultPrevented || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;

        const anchor = e.target && e.target.closest ? e.target.closest('a[href]') : null;
        if (!anchor) return;

        const root = document.getElementById('markdown-body') || document.querySelector('main');
        if (!root || !root.contains(anchor)) return;

        const rawHref = (anchor.getAttribute('href') || '').trim();
        if (!rawHref) {
            e.preventDefault();
            return;
        }

        // ページ内アンカーはスクロールのみ行い、ページ遷移（真っ白化）を防ぐ
        if (rawHref.charAt(0) === '#') {
            e.preventDefault();
            let id = rawHref.slice(1);
            try { id = decodeURIComponent(id); } catch (err) { /* そのまま */ }

            if (!id) {
                const scroller = anchor.closest('#preview-scroll');
                if (scroller) scroller.scrollTo({ top: 0, behavior: 'smooth' });
                else window.scrollTo({ top: 0, behavior: 'smooth' });
                return;
            }

            const target = document.getElementById(id);
            if (!target) return; // 無効なアンカーは何もしない

            let parent = target;
            while (parent && parent !== document.body) {
                if (parent.tagName === 'DETAILS') parent.open = true;
                parent = parent.parentElement;
            }
            target.scrollIntoView({ behavior: 'smooth', block: 'start' });
            return;
        }

        // 外部リンクは新しいタブ／外部ブラウザで開く
        e.preventDefault();
        const lower = rawHref.toLowerCase();
        if (lower.indexOf('http://') === 0 || lower.indexOf('https://') === 0 || lower.indexOf('mailto:') === 0) {
            window.open(rawHref, '_blank', 'noopener,noreferrer');
        }
        // 無効なリンクや相対パスは何もしない（ページを遷移させない）
    });
}

/* =========================================================================
 * Markdown パーサー
 * ========================================================================= */

let md = null;

function setupMarkdown() {
    md = window.markdownit({
        html: true,
        linkify: true,
        typographer: false,
        breaks: false
    });

    if (window.markdownitFootnote) md.use(window.markdownitFootnote);
    if (window.markdownitTaskLists) md.use(window.markdownitTaskLists, { enabled: false, label: true, labelAfter: true });
    if (window.markdownitDeflist) md.use(window.markdownitDeflist);
    if (window.markdownitAbbr) md.use(window.markdownitAbbr);
    if (window.markdownitSub) md.use(window.markdownitSub);
    if (window.markdownitSup) md.use(window.markdownitSup);
    if (window.markdownitMark) md.use(window.markdownitMark);

    // Markdig の EmphasisExtras に合わせた ++挿入++ 記法
    registerInsertRule(md);
    // Markdig のカスタムコンテナ（::: name ... :::）
    registerContainerRule(md);

    // 見出しID（Markdig の GitHub 風IDに寄せる）とソース行番号の付与
    md.core.ruler.push('sidetocer_tokens', function (coreState) {
        const tokens = coreState.tokens;
        const usedIds = new Set();

        for (let i = 0; i < tokens.length; i++) {
            const token = tokens[i];
            if (token.map && token.type !== 'inline') {
                token.attrSet('data-line', String(token.map[0]));
                token.attrSet('data-line-end', String(token.map[1]));
            }

            if (token.type === 'heading_open') {
                const inline = tokens[i + 1];
                const text = inline && inline.type === 'inline' ? inlinePlainText(inline) : '';
                const base = slugify(text) || 'section';
                let id = base;
                let n = 1;
                while (usedIds.has(id)) { id = base + '-' + (n++); }
                usedIds.add(id);
                token.attrSet('id', id);
            }
        }
    });
}

function inlinePlainText(token) {
    let out = '';
    const children = token.children || [];
    for (const child of children) {
        if (child.type === 'text' || child.type === 'code_inline') {
            out += child.content;
        } else if (child.type === 'softbreak' || child.type === 'hardbreak') {
            out += ' ';
        } else if (child.children) {
            out += inlinePlainText(child);
        }
    }
    return out;
}

function registerInsertRule(instance) {
    instance.inline.ruler.before('emphasis', 'sidetocer_ins', function (state, silent) {
        const src = state.src;
        const start = state.pos;
        if (src.charCodeAt(start) !== 0x2B || src.charCodeAt(start + 1) !== 0x2B) return false;

        const afterOpen = src.charCodeAt(start + 2);
        if (Number.isNaN(afterOpen) || afterOpen === 0x20 || afterOpen === 0x0A) return false;

        const end = src.indexOf('++', start + 2);
        if (end < 0 || end === start + 2) return false;

        const beforeClose = src.charCodeAt(end - 1);
        if (beforeClose === 0x20 || beforeClose === 0x0A) return false;
        if (src.charCodeAt(end + 2) === 0x2B) return false;

        if (!silent) {
            state.push('ins_open', 'ins', 1);
            const innerTokens = [];
            state.md.inline.parse(src.slice(start + 2, end), state.md, state.env, innerTokens);
            for (let i = 0; i < innerTokens.length; i++) state.tokens.push(innerTokens[i]);
            state.push('ins_close', 'ins', -1);
        }
        state.pos = end + 2;
        return true;
    });
}

function registerContainerRule(instance) {
    instance.block.ruler.before('fence', 'sidetocer_container', function (state, startLine, endLine, silent) {
        let pos = state.bMarks[startLine] + state.tShift[startLine];
        const max = state.eMarks[startLine];

        if (state.sCount[startLine] - state.blkIndent >= 4) return false;
        if (pos + 3 > max) return false;
        if (state.src.charCodeAt(pos) !== 0x3A || state.src.charCodeAt(pos + 1) !== 0x3A || state.src.charCodeAt(pos + 2) !== 0x3A) return false;

        const params = state.src.slice(pos + 3, max).trim();
        if (!params) return false;
        const name = params.split(/\s+/)[0];
        if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(name)) return false;

        // 対になる閉じ行を探す（ネストしたコンテナも数える）
        let nextLine = startLine;
        let depth = 0;
        let closeLine = -1;
        while (++nextLine < endLine) {
            pos = state.bMarks[nextLine] + state.tShift[nextLine];
            const lineMax = state.eMarks[nextLine];
            if (pos < lineMax && state.sCount[nextLine] < state.blkIndent) break;
            if (state.sCount[nextLine] - state.blkIndent >= 4) continue;
            if (pos + 3 > lineMax) continue;
            if (state.src.charCodeAt(pos) !== 0x3A || state.src.charCodeAt(pos + 1) !== 0x3A || state.src.charCodeAt(pos + 2) !== 0x3A) continue;
            const rest = state.src.slice(pos + 3, lineMax).trim();
            if (rest) {
                depth++;
            } else if (depth > 0) {
                depth--;
            } else {
                closeLine = nextLine;
                break;
            }
        }
        if (closeLine < 0) return false;
        if (silent) return true;

        const oldParent = state.parentType;
        const oldLineMax = state.lineMax;
        state.parentType = 'container';
        state.lineMax = closeLine;

        let token = state.push('container_' + name + '_open', 'div', 1);
        token.block = true;
        token.markup = ':::';
        token.info = params;
        token.map = [startLine, closeLine];
        token.attrSet('class', name);

        state.md.block.tokenize(state, startLine + 1, closeLine);

        token = state.push('container_' + name + '_close', 'div', -1);
        token.block = true;
        token.markup = ':::';

        state.parentType = oldParent;
        state.lineMax = oldLineMax;
        state.line = closeLine + 1;
        return true;
    }, { alt: ['paragraph', 'reference', 'blockquote', 'list'] });
}

function slugify(text) {
    // Markdig の GitHub 風 ID に合わせる（絵文字などの記号を除去した後も空白を残す）
    return String(text)
        .toLowerCase()
        .replace(/<[^>]*>/g, '')
        .replace(/[^\p{L}\p{N}\s\-_]/gu, '')
        .replace(/\s+/g, '-');
}

function wrapTables(root) {
    root.querySelectorAll('table').forEach(function (table) {
        if (table.parentElement && table.parentElement.classList.contains('table-scroll')) return;
        const wrapper = document.createElement('div');
        wrapper.className = 'table-scroll';
        if (table.parentNode) {
            table.parentNode.insertBefore(wrapper, table);
            wrapper.appendChild(table);
        }
    });
}

function ensureHeadingIds(headings) {
    const used = new Set();
    headings.forEach(function (h) { if (h.id) used.add(h.id); });

    headings.forEach(function (h) {
        if (h.id) return;
        const base = slugify(h.textContent || '') || 'section';
        let id = base;
        let n = 1;
        while (used.has(id)) { id = base + '-' + (n++); }
        h.id = id;
        used.add(id);
    });
}

function computeTocEntries(headings) {
    const counters = [0, 0, 0, 0, 0, 0, 0];
    return headings.map(function (h) {
        const level = Number(h.tagName.slice(1));
        const text = (h.textContent || '').trim();
        let prefix = '';

        if (settings.autoNumber) {
            if (settings.h2Base) {
                if (level >= 2) {
                    counters[level]++;
                    for (let i = level + 1; i <= 6; i++) counters[i] = 0;
                    if (level === 2) prefix = counters[2] + '. ';
                    else if (level === 3) prefix = counters[2] + '.' + counters[3] + ' ';
                    else if (level === 4) prefix = counters[2] + '.' + counters[3] + '.' + counters[4] + ' ';
                }
            } else {
                counters[level]++;
                for (let i = level + 1; i <= 6; i++) counters[i] = 0;
                if (level === 1) prefix = counters[1] + '. ';
                else if (level === 2) prefix = counters[1] + '.' + counters[2] + ' ';
                else if (level === 3) prefix = counters[1] + '.' + counters[2] + '.' + counters[3] + ' ';
            }
        }

        return { level: level, text: text, id: h.id, prefix: prefix, el: h };
    });
}

/* =========================================================================
 * 画像アセット
 * ========================================================================= */

function normalizeSrc(src) {
    let s = String(src || '').trim();
    s = s.split('#')[0].split('?')[0].trim();
    try { s = decodeURIComponent(s); } catch (e) { /* そのまま */ }
    return s.replace(/\\/g, '/').replace(/^\.\//, '');
}

function basenameOf(path) {
    const parts = String(path).split('/');
    return parts[parts.length - 1] || '';
}

function registerAsset(src, blob) {
    if (!src || !blob) return;
    const key = normalizeSrc(src);
    if (!key) return;

    const previousUrl = state.assetUrls.get(key);
    if (previousUrl) {
        try { URL.revokeObjectURL(previousUrl); } catch (e) { /* ignore */ }
        state.assetUrls.delete(key);
    }

    state.assets.set(key, blob);

    const base = basenameOf(key);
    if (base && !state.basenames.has(base)) {
        state.basenames.set(base, key);
    }
}

function findAsset(src) {
    const key = normalizeSrc(src);
    if (!key) return null;
    if (state.assets.has(key)) return state.assets.get(key);

    const byFull = state.assets.get(key.replace(/^\/+/, ''));
    if (byFull) return byFull;

    const base = basenameOf(key);
    const indexed = state.basenames.get(base);
    if (indexed && state.assets.has(indexed)) return state.assets.get(indexed);

    return null;
}

function assetUrl(src) {
    const key = normalizeSrc(src);
    const blob = findAsset(src);
    if (!blob) return null;
    if (state.assetUrls.has(key)) return state.assetUrls.get(key);
    const url = URL.createObjectURL(blob);
    state.assetUrls.set(key, url);
    return url;
}

function resetAssets() {
    state.assetUrls.forEach(function (url) {
        try { URL.revokeObjectURL(url); } catch (e) { /* ignore */ }
    });
    state.assetUrls.clear();
    state.assets.clear();
    state.basenames.clear();
}

function prepareImagesForPreview(root) {
    root.querySelectorAll('img').forEach(function (img) {
        const src = img.getAttribute('src') || '';
        if (!src) return;

        if (/^(https?:|data:|\/\/)/i.test(src)) {
            img.loading = 'lazy';
            return;
        }

        const url = assetUrl(src);
        if (url) {
            img.src = url;
            return;
        }

        const span = document.createElement('span');
        span.className = 'img-missing';
        span.textContent = '🖼 ' + (img.getAttribute('alt') || src);
        span.title = '画像が見つかりません: ' + src + '\n（画像をドロップするか「画像フォルダ」で読み込んでください）';
        if (img.parentNode) img.parentNode.replaceChild(span, img);
    });
}

/* =========================================================================
 * 画面要素
 * ========================================================================= */

function cacheElements() {
    const ids = [
        'app-header', 'doc-status', 'search-bar', 'search-input', 'replace-input',
        'search-nav-controls', 'replace-controls', 'btn-search-prev', 'btn-search-next',
        'btn-replace-all', 'btn-close-search', 'workspace', 'splitter', 'editor',
        'editor-metrics', 'toc-list', 'toc-count', 'toc-actions', 'preview-scroll',
        'markdown-body', 'btn-back-to-top', 'file-input', 'modal-root', 'toast-root',
        'btn-open', 'btn-save', 'btn-save-as', 'btn-clear', 'btn-csv', 'btn-export',
        'btn-image-folder', 'btn-expand-all', 'btn-collapse-all',
        'opt-accordion', 'opt-backtotop', 'opt-autonumber', 'opt-h2base',
        'opt-darkmode', 'opt-htmllight', 'opt-halfimage'
    ];
    ids.forEach(function (id) {
        els[toCamel(id)] = document.getElementById(id);
    });

    // チェックボックスは分かりやすい名前でも参照できるようにする
    els.optAccordion = document.getElementById('opt-accordion');
    els.optBackToTop = document.getElementById('opt-backtotop');
    els.optAutoNumber = document.getElementById('opt-autonumber');
    els.optH2Base = document.getElementById('opt-h2base');
    els.optDarkMode = document.getElementById('opt-darkmode');
    els.optHtmlLight = document.getElementById('opt-htmllight');
    els.optHalfImage = document.getElementById('opt-halfimage');
}

function toCamel(id) {
    return id.replace(/-([a-z])/g, function (_, c) { return c.toUpperCase(); });
}

/* =========================================================================
 * 設定
 * ========================================================================= */

function loadSettings() {
    try {
        const raw = localStorage.getItem(SETTINGS_KEY);
        if (!raw) return;
        const parsed = JSON.parse(raw);
        Object.keys(DEFAULTS).forEach(function (key) {
            if (parsed && typeof parsed[key] === typeof DEFAULTS[key]) {
                settings[key] = parsed[key];
            }
        });
    } catch (e) { /* 既定値を使う */ }
}

function saveSettings() {
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch (e) { /* ignore */ }
}

function applySettingsToUI() {
    els.optAccordion.checked = settings.accordion;
    els.optBackToTop.checked = settings.backToTop;
    els.optAutoNumber.checked = settings.autoNumber;
    els.optH2Base.checked = settings.h2Base;
    els.optDarkMode.checked = settings.darkMode;
    els.optHtmlLight.checked = settings.htmlLight;
    els.optHalfImage.checked = settings.halfImage;
    document.documentElement.style.setProperty('--toc-width', settings.tocWidth + 'px');
    applyDerivedOptionState();
}

function applyDerivedOptionState() {
    els.optH2Base.disabled = !settings.autoNumber;
    els.optHtmlLight.disabled = !settings.darkMode;
}

function bindOption(element, key) {
    element.addEventListener('change', function () {
        settings[key] = element.checked;
        saveSettings();
        applyDerivedOptionState();
        renderPreview();
    });
}

/* =========================================================================
 * プレビュー
 * ========================================================================= */

function applyOptionClasses() {
    document.documentElement.classList.toggle('dark-mode', settings.darkMode);

    els.markdownBody.classList.toggle('auto-numbering', settings.autoNumber);
    els.markdownBody.classList.toggle('h2-base', settings.autoNumber && settings.h2Base);
    els.markdownBody.style.counterReset = settings.autoNumber
        ? (settings.h2Base ? 'h2' : 'h1')
        : 'none';
    els.markdownBody.classList.toggle('half-image', settings.halfImage);

    els.btnBackToTop.hidden = !settings.backToTop;
    els.tocActions.hidden = !settings.accordion;

    if (!settings.backToTop) {
        els.btnBackToTop.classList.remove('show');
    }
}

function renderPreview() {
    clearTimeout(state.renderTimer);

    const source = els.editor.value;
    if (!source.trim()) {
        els.markdownBody.innerHTML = '';
        els.tocList.innerHTML = '';
        els.tocCount.textContent = '';
        state.tocEntries = [];
        updateMetrics();
        return;
    }

    let rendered;
    try {
        rendered = md.render(source);
    } catch (e) {
        console.error('Markdown render error:', e);
        rendered = '<p style="color:#c0392b">Markdownの解析に失敗しました: ' + escapeHtml(e.message || String(e)) + '</p>';
    }

    const holder = document.createElement('div');
    holder.innerHTML = rendered;
    wrapTables(holder);
    prepareImagesForPreview(holder);

    els.markdownBody.replaceChildren.apply(els.markdownBody, Array.from(holder.childNodes));

    applyOptionClasses();
    decorateCodeBlocks();
    decorateImages();
    buildToc();
    updateMetrics();

    renderMermaidDiagrams().catch(function () { /* ignore */ });

    if (state.isSearching) {
        highlightAll(els.searchInput.value, true);
    }
}

function scheduleRender() {
    clearTimeout(state.renderTimer);
    state.renderTimer = window.setTimeout(renderPreview, RENDER_DELAY);
    updateMetrics();
}

function updateMetrics() {
    const text = els.editor.value;
    const lines = text ? text.split('\n').length : 0;
    els.editorMetrics.textContent = lines + '行 / ' + text.length + '文字';
}

/* =========================================================================
 * 目次
 * ========================================================================= */

function buildToc() {
    const headings = Array.from(els.markdownBody.querySelectorAll('h1,h2,h3,h4,h5,h6'));
    ensureHeadingIds(headings);

    state.tocEntries = computeTocEntries(headings);
    const fragment = document.createDocumentFragment();

    state.tocEntries.forEach(function (entry) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'toc-item level-' + entry.level;
        button.dataset.target = entry.id;

        const levelSpan = document.createElement('span');
        levelSpan.className = 'toc-level';
        levelSpan.textContent = 'H' + entry.level;

        const labelSpan = document.createElement('span');
        labelSpan.className = 'toc-label';
        labelSpan.textContent = entry.prefix + entry.text;
        labelSpan.style.paddingLeft = ((entry.level - 1) * 10) + 'px';

        button.appendChild(levelSpan);
        button.appendChild(labelSpan);
        button.addEventListener('click', function () { gotoHeading(entry.id); });

        fragment.appendChild(button);
    });

    els.tocList.replaceChildren(fragment);
    els.tocCount.textContent = state.tocEntries.length ? state.tocEntries.length + '件' : '';
    updateTocActive();
}

function gotoHeading(id) {
    const target = document.getElementById(id);
    if (!target || !els.markdownBody.contains(target)) return;
    target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    setActiveToc(id);
}

function setActiveToc(id) {
    if (state.activeTocId === id) return;
    state.activeTocId = id;
    els.tocList.querySelectorAll('.toc-item').forEach(function (button) {
        const isActive = button.dataset.target === id;
        button.classList.toggle('active', isActive);
        if (isActive) button.setAttribute('aria-current', 'location');
        else button.removeAttribute('aria-current');
    });
    const active = els.tocList.querySelector('.toc-item.active');
    if (active) active.scrollIntoView({ block: 'nearest' });
}

function updateTocActive() {
    if (!state.tocEntries.length) return;
    const top = els.previewScroll.getBoundingClientRect().top + 60;
    let current = state.tocEntries[0];
    for (const entry of state.tocEntries) {
        if (!entry.el || !els.markdownBody.contains(entry.el)) continue;
        if (entry.el.getBoundingClientRect().top <= top) current = entry;
        else break;
    }
    setActiveToc(current ? current.id : '');
}

/* =========================================================================
 * 検索・置換
 * ========================================================================= */

let currentSearchQuery = '';

function highlightAll(text, force) {
    if (!force && text === currentSearchQuery) return;
    clearHighlights();
    currentSearchQuery = text;
    if (!text) return;

    try {
        const body = els.markdownBody;
        const regex = new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');

        const walk = function (node) {
            if (node.nodeType === 3) {
                const data = node.data;
                if (regex.test(data)) {
                    regex.lastIndex = 0;
                    const fragment = document.createDocumentFragment();
                    let lastIndex = 0;
                    let match;
                    while ((match = regex.exec(data)) !== null) {
                        fragment.appendChild(document.createTextNode(data.substring(lastIndex, match.index)));
                        const mark = document.createElement('mark');
                        mark.textContent = match[0];
                        mark.className = 'search-highlight';
                        fragment.appendChild(mark);
                        lastIndex = regex.lastIndex;
                        if (regex.lastIndex === match.index) regex.lastIndex++;
                    }
                    fragment.appendChild(document.createTextNode(data.substring(lastIndex)));
                    if (node.parentNode) node.parentNode.replaceChild(fragment, node);
                }
            } else if (node.nodeType === 1 && node.childNodes && !/(style|script|mark)/i.test(node.tagName)) {
                Array.from(node.childNodes).forEach(walk);
            }
        };
        walk(body);
    } catch (e) {
        console.error('Highlight error:', e);
    }
    state.searchIndex = -1;
}

function clearHighlights() {
    try {
        els.markdownBody.querySelectorAll('mark.search-highlight').forEach(function (mark) {
            if (mark.parentNode) {
                mark.parentNode.replaceChild(document.createTextNode(mark.textContent), mark);
            }
        });
        els.markdownBody.normalize();
    } catch (e) { /* ignore */ }
    currentSearchQuery = '';
    state.searchIndex = -1;
}

function scrollToMatch(index) {
    try {
        const marks = els.markdownBody.querySelectorAll('mark.search-highlight');
        if (marks.length === 0) return -1;

        if (state.searchIndex >= 0 && state.searchIndex < marks.length) {
            marks[state.searchIndex].classList.remove('active-highlight');
        }

        state.searchIndex = ((index % marks.length) + marks.length) % marks.length;
        const target = marks[state.searchIndex];
        target.classList.add('active-highlight');
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });

        const block = target.closest('[data-line]');
        if (block) selectEditorBlock(block, true);

        let parent = target.parentElement;
        while (parent && parent !== els.markdownBody) {
            if (parent.tagName === 'DETAILS') parent.open = true;
            parent = parent.parentElement;
        }

        return state.searchIndex;
    } catch (e) {
        console.error('scrollToMatch error:', e);
        return -1;
    }
}

function selectEditorBlock(block, keepSearchFocus) {
    const start = parseInt(block.getAttribute('data-line'), 10);
    if (isNaN(start)) return;
    let end = parseInt(block.getAttribute('data-line-end'), 10);
    if (isNaN(end)) end = start + 1;

    const text = els.editor.value;
    const starts = lineStartOffsets(text);
    const startIndex = starts[Math.max(0, Math.min(start, starts.length - 1))] || 0;
    let endIndex = end >= starts.length ? text.length : starts[Math.max(0, end)];
    if (endIndex <= startIndex) endIndex = Math.min(text.length, startIndex + 1);

    els.editor.focus({ preventScroll: true });
    els.editor.setSelectionRange(startIndex, endIndex);

    const lineCount = text.slice(0, startIndex).split('\n').length;
    const lineHeight = parseFloat(getComputedStyle(els.editor).lineHeight) || 22;
    els.editor.scrollTop = Math.max(0, (lineCount - 3) * lineHeight);

    if (keepSearchFocus && state.isSearching) {
        window.setTimeout(function () {
            els.searchInput.focus();
            els.searchInput.setSelectionRange(els.searchInput.value.length, els.searchInput.value.length);
        }, 20);
    }
}

function lineStartOffsets(text) {
    const offsets = [0];
    for (let i = 0; i < text.length; i++) {
        if (text.charCodeAt(i) === 10) offsets.push(i + 1);
    }
    return offsets;
}

function showSearchBar(withReplace) {
    state.isSearching = true;
    els.searchBar.hidden = false;
    els.replaceControls.hidden = !withReplace;
    els.searchNavControls.hidden = !!withReplace;
    highlightAll(els.searchInput.value);
    els.searchInput.focus();
    els.searchInput.select();
}

function hideSearchBar() {
    state.isSearching = false;
    clearHighlights();
    els.searchBar.hidden = true;
    els.editor.focus();
}

function searchNext() {
    if (!els.searchInput.value) return;
    state.searchIndex++;
    scrollToMatch(state.searchIndex);
}

function searchPrev() {
    if (!els.searchInput.value) return;
    state.searchIndex--;
    scrollToMatch(state.searchIndex);
}

function replaceAll() {
    const find = els.searchInput.value;
    if (!find) return;
    const replace = els.replaceInput.value;
    const text = els.editor.value;
    const pattern = new RegExp(find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
    // 置換文字列内の $ をリテラルとして扱う
    const literalReplace = replace.replace(/\$/g, '$$$$');
    const replaced = text.replace(pattern, literalReplace);
    if (replaced === text) {
        toast('置換対象が見つかりませんでした');
        return;
    }

    const caret = els.editor.selectionStart;
    els.editor.value = replaced;
    els.editor.selectionStart = els.editor.selectionEnd = Math.min(caret, replaced.length);
    markDirty();
    scheduleRender();
    scheduleDraftSave();
    highlightAll(find, true);
    toast('一括置換しました');
}

/* =========================================================================
 * 画像の挿入・読み込み
 * ========================================================================= */

function insertAtCursor(text) {
    const start = els.editor.selectionStart;
    const end = els.editor.selectionEnd;
    const value = els.editor.value;
    els.editor.value = value.slice(0, start) + text + value.slice(end);
    els.editor.selectionStart = els.editor.selectionEnd = start + text.length;
    els.editor.focus();
    markDirty();
    scheduleRender();
    scheduleDraftSave();
}

let clipboardImageCounter = 0;

function uniqueFileName(file) {
    if (file.name && !/^image\.(png|jpe?g|gif|webp)$/i.test(file.name)) return file.name;
    const ext = (file.type.split('/')[1] || 'png').replace('jpeg', 'jpg');
    clipboardImageCounter++;
    return 'image-' + Date.now() + '-' + clipboardImageCounter + '.' + ext;
}

function insertImageFiles(files) {
    if (!files.length) return;
    let snippet = '';
    for (const file of files) {
        const name = uniqueFileName(file);
        const blob = file.name === name ? file : new File([file], name, { type: file.type });
        registerAsset(name, blob);
        const alt = name.replace(/\.[^.]+$/, '').replace(/[\[\]]/g, '_');
        snippet += '![' + alt + '](' + encodeMarkdownPath(name) + ')\n';
    }
    insertAtCursor(snippet);
    toast(files.length + '件の画像を挿入しました');
}

async function loadImageFolder() {
    if (!window.showDirectoryPicker) {
        toast('このブラウザはフォルダ選択に未対応です（Chrome / Edge で利用できます）', 'warn');
        return;
    }

    let dir;
    try {
        dir = await window.showDirectoryPicker();
    } catch (e) {
        if (e.name !== 'AbortError') toast('フォルダを開けませんでした: ' + e.message, 'error');
        return;
    }

    const count = await scanImageDirectory(dir, '', 3);
    if (count > 0) {
        renderPreview();
        toast(count + '件の画像を読み込みました');
    } else {
        toast('対応する画像が見つかりませんでした', 'warn');
    }
}

async function scanImageDirectory(dir, prefix, depth) {
    let count = 0;
    try {
        for await (const entry of dir.entries()) {
            const name = entry[0];
            const handle = entry[1];
            if (handle.kind === 'file') {
                if (!IMAGE_EXT_RE.test(name)) continue;
                try {
                    const file = await handle.getFile();
                    registerAsset(prefix + name, file);
                    count++;
                } catch (e) { /* ignore */ }
            } else if (handle.kind === 'directory' && depth > 1) {
                count += await scanImageDirectory(handle, prefix + name + '/', depth - 1);
            }
        }
    } catch (e) { /* ignore */ }
    return count;
}

/* =========================================================================
 * ドキュメント管理
 * ========================================================================= */

function setDocument(text, options) {
    options = options || {};
    state.fileName = options.fileName || null;
    state.mdHandle = options.handle || null;
    state.restoredFromHtml = !!options.restoredFromHtml;
    state.sourceHtmlName = options.sourceHtmlName || null;
    state.dirty = false;
    state.activeTocId = '';

    els.editor.value = text;
    els.editor.scrollTop = 0;
    els.editor.scrollLeft = 0;

    if (state.isSearching) hideSearchBar();

    applyOptionClasses();
    renderPreview();
    updateDocumentStatus();
    saveDraftNow();
}

function markDirty() {
    if (!state.dirty) {
        state.dirty = true;
        updateDocumentStatus();
    }
}

function updateDocumentStatus() {
    let text = '';
    if (state.fileName) {
        text = (state.dirty ? '*' : '') + state.fileName + (state.restoredFromHtml ? '（HTMLから復元）' : '');
    } else if (state.dirty) {
        text = '*（未保存）';
    }

    els.docStatus.textContent = text;
    els.docStatus.title = text;
    document.title = (text ? text + ' — ' : '') + 'SideTOCer Web';
}

/* ── 下書き ── */

function scheduleDraftSave() {
    clearTimeout(state.draftTimer);
    state.draftTimer = window.setTimeout(saveDraftNow, DRAFT_DELAY);
}

function saveDraftNow() {
    try {
        const draft = {
            markdown: els.editor.value,
            fileName: state.fileName,
            restoredFromHtml: state.restoredFromHtml,
            sourceHtmlName: state.sourceHtmlName,
            dirty: state.dirty,
            savedAt: Date.now()
        };
        localStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
    } catch (e) {
        // 容量超過などは無視する
    }
}

function loadDraft() {
    try {
        const raw = localStorage.getItem(DRAFT_KEY);
        return raw ? JSON.parse(raw) : null;
    } catch (e) {
        return null;
    }
}

/* =========================================================================
 * モーダル / トースト
 * ========================================================================= */

function showModal(options) {
    return new Promise(function (resolve) {
        const overlay = document.createElement('div');
        overlay.className = 'modal-overlay';

        const modal = document.createElement('div');
        modal.className = 'modal' + (options.wide ? ' wide' : '');
        modal.setAttribute('role', 'dialog');
        modal.setAttribute('aria-modal', 'true');

        if (options.title) {
            const h2 = document.createElement('h2');
            h2.textContent = options.title;
            modal.appendChild(h2);
        }

        if (options.message) {
            const message = document.createElement('div');
            message.className = 'modal-message';
            message.textContent = options.message;
            modal.appendChild(message);
        }

        if (options.content) {
            modal.appendChild(options.content);
        }

        if (options.note) {
            const note = document.createElement('div');
            note.className = 'modal-note';
            note.textContent = options.note;
            modal.appendChild(note);
        }

        const buttonRow = document.createElement('div');
        buttonRow.className = 'modal-buttons';

        const buttons = options.buttons && options.buttons.length
            ? options.buttons
            : [{ label: 'OK', value: null, primary: true }];

        let cancelValue = null;
        buttons.forEach(function (spec) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'mbtn' + (spec.primary ? ' primary' : '');
            button.textContent = spec.label;
            button.addEventListener('click', function () { close(spec.value); });
            buttonRow.appendChild(button);
            if (!spec.primary) cancelValue = spec.value;
        });
        modal.appendChild(buttonRow);
        overlay.appendChild(modal);
        els.modalRoot.appendChild(overlay);

        const primary = buttonRow.querySelector('.mbtn.primary') || buttonRow.querySelector('.mbtn');
        if (primary) primary.focus();

        function onKeyDown(e) {
            if (e.key === 'Escape') {
                e.preventDefault();
                close(cancelValue);
            }
        }
        document.addEventListener('keydown', onKeyDown);

        function close(value) {
            document.removeEventListener('keydown', onKeyDown);
            overlay.remove();
            resolve(value);
        }

        overlay.addEventListener('mousedown', function (e) {
            if (e.target === overlay) close(cancelValue);
        });
    });
}

async function confirmUnsavedChanges() {
    if (!state.dirty) return true;

    const result = await showModal({
        title: '確認',
        message: '現在のMarkdownに保存されていない変更があります。\n保存しますか？',
        buttons: [
            { label: '保存する', value: 'save', primary: true },
            { label: '保存しない', value: 'discard' },
            { label: 'キャンセル', value: 'cancel' }
        ]
    });

    if (result === 'save') return await saveMarkdown(false);
    return result === 'discard';
}

function toast(message, kind) {
    if (!els.toastRoot) return;
    const div = document.createElement('div');
    div.className = 'toast' + (kind ? ' ' + kind : '');
    div.textContent = message;
    els.toastRoot.appendChild(div);
    window.setTimeout(function () {
        div.style.transition = 'opacity .25s';
        div.style.opacity = '0';
        window.setTimeout(function () { div.remove(); }, 260);
    }, kind === 'error' ? 5000 : 3200);
}

/* =========================================================================
 * ファイル操作
 * ========================================================================= */

function baseNameWithoutExt(name) {
    return String(name || '').replace(/\.[^.\\/]+$/, '');
}

function suggestFileName(ext) {
    const source = state.fileName || state.sourceHtmlName;
    if (source) return baseNameWithoutExt(source) + '.' + ext;
    return 'document.' + ext;
}

async function pickAndOpen() {
    if (window.showOpenFilePicker) {
        try {
            const handles = await window.showOpenFilePicker({
                multiple: false,
                excludeAcceptAllOption: false,
                types: [
                    {
                        description: 'Markdown / SideTOCer HTML',
                        accept: {
                            'text/markdown': ['.md', '.markdown'],
                            'text/html': ['.html', '.htm']
                        }
                    }
                ]
            });
            if (handles && handles[0]) {
                const handle = handles[0];
                const file = await handle.getFile();
                await loadFile(file, handle);
                return;
            }
        } catch (e) {
            if (e.name === 'AbortError') return;
            // ピッカーが使えない場合は input にフォールバック
        }
    }
    els.fileInput.value = '';
    els.fileInput.click();
}

async function loadFile(file, handle) {
    if (!(await confirmUnsavedChanges())) return false;

    const name = file.name || 'document.md';
    const isHtml = /\.(html?|htm)$/i.test(name);

    let text;
    try {
        text = await file.text();
    } catch (e) {
        toast('ファイルを読み込めませんでした: ' + e.message, 'error');
        return false;
    }

    if (isHtml) {
        const restored = await restoreMarkdownFromHtml(text);
        if (!restored) {
            const decompressionUnsupported = typeof DecompressionStream === 'undefined';
            await showModal({
                title: '開けません',
                message: 'このHTMLファイルからSideTOCerのMarkdownを読み取れませんでした。\n\n' +
                    '・SideTOCerの「HTML保存」で出力したHTMLか確認してください。\n' +
                    (decompressionUnsupported
                        ? '・このブラウザは gzip の復元（DecompressionStream）に対応していないため、\n' +
                          '  デスクトップ版が出力したHTMLは復元できません。'
                        : '・古いブラウザではgzipの復元に対応していない場合があります（Chrome / Edge の最新版を推奨）。'),
                buttons: [{ label: 'OK', value: 'ok', primary: true }]
            });
            return false;
        }

        resetAssets();
        restored.images.forEach(function (image) {
            registerAsset(image.src, image.blob);
        });

        setDocument(restored.markdown, {
            fileName: name,
            handle: null,
            restoredFromHtml: true,
            sourceHtmlName: name
        });
        toast('Markdownを復元しました');

        if (restored.images.length) {
            offerImageExport(restored.images, name);
        }
        return true;
    }

    resetAssets();
    setDocument(text, {
        fileName: name,
        handle: handle || null,
        restoredFromHtml: false,
        sourceHtmlName: null
    });
    return true;
}

async function saveMarkdown(asNew) {
    try {
        if (!asNew && state.mdHandle) {
            await writeHandle(state.mdHandle, els.editor.value);
            state.dirty = false;
            updateDocumentStatus();
            saveDraftNow();
            toast('保存しました');
            return true;
        }

        const result = await saveText(els.editor.value, suggestFileName('md'), 'md');
        if (!result) return false;

        state.mdHandle = result.handle;
        state.fileName = result.name;
        state.restoredFromHtml = false;
        state.sourceHtmlName = null;
        state.dirty = false;
        updateDocumentStatus();
        saveDraftNow();
        toast('保存しました: ' + result.name);
        return true;
    } catch (e) {
        toast('保存に失敗しました: ' + (e.message || e), 'error');
        return false;
    }
}

async function writeHandle(handle, text) {
    const writable = await handle.createWritable();
    await writable.write(new Blob([text], { type: 'text/plain;charset=utf-8' }));
    await writable.close();
}

async function saveText(text, suggestedName, kind) {
    const isHtml = kind === 'html';

    if (window.showSaveFilePicker) {
        try {
            const handle = await window.showSaveFilePicker({
                suggestedName: suggestedName,
                types: isHtml
                    ? [{ description: 'HTML ファイル', accept: { 'text/html': ['.html', '.htm'] } }]
                    : [{ description: 'Markdown ファイル', accept: { 'text/markdown': ['.md', '.markdown'] } }]
            });
            await writeHandle(handle, text);
            return { handle: handle, name: handle.name };
        } catch (e) {
            if (e.name === 'AbortError') return null;
            if (e.name !== 'SecurityError' && e.name !== 'NotAllowedError') throw e;
            // 自動化環境などでピッカーが拒否された場合はダウンロードへ
        }
    }

    downloadText(text, suggestedName, isHtml ? 'text/html' : 'text/markdown');
    return { handle: null, name: suggestedName };
}

function downloadText(text, fileName, mime) {
    const blob = new Blob([text], { type: mime + ';charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(function () { URL.revokeObjectURL(url); }, 5000);
}

async function exportHtml() {
    if (!els.editor.value.trim()) {
        toast('マークダウンを入力してください', 'warn');
        return;
    }

    // gzip圧縮に非対応のブラウザでは、デスクトップ版と互換性のないHTMLになる旨を警告する
    if (typeof CompressionStream === 'undefined') {
        const proceed = await showModal({
            title: '互換性の警告',
            message: 'このブラウザは gzip 圧縮（CompressionStream）に対応していません。\n' +
                'Markdown は生の Base64 で埋め込まれます。',
            note: 'このHTMLはデスクトップ版 SideTOCer では復元できません。\n' +
                'ブラウザ版 SideTOCer では復元できます。',
            buttons: [
                { label: 'このまま保存', value: 'save', primary: true },
                { label: 'キャンセル', value: 'cancel' }
            ]
        });
        if (proceed !== 'save') return;
    }

    let html;
    try {
        html = await buildExportHtml();
    } catch (e) {
        console.error(e);
        toast('HTMLの生成に失敗しました: ' + (e.message || e), 'error');
        return;
    }

    try {
        const result = await saveText(html, suggestFileName('html'), 'html');
        if (!result) return;
        state.sourceHtmlName = result.name;
        toast('HTMLを保存しました: ' + result.name);
    } catch (e) {
        toast('HTMLの保存に失敗しました: ' + (e.message || e), 'error');
    }
}

/* =========================================================================
 * HTMLエクスポート
 * ========================================================================= */

async function buildExportHtml() {
    const markdown = els.editor.value;

    const holder = document.createElement('div');
    holder.innerHTML = md.render(markdown);
    wrapTables(holder);
    await embedImages(holder);

    const headings = Array.from(holder.querySelectorAll('h1,h2,h3,h4,h5,h6'));
    ensureHeadingIds(headings);
    const tocEntries = computeTocEntries(headings);

    // プレビュー専用の行番号属性は出力しない
    holder.querySelectorAll('[data-line], [data-line-end]').forEach(function (el) {
        el.removeAttribute('data-line');
        el.removeAttribute('data-line-end');
    });

    const tocHtml = tocEntries.map(function (entry) {
        const indent = (entry.level - 1) * 12;
        const id = escapeAttr(entry.id);
        return '<li style="padding-left:' + indent + 'px"><a href="#' + id + '" data-toc-id="' + id + '">' +
            escapeHtml(entry.prefix + entry.text) + '</a></li>';
    }).join('\n');

    const bodyClasses = [];
    let counterReset = 'none';
    if (settings.autoNumber) {
        bodyClasses.push('auto-numbering');
        counterReset = 'h1';
        if (settings.h2Base) {
            bodyClasses.push('h2-base');
            counterReset = 'h2';
        }
    }
    if (settings.darkMode && !settings.htmlLight) bodyClasses.push('dark-mode');
    if (settings.halfImage) bodyClasses.push('half-image');

    const title = escapeHtml(baseNameWithoutExt(state.fileName || state.sourceHtmlName || 'document'));
    const sourceScript = await buildSourceScript(markdown);

    const bodyAttrs = bodyClasses.length
        ? ' class="' + bodyClasses.join(' ') + '" style="counter-reset: ' + counterReset + ';"'
        : '';

    const navActions = settings.accordion
        ? '<div class="nav-actions">' +
          '<button class="btn-action" onclick="setAllDetails(true)">すべて開く</button>' +
          '<button class="btn-action" onclick="setAllDetails(false)">すべて閉じる</button>' +
          '</div>'
        : '';

    const backToTop = settings.backToTop
        ? '<button id="btn-back-to-top" onclick="window.scrollTo({top:0,behavior:\'smooth\'})" title="上に戻る">↑</button>'
        : '';

    return [
        '<!DOCTYPE html>',
        '<html lang="ja">',
        '<head>',
        '<meta charset="UTF-8">',
        '<meta name="viewport" content="width=device-width,initial-scale=1.0">',
        '<script src="https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.min.js"><\/script>',
        '<title>' + title + '</title>',
        '<!-- SideTOCer: Markdown source (gzip+base64). このHTMLをSideTOCerで開くとMarkdownを復元できます。 -->',
        sourceScript,
        '<style>' + EXPORT_CSS + '</style>',
        '</head>',
        '<body' + bodyAttrs + '>',
        '<nav>',
        '<div class="nav-title">目次</div>',
        '<ul>' + tocHtml + '</ul>',
        navActions,
        '</nav>',
        '<main>',
        holder.innerHTML,
        '</main>',
        backToTop,
        '<script>',
        buildExportScript(),
        '<\/script>',
        '</body>',
        '</html>'
    ].join('\n');
}

async function embedImages(root) {
    const images = Array.from(root.querySelectorAll('img'));
    for (const img of images) {
        const src = img.getAttribute('src') || '';
        if (!src || /^(https?:|data:|\/\/)/i.test(src)) continue;

        const blob = findAsset(src);
        if (!blob) continue;

        try {
            const dataUrl = await blobToDataUrl(blob);
            img.setAttribute(IMAGE_SOURCE_ATTR, src);
            img.setAttribute('src', dataUrl);
        } catch (e) { /* ignore */ }
    }
}

function buildExportScript() {
    const functions = [
        setAllDetails,
        copyCodeBlock,
        decorateCodeBlocks,
        ensureLightbox,
        openLightbox,
        closeLightbox,
        decorateImages,
        initMermaid,
        renderMermaidDiagrams,
        setupExportTocScrollSpy,
        setupBackToTopButton,
        setupPreviewLinkHandling
    ];

    return functions.map(function (fn) { return fn.toString(); }).join('\n\n') +
        '\n\nsetupExportTocScrollSpy();' +
        '\ndecorateCodeBlocks();' +
        '\ndecorateImages();' +
        '\nrenderMermaidDiagrams();' +
        '\nsetupBackToTopButton();' +
        '\nsetupPreviewLinkHandling();\n';
}

async function buildSourceScript(markdown) {
    const compressed = await gzipToBase64(markdown);
    if (compressed !== null) {
        return '<script type="text/x-sidetocer-markdown" id="' + SOURCE_ELEMENT_ID + '">' + compressed + '<\/script>';
    }
    return '<script type="text/x-sidetocer-markdown" id="' + SOURCE_ELEMENT_ID + '" data-encoding="base64">' +
        utf8ToBase64(markdown) + '<\/script>';
}

function escapeHtml(text) {
    return String(text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function escapeAttr(text) {
    return escapeHtml(text);
}

/* =========================================================================
 * HTMLからの復元
 * ========================================================================= */

async function restoreMarkdownFromHtml(htmlText) {
    let doc;
    try {
        doc = new DOMParser().parseFromString(htmlText, 'text/html');
    } catch (e) {
        return null;
    }

    const sourceElement = doc.getElementById(SOURCE_ELEMENT_ID);
    if (!sourceElement) return null;

    const raw = (sourceElement.textContent || '').trim();
    if (!raw) return null;

    let markdown = null;
    if (sourceElement.getAttribute('data-encoding') === 'base64') {
        markdown = base64ToUtf8(raw);
    } else {
        markdown = await gunzipBase64(raw);
    }
    if (markdown === null) return null;

    const images = [];
    doc.querySelectorAll('img[' + IMAGE_SOURCE_ATTR + ']').forEach(function (img) {
        const src = img.getAttribute(IMAGE_SOURCE_ATTR);
        const dataUri = img.getAttribute('src') || '';
        if (!src || !/^data:/i.test(dataUri)) return;
        const blob = dataUriToBlob(dataUri);
        if (blob) images.push({ src: src, blob: blob });
    });

    return { markdown: markdown, images: images };
}

async function offerImageExport(images, htmlName) {
    const supported = !!window.showDirectoryPicker;

    const choice = await showModal({
        title: '画像の保存',
        message: 'HTML内の画像を' + images.length + '件保存できます。\n' +
            'フォルダを選ぶと、元の相対パスへ書き出します（既存ファイルは上書きしません）。',
        note: supported
            ? '「Markdownのみ復元」を選んでも、画像はプレビューに埋め込み表示されます。'
            : 'このブラウザはフォルダへの書き出しに対応していません。画像はプレビューに埋め込み表示されます。',
        buttons: supported
            ? [
                { label: 'フォルダを選んで保存', value: 'save', primary: true },
                { label: 'Markdownのみ復元', value: 'skip' }
            ]
            : [{ label: 'OK', value: 'skip', primary: true }]
    });

    if (choice !== 'save') return;

    let dir;
    try {
        dir = await window.showDirectoryPicker({ mode: 'readwrite' });
    } catch (e) {
        if (e.name !== 'AbortError') toast('フォルダを開けませんでした: ' + e.message, 'error');
        return;
    }

    try {
        const result = await writeImagesToDirectory(dir, images, els.editor.value, htmlName);
        if (result.markdown !== els.editor.value) {
            els.editor.value = result.markdown;
            markDirty();
            renderPreview();
            saveDraftNow();
        }

        const parts = ['画像を' + result.saved + '件保存しました'];
        if (result.skipped) parts.push('既存' + result.skipped + '件はスキップ');
        if (result.failed) parts.push(result.failed + '件失敗');
        toast(parts.join(' / '), result.failed ? 'warn' : '');
    } catch (e) {
        toast('画像の保存に失敗しました: ' + (e.message || e), 'error');
    }
}

async function writeImagesToDirectory(dir, images, markdown, htmlName) {
    const fallbackDir = sanitizeFileName(baseNameWithoutExt(htmlName) + '.files') || 'files';
    const replacements = new Map();
    const usedFallback = new Set();
    let saved = 0;
    let skipped = 0;
    let failed = 0;

    for (const image of images) {
        const original = image.src;
        let relative = safeRelativePath(original);
        let needsRewrite = false;

        if (relative) {
            // 元の表記（./ や URL エンコード）と実際の保存パスが違う場合はMarkdown側も補正する
            needsRewrite = normalizeSrc(original) !== relative;
        } else {
            relative = await buildFallbackPath(dir, fallbackDir, original, image.blob, usedFallback);
            needsRewrite = true;
        }
        if (!relative) { failed++; continue; }

        const parts = relative.split('/').filter(Boolean);
        if (!parts.length) { failed++; continue; }

        try {
            let targetDir = dir;
            for (let i = 0; i < parts.length - 1; i++) {
                targetDir = await targetDir.getDirectoryHandle(parts[i], { create: true });
            }

            const fileName = parts[parts.length - 1];
            const existing = await getFileHandleIfExists(targetDir, fileName);
            if (existing) { skipped++; continue; }

            const fileHandle = await targetDir.getFileHandle(fileName, { create: true });
            const writable = await fileHandle.createWritable();
            await writable.write(image.blob);
            await writable.close();
            saved++;

            if (needsRewrite && !replacements.has(original)) {
                replacements.set(original, encodeMarkdownPath(relative));
            }
        } catch (e) {
            failed++;
        }
    }

    let newMarkdown = markdown;
    replacements.forEach(function (to, from) {
        newMarkdown = newMarkdown.split(from).join(to);
    });

    return { markdown: newMarkdown, saved: saved, skipped: skipped, failed: failed };
}

async function getFileHandleIfExists(dir, name) {
    try {
        return await dir.getFileHandle(name);
    } catch (e) {
        return null;
    }
}

async function buildFallbackPath(dir, fallbackDir, original, blob, used) {
    const base = sanitizeFileName(basenameOf(normalizeSrc(original))) || 'image';
    const dot = base.lastIndexOf('.');
    const stem = dot > 0 ? base.slice(0, dot) : base;
    const ext = dot > 0 ? base.slice(dot) : extensionForBlob(blob);

    let index = 0;
    while (index < 1000) {
        const name = index === 0 ? stem + ext : stem + '_' + (index + 1) + ext;
        const relative = fallbackDir + '/' + name;
        index++;
        if (used.has(relative)) continue;
        used.add(relative);

        const existing = await getFileHandleIfExists(dir, fallbackDir);
        if (existing) {
            const file = await getFileHandleIfExists(existing, name);
            if (file) continue;
        }
        return relative;
    }
    return null;
}

function safeRelativePath(src) {
    let path = String(src || '').split('#')[0].split('?')[0].trim();
    if (!path) return null;
    try { path = decodeURIComponent(path); } catch (e) { /* そのまま */ }
    path = path.replace(/\\/g, '/');

    if (path.startsWith('/') || /^[a-zA-Z]:/.test(path)) return null;

    const parts = path.split('/').filter(Boolean);
    if (!parts.length) return null;
    if (parts.some(function (p) { return p === '..' || p === '.'; })) return null;

    return parts.map(sanitizeFileName).filter(Boolean).join('/');
}

function sanitizeFileName(name) {
    return String(name)
        .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
        .replace(/[. ]+$/g, '')
        .trim();
}

function extensionForBlob(blob) {
    switch (blob.type) {
        case 'image/jpeg': return '.jpg';
        case 'image/gif': return '.gif';
        case 'image/webp': return '.webp';
        case 'image/svg+xml': return '.svg';
        case 'image/bmp': return '.bmp';
        case 'image/avif': return '.avif';
        case 'image/x-icon':
        case 'image/vnd.microsoft.icon': return '.ico';
        default: return '.png';
    }
}

function encodeMarkdownPath(relativePath) {
    return relativePath.split('/').map(function (part) {
        return encodeURIComponent(part).replace(/[!'()*]/g, function (ch) {
            return '%' + ch.charCodeAt(0).toString(16).toUpperCase();
        });
    }).join('/');
}

/* =========================================================================
 * 圧縮 / Base64
 * ========================================================================= */

async function gzipToBase64(text) {
    if (typeof CompressionStream === 'undefined') return null;
    try {
        const stream = new Blob([text], { type: 'text/plain;charset=utf-8' })
            .stream()
            .pipeThrough(new CompressionStream('gzip'));
        const buffer = await new Response(stream).arrayBuffer();
        return bytesToBase64(new Uint8Array(buffer));
    } catch (e) {
        return null;
    }
}

async function gunzipBase64(base64) {
    if (typeof DecompressionStream === 'undefined') return null;
    try {
        const bytes = base64ToBytes(base64.replace(/\s+/g, ''));
        const stream = new Blob([bytes])
            .stream()
            .pipeThrough(new DecompressionStream('gzip'));
        return await new Response(stream).text();
    } catch (e) {
        return null;
    }
}

function bytesToBase64(bytes) {
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
}

function base64ToBytes(base64) {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
}

function utf8ToBase64(text) {
    return bytesToBase64(new TextEncoder().encode(text));
}

function base64ToUtf8(base64) {
    try {
        return new TextDecoder().decode(base64ToBytes(base64.replace(/\s+/g, '')));
    } catch (e) {
        return null;
    }
}

function blobToDataUrl(blob) {
    return new Promise(function (resolve, reject) {
        const reader = new FileReader();
        reader.onload = function () { resolve(String(reader.result)); };
        reader.onerror = function () { reject(reader.error); };
        reader.readAsDataURL(blob);
    });
}

function dataUriToBlob(dataUri) {
    try {
        const match = dataUri.match(/^data:([^;,]*)(?:;[^,]*)?;base64,(.*)$/i);
        if (!match) return null;
        const mime = match[1] || 'application/octet-stream';
        const bytes = base64ToBytes(match[2].replace(/\s+/g, ''));
        return new Blob([bytes], { type: mime });
    } catch (e) {
        return null;
    }
}

/* =========================================================================
 * CSV ↔ Markdown テーブル変換
 * ========================================================================= */

function openCsvTool() {
    const wrap = document.createElement('div');
    wrap.className = 'csv-tool';
    wrap.innerHTML =
        '<div class="csv-grid">' +
        '<div><label for="csv-input">CSV</label><textarea id="csv-input" spellcheck="false" placeholder="a,b,c&#10;1,2,3"></textarea>' +
        '<div class="csv-actions"><button type="button" class="mbtn" data-copy="csv">コピー</button></div></div>' +
        '<div><label for="csv-output">Markdown テーブル</label><textarea id="csv-output" spellcheck="false" placeholder="| a | b | c |&#10;|---|---|---|"></textarea>' +
        '<div class="csv-actions"><button type="button" class="mbtn" data-copy="md">コピー</button>' +
        '<button type="button" class="mbtn primary" data-insert="1">エディタに挿入</button></div></div>' +
        '</div>';

    const csvInput = wrap.querySelector('#csv-input');
    const mdOutput = wrap.querySelector('#csv-output');
    let updating = false;

    function csvToMarkdown() {
        if (updating) return;
        updating = true;
        try {
            const csv = csvInput.value;
            if (!csv.trim()) { mdOutput.value = ''; return; }

            const lines = csv.split(/\r\n|\r|\n/).filter(function (line) { return line.trim().length > 0; });
            if (!lines.length) { mdOutput.value = ''; return; }

            const rows = lines.map(function (line) {
                return line.split(',').map(function (cell) { return cell.trim(); });
            });
            const maxCols = Math.max.apply(null, rows.map(function (row) { return row.length; }));

            let out = '|';
            for (let i = 0; i < maxCols; i++) out += ' ' + (rows[0][i] || '') + ' |';
            out += '\n|';
            for (let i = 0; i < maxCols; i++) out += '---|';
            out += '\n';

            for (let r = 1; r < rows.length; r++) {
                out += '|';
                for (let c = 0; c < maxCols; c++) out += ' ' + (rows[r][c] || '') + ' |';
                out += '\n';
            }

            mdOutput.value = out;
        } finally {
            updating = false;
        }
    }

    function markdownToCsv() {
        if (updating) return;
        updating = true;
        try {
            const markdown = mdOutput.value;
            if (!markdown.trim()) { csvInput.value = ''; return; }

            const lines = markdown.split(/\r\n|\r|\n/)
                .map(function (line) { return line.trim(); })
                .filter(function (line) { return line.length > 0; });

            const csvLines = [];
            for (const line of lines) {
                if (isSeparatorLine(line)) continue;
                let content = line;
                if (content.startsWith('|')) content = content.slice(1);
                if (content.endsWith('|')) content = content.slice(0, -1);
                csvLines.push(content.split('|').map(function (cell) { return cell.trim(); }).join(','));
            }
            csvInput.value = csvLines.join('\r\n');
        } finally {
            updating = false;
        }
    }

    function isSeparatorLine(line) {
        if (!line) return false;
        let hasHyphen = false;
        for (const ch of line) {
            if (ch === '-') hasHyphen = true;
            else if (ch !== '|' && ch !== ':' && !/\s/.test(ch)) return false;
        }
        return hasHyphen;
    }

    csvInput.addEventListener('input', csvToMarkdown);
    mdOutput.addEventListener('input', markdownToCsv);

    wrap.querySelectorAll('[data-copy]').forEach(function (button) {
        button.addEventListener('click', function () {
            const text = button.dataset.copy === 'csv' ? csvInput.value : mdOutput.value;
            copyToClipboard(text);
        });
    });

    const insertButton = wrap.querySelector('[data-insert]');
    insertButton.addEventListener('click', function () {
        if (!mdOutput.value.trim()) return;
        insertAtCursor(mdOutput.value.replace(/\s+$/, '') + '\n');
        toast('Markdownテーブルを挿入しました');
    });

    showModal({
        title: 'CSV ↔ Markdown テーブル変換',
        content: wrap,
        wide: true,
        buttons: [{ label: '閉じる', value: null }]
    });
}

function copyToClipboard(text) {
    if (!text) return;
    if (navigator.clipboard && window.isSecureContext) {
        navigator.clipboard.writeText(text)
            .then(function () { toast('クリップボードにコピーしました'); })
            .catch(function () { toast('コピーに失敗しました', 'error'); });
        return;
    }
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    let copied = false;
    try { copied = document.execCommand('copy'); } catch (e) { copied = false; }
    textarea.remove();
    toast(copied ? 'クリップボードにコピーしました' : 'コピーに失敗しました', copied ? '' : 'error');
}

/* =========================================================================
 * ドロップ / ペースト / スプリッター / ショートカット
 * ========================================================================= */

async function handleDroppedFiles(files) {
    if (!files.length) return;

    const markdownFile = files.find(function (f) { return /\.(md|markdown)$/i.test(f.name); });
    const htmlFile = files.find(function (f) { return /\.(html?|htm)$/i.test(f.name); });
    const images = files.filter(function (f) {
        return IMAGE_EXT_RE.test(f.name) || /^image\//i.test(f.type || '');
    });

    const documentFile = markdownFile || htmlFile;
    let loaded = true;
    if (documentFile) loaded = await loadFile(documentFile, null);

    if (loaded && images.length) insertImageFiles(images);
}

function setupEvents() {
    // ファイル操作
    els.btnOpen.addEventListener('click', pickAndOpen);
    els.btnSave.addEventListener('click', function () { saveMarkdown(false); });
    els.btnSaveAs.addEventListener('click', function () { saveMarkdown(true); });
    els.btnExport.addEventListener('click', exportHtml);
    els.btnCsv.addEventListener('click', openCsvTool);
    els.btnImageFolder.addEventListener('click', loadImageFolder);

    els.btnClear.addEventListener('click', async function () {
        if (els.editor.value.trim() && !(await confirmUnsavedChanges())) return;
        resetAssets();
        setDocument('', { fileName: null, handle: null, restoredFromHtml: false, sourceHtmlName: null });
        els.editor.focus();
    });

    // ファイル入力（ピッカー非対応ブラウザ用）
    els.fileInput.addEventListener('change', async function () {
        const file = els.fileInput.files && els.fileInput.files[0];
        els.fileInput.value = '';
        if (file) await loadFile(file, null);
    });

    // エディタ
    els.editor.addEventListener('input', function () {
        markDirty();
        scheduleRender();
        scheduleDraftSave();
    });

    els.editor.addEventListener('keydown', function (e) {
        if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
            e.preventDefault();
            const start = els.editor.selectionStart;
            const end = els.editor.selectionEnd;
            const value = els.editor.value;
            els.editor.value = value.slice(0, start) + '\t' + value.slice(end);
            els.editor.selectionStart = els.editor.selectionEnd = start + 1;
            markDirty();
            scheduleRender();
            scheduleDraftSave();
        }
    });

    // プレビュー選択 → エディタ同期
    let selectionTimer = 0;
    const syncSelection = function () {
        const selection = window.getSelection();
        if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;
        if (!els.markdownBody.contains(selection.anchorNode)) return;

        window.clearTimeout(selectionTimer);
        selectionTimer = window.setTimeout(function () {
            const selection2 = window.getSelection();
            if (!selection2 || selection2.isCollapsed) return;
            let node = selection2.getRangeAt(0).commonAncestorContainer;
            if (node.nodeType !== 1) node = node.parentElement;
            if (!node) return;
            const block = node.closest ? node.closest('[data-line]') : null;
            if (!block) return;
            selectEditorBlock(block, false);
        }, 160);
    };
    document.addEventListener('mouseup', syncSelection, true);
    document.addEventListener('selectionchange', function () {
        if (window.getSelection().isCollapsed) return;
        syncSelection();
    });

    // プレビューのスクロール
    let scrollTicking = false;
    els.previewScroll.addEventListener('scroll', function () {
        if (settings.backToTop) {
            els.btnBackToTop.classList.toggle('show', els.previewScroll.scrollTop > 100);
        }
        if (scrollTicking) return;
        scrollTicking = true;
        requestAnimationFrame(function () {
            scrollTicking = false;
            updateTocActive();
        });
    }, { passive: true });

    els.btnBackToTop.addEventListener('click', function () {
        els.previewScroll.scrollTo({ top: 0, behavior: 'smooth' });
    });

    // アコーディオン一括操作
    els.btnExpandAll.addEventListener('click', function () { setAllDetails(true); });
    els.btnCollapseAll.addEventListener('click', function () { setAllDetails(false); });

    // 検索
    els.searchInput.addEventListener('input', function () {
        state.searchIndex = -1;
        highlightAll(els.searchInput.value);
    });
    els.searchInput.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') {
            e.preventDefault();
            if (e.shiftKey) searchPrev();
            else searchNext();
        } else if (e.key === 'Escape') {
            e.preventDefault();
            hideSearchBar();
        }
    });
    els.replaceInput.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { e.preventDefault(); replaceAll(); }
        else if (e.key === 'Escape') { e.preventDefault(); hideSearchBar(); }
    });
    els.btnSearchNext.addEventListener('click', searchNext);
    els.btnSearchPrev.addEventListener('click', searchPrev);
    els.btnReplaceAll.addEventListener('click', replaceAll);
    els.btnCloseSearch.addEventListener('click', hideSearchBar);

    // オプション
    bindOption(els.optAccordion, 'accordion');
    bindOption(els.optBackToTop, 'backToTop');
    bindOption(els.optAutoNumber, 'autoNumber');
    bindOption(els.optH2Base, 'h2Base');
    bindOption(els.optDarkMode, 'darkMode');
    bindOption(els.optHtmlLight, 'htmlLight');
    bindOption(els.optHalfImage, 'halfImage');

    // キーボードショートカット
    document.addEventListener('keydown', function (e) {
        if (els.modalRoot && els.modalRoot.children.length > 0) return;

        const mod = e.ctrlKey || e.metaKey;
        if (mod && !e.altKey) {
            const key = e.key.toLowerCase();
            if (key === 's') {
                e.preventDefault();
                saveMarkdown(e.shiftKey);
            } else if (key === 'o') {
                e.preventDefault();
                pickAndOpen();
            } else if (key === 'f') {
                e.preventDefault();
                showSearchBar(false);
            } else if (key === 'h') {
                e.preventDefault();
                showSearchBar(true);
            }
        } else if (e.key === 'Escape' && !els.searchBar.hidden) {
            hideSearchBar();
        }
    });

    // ドラッグ＆ドロップ
    window.addEventListener('dragover', function (e) {
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    });
    window.addEventListener('drop', function (e) {
        if (!e.dataTransfer) return;
        const files = Array.from(e.dataTransfer.files || []);
        if (!files.length) return; // テキストのドラッグなどは既定動作を残す
        e.preventDefault();
        handleDroppedFiles(files);
    });

    // クリップボードからの画像貼り付け
    els.editor.addEventListener('paste', function (e) {
        if (!e.clipboardData || !e.clipboardData.items) return;
        const images = [];
        for (const item of e.clipboardData.items) {
            if (item.kind !== 'file') continue;
            const file = item.getAsFile();
            if (file && /^image\//i.test(file.type)) images.push(file);
        }
        if (images.length) {
            e.preventDefault();
            insertImageFiles(images);
        }
    });

    // 下書き保存
    window.addEventListener('beforeunload', function (e) {
        if (state.dirty) saveDraftNow();
        if (state.dirty) {
            e.preventDefault();
            e.returnValue = '';
        }
    });
    document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'hidden' && state.dirty) saveDraftNow();
    });
}

function setupSplitter() {
    let dragging = false;
    let startX = 0;
    let startWidth = settings.tocWidth;

    els.splitter.addEventListener('pointerdown', function (e) {
        dragging = true;
        startX = e.clientX;
        startWidth = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--toc-width')) || settings.tocWidth;
        els.splitter.classList.add('dragging');
        document.body.style.userSelect = 'none';
        if (els.splitter.setPointerCapture) {
            try { els.splitter.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
        }
        e.preventDefault();
    });

    els.splitter.addEventListener('pointermove', function (e) {
        if (!dragging) return;
        const width = Math.max(160, Math.min(560, startWidth - (e.clientX - startX)));
        settings.tocWidth = Math.round(width);
        document.documentElement.style.setProperty('--toc-width', settings.tocWidth + 'px');
    });

    const endDrag = function () {
        if (!dragging) return;
        dragging = false;
        els.splitter.classList.remove('dragging');
        document.body.style.userSelect = '';
        saveSettings();
    };
    els.splitter.addEventListener('pointerup', endDrag);
    els.splitter.addEventListener('pointercancel', endDrag);

    // ダブルクリックで既定幅に戻す
    els.splitter.addEventListener('dblclick', function () {
        settings.tocWidth = DEFAULTS.tocWidth;
        document.documentElement.style.setProperty('--toc-width', settings.tocWidth + 'px');
        saveSettings();
    });
}

/* =========================================================================
 * 初期化
 * ========================================================================= */

function init() {
    if (!window.markdownit) {
        document.body.innerHTML = '<div style="padding:24px;font-family:sans-serif">' +
            'markdown-it の読み込みに失敗しました。web/vendor フォルダのファイルを確認してください。</div>';
        return;
    }

    setupMarkdown();
    loadSettings();
    cacheElements();
    applySettingsToUI();
    setupEvents();
    setupPreviewLinkHandling();
    setupSplitter();

    const draft = loadDraft();
    if (draft && typeof draft.markdown === 'string' && draft.markdown.trim()) {
        setDocument(draft.markdown, {
            fileName: draft.fileName || null,
            handle: null,
            restoredFromHtml: !!draft.restoredFromHtml,
            sourceHtmlName: draft.sourceHtmlName || null
        });
        if (draft.dirty) {
            state.dirty = true;
            updateDocumentStatus();
        }
        toast('前回の下書きを復元しました');
    } else {
        setDocument(SAMPLE_MD, {
            fileName: null,
            handle: null,
            restoredFromHtml: false,
            sourceHtmlName: null
        });
        state.dirty = false;
        updateDocumentStatus();
        try { localStorage.removeItem(DRAFT_KEY); } catch (e) { /* ignore */ }
    }

    els.editor.focus();
}

/* ── サンプルMarkdown ── */
const SAMPLE_MD = [
    '# プロジェクト設計書',
    '',
    '## 概要',
    '',
    'このアプリは **Markdown → HTML コンバーター** です。',
    '左のエディタに入力すると、リアルタイムでプレビューが表示されます。',
    '**HTML保存** でサイドバーに目次付きのHTMLを保存できます。',
    '',
    '## 使い方',
    '',
    '1. 左のエディタにMarkdownを入力する',
    '2. `開く` でファイルを読み込む',
    '3. `HTML保存` でエクスポート',
    '4. 保存したHTMLを `開く` で選ぶとMarkdownを復元できる（画像保存の確認あり）',
    '',
    '## 対応記法',
    '',
    '### インライン',
    '',
    '- **太字** `**text**`',
    '- *斜体* `*text*`',
    '- `コード` `` `code` ``',
    '- ~~取り消し~~ `~~text~~`',
    '',
    '### コードブロック',
    '',
    '```js',
    'const html = markdownit({ html: true, linkify: true }).render(markdown);',
    '```',
    '',
    '### テーブル',
    '',
    '| 場所 | 機能名 | 詳細 |',
    '|---|---|---|',
    '| ツールバー | CSV↔MD変換 | CSVとMDの表を相互に変換できます。 |',
    '| サイドバー | 目次表示 | 見出しが自動的に目次になり、クリックでジャンプします。 |',
    '| プレビュー | ライトボックス | 画像をクリックすると拡大表示します。 |',
    '',
    '### 画像',
    '',
    'オンライン画像はそのまま表示できます。ローカル画像はエディタへドロップするか、',
    'エディタ上部の `画像フォルダ` から読み込むとプレビューに表示されます。',
    '',
    '[![GITHUB](https://avatars.githubusercontent.com/u/285259335?v=4)](https://github.com/OtabiHirohito)',
    '',
    '### 引用',
    '',
    '> markdown-it によりGFM準拠のMarkdownを変換します。',
    '',
    '### リンク',
    '',
    'URLリンクの例: [GitHub - OtabiHirohito](https://github.com/OtabiHirohito "制作者")',
    '',
    '### 見出しへのジャンプ',
    '',
    '[使い方へジャンプ](#使い方)  ',
    '`[表示名](#見出しID)` と書くと、クリックでその見出しへジャンプします。見出しIDは小文字化・記号除去・空白を `-` に変換したGitHub風で、例えば絵文字付きの `## 📋 動作要件` は `-動作要件` になります。',
    '',
    '### アコーディオン',
    '',
    '<details>',
    '<summary>クリックで展開</summary>',
    '',
    '中身が隠れています。',
    '',
    '</details>',
    '',
    '### 注釈',
    '',
    '注釈[^1]もサポートしています。',
    '',
    '[^1]: ここに注釈の内容が表示されます。',
    '',
    '### Mermaid記法',
    '',
    '```mermaid',
    'graph TD',
    '    A[スタート] --> B{選択}',
    '    B -- はい --> C[成功]',
    '    B -- いいえ --> D[失敗]',
    '```',
    ''
].join('\n');

/* ── エクスポートHTML用CSS ── */
const EXPORT_CSS = [
    "@import url('https://fonts.googleapis.com/css2?family=Noto+Sans+JP:wght@400;700&family=JetBrains+Mono:wght@400;500&display=swap');",
    "*{box-sizing:border-box;margin:0;padding:0}",
    "html{scroll-behavior:smooth}",
    "body{font-family:'Noto Sans JP',sans-serif;background:#ffffff;color:#1a1a1a;display:flex;min-height:100vh}",
    "nav{width:240px;flex-shrink:0;background:#f5f5f5;border-right:1px solid #cccccc;position:sticky;top:0;height:100vh;overflow-y:auto;display:flex;flex-direction:column}",
    ".nav-title{font-size:12px;font-weight:700;color:#404040;padding:12px 16px;border-bottom:1px solid #cccccc;letter-spacing:.05em}",
    "nav ul{list-style:none;padding:6px 0}",
    "nav a{display:block;padding:5px 14px;font-size:13px;color:#1a1a1a;text-decoration:none;border-left:3px solid transparent;transition:all .12s}",
    "nav a:hover{color:#1a56db;border-left-color:#1a56db;background:#e5e5e5}",
    "nav a.toc-active,nav a[aria-current='location']{color:#1a56db;background:#dbeafe;border-left-color:#1a56db;font-weight:700}",
    ".nav-actions{margin-top:auto;padding:10px;border-top:1px solid #cccccc;display:flex;flex-direction:column;gap:8px}",
    "main{flex:1;padding:48px 60px;max-width:1200px}",
    "h1{font-size:1.9em;font-weight:700;margin:0 0 20px;padding-bottom:10px;border-bottom:2px solid #cccccc;scroll-margin-top:20px}",
    "h2{font-size:1.4em;font-weight:700;margin:36px 0 14px;padding-left:10px;border-left:4px solid #1a56db;scroll-margin-top:20px}",
    "h3{font-size:1.15em;font-weight:700;margin:24px 0 10px;scroll-margin-top:20px}",
    "h4{font-size:1em;font-weight:700;margin:18px 0 8px;color:#595959;scroll-margin-top:20px}",
    "h5,h6{font-size:.95em;font-weight:700;margin:14px 0 6px;color:#595959;scroll-margin-top:20px}",
    "p{line-height:1.85;margin-bottom:16px}",
    "code{font-family:'JetBrains Mono',monospace;font-size:.875em;background:#f0f0f0;color:#c0392b;padding:2px 6px;border-radius:3px;border:1px solid #cccccc}",
    "pre{background:#1a1a1a;color:#f0f0f0;border-radius:6px;padding:20px;overflow-x:auto;margin:0}",
    "pre code{background:none;border:none;padding:0;color:#f0f0f0;font-size:.9em;line-height:1.7}",
    ".code-block-wrapper{margin:20px 0}",
    ".code-block-toolbar{display:flex;justify-content:flex-end;margin-bottom:6px}",
    ".code-copy-btn{padding:4px 10px;font-size:12px;background:#f0f0f0;border:1px solid #ccc;border-radius:4px;cursor:pointer;color:#333;line-height:1.4}",
    ".code-copy-btn:hover{background:#e0e0e0}",
    ".code-copy-btn:disabled{opacity:.7;cursor:default}",
    "ul,ol{padding-left:28px;margin-bottom:16px}",
    "li{line-height:1.8;margin-bottom:4px}",
    "ul ul,ul ol,ol ul,ol ol{margin:4px 0}",
    "blockquote{border-left:4px solid #1a56db;padding:10px 18px;margin:20px 0;background:#f0f4ff}",
    "blockquote>:last-child{margin-bottom:0}",
    "a{color:#1a56db}strong{font-weight:700}em{font-style:italic;color:#595959}",
    "hr{border:none;border-top:2px solid #cccccc;margin:32px 0}",
    ".table-scroll{max-width:100%;overflow-x:auto;margin:20px 0}",
    ".table-scroll table{width:max-content;min-width:100%;border-collapse:collapse;margin:0;font-size:.95em}",
    "th,td{white-space:nowrap}",
    "th{background:#e8e8e8;border:1px solid #cccccc;padding:10px 14px;text-align:left;font-weight:700}",
    "td{border:1px solid #cccccc;padding:9px 14px}",
    "tr:nth-child(even) td{background:#f8f8f8}",
    "img{max-width:100%;height:auto}",
    "body.half-image img:not(.lightbox-image){max-width:100% !important;width:min(var(--natural-half-width, 100%), 50%) !important;height:auto !important}",
    "details{border:1px solid #cccccc;border-radius:6px;margin:16px 0;background:#fafafa;overflow:hidden}",
    "details[open]{background:#ffffff}",
    "summary{padding:12px 16px;font-weight:700;cursor:pointer;color:#1a56db;list-style:none;display:flex;align-items:center;gap:8px;border-bottom:1px solid transparent}",
    "details[open]>summary{border-bottom-color:#eeeeee;background:#fafafa}",
    "summary::-webkit-details-marker{display:none}",
    "summary::before{content:'▶';font-size:10px;color:#595959;transition:transform .2s}",
    "details[open]>summary::before{transform:rotate(90deg)}",
    "details details{margin:1px 0 1px 16px}",
    "details>:not(summary){padding:16px 30px}",
    "details ul,details ol{padding-left:24px}",
    ".btn-action{padding:6px 12px;font-size:12px;background:#f0f0f0;border:1px solid #ccc;border-radius:4px;cursor:pointer;color:#333;text-decoration:none}",
    ".btn-action:hover{background:#e0e0e0}",
    "#btn-back-to-top{position:fixed;bottom:30px;right:30px;width:48px;height:48px;background:#1a56db;color:white;border:none;border-radius:50%;cursor:pointer;display:none;align-items:center;justify-content:center;box-shadow:0 2px 10px rgba(0,0,0,0.2);font-size:24px;z-index:1000;text-decoration:none}",
    "#btn-back-to-top:hover{background:#1547b3}",
    ".auto-numbering{counter-reset:h1 h2 h3 h4 h5 h6}",
    ".auto-numbering:not(.h2-base) h1{counter-reset:h2}",
    ".auto-numbering:not(.h2-base) h1::before{counter-increment:h1;content:counter(h1) '. '}",
    ".auto-numbering:not(.h2-base) h2{counter-reset:h3}",
    ".auto-numbering:not(.h2-base) h2::before{counter-increment:h2;content:counter(h1) '.' counter(h2) ' '}",
    ".auto-numbering:not(.h2-base) h3{counter-reset:h4}",
    ".auto-numbering:not(.h2-base) h3::before{counter-increment:h3;content:counter(h1) '.' counter(h2) '.' counter(h3) ' '}",
    ".auto-numbering.h2-base h1::before{content:none}",
    ".auto-numbering.h2-base h2{counter-reset:h3}",
    ".auto-numbering.h2-base h2::before{counter-increment:h2;content:counter(h2) '. '}",
    ".auto-numbering.h2-base h3{counter-reset:h4}",
    ".auto-numbering.h2-base h3::before{counter-increment:h3;content:counter(h2) '.' counter(h3) ' '}",
    ".auto-numbering.h2-base h4{counter-reset:h5}",
    ".auto-numbering.h2-base h4::before{counter-increment:h4;content:counter(h2) '.' counter(h3) '.' counter(h4) ' '}",
    "pre.mermaid{background:none !important;border:none !important;padding:0 !important;overflow:visible !important}",
    ".mermaid{margin:20px 0;text-align:center}",
    ".mermaid svg{max-width:100%;height:auto}",
    "body.dark-mode{background:#1a1a1a;color:#f0f0f0}",
    ".dark-mode nav{background:#262626;border-right-color:#444}",
    ".dark-mode .nav-title{color:#888;border-bottom-color:#444}",
    ".dark-mode nav a{color:#ccc}",
    ".dark-mode nav a:hover{background:#333;color:#60a5fa;border-left-color:#3b82f6}",
    ".dark-mode nav a.toc-active,.dark-mode nav a[aria-current='location']{background:#1e293b;color:#bfdbfe;border-left-color:#60a5fa}",
    ".dark-mode .nav-actions{border-top-color:#444}",
    ".dark-mode h1,.dark-mode h2,.dark-mode h3,.dark-mode h4{color:#ffffff}",
    ".dark-mode h1{border-bottom-color:#444}",
    ".dark-mode h2{border-left-color:#3b82f6}",
    ".dark-mode code{background:#333;color:#ff79c6;border-color:#444}",
    ".dark-mode pre{background:#0d0d0d;border:1px solid #333}",
    ".dark-mode pre code{color:#f8f8f2}",
    ".dark-mode blockquote{background:#1e293b;border-left-color:#3b82f6;color:#cbd5e1}",
    ".dark-mode a{color:#60a5fa}",
    ".dark-mode hr{border-top-color:#444}",
    ".dark-mode th{background:#333;border-color:#444;color:#fff}",
    ".dark-mode td{border-color:#444}",
    ".dark-mode tr:nth-child(even) td{background:#222}",
    ".dark-mode details{background:#262626;border-color:#444}",
    ".dark-mode details[open]{background:#1a1a1a}",
    ".dark-mode summary{color:#60a5fa}",
    ".dark-mode .btn-action{background:#333;color:#eee;border-color:#444}",
    ".dark-mode .btn-action:hover{background:#444}",
    ".dark-mode .code-copy-btn{background:#333;color:#eee;border-color:#444}",
    ".dark-mode .code-copy-btn:hover{background:#444}",
    ".lightbox-overlay{position:fixed;inset:0;background:rgba(0,0,0,.86);display:none;align-items:center;justify-content:center;padding:24px;z-index:2000}",
    ".lightbox-overlay.is-open{display:flex}",
    ".lightbox-panel{position:relative;max-width:min(96vw,1400px);max-height:92vh;display:flex;flex-direction:column;gap:10px}",
    ".lightbox-image{max-width:96vw;max-height:82vh;object-fit:contain;border-radius:8px;box-shadow:0 10px 40px rgba(0,0,0,.45);background:#111}",
    ".lightbox-caption{color:#f0f0f0;font-size:13px;line-height:1.5;text-align:center;max-width:96vw;overflow-wrap:anywhere}",
    ".lightbox-close{position:absolute;top:-12px;right:-12px;width:34px;height:34px;border:none;border-radius:999px;background:#fff;color:#111;font-size:20px;line-height:1;cursor:pointer;box-shadow:0 2px 10px rgba(0,0,0,.35)}",
    ".lightbox-close:hover{background:#e5e5e5}",
    "img.lightbox-enabled{cursor:zoom-in}",
    "@media (max-width:760px){body{display:block}nav{position:static;width:auto;height:auto;max-height:45vh;border-right:none;border-bottom:1px solid #cccccc}main{padding:24px 18px}.dark-mode nav{border-bottom-color:#444}}",
    "::selection{background:#ffeb3b;color:#000}",
    ".dark-mode ::selection{background:#fbc02d;color:#000}"
].join('\n');

/* 起動 */
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
} else {
    init();
}
