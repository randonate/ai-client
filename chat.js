// ==================== 核心聊天逻辑 (chat.js) ====================
(function() {
    // 诊断：这三行能直接看出到底是哪个键丢了（不再一头雾水地被踢回首页）
    console.log('[chat.js] sessionStorage:',
        'active_token=', sessionStorage.getItem('active_token'),
        'session_token=', sessionStorage.getItem('session_token'),
        'active_model=', sessionStorage.getItem('active_model'),
        'active_username=', sessionStorage.getItem('active_username'));

    const CONFIG = window.CHAT_CONFIG;
    if (!CONFIG) {
        // 没有配置说明品牌识别失败（比如令牌丢了）——不能白屏，给个出口
        document.body.textContent = '会话信息缺失，正在返回首页...';
        window.location.href = 'index.html';
        return;
    }

    // 🔑 浏览器只持有会话令牌；API Key 全程留在服务器 vault，不再下发。
    //    令牌随标签页关闭而消失，服务端 12 小时滑动过期。
    const SESSION_TOKEN = sessionStorage.getItem('active_token') || sessionStorage.getItem('session_token');
    const ACTIVE_MODEL = sessionStorage.getItem('active_model')
        || (CONFIG && CONFIG.defaultModel)     // 兜底：绝不因为模型名丢了就踢人
        || '';
    const ACTIVE_USERNAME = sessionStorage.getItem('active_username');

    if (!SESSION_TOKEN || !ACTIVE_USERNAME) {
        console.warn('[chat.js] 缺少令牌或用户名，返回首页');
        window.location.href = 'index.html';
        return;
    }
    // 统一成 active_token，后续 logout/鉴权都只认这一个键
    sessionStorage.setItem('active_token', SESSION_TOKEN);
    if (ACTIVE_MODEL) sessionStorage.setItem('active_model', ACTIVE_MODEL);

    const STORAGE_KEY = CONFIG.storageKey + '_' + ACTIVE_USERNAME;
    let sessions = [],
        currentSessionId = null,
        currentAbort = null;
    let fileContent = "",
        fileName = "",
        fileSizeStr = "",
        fileExt = "";

    const inputBox = document.getElementById('user-input');
    const sendBtn = document.getElementById('send-btn');
    const chatBox = document.getElementById('chat-box');
    const sessionListEl = document.getElementById('session-list');
    const mainEl = document.querySelector('.main');
    const fileBtn = document.getElementById('file-upload-btn');
    const fileInput = document.getElementById('file-input');

    const dragOverlay = document.getElementById('drag-overlay');
    const previewModal = document.getElementById('preview-modal');
    const previewTitle = document.getElementById('preview-title');
    const previewBody = document.getElementById('preview-body');
    const closePreview = document.getElementById('close-preview');

    // ===== Tavily 额度兜底提示（2026-12-19 加） =====
    const quotaModal = document.getElementById('quota-modal');
    const quotaModalSub = document.getElementById('quota-modal-sub');
    const quotaCloseBtn = document.getElementById('quota-close-btn');
    const quotaHint = document.getElementById('quota-hint');
    let quotaResetAt = 0;
    let quotaTicker = null;

    function formatDaysLeft(resetAt) {
        // 「N 天后额度重置」：用和重置时间的毫秒差向上取整到天
        const ms = resetAt * 1000 - Date.now();
        if (ms <= 0) return '额度已重置';
        const days = Math.ceil(ms / 86400000);
        return days + ' 天后额度重置';
    }

    function refreshQuotaHint() {
        if (!quotaResetAt) return;
        const text = formatDaysLeft(quotaResetAt);
        quotaHint.textContent = '⚠️ Tavily 额度已用尽，' + text;
        quotaHint.classList.add('show');
        // 到点自动消失（比如跨月了）
        if (text === '额度已重置') {
            quotaResetAt = 0;
            quotaHint.classList.remove('show');
        }
    }

    function showQuotaFallback(resetAt) {
        quotaResetAt = resetAt;
        // 弹窗（每次触发都弹；用户点「知道了」或点遮罩关闭）
        if (quotaModalSub) {
            quotaModalSub.textContent = '已切换为 DeepSeek 官方搜索。' + formatDaysLeft(resetAt) + '。';
        }
        if (quotaModal) quotaModal.classList.remove('hidden');
        refreshQuotaHint();
        // 每分钟刷新一次红字（跨天时少一天）
        if (!quotaTicker) quotaTicker = setInterval(refreshQuotaHint, 60000);
    }

    function hideQuotaFallback() {
        quotaResetAt = 0;
        quotaHint.classList.remove('show');
        if (quotaTicker) { clearInterval(quotaTicker); quotaTicker = null; }
    }

    if (quotaCloseBtn) {
        quotaCloseBtn.onclick = () => quotaModal.classList.add('hidden');
    }
    if (quotaModal) {
        quotaModal.addEventListener('click', (e) => {
            if (e.target === quotaModal) quotaModal.classList.add('hidden');
        });
    }

    // 页面加载时问一次后端：现在是否处于额度耗尽状态（刷新页面也能恢复红字）
    async function checkQuotaStatus() {
        try {
            const r = await fetch('/api/quota_status', {
                headers: { 'X-Session-Token': SESSION_TOKEN },
            });
            const d = await r.json();
            if (d.exhausted && d.reset_at) {
                quotaResetAt = d.reset_at;
                refreshQuotaHint();
                if (!quotaTicker) quotaTicker = setInterval(refreshQuotaHint, 60000);
            } else {
                hideQuotaFallback();
            }
        } catch (e) { /* 忽略：额度接口失败不影响聊天 */ }
    }
    checkQuotaStatus();

    function loadSessions() { try { const raw = localStorage.getItem(STORAGE_KEY); if (raw) sessions = JSON.parse(raw) || []; } catch (e) {} }

    function persist() {
        try {
            // 👇 每次保存前，检查会话数量，如果超过 50 个，就删掉最老的（底部的）
            if (sessions.length > 50) {
                sessions = sessions.slice(0, 50);
            }
            localStorage.setItem(STORAGE_KEY, JSON.stringify(sessions));
        } catch (e) {
            // 如果浏览器存储空间真的满了，直接清空最旧的一半会话，拯救系统
            console.error("存储空间已满，正在清理旧会话...");
            sessions = sessions.slice(0, 20);
            localStorage.setItem(STORAGE_KEY, JSON.stringify(sessions));
        }
    }

    function currentSession() { return sessions.find(s => s.id === currentSessionId); }

    function newSession() {
        const s = { id: Date.now() + Math.random(), title: '新对话', messages: [] };
        sessions.unshift(s);
        currentSessionId = s.id;
        persist();
        renderSidebar();
        renderChat();
    }

    function deleteSession(id) {
        if (currentAbort) return;
        if (!confirm('确定删除这个会话吗？')) return;
        const idx = sessions.findIndex(s => s.id === id);
        if (idx === -1) return;
        sessions.splice(idx, 1);
        if (id === currentSessionId) {
            if (sessions.length === 0) {
                persist();
                newSession();
                return;
            }
            currentSessionId = sessions[0].id;
        }
        persist();
        renderSidebar();
        renderChat();
    }

    function deleteMessage(index) {
        if (currentAbort) return;
        const s = currentSession();
        if (!s) return;
        s.messages.splice(index, 1);
        if (s.messages.length === 0) s.title = '新对话';
        persist();
        renderSidebar();
        renderChat();
    }

    // 双击会话标题改名：输入框内联编辑，回车/失焦保存，Esc 取消
    function startRename(btn, s) {
        if (currentAbort) return;
        if (btn.querySelector('input')) return;   // 已经在编辑了

        const input = document.createElement('input');
        input.type = 'text';
        input.value = s.title;
        input.maxLength = 40;
        input.className = 'session-rename';

        // 用替换而不是追加：那一行原本是文字
        btn.textContent = '';
        btn.appendChild(input);
        input.focus();
        input.select();

        let done = false;
        const finish = (save) => {
            if (done) return;
            done = true;
            const val = input.value.trim();
            if (save && val) {
                s.title = val;
                persist();
            }
            renderSidebar();
        };

        input.onclick = (e) => e.stopPropagation();
        input.ondblclick = (e) => e.stopPropagation();
        input.onkeydown = (e) => {
            e.stopPropagation();
            if (e.key === 'Enter') {
                e.preventDefault();
                finish(true);
            } else if (e.key === 'Escape') {
                e.preventDefault();
                finish(false);
            }
        };
        input.onblur = () => finish(true);
    }

    const RENAME_DELAY = 220;   // 等这么久，看这第二次点击是不是双击
    let pendingClickTimer = null;

    function renderSidebar() {
        sessionListEl.innerHTML = '';
        sessions.forEach(s => {
            const btn = document.createElement('button');
            btn.className = 'session-item' + (s.id === currentSessionId ? ' active' : '');
            btn.textContent = s.title;
            btn.title = s.title + '（双击改名）';

            btn.onclick = () => {
                if (currentAbort) return;
                if (btn.querySelector('input')) return;   // 编辑中不要切走
                // ⚠️ 关键：不要在这里立刻 renderSidebar()。
                //    一旦重渲染，这个按钮节点就被销毁，双击的第二次点击会落到新节点上，
                //    浏览器根本不会派发 dblclick。所以先等一小会儿再切。
                clearTimeout(pendingClickTimer);
                pendingClickTimer = setTimeout(() => {
                    pendingClickTimer = null;
                    if (s.id === currentSessionId) return;
                    currentSessionId = s.id;
                    renderSidebar();
                    renderChat();
                }, RENAME_DELAY);
            };

            btn.ondblclick = (e) => {
                e.stopPropagation();
                // 双击了就别再切会话
                clearTimeout(pendingClickTimer);
                pendingClickTimer = null;
                startRename(btn, s);
            };

            const del = document.createElement('span');
            del.className = 'del-session-btn';
            del.textContent = '✕';
            del.onclick = (e) => {
                e.stopPropagation();
                clearTimeout(pendingClickTimer);
                pendingClickTimer = null;
                deleteSession(s.id);
            };
            btn.appendChild(del);
            sessionListEl.appendChild(btn);
        });
    }

    function createMessageNode(m, index) {
        const div = document.createElement('div');
        div.className = 'message ' + (m.role === 'user' ? 'user' : 'ai');

        if (m.role === 'user') {
            const fileMatch = m.content.match(/【FILE_CARD\|(.*?)\|(.*?)\|(.*?)】/);
            if (fileMatch) {
                const fName = fileMatch[1];
                const fSize = fileMatch[2];
                const fExt = fileMatch[3].toUpperCase();
                const qMatch = m.content.match(/我的问题是：(.*)$/s);
                const question = qMatch ? qMatch[1].trim() : '（请帮我分析一下这个文件）';

                // ⚠️ 文件名/扩展名/问题全部来自外部（网页标题远端可控），
                //    绝不能拼 innerHTML —— 只用 createElement + textContent 构造节点。
                const card = document.createElement('div');
                card.className = 'file-card';
                // setAttribute 会自动转义，不会被当成 HTML 解析
                card.setAttribute('data-content', m.content);
                card.setAttribute('data-name', fName);

                const icon = document.createElement('div');
                icon.className = 'file-icon';
                icon.textContent = fExt === 'PY' ? '🐍' : fExt === 'JSON' ? '📦' : fExt === 'URL' ? '🌐' : '📄';

                const info = document.createElement('div');
                info.className = 'file-info';

                const nameEl = document.createElement('div');
                nameEl.className = 'file-name';
                nameEl.textContent = fName;

                const metaEl = document.createElement('div');
                metaEl.className = 'file-meta';
                metaEl.textContent = fExt + ' ' + fSize;

                info.appendChild(nameEl);
                info.appendChild(metaEl);
                card.appendChild(icon);
                card.appendChild(info);

                const questionEl = document.createElement('div');
                questionEl.style.marginTop = '8px';
                questionEl.style.fontSize = '14px';
                questionEl.textContent = question;

                div.appendChild(card);
                div.appendChild(questionEl);
                div.style.background = 'transparent';
                div.style.padding = '0';
            } else {
                div.textContent = m.content;
            }
        } else {
            div.innerHTML = renderMarkdown(m.content);
        }

        if (index !== undefined && index !== null) {
            const del = document.createElement('button');
            del.className = 'del-msg-btn';
            del.textContent = '✕';
            del.onclick = (e) => {
                e.stopPropagation();
                deleteMessage(index);
            };
            div.appendChild(del);
        }
        return div;
    }

    function renderChat() {
        chatBox.innerHTML = '';
        const s = currentSession();
        mainEl.classList.toggle('welcome', !s || s.messages.length === 0);
        if (s) {
            s.messages.forEach((m, i) => chatBox.appendChild(createMessageNode(m, i)));
        }
        chatBox.scrollTop = chatBox.scrollHeight;
    }

    // 渲染逻辑统一放在 chat_markdown.js，这里只做取用 + 缺失兜底
    const R = window.ChatRender || {};
    const renderMarkdown = R.renderMarkdown || function (text) {
        // 兜底必须转义：绝不能把裸文本当 HTML 塞进 innerHTML
        return String(text).replace(/[&<>"']/g, c => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        }[c])).replace(/\n/g, '<br>');
    };

    function setStreaming(on) {
        if (on) {
            sendBtn.textContent = '■';
            sendBtn.classList.add('stopping');
        } else {
            sendBtn.textContent = '↑';
            sendBtn.classList.remove('stopping');
        }
    }

    function generateTitle(session, userText) {
        let title = userText.replace(/[\r\n]+/g, ' ').replace(/["'“”]/g, '').trim();
        title = title.replace(/^(请|帮我|能不能|能|你可以|我想问一下|我想问|我想|请问|解释一下|解释下|告诉我|写一篇|写一段|关于)/g, '');
        if (title.includes('Python') || title.includes('python')) title = 'Python ' + title.replace(/python/ig, '').replace(/教|学|写/g, '').trim();
        else if (title.includes('怎么做') || title.includes('做法')) title = title.replace(/怎么做|做法|如何做/g, '做法');
        else if (title.length > 8) title = title.slice(0, 8) + '…';
        if (!title) title = '日常对话';
        session.title = title;
        persist();
        renderSidebar();
    }

    function clearFile() {
        fileContent = "";
        fileName = "";
        fileSizeStr = "";
        fileExt = "";
        if (fileInput) fileInput.value = '';
        if (fileBtn) {
            fileBtn.classList.remove('active');
            fileBtn.title = '上传文本文件';
        }
    }

    // 上传上限必须和 backend 的 MAX_TOTAL_CHARS 对齐（2026-12-05 调整）。
    //
    // 历史：这里曾放宽到 200KB 去迁就后端 400000 字符的上限。但 40 万字符
    // ≈ 10~13 万 token，上游经常在 120 秒内吐不出第一个 token 就超时，
    // 表现是「发了没反应 / 流式中断」—— 放宽上传反而让失败更常见。
    //
    // 现在后端 MAX_TOTAL_CHARS = 120000，前端对应收到 110KB：
    //   110KB 文件 ≈ 11.2 万字符，留出约 8K 字符给对话历史和提示词。
    // ⚠️ 两边必须同步改，只改一边会造成「前端放行、后端截断」或反之。
    const MAX_FILE_BYTES = 110 * 1024;

    function processFile(file) {
        if (file.size > MAX_FILE_BYTES) {
            alert(`文件太大了！请选择小于 ${MAX_FILE_BYTES / 1024}KB 的文本文件。`);
            return;
        }
        const reader = new FileReader();
        reader.onload = (evt) => {
            fileContent = evt.target.result;
            fileName = file.name;
            const sizeInKb = file.size / 1024;
            fileSizeStr = sizeInKb < 1 ? (file.size + 'B') : (sizeInKb.toFixed(2) + 'KB');
            fileExt = fileName.split('.').pop() || 'TXT';
            if (fileBtn) {
                fileBtn.classList.add('active');
                fileBtn.title = `已选择: ${fileName}`;
            }
            inputBox.focus();
        };
        reader.readAsText(file);
    }

    if (fileBtn && fileInput) {
        fileBtn.onclick = () => fileInput.click();
        fileInput.onchange = (e) => { const file = e.target.files[0]; if (file) processFile(file); };
    }

    chatBox.addEventListener('click', (e) => {
        const fileCard = e.target.closest('.file-card');
        if (fileCard) {
            const rawContent = decodeURIComponent(fileCard.getAttribute('data-content'));
            const name = fileCard.getAttribute('data-name');
            const match = rawContent.match(/【用户上传了文件：.*?，内容如下】\n([\s\S]*?)\n【文件内容结束】/);
            previewTitle.textContent = name;
            previewBody.textContent = match ? match[1] : '无法读取文件内容';
            previewModal.classList.remove('hidden');
        }
    });

    if (closePreview) closePreview.onclick = () => previewModal.classList.add('hidden');
    if (previewModal) previewModal.onclick = (e) => { if (e.target === previewModal) previewModal.classList.add('hidden'); };

    let dragCounter = 0;
    window.addEventListener('dragenter', (e) => {
        e.preventDefault();
        dragCounter++;
        if (dragOverlay) dragOverlay.classList.add('active');
    });
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('dragleave', (e) => {
        e.preventDefault();
        dragCounter--;
        if (dragCounter === 0 && dragOverlay) dragOverlay.classList.remove('active');
    });
    window.addEventListener('drop', (e) => {
        e.preventDefault();
        dragCounter = 0;
        if (dragOverlay) dragOverlay.classList.remove('active');
        if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
            processFile(e.dataTransfer.files[0]);
            e.dataTransfer.clearData();
        }
    });

    async function sendMessage() {
        if (currentAbort) return;
        const text = inputBox.value.trim();
        if (!text && !fileContent) return;

        const s = currentSession();
        if (!s) return;
        mainEl.classList.remove('welcome');
        if (s.messages.length === 0) {
            s.title = '提取标题中...';
            renderSidebar();
        }

        let finalText = text;

        // 👇 这里是网页解析拦截逻辑
        // 只匹配标准的 URL 字符，自动过滤掉后面跟着的中文或全角括号
        const urlMatch = text.match(/(https?:\/\/[\w\-\.~:\/\?#\[\]@!\$&'\(\)\*\+,;=]+)/g);
        if (!fileContent && urlMatch && urlMatch.length > 0) {
            const targetUrl = urlMatch[0];

            inputBox.value = '正在解析网页... ⏳';
            inputBox.disabled = true;
            sendBtn.disabled = true;

            try {
                const resp = await fetch('/api/fetch_url', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'X-Session-Token': SESSION_TOKEN
                    },
                    body: JSON.stringify({
                        url: targetUrl,
                        model_name: ACTIVE_MODEL
                    })
                });
                const data = await resp.json().catch(() => ({}));

                if (resp.ok && data.status === 'ok') {
                    const tempFileName = data.title || targetUrl;
                    const tempFileSize = (data.text.length / 1024).toFixed(1) + 'KB';
                    finalText = `【FILE_CARD|${tempFileName}|${tempFileSize}|URL】\n【用户上传了文件：${tempFileName}，内容如下】\n${data.text}\n【文件内容结束】\n\n我的问题是：${text.replace(targetUrl, '').trim() || '请帮我总结一下这个网页的内容。'}`;
                } else {
                    if (resp.status === 401) {
                        alert("🔒 登录状态已失效，请返回首页重新登录。");
                        sessionStorage.clear();
                        window.location.href = 'index.html';
                        return;
                    }
                    alert("网页抓取失败：" + (data.message || data.reply || '未知原因'));
                    inputBox.value = text;
                    inputBox.disabled = false;
                    sendBtn.disabled = false;
                    return;
                }
            } catch (e) {
                alert("请求失败：" + e.message);
                inputBox.value = text;
                inputBox.disabled = false;
                sendBtn.disabled = false;
                return;
            } finally {
                inputBox.disabled = false;
                sendBtn.disabled = false;
            }
        } else if (fileContent) {
            finalText = `【FILE_CARD|${fileName}|${fileSizeStr}|${fileExt}】\n【用户上传了文件：${fileName}，内容如下】\n${fileContent}\n【文件内容结束】\n\n我的问题是：${text ? text : '请帮我分析一下这个文件。'}`;
        }

        // 渲染用户气泡（如果有网页解析，这里会直接渲染出带有 URL 的卡片）
        const msgObj = { role: 'user', content: finalText };
        const userMsgNode = createMessageNode(msgObj, null);
        chatBox.appendChild(userMsgNode);

        const tempIndex = s.messages.length;
        const delBtn = document.createElement('button');
        delBtn.className = 'del-msg-btn';
        delBtn.textContent = '✕';
        delBtn.onclick = (e) => {
            e.stopPropagation();
            deleteMessage(tempIndex);
        };
        userMsgNode.appendChild(delBtn);

        inputBox.value = '';
        clearFile();

        // ==================== 👇 下面是你被删掉的灵魂代码 ====================
        const aiMsgDiv = document.createElement('div');
        aiMsgDiv.className = 'message ai';
        aiMsgDiv.innerText = '正在翻阅四书五经... 📜';
        chatBox.appendChild(aiMsgDiv);
        chatBox.scrollTop = chatBox.scrollHeight;

        s.messages.push(msgObj);
        const assistantMsg = { role: 'assistant', content: '' };
        s.messages.push(assistantMsg);
        persist();

        // 清理掉卡片头和文件包裹内容再发给后端（防止后端显示错乱）
        //
        // ============ 缓存前缀稳定性（2026-12-06 定稿） ============
        // 上游按「前缀字节序列」匹配缓存：开头一点变化，后面全部作废。
        //
        // 演进过程（都有实测数据支撑）：
        //   ① .slice(-10) 滑动窗口  → 每轮挤掉最旧一条，第 11 轮命中率归零
        //   ② 阈值切片（16/10）     → 1~16 轮涨到 74%，但切片那一刻归零
        //   ③ 直接不切（当前）      → 历史只增不减，前缀永久稳定
        //
        // 为什么最终选 ③：
        //   - deepseek-flash 上下文 1M，日常对话根本用不到；
        //   - 缓存命中输入仅 0.02 元/M，未命中 1 元/M，差 50 倍；
        //     多发且命中，比少发但 0% 命中便宜得多；
        //   - 本地单人使用，没有并发和被刷额度的风险。
        //
        // 保留的兜底：后端 MAX_MESSAGES / MAX_TOTAL_CHARS 仍在，
        // 真聊到几万轮会被它们挡住，不会把上游撑爆。
        //
        // ⚠️ 唯一残留风险：下面的 filter 会丢掉空消息（流式中断留下的空回复）。
        //    一旦有消息被过滤，后面的消息整体前移一位，前缀仍会断。
        //    彻底解决要给空消息留占位，暂不做。
        const cleaned = s.messages.slice(0, -1)
            .filter(msg => msg.content && msg.content.trim() !== "")
            .map(msg => {
                return { role: msg.role, content: msg.content.replace(/【FILE_CARD\|.*?\|.*?\|.*?】\n/, '') };
            });

        const sendList = cleaned;

        const controller = new AbortController();
        currentAbort = controller;
        setStreaming(true);

        try {
            const resp = await fetch('/chat', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-Session-Token': SESSION_TOKEN },
                body: JSON.stringify({ messages: sendList, model_name: ACTIVE_MODEL }),
                signal: controller.signal
            });

            if (!resp.ok) {
                const errData = await resp.json().catch(() => ({}));
                const error = new Error(errData.reply || errData.message || `HTTP ${resp.status}`);
                error.status = resp.status;
                throw error;
            }

            // ===== Tavily 额度耗尽兜底提示（2026-12-19 加） =====
            // 后端在响应头 X-Search-Fallback 里带「下月重置时间戳」；
            // 有它就弹毛玻璃弹窗 + 左下角显示红字「N 天后额度重置」。
            const fallbackResetAt = resp.headers.get('X-Search-Fallback');
            if (fallbackResetAt) {
                const ts = parseInt(fallbackResetAt, 10);
                if (ts > 0) showQuotaFallback(ts);
            }

            const reader = resp.body.getReader();
            const decoder = new TextDecoder('utf-8');
            let isFirstChunk = true;
            let lastRender = 0;
            const RENDER_INTERVAL = 120;   // 流式渲染节流，避免长回答每 chunk 重排

            while (true) {
                const { done, value } = await reader.read();
                if (done) {
                    currentAbort = null;
                    setStreaming(false);
                    aiMsgDiv.innerHTML = renderMarkdown(assistantMsg.content);
                    persist();
                    if (s.messages.length === 2 && text) generateTitle(s, text);
                    renderChat();
                    return;
                }

                const chunk = decoder.decode(value, { stream: true });
                if (isFirstChunk) {
                    aiMsgDiv.innerText = '';
                    isFirstChunk = false;
                }
                assistantMsg.content += chunk;
                const now = Date.now();
                if (now - lastRender >= RENDER_INTERVAL) {
                    lastRender = now;
                    const isNearBottom = chatBox.scrollHeight - chatBox.scrollTop - chatBox.clientHeight < 50;
                    aiMsgDiv.innerHTML = renderMarkdown(assistantMsg.content);
                    if (isNearBottom) chatBox.scrollTop = chatBox.scrollHeight;
                }
            }
        } catch (err) {
            currentAbort = null;
            setStreaming(false);
            if (err.name === 'AbortError') aiMsgDiv.innerText += ' ⏹️';
            else if (err.status === 401) {
                aiMsgDiv.innerText = '🔒 登录状态已失效，请返回首页重新登录。';
                sessionStorage.clear();
                setTimeout(() => { window.location.href = 'index.html'; }, 1200);
            } else if (err.status === 413 || (err.message || '').includes('对话内容过长')) {
                aiMsgDiv.innerText = '⚠️ 对话内容过长，请新建一个会话再继续。';
            } else if (err.message && err.message.includes('429')) {
                aiMsgDiv.innerText = "⚠️ 触发官方限流，请喝口水等 10 秒后再发。";
                inputBox.disabled = true;
                sendBtn.disabled = true;
                setTimeout(() => {
                    inputBox.disabled = false;
                    sendBtn.disabled = false;
                    inputBox.focus();
                }, 10000);
            } else {
                aiMsgDiv.innerText = "出错啦：" + err.message;
            }
            persist();
        }
    }

    // 🔒 退出登录：先让服务端令牌失效，再清本地
    function logout() {
        try {
            fetch('/api/logout', {
                method: 'POST',
                headers: { 'X-Session-Token': SESSION_TOKEN },
                keepalive: true
            }).catch(() => {});
        } catch (e) {}
        sessionStorage.clear();
        window.location.href = 'index.html';
    }

    // ============ 底部账户区 ============
    document.getElementById('current-user-name').textContent = ACTIVE_USERNAME;
    // 头像缺失时隐藏，避免破图——用 JS 绑事件，不给 HTML 留内联 onerror（CSP 不允许）
    const userLogo = document.getElementById('user-logo');
    if (userLogo) userLogo.addEventListener('error', function () { this.style.display = 'none'; });

    const userMenu = document.getElementById('user-menu');
    const userMenuBtn = document.getElementById('current-user');

    // 菜单默认收起；点用户名展开，点菜单外面自动收起
    userMenu.classList.remove('show');
    userMenuBtn.onclick = (e) => {
        e.stopPropagation();
        userMenu.classList.toggle('show');
    };
    document.addEventListener('click', (e) => {
        if (!userMenu.contains(e.target) && !userMenuBtn.contains(e.target)) {
            userMenu.classList.remove('show');
        }
    });

    document.getElementById('switch-account-btn').onclick = logout;

    // 配置长期档案：用密码换 profile 令牌，再跳到档案页
    document.getElementById('config-profile-btn').onclick = async (e) => {
        e.stopPropagation();
        const pwd = prompt(`请输入「${ACTIVE_USERNAME}」的密码以配置长期档案：`);
        if (pwd === null) return;
        if (!pwd.trim()) {
            alert('密码不能为空。');
            return;
        }
        try {
            const resp = await fetch('/api/profile_token', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ username: ACTIVE_USERNAME, password: pwd })
            });
            const data = await resp.json().catch(() => ({}));
            if (resp.ok && data.status === 'ok' && data.token) {
                sessionStorage.setItem('profile_token', data.token);
                sessionStorage.setItem('profile_username', data.username);
                window.location.href = 'profile.html';
            } else {
                alert('无法进入档案页：' + (data.message || `HTTP ${resp.status}`));
            }
        } catch (err) {
            alert('无法连接后端：' + err.message);
        }
    };

    document.getElementById('delete-account-btn').onclick = async () => {
        const ok = confirm(
            `确定要删除账户「${ACTIVE_USERNAME}」吗？\n\n` +
            `这会一并删除：\n` +
            `· 账号与密码\n` +
            `· 所有 API Key\n` +
            `· 长期档案\n\n` +
            `此操作不可恢复。`
        );
        if (!ok) return;

        // 二次确认：要求手打用户名，防止手滑
        const typed = prompt(`请输入用户名「${ACTIVE_USERNAME}」以确认删除：`);
        if (typed === null) return;
        if (typed.trim() !== ACTIVE_USERNAME) {
            alert('用户名不匹配，已取消删除。');
            return;
        }

        try {
            const resp = await fetch('/api/delete_user', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Session-Token': SESSION_TOKEN
                },
                body: JSON.stringify({ username: ACTIVE_USERNAME, confirm: true })
            });
            const data = await resp.json().catch(() => ({}));
            if (resp.ok && data.status === 'ok') {
                // 本地聊天记录也一起清掉
                try { localStorage.removeItem(STORAGE_KEY); } catch (e) {}
                sessionStorage.clear();
                alert('账户已删除。');
                window.location.href = 'index.html';
            } else {
                alert('删除失败：' + (data.message || `HTTP ${resp.status}`));
            }
        } catch (e) {
            alert('删除失败：' + e.message);
        }
    };

    document.getElementById('toggle-sidebar').onclick = () => document.querySelector('.sidebar').classList.toggle('collapsed');
    document.getElementById('new-chat-btn').onclick = () => {
        if (currentAbort) return;
        if (currentSession()?.messages.length === 0) return inputBox.focus();
        newSession();
        inputBox.focus();
    };
    sendBtn.onclick = () => {
        if (currentAbort) currentAbort.abort();
        else sendMessage();
    };

    inputBox.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
            if (e.isComposing || e.keyCode === 229) return;
            e.preventDefault();
            sendMessage();
        }
    });

    window.addEventListener('keydown', (e) => {
        if (e.ctrlKey && e.shiftKey && e.code === 'KeyK') {
            e.preventDefault();
            if (currentAbort) return;
            newSession();
            inputBox.focus();
        }
        if (e.ctrlKey && e.shiftKey && e.code === 'KeyL') {
            e.preventDefault();
            if (confirm('确定退出登录吗？')) logout();
        }
    });

    chatBox.addEventListener('click', function(e) {
        if (e.target.tagName === 'A') {
            e.preventDefault();
            window.open(e.target.href, '_blank', 'noopener,noreferrer');
        }
    });

    loadSessions();
    if (sessions.length === 0) newSession();
    else {
        currentSessionId = sessions[0].id;
        renderSidebar();
        renderChat();
    }
})();