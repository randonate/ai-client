// ==================== 登录页逻辑 (index.js) ====================
// 从 index.html 内联脚本抽出来：外部脚本由 script-src 'self' 直接放行，
// 不再需要 CSP nonce —— 也就彻底消灭了「HTML 与 CSP 错配」这个坑。
(function () {
    'use strict';

    // ---------- 模型清单 ----------
    const modelOptions = {
        // K2 全系（k2.6 / k2.7-code）官方公告 2026-12 底退役，已移除
        // K3 系列三档：pro 最便宜；highspeed 是同一模型加速，价格翻倍
        kimi: [
            { value: 'kimi-k3.1-pro', label: 'K3.1 Pro(实惠)' },
            { value: 'kimi-k3.1-pro-highspeed', label: 'K3.1 Pro 高速(更快)' },
            { value: 'kimi-k3', label: 'K3(综合)' }
        ],
        deepseek: [
            { value: 'deepseek-flash', label: 'DeepSeek Flash(实惠)' },
            { value: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro(旗舰)' }
        ],
        // glm-5.3-flash 放首位 = 默认选中；5.4 与 5.3 同价（¥8/¥28）但更强
        glm: [
            { value: 'glm-5.3-flash', label: 'GLM-5.3 Flash(实惠)' },
            { value: 'glm-5.3', label: 'GLM-5.3(综合)' },
            { value: 'glm-5.4', label: 'GLM-5.4(旗舰)' }
        ]
    };

    // 每个品牌一个 API Key 判断规则（只做格式粗筛，真正的校验在后端 /api/test_key）
    function keyMatchesBrand(key, brand) {
        if (!key) return true;
        if (brand === 'glm') {
            return /^[0-9a-fA-F]{32}$/.test(key) ||
                   /^[0-9a-zA-Z_-]+\.[0-9a-zA-Z_-]+$/.test(key);
        }
        return key.startsWith('sk-');
    }

    const PAGE = 'chat.html';
    const errorMsg = document.getElementById('error-msg');
    const modelSelect = document.getElementById('model-select');
    const keyContainer = document.getElementById('key-container');
    const apikeyInput = document.getElementById('apikey');
    const keyToggle = document.getElementById('key-toggle');
    const usernameInput = document.getElementById('username');
    const passwordInput = document.getElementById('password');
    const userListEl = document.getElementById('user-list');
    const userToggle = document.getElementById('user-toggle');
    const enterBtn = document.getElementById('enter-btn');

    // ---------- 密钥输入区：可折叠 ----------
    // 默认收起。后端返回 need_key 时会自动展开（见 login 分支）。
    function setKeyPanel(open) {
        keyContainer.style.display = open ? 'block' : 'none';
        keyToggle.textContent = open ? '− 收起' : '＋ 配置该模型密钥';
        keyToggle.classList.toggle('open', open);
        if (open) apikeyInput.focus();
    }

    keyToggle.onclick = () => {
        setKeyPanel(keyContainer.style.display === 'none');
    };

    function currentBrand() {
        const checked = document.querySelector('input[name="brand"]:checked');
        return checked ? checked.value : 'kimi';
    }

    function renderModelOptions() {
        const brand = currentBrand();
        modelSelect.innerHTML = '';
        (modelOptions[brand] || []).forEach(item => {
            const opt = document.createElement('option');
            opt.value = item.value;
            opt.textContent = item.label;
            modelSelect.appendChild(opt);
        });
    }

    // 用户列表全部用 textContent 写入：用户名是用户自填的，绝不能当 HTML
    // 后端现在只返回 [{username}]，这里同时兼容纯字符串数组（老接口格式）
    function renderUserList(users) {
        userListEl.innerHTML = '';
        if (!users || users.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'empty';
            empty.textContent = '还没有记下的账号';
            userListEl.appendChild(empty);
            return;
        }
        users.forEach(entry => {
            const name = typeof entry === 'string'
                ? entry
                : (entry && entry.username) || '';
            if (!name) return;
            const row = document.createElement('div');
            row.className = 'user-row';
            row.textContent = name;
            row.onclick = () => {
                usernameInput.value = name;
                passwordInput.value = '';        // 密码永不预填
                passwordInput.focus();
                userListEl.classList.remove('show');
            };
            userListEl.appendChild(row);
        });
    }

    async function prefillUsername() {
        try {
            const resp = await fetch('/api/list_users');
            const data = await resp.json().catch(() => ({}));
            const users = data.users || [];
            renderUserList(users);
            const firstName = users.length
                ? (typeof users[0] === 'string'
                    ? users[0]
                    : (users[0] && users[0].username) || '')
                : '';
            if (!usernameInput.value && firstName) {
                usernameInput.value = firstName;
            }
        } catch (e) {
            renderUserList([]);
        }
    }

    userToggle.onclick = (e) => {
        e.stopPropagation();
        userListEl.classList.toggle('show');
    };
    document.addEventListener('click', (e) => {
        if (!userListEl.contains(e.target) && !userToggle.contains(e.target)) {
            userListEl.classList.remove('show');
        }
    });

    // 注：原来的 refreshKeyStatus() 已移除（2026-12-12）。
    //     它调 /api/key_status 想提前知道"这个品牌存没存 key"，但：
    //       1. 前端没传 username，后端直接返回 400 —— 它从来没成功过；
    //       2. 就算传了也是无鉴权接口，能被人拿去探测"谁存了哪些 key"；
    //       3. 现在改成"可折叠提示"后，不需要预测，点开就是填，不点就是不填。
    //     所以整段删掉：少一次必失败的请求，日志也干净了。

    document.querySelectorAll('input[name="brand"]').forEach(r => {
        r.onchange = renderModelOptions;
    });

    window.onload = function () {
        renderModelOptions();
        prefillUsername();
    };

    enterBtn.onclick = async function () {
        const brand = currentBrand();
        const model = modelSelect.value;
        const username = usernameInput.value.trim();
        const password = passwordInput.value;
        const key = apikeyInput.value.trim();
        const btn = this;

        errorMsg.textContent = '';
        errorMsg.className = 'error-text';

        if (!username) { errorMsg.textContent = '请输入用户名'; return; }
        if (!password) { errorMsg.textContent = '请输入密码'; return; }
        if (key && !keyMatchesBrand(key, brand)) {
            errorMsg.textContent = '这个 API Key 格式不像该品牌的密钥，请检查。';
            return;
        }

        btn.disabled = true;
        btn.textContent = '验证中...';

        try {
            // 密钥非空 → 先验一遍再存；密钥空 → 说明存档里已有，直接用
            if (key) {
                const testResp = await fetch('/api/test_key', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ brand: brand, api_key: key })
                });
                const testData = await testResp.json().catch(() => ({}));
                if (!testResp.ok || testData.status !== 'ok') {
                    throw new Error(testData.message || testData.error || '密钥验证失败');
                }
            }

            const loginResp = await fetch('/api/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    username: username,
                    password: password,
                    model_type: brand,      // 品牌：kimi / deepseek / glm
                    model: model,           // 具体型号：kimi-k3.1-pro 之类
                    api_key: key
                })
            });
            const loginData = await loginResp.json().catch(() => ({}));

            if (loginResp.status === 402 || loginData.status === 'need_key') {
                // 后端说这个品牌还没配密钥：展开输入框让用户填。
                // ⚠️ 这里 **return 而不是 throw**（2026-12-12 改）：
                //    以前 throw 一下走 catch，会显示一行红字错误——但这根本不算"出错了"，
                //    只是"还差一步"。用 return 干净退出，让 finally 正常恢复按钮，
                //    用户看到的是展开的输入框 + 一句提示，而不是一个红色报错。
                setKeyPanel(true);
                errorMsg.textContent = loginData.message ||
                    '这个品牌还没有配置 API Key，填写后再点一次「验证并进入」。';
                return;
            }
            if (!loginResp.ok || loginData.status !== 'ok') {
                throw new Error(loginData.message || loginData.error || '登录失败');
            }
            if (!loginData.token) {
                throw new Error('登录返回里没有令牌，请检查后端版本');
            }

            // 登录令牌放 sessionStorage：关掉标签页就失效
            // ⚠️ 必须叫 active_token：chat.js 读的就是这个键，写错名字会被直接踢回首页
            sessionStorage.setItem('active_token', loginData.token);
            sessionStorage.setItem('session_token', loginData.token);
            // active_model 必须非空：chat.html 用它 split('-')[0] 反推品牌，
            // 空值会让 BRAND_META 查不到 → 直接跳回 index.html
            sessionStorage.setItem('active_model',
                loginData.model || model || brand);
            // 第二保险：就算 active_model 出问题，chat.html 还能从 active_brand 认出品牌
            sessionStorage.setItem('active_brand', brand);
            sessionStorage.setItem('active_username',
                loginData.username || username || '');
            window.location.href = PAGE;
        } catch (err) {
            errorMsg.textContent = err.message || '出错了';
        } finally {
            btn.disabled = false;
            btn.textContent = '验证并进入';
        }
    };

    passwordInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') enterBtn.click();
    });
})();
