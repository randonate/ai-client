// ==================== 聊天页加载期配置 (chat_config.js) ====================
// 从 chat.html 内联脚本抽出来：外部脚本由 script-src 'self' 直接放行，
// 不再需要 CSP nonce —— 也就彻底消灭了「HTML 与 CSP 错配」这个坑。
//
// ⚠️ 必须在 chat.js 和 chat_markdown.js 之前加载：
//    chat.js 的 IIFE 一上来就取 window.CHAT_CONFIG，取不到就跳回首页。

// 品牌元数据：名称、图标、主色调。页面本身不绑定任何一家。
(function () {
    'use strict';

    const BRAND_META = {
        kimi:     { name: 'Kimi',     logo: 'kimi_logo.png',     color: '#0078d4', rgb: '0, 120, 212',   dark: '#0060a8' },
        deepseek: { name: 'DeepSeek', logo: 'deepseek_logo.png', color: '#4d6bfe', rgb: '77, 107, 254', dark: '#3a54d6' },
        glm:      { name: 'GLM',      logo: 'glm_logo.png',      color: '#10b981', rgb: '16, 185, 129', dark: '#059669' }
    };

    // 品牌反推：先看模型名，再看令牌里记的品牌。
    // 品牌名本身也能 split 出自己（'glm'.split('-')[0] === 'glm'），所以两者通用。
    const ACTIVE_MODEL_EARLY =
        sessionStorage.getItem('active_model') ||
        sessionStorage.getItem('active_brand') ||
        '';
    const BRAND_KEY = ACTIVE_MODEL_EARLY.split('-')[0];
    const META = BRAND_META[BRAND_KEY];

    console.log('[chat_config] active_model=', sessionStorage.getItem('active_model'),
                'active_brand=', sessionStorage.getItem('active_brand'),
                'brand=', BRAND_KEY, 'meta=', !!META);

    if (!META) {
        // 品牌都认不出来，说明登录时没把信息写进来——回首页重登，别渲染半个界面
        console.warn('[chat_config] 品牌识别失败，返回首页');
        window.location.href = 'index.html';
        return;
    }

    const root = document.documentElement;
    root.style.setProperty('--theme', META.color);
    root.style.setProperty('--theme-dark', META.dark);
    root.style.setProperty('--theme-rgb', META.rgb);

    document.title = META.name + ' 助手';
    document.addEventListener('DOMContentLoaded', function () {
        const logo = document.getElementById('brand-logo');
        logo.src = META.logo;
        logo.alt = META.name;
        logo.addEventListener('error', function () { this.style.display = 'none'; });
        const input = document.getElementById('user-input');
        if (input) input.placeholder = META.name + ' 随时为您效劳...';
    });

    window.CHAT_CONFIG = {
        modelBrand: BRAND_KEY,
        storageKey: BRAND_KEY + '_sessions_v1',
        defaultModel: ACTIVE_MODEL_EARLY,
        meta: META
    };
})();
