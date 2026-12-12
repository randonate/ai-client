// ==================== 档案页逻辑 (profile.js) ====================
// 从 profile.html 内联脚本抽出来：外部脚本由 script-src 'self' 直接放行，
// 不再需要 CSP nonce。
(function () {
    'use strict';

    const formContainer = document.getElementById('form-container');
    const defaultKeys = ['称呼', '年龄', '身份', '学习内容'];

    // 🔒 档案页只持有临时令牌；用户名从服务端返回，不信任本地存储
    const PROFILE_TOKEN = sessionStorage.getItem('profile_token');
    const currentUser = sessionStorage.getItem('profile_username');
    document.getElementById('display-user').textContent = currentUser || '未知用户';

    function backToLogin(msg) {
        if (msg) alert(msg);
        sessionStorage.removeItem('profile_token');
        sessionStorage.removeItem('profile_username');
        window.location.href = 'index.html';
    }

    const placeholders = {
        '称呼': '例如: randonate',
        '年龄': '例如: 13岁',
        '身份': '例如: 初中生',
        '学习内容': '例如: Python 和 API 调用',
        '默认': '例如: 红烧肉'
    };

    function renderRow(key = '', value = '', isFixed = false) {
        const row = document.createElement('div');
        row.className = 'kv-row';

        const keyInput = document.createElement('input');
        keyInput.type = 'text';
        keyInput.placeholder = '属性名';
        keyInput.value = key;
        if (isFixed) keyInput.readOnly = true;

        const valInput = document.createElement('input');
        valInput.type = 'text';
        valInput.placeholder = placeholders[key] || placeholders['默认'];
        valInput.value = value;

        row.appendChild(keyInput);
        row.appendChild(valInput);

        if (!isFixed) {
            const delBtn = document.createElement('button');
            delBtn.className = 'del-row-btn';
            delBtn.textContent = '✕';
            delBtn.onclick = () => row.remove();
            row.appendChild(delBtn);
        } else {
            const placeholder = document.createElement('div');
            placeholder.style.width = '40px';
            row.appendChild(placeholder);
        }

        formContainer.appendChild(row);
    }

    window.onload = async function () {
        if (!PROFILE_TOKEN) {
            backToLogin('请先在主页填写用户名和密码，再进入档案配置。');
            return;
        }

        let existingData = {};
        try {
            const resp = await fetch('/api/get_profile', {
                headers: { 'X-Session-Token': PROFILE_TOKEN }
            });
            if (resp.status === 401) {
                backToLogin('登录状态已失效，请重新登录。');
                return;
            }
            const payload = await resp.json();
            existingData = payload.data || {};
        } catch (e) {}

        defaultKeys.forEach(key => {
            renderRow(key, existingData[key] || '', true);
        });

        for (let key in existingData) {
            if (!defaultKeys.includes(key)) {
                renderRow(key, existingData[key], false);
            }
        }
    };

    document.getElementById('add-btn').onclick = () => {
        renderRow('', '', false);
    };

    document.getElementById('save-profile-btn').onclick = async () => {
        const rows = formContainer.querySelectorAll('.kv-row');
        const payload = {};

        rows.forEach(row => {
            const inputs = row.querySelectorAll('input');
            const key = inputs[0].value.trim();
            const val = inputs[1].value.trim();
            if (key && val) {
                payload[key] = val;
            }
        });

        if (Object.keys(payload).length === 0) {
            alert('你什么都没填呀，请填写后再保存。');
            return;
        }

        try {
            const resp = await fetch('/api/save_profile', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Session-Token': PROFILE_TOKEN
                },
                body: JSON.stringify({ data: payload })
            });
            if (resp.status === 401) {
                backToLogin('登录状态已失效，请重新登录。');
                return;
            }
            const result = await resp.json().catch(() => ({}));
            if (resp.ok && result.status === 'ok') {
                alert('长期档案已更新！');
                sessionStorage.removeItem('profile_token');
                sessionStorage.removeItem('profile_username');
                window.location.href = 'index.html';
            } else {
                alert('保存失败：' + (result.message || '未知原因'));
            }
        } catch (e) {
            alert('保存失败，请检查后端！');
        }
    };

    document.getElementById('back-home-btn').onclick = () => {
        sessionStorage.removeItem('profile_token');
        sessionStorage.removeItem('profile_username');
        window.location.href = 'index.html';
    };
})();
