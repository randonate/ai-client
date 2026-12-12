// ==================== 公共 Markdown 渲染 (chat_markdown.js) ====================
// 三家聊天页共用这一份，避免各写一遍导致行为不一致。
// chat.js 内部（IIFE）通过 window.ChatRender 取用。
window.ChatRender = (function () {
    'use strict';

    function escapeHtml(s) {
        return String(s).replace(/[&<>"']/g, c => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        }[c]));
    }

    function renderMarkdown(text) {
        if (typeof marked === 'undefined') {
            // marked 没加载：退化成「转义 + 换行」，至少不白屏、不崩
            console.warn('[chat] marked 未加载，Markdown 渲染已降级为纯文本');
            return escapeHtml(text).replace(/\n/g, '<br>');
        }
        let cleanText = text.replace(/\*\*(.*?)\*\*/g, ' **$1** ');
        const rawHtml = marked.parse(cleanText, { breaks: true });
        if (typeof DOMPurify === 'undefined') {
            // 消毒库没加载：宁可显示纯文本，也不能把未消毒的 HTML 塞进 innerHTML
            console.warn('[chat] DOMPurify 未加载，为避免 XSS 已退回纯文本');
            return escapeHtml(text).replace(/\n/g, '<br>');
        }
        return DOMPurify.sanitize(rawHtml, {
            ADD_TAGS: ['table', 'thead', 'tbody', 'tr', 'th', 'td'],
            ADD_ATTR: ['class']
        });
    }

    return { escapeHtml, renderMarkdown };
})();
