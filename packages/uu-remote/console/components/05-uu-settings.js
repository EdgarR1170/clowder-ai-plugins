// Owner-only UU settings. Use the same revisioned configuration API as the host.
(function () {
  window.__CLOWDER_UU_SETTINGS__ = ({ dialog, body, note, config, rpc, wizard, button, back }) => {
    const save = dialog.querySelector('[data-do=refresh]');
    save.dataset.do = 'save';
    save.className = 'primary';
    save.textContent = '保存设置';
    const events = ['pushOnConfirmations', 'pushOnMentions', 'pushOnDone'];
    const reserved = [3001, 3002, 3003, 3004, 3011, 3012, 5102, 6379, 6397, 6398, 6399];
    const find = (key) => body.querySelector(`[name="${key}"]`);
    let revision,
      initial,
      hasSecret,
      busy = false,
      stale = false;
    const select = (key, label, choices) =>
      `<label>${label}<select name="${key}">${Object.entries(choices)
        .map(([value, text]) => `<option value="${value}">${text}</option>`)
        .join('')}</select></label>`;
    function snapshot(plugin) {
      const fields = Object.fromEntries(plugin.configFields.map((f) => [f.key, f]));
      const values = {};
      const defaults = {};
      for (const key of [
        'autoRotateMode',
        'holdToApproveMs',
        'quickPhrases',
        'port',
        'pushChannel',
        'pushTarget',
        'pushTiming',
        'uuDeepLink',
        ...events,
      ]) {
        const f = fields[key];
        defaults[key] = String(f.default ?? '');
        values[key] = String(f.currentValue ?? f.default ?? '');
      }
      return { values, defaults, secret: !!fields.pushSecret.currentValue, revision: plugin.lifecycleRevision };
    }
    function render(data) {
      initial = data.values;
      hasSecret = data.secret;
      revision = data.revision;
      stale = false;
      body.innerHTML = `<div class="ca-uu-intro"><div><strong>竖屏工作台</strong><small>首次使用，先连接电脑和手机</small></div><div class="ca-uu-tools">${button('guide', '连接向导')}${button('check-connection', '测试连接')}</div></div>
        <p role="status" data-uu-result hidden></p>
        <form class="ca-uu-form">
        ${select('autoRotateMode', 'UU 连接时自动旋转', { 'phone-aspect': '仅手机比例的虚拟屏（推荐）', auto: '所有 UU 虚拟屏', off: '关闭自动旋转' })}
        <label>审批长按时长（毫秒）<input name="holdToApproveMs" type="number" required min="0" max="3000"><small>建议 600 毫秒。设为 0 时改用二次确认。</small></label>
        <label>快捷短语<textarea name="quickPhrases" rows="2" maxlength="65536"></textarea><small>用逗号或换行分隔，最多 10 条。留空恢复默认。</small></label>
        <details><summary>手机通知 · <span></span></summary>
        ${select('pushChannel', '通知通道', { off: '关闭推送', 'wechat-personal': '微信个人连接器', ntfy: 'ntfy', wxpusher: 'WxPusher', wecom: '企业微信机器人', serverchan: 'Server酱 Turbo', serverchan3: 'Server酱³' })}
        <div data-wechat><p>微信需确认接收人。登录、测试和提醒偏好都在微信向导中完成。</p>${button('wechat', '设置微信提醒')}</div>
        <div data-other>
        <label><span></span><input name="pushTarget" autocomplete="off"></label>
        <label><span></span><input name="pushSecret" type="password" autocomplete="new-password"></label>
        <label><input type="checkbox" name="clearSecret">清除已保存的密钥</label>
        <label>点击通知唤醒 UU 的链接<input name="uuDeepLink" placeholder="uuremote://"></label>
        ${select('pushTiming', '自动提醒时机', { leaving: '离开电脑时提醒', always: '始终提醒' })}
        ${events.map((key, i) => `<label><input type="checkbox" name="${key}">${['需要确认或回答问题', '猫猫 @ 我', '长任务完成'][i]}</label>`).join('')}
        ${button('test', '发送测试通知')}</div></details>
        <details><summary>高级设置</summary><label>本机回环端口<input type="number" name="port" required min="1024" max="65535"><small>默认 48125，仅监听 127.0.0.1。修改后本机兜底页需使用新端口。</small></label></details>
        </form>`;
      for (const [key, value] of Object.entries(initial)) {
        if (events.includes(key)) find(key).checked = value === 'true';
        else find(key).value = value;
      }
      body.querySelector('form').onsubmit = (e) => e.preventDefault();
      updateChannel();
      note.textContent = '';
    }
    function updateChannel() {
      const channel = find('pushChannel').value;
      const same = channel === initial.pushChannel;
      const ntfy = channel === 'ntfy';
      const other = !['off', 'wechat-personal'].includes(channel);
      body.querySelector('summary span').textContent = find('pushChannel').selectedOptions[0].text;
      body.querySelector('[data-wechat]').hidden = channel !== 'wechat-personal';
      body.querySelector('[data-other]').hidden = !other;
      const target = find('pushTarget'),
        secret = find('pushSecret');
      target.parentElement.hidden = !ntfy && channel !== 'wxpusher';
      target.previousElementSibling.textContent = ntfy ? 'ntfy 频道名或 HTTPS 地址' : 'WxPusher UID';
      target.value = same ? initial.pushTarget : '';
      secret.value = '';
      secret.previousElementSibling.textContent =
        { ntfy: '访问令牌（公开频道可留空）', wxpusher: 'AppToken', wecom: '企业微信 Webhook URL' }[channel] ||
        'SendKey';
      secret.placeholder = same && hasSecret ? '已保存，留空保留' : '';
      find('clearSecret').checked = false;
      find('clearSecret').parentElement.hidden = !(same && hasSecret && ntfy);
      find('uuDeepLink').parentElement.hidden = !ntfy;
    }
    function changes() {
      const channel = find('pushChannel').value;
      const other = !['off', 'wechat-personal'].includes(channel);
      const keys = ['port', 'autoRotateMode', 'holdToApproveMs', 'quickPhrases'];
      if (channel !== 'wechat-personal') keys.push('pushChannel');
      if (other) keys.push('pushTiming', ...events);
      if (channel === 'ntfy') keys.push('uuDeepLink');
      if (['ntfy', 'wxpusher'].includes(channel)) keys.push('pushTarget');
      const updates = [];
      for (const key of keys) {
        let value = events.includes(key) ? String(find(key).checked) : find(key).value.trim();
        if (value === initial[key].trim()) continue;
        if (key === 'quickPhrases') value = value.replace(/\r?\n/g, ',');
        if (value !== initial[key]) updates.push({ key, value: value || null });
      }
      if (other) {
        const secret = find('pushSecret').value.trim();
        if (secret || find('clearSecret').checked || (hasSecret && channel !== initial.pushChannel))
          updates.push({ key: 'pushSecret', value: secret || null });
      }
      return updates;
    }
    function validate(updates) {
      const channel = find('pushChannel').value;
      const invalid = (key, message) => {
        const input = find(key);
        const details = input.closest('details');
        if (details) details.open = true;
        input.focus();
        return message;
      };
      if (!find('holdToApproveMs').validity.valid) return invalid('holdToApproveMs', '请输入 0 到 3000 的整数');
      if (!find('port').validity.valid || reserved.includes(Number(find('port').value)))
        return invalid('port', '请选择 1024 到 65535 的非保留端口');
      if (
        find('quickPhrases')
          .value.split(/[,，\n]/)
          .filter((x) => x.trim()).length > 10
      )
        return invalid('quickPhrases', '最多填写 10 条快捷短语');
      if (channel === 'wechat-personal' && channel !== initial.pushChannel) return '请点「设置微信提醒」完成接收人确认';
      if (!updates.some((u) => u.key.startsWith('push')) || channel === 'off') return;
      if (
        channel === 'ntfy' &&
        find('pushTarget').value.includes('://') &&
        !/^https:\/\//i.test(find('pushTarget').value.trim())
      )
        return invalid('pushTarget', 'ntfy 服务地址必须使用 HTTPS');
      if (!events.some((k) => find(k).checked)) return invalid(events[0], '请至少选择一类提醒');
      const same = channel === initial.pushChannel;
      const target = find('pushTarget').value.trim();
      if (['ntfy', 'wxpusher'].includes(channel) && !target) return invalid('pushTarget', '请填写推送目标');
      const fresh = find('pushSecret').value.trim();
      if (
        channel === 'ntfy' &&
        same &&
        hasSecret &&
        target !== initial.pushTarget &&
        !fresh &&
        !find('clearSecret').checked
      )
        return invalid('pushSecret', '目标已更改，请重新填写令牌或勾选清除密钥');
      if (channel !== 'ntfy' && !fresh && !(same && hasSecret) && !(channel === 'wecom' && same && target))
        return invalid('pushSecret', '请填写当前通道的密钥');
    }
    function setBusy(value) {
      busy = value;
      body.inert = value;
      save.disabled = value || !initial || stale;
    }
    async function load() {
      setBusy(true);
      note.textContent = '正在读取设置…';
      try {
        render(snapshot(await config.read()));
      } catch {
        initial = null;
        note.textContent = '无法读取设置';
        body.innerHTML = button('retry', '重新读取') + ' ' + button('guide', '连接向导');
      } finally {
        setBusy(false);
      }
    }
    async function submit() {
      const updates = changes();
      const error = validate(updates);
      if (error || !updates.length) {
        note.textContent = error || '设置没有变化';
        return;
      }
      setBusy(true);
      note.textContent = '正在保存…';
      try {
        await config.write(revision, updates);
        const next = snapshot(await config.read());
        if (
          updates.some(({ key, value }) =>
            key === 'pushSecret' ? next.secret !== !!value : next.values[key] !== (value ?? next.defaults[key]),
          )
        )
          throw Error();
        const opened = [...body.querySelectorAll('details')].map((el) => el.open);
        const top = body.scrollTop;
        render(next);
        body.querySelectorAll('details').forEach((el, i) => (el.open = opened[i]));
        body.scrollTop = top;
        note.textContent = '设置已保存';
      } catch (e) {
        stale = e.status === 409;
        note.textContent = stale ? '配置已在其他地方更改，请重新读取。' : '未确认保存结果，请重新读取后检查。';
        note.append(' ', document.createElement('button'));
        note.lastChild.dataset.do = 'retry';
        note.lastChild.textContent = '重新读取';
      } finally {
        setBusy(false);
      }
    }
    const discard = () => !initial || !changes().length || window.confirm('有未保存的 UU 设置，确定放弃修改？');
    dialog.addEventListener('cancel', (e) => {
      if (busy || !discard()) e.preventDefault();
    });
    body.addEventListener('change', (e) => {
      if (e.target.name === 'pushChannel') updateChannel();
    });
    body.addEventListener('input', (event) => {
      if (event.target.name === 'pushSecret') find('clearSecret').checked = false;
      if (event.target.name === 'clearSecret') find('pushSecret').value = '';
      if (event.target.name === 'port') body.querySelector('[data-uu-result]').hidden = true;
      if (!stale) note.textContent = '修改后请保存设置';
    });
    dialog.addEventListener('click', async (e) => {
      const action = e.target.closest('[data-do]')?.dataset.do;
      if (!action || busy) return;
      if (action === 'save') return submit();
      if (action === 'check-connection') {
        const result = body.querySelector('[data-uu-result]');
        result.hidden = false;
        if (find('port').value !== initial.port) {
          result.textContent = '请先保存端口设置再测试。';
          return;
        }
        setBusy(true);
        result.textContent = '正在检查本机服务和 UU 会话…';
        try {
          result.textContent = (await rpc('onboarding-check-connection')).message;
        } catch {
          result.textContent = '无法获取连接状态，请确认插件已启用后重试。';
        } finally {
          setBusy(false);
        }
        return;
      }
      if (action === 'test') {
        if (changes().length) {
          note.textContent = '请先保存设置再测试';
          return;
        }
        setBusy(true);
        note.textContent = '正在发送…';
        try {
          note.textContent = (await rpc('onboarding-test-current')).message || '测试通知已发送';
        } catch {
          note.textContent = '发送失败，请检查通道、目标和密钥';
        } finally {
          setBusy(false);
        }
        return;
      }
      if (!discard()) return;
      if (action === 'retry') return load();
      dialog.close();
      if (action === 'back') back();
      if (action === 'guide' || action === 'wechat') wizard(action === 'guide' ? 1 : 3, true);
    });
    void load();
  };
})();
