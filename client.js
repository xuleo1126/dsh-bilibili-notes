// Client half: a small status and control page in DSH Settings.
window.__ModuleLoader__.load({
  id: 'dsh-bilibili-notes',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useCallback } = React;

    const S = {
      page: { maxWidth: 900, margin: '0 auto', padding: '8px 4px 40px', color: 'var(--dsw-alias-label-primary)', fontSize: 14, lineHeight: 1.55 },
      h1: { fontSize: 24, fontWeight: 650, margin: '0 0 6px' },
      sub: { color: 'var(--dsw-alias-label-secondary)', margin: '0 0 20px' },
      card: { border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-layer-1)', borderRadius: 12, padding: 18, marginBottom: 14 },
      row: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' },
      between: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' },
      btn: { border: '1px solid var(--dsw-alias-border-l3)', background: 'var(--dsw-alias-bg-layer-2)', color: 'var(--dsw-alias-label-primary)', borderRadius: 8, padding: '7px 12px', cursor: 'pointer', font: 'inherit', fontSize: 13 },
      primary: { borderColor: 'var(--dsw-alias-state-business-primary)', background: 'var(--dsw-alias-state-business-primary)', color: 'var(--dsw-alias-label-on-color)' },
      pill: (color) => ({ display: 'inline-block', padding: '2px 9px', borderRadius: 99, fontSize: 12, fontWeight: 550, border: '1px solid ' + (color || 'var(--dsw-alias-border-l3)'), color: color || 'var(--dsw-alias-label-secondary)', whiteSpace: 'nowrap' }),
      muted: { color: 'var(--dsw-alias-label-tertiary)', fontSize: 12 },
      err: { color: 'var(--dsw-alias-state-error-primary)' },
      grid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10, marginTop: 12 },
      stat: { background: 'var(--dsw-alias-bg-layer-2)', borderRadius: 9, padding: '11px 12px' },
      statN: { fontSize: 22, fontWeight: 650 },
      listRow: { padding: '10px 0', borderTop: '1px solid var(--dsw-alias-border-l1)' },
    };
    const labels = { queued: '排队', processing: '整理中', retry_wait: '等待重试', needs_attention: '需要处理', ignored: '已忽略', delivered: '已投递', ready: '已生成' };
    function StatusPill({ status }) { return h('span', { style: S.pill(status === 'needs_attention' ? 'var(--dsw-alias-state-error-primary)' : status === 'delivered' ? 'var(--dsw-alias-state-success-primary)' : status === 'retry_wait' ? 'var(--dsw-alias-state-warn-primary)' : null) }, labels[status] || status) }
    async function api(path, opts) {
      const res = await fetch('/course-notes/api' + path, { method: opts && opts.method || 'GET', headers: { 'content-type': 'application/json' }, body: opts && opts.body ? JSON.stringify(opts.body) : undefined });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || j.ok === false) throw new Error(j.message || ('HTTP ' + res.status));
      return j;
    }
    function Icon({ size = 20 }) {
      return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': true },
        h('rect', { x: 3, y: 4, width: 18, height: 16, rx: 3, stroke: 'currentColor', strokeWidth: 1.7 }),
        h('path', { d: 'M8 9h8M8 13h5', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round' }),
        h('circle', { cx: 17.5, cy: 16.5, r: 2.2, fill: '#f5b642' }));
    }
    function Page() {
      const [state, setState] = useState(null); const [error, setError] = useState(''); const [busy, setBusy] = useState('');
      const load = useCallback(async () => { try { const s = await api('/state'); setState(s); setError('') } catch (e) { setError(String(e.message || e)) } }, []);
      useEffect(() => { void load(); const t = setInterval(() => void load(), 3000); return () => clearInterval(t) }, [load]);
      const run = async (name, path, body) => { setBusy(name); try { const s = await api(path, { method: 'POST', body }); if (s.state) setState(s.state); setError('') } catch (e) { setError(String(e.message || e)) } finally { setBusy('') } };
      if (!state) return h('div', { style: S.page }, h('h1', { style: S.h1 }, 'B站笔记'), h('p', { style: error ? S.err : S.sub }, error || '正在读取 B站笔记状态…'));
      const obs = state.lastObservation || null;
      const active = state.recent || [];
      const fl = state.flowus || {};
      const flLogin = fl.login || {};
      const flWaiting = flLogin.status === 'waiting';
      const flOk = !!fl.authorized;
      const up = state.update || {};
      const ver = state.version || up.currentVersion || '';
      return h('div', { style: S.page },
        h('div', { style: S.between }, h('div', null, h('div', { style: S.row }, h('h1', { style: S.h1 }, 'B站笔记'), h('span', { style: S.pill() }, ver ? 'v' + ver : '')), h('p', { style: S.sub }, 'B站笔记在后台观察前台 B 站视频；先用开场讲解复核是否课程，通过后自动整理并写入 FlowUs，同一视频保持静默。')), h(Icon, { size: 28 })),
        error ? h('div', { style: { ...S.card, ...S.err } }, error) : null,
        h('div', { style: S.card },
          h('div', { style: S.between }, h('div', { style: S.row }, h('span', { style: S.pill(state.enabled ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-label-tertiary)') }, state.enabled ? '观察中' : '已暂停'), state.running ? h('span', { style: S.muted }, '正在整理…') : null),
            h('div', { style: S.row }, h('button', { style: { ...S.btn, ...(state.enabled ? {} : S.primary) }, disabled: !!busy, onClick: () => run('toggle', '/toggle', { enabled: !state.enabled }) }, state.enabled ? '暂停观察' : '开始观察'), h('button', { style: S.btn, disabled: !!busy, onClick: () => run('check', '/check', {}) }, busy === 'check' ? '检查中…' : '立即检查'), h('button', { style: S.btn, disabled: !!busy || !active.some((x) => x.status === 'needs_attention' || x.status === 'retry_wait'), onClick: () => run('retry', '/retry-all', {}) }, '重试失败项'))),
          h('div', { style: S.stat, marginTop: 14 }, h('div', { style: S.muted }, '最近一次观察'), h('div', { style: { fontWeight: 550, marginTop: 3 } }, obs ? (obs.supported ? obs.title : (obs.proc ? '前台不是 B 站视频页' : '前台不是受支持的浏览器窗口')) : '尚未观察'),... (state.lastObserveError ? [h('div', { style: S.err }, state.lastObserveError)] : [])),
          !state.enabled ? h('p', { style: { ...S.muted, marginBottom: 0 } }, '观察已暂停；已生成的文件不变。点击“开始观察”恢复。') : null),
        h('div', { style: S.grid }, h('div', { style: S.stat }, h('div', { style: S.statN }, state.subjects.length), h('div', { style: S.muted }, '学科')), h('div', { style: S.stat }, h('div', { style: S.statN }, state.totalLessons), h('div', { style: S.muted }, '已整理课程')), h('div', { style: S.stat }, h('div', { style: S.statN }, active.filter((x) => x.status === 'delivered').length), h('div', { style: S.muted }, '最近已投递'))),
        h('div', { style: S.card }, h('div', { style: S.between }, h('strong', null, '最近任务'), h('span', { style: S.muted }, '重复视频不会出现在这里，也不会触发模型或新建会话')), active.length ? active.map((r) => h('div', { style: S.listRow, key: r.key }, h('div', { style: S.between }, h('span', { style: { fontWeight: 550 } }, r.title || r.key), h(StatusPill, { status: r.status })), h('div', { style: S.muted }, [r.stage, r.failCount ? `失败 ${r.failCount} 次` : '', r.sessionId ? '会话 ' + r.sessionId : ''].filter(Boolean).join(' · ')), r.lastError ? h('div', { style: { ...S.muted, ...S.err } }, r.lastError) : null, r.status === 'needs_attention' || r.status === 'retry_wait' ? h('button', { style: { ...S.btn, marginTop: 7 }, disabled: !!busy, onClick: () => run('retry-' + r.key, '/retry', { key: r.key }) }, '重试这一项') : null)) : h('p', { style: S.muted }, '还没有处理记录。用浏览器打开一个 B 站课程视频即可。')),
        h('div', { style: S.card },
          h('div', { style: S.between }, h('strong', null, 'FlowUs 笔记同步'),
            h('span', { style: S.pill(flOk ? 'var(--dsw-alias-state-success-primary)' : flWaiting ? 'var(--dsw-alias-state-warn-primary)' : 'var(--dsw-alias-state-error-primary)') }, flWaiting ? '等待浏览器授权' : flOk ? '已连接' : '未授权')),
          h('div', { style: { ...S.muted, marginTop: 6 } }, '笔记会写入 FlowUs 空间里的「' + (fl.rootTitle || 'B站课程笔记') + '」目录，每个视频一个页面；本地只保留该视频的单科 Word 笔记。'),
          h('div', { style: { ...S.muted, marginTop: 4 } }, flOk ? ('授权有效期至 ' + (fl.expiresAt ? new Date(fl.expiresAt).toLocaleString('zh-CN', { hour12: false }) : '未知') + (fl.hasRefreshToken ? '（支持自动续期）' : '')) : '请点击右侧按钮，在浏览器里登录并确认授权 FlowUs。授权令牌只保存在本机，不会随笔记迁移包复制。'),
          (flLogin.status === 'error' && flLogin.error) ? h('div', { style: { ...S.muted, ...S.err, marginTop: 6 } }, flLogin.error) : null,
          flWaiting ? h('div', { style: { ...S.muted, marginTop: 6 } }, flLogin.authorizationUrl ? h('span', null, '若浏览器未自动弹出，请手动打开：', h('a', { href: flLogin.authorizationUrl, target: '_blank', rel: 'noreferrer', style: { color: 'var(--dsw-alias-state-business-primary)', overflowWrap: 'anywhere' } }, flLogin.authorizationUrl)) : '正在准备浏览器授权……') : null,
          h('div', { style: { ...S.row, marginTop: 10 } }, h('button', { style: { ...S.btn, ...(flOk ? {} : S.primary) }, disabled: !!busy || flWaiting, onClick: () => run('flowus-login', '/flowus/login', {}) }, flWaiting ? '等待授权中…' : flOk ? '重新授权 FlowUs' : '连接 FlowUs')),
          (flLogin.status === 'authorized' && flLogin.finishedAt && Date.now() - flLogin.finishedAt < 60000) ? h('span', { style: { ...S.muted, color: 'var(--dsw-alias-state-success-primary)' } }, '授权成功') : null),
        h('div', { style: S.card },
          h('div', { style: S.between }, h('div', { style: S.row }, h('strong', null, '版本与更新'), h('span', { style: S.pill(up.hasUpdate ? 'var(--dsw-alias-state-warn-primary)' : null) }, ver ? '当前 v' + ver : '')),
            h('button', { style: S.btn, disabled: !!busy, onClick: () => run('check-update', '/check-update', {}) }, busy === 'check-update' ? '检查中…' : '检查更新')),
          up.hasUpdate ? h('div', { style: { marginTop: 8 } },
            h('div', { style: { fontWeight: 600, color: 'var(--dsw-alias-state-warn-primary)' } }, '发现新版本 v' + up.latestVersion),
            h('div', { style: { ...S.muted, marginTop: 4 } }, '在插件目录执行 git pull 后重启 DSH，或从 GitHub 重新下载最新版。'),
            h('div', { style: { marginTop: 4 } }, h('a', { href: up.url, target: '_blank', rel: 'noreferrer', style: { color: 'var(--dsw-alias-state-business-primary)' } }, '查看 GitHub 仓库 ↗'))) : null,
          up.error ? h('div', { style: { ...S.muted, ...S.err, marginTop: 6 } }, up.error) : null,
          (!up.hasUpdate && !up.error && up.checkedAt) ? h('div', { style: { ...S.muted, marginTop: 6 } }, '已是最新版本（检查于 ' + new Date(up.checkedAt).toLocaleString('zh-CN', { hour12: false }) + '）') : null,
          !up.checkedAt ? h('div', { style: { ...S.muted, marginTop: 6 } }, '尚未检查更新；插件启动后会自动检查 GitHub 上的最新版本。') : null),
        state.subjects.length ? h('div', { style: S.card }, h('strong', null, '学科'), h('div', { style: S.row, marginTop: 10 }, state.subjects.map((s) => h('span', { key: s.id, style: S.pill() }, `${s.name} · ${s.lessons} 节`)))) : null,
        h('div', { style: S.card }, h('div', { style: S.muted }, '本地输出目录（仅单视频 Word）'), h('div', { style: { fontFamily: 'var(--dsw-alias-font-mono)', fontSize: 12, overflowWrap: 'anywhere', marginTop: 4 } }, state.outputDir || ''), h('p', { style: { ...S.muted, marginBottom: 0 } }, '路径：单科笔记（单视频）/<BV号>-p<分P>/知识笔记.docx；笔记正文同时保存到 FlowUs，投递会在新对话中放入本地 Word 文件卡片。'))
      )
    }
    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('settings.section.icon', () => ctx.slots.register({ name: 'settings.section.icon', id: 'course-notes' }, (p) => h(Icon, { size: p && p.size || 18 })));
        ctx.slots.inject('settings.section', () => ctx.slots.register({ name: 'settings.section', id: 'course-notes', order: 36, label: () => 'B站笔记' }, () => h(Page)));
      },
    };
  },
});
