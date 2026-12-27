// Status pill injected into the DSH web UI (desktop & web) by the host plugin.
// Self-contained IIFE with a shadow root so it cannot clash with app styles.
// Polls /dsh-screen-guide/status and shows a compact controller while a guide
// is active: step progress, current hint, pause/resume and stop.
(function () {
  'use strict'
  try {
    if (window.__dshScreenGuidePill) return
    window.__dshScreenGuidePill = true

    var BASE = '/dsh-screen-guide'
    var host = document.createElement('div')
    host.id = 'dsh-screen-guide-pill'
    host.style.cssText = 'position:fixed;right:18px;bottom:18px;z-index:2147483000;pointer-events:none;'
    var shadow = host.attachShadow({ mode: 'open' })
    shadow.innerHTML = [
      '<style>',
      ':host{all:initial}',
      '.wrap{pointer-events:auto;display:none;align-items:center;gap:10px;max-width:520px;padding:8px 10px 8px 12px;border-radius:14px;',
      'background:rgba(22,24,29,.94);color:#fff;font:13px/1.35 "Microsoft YaHei UI","Segoe UI",system-ui,sans-serif;',
      'box-shadow:0 8px 28px rgba(0,0,0,.32);border:1px solid rgba(255,255,255,.14);backdrop-filter:blur(8px)}',
      '.wrap.on{display:flex}',
      '.dot{width:9px;height:9px;border-radius:50%;background:#ff5a1f;flex:none;box-shadow:0 0 0 4px rgba(255,90,31,.22);animation:sg-pulse 1.4s ease-in-out infinite}',
      '.wrap.paused .dot{background:#9aa0aa;box-shadow:none;animation:none}',
      '@keyframes sg-pulse{0%,100%{transform:scale(1);opacity:1}50%{transform:scale(1.35);opacity:.65}}',
      '.txt{min-width:0;display:flex;flex-direction:column;gap:1px}',
      '.l1{font-weight:600;font-size:12.5px;opacity:.95;white-space:nowrap}',
      '.l2{opacity:.72;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:320px}',
      '.btns{display:flex;gap:6px;flex:none;margin-left:4px}',
      'button{all:unset;cursor:pointer;padding:5px 11px;border-radius:9px;font:12.5px/1 "Microsoft YaHei UI",system-ui,sans-serif;background:rgba(255,255,255,.1);color:#fff}',
      'button:hover{background:rgba(255,255,255,.2)}',
      'button.primary{background:#ff5a1f}',
      'button.primary:hover{background:#ff6d38}',
      '</style>',
      '<div class="wrap" part="wrap">',
      '  <span class="dot"></span>',
      '  <div class="txt"><div class="l1"></div><div class="l2"></div></div>',
      '  <div class="btns"><button class="primary b-pause"></button><button class="b-stop">停止</button></div>',
      '</div>',
    ].join('')
    document.documentElement.appendChild(host)

    var wrap = shadow.querySelector('.wrap')
    var l1 = shadow.querySelector('.l1')
    var l2 = shadow.querySelector('.l2')
    var bPause = shadow.querySelector('.b-pause')
    var bStop = shadow.querySelector('.b-stop')
    var lastKey = ''

    function post(action) {
      return fetch(BASE + '/control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: action }),
      }).catch(function () {})
    }
    bPause.addEventListener('click', function () { post(wrap.classList.contains('paused') ? 'resume' : 'pause').then(tick) })
    bStop.addEventListener('click', function () { post('stop').then(tick) })

    function render(st) {
      var state = st.state || 'idle'
      var active = state === 'guiding' || state === 'paused' || state === 'planning'
      if (!active) { wrap.classList.remove('on'); lastKey = ''; return }
      wrap.classList.add('on')
      wrap.classList.toggle('paused', state === 'paused')
      var cur = st.current || null
      var title = state === 'planning' ? '屏幕引导 · 正在思考步骤' : state === 'paused' ? '屏幕引导 · 已暂停' : '屏幕引导'
      if (cur && state !== 'planning') title += ' · 第 ' + cur.index + (Number(cur.total) > 0 ? '/' + cur.total : '') + ' 步'
      var sub = state === 'planning' ? '马上就好' : state === 'paused' ? (st.pauseReason === 'sensitive' ? '敏感界面，离开后自动继续' : '按 ' + (st.config && st.config.pauseHotkey || 'Ctrl+Alt+P') + ' 继续') : (cur ? cur.hint : '')
      bPause.textContent = state === 'paused' ? '继续' : '暂停'
      var key = title + '|' + sub + '|' + state
      if (key === lastKey) return
      lastKey = key
      l1.textContent = title
      l2.textContent = sub || ''
    }

    function tick() {
      return fetch(BASE + '/status', { cache: 'no-store' })
        .then(function (r) { return r.ok ? r.json() : null })
        .then(function (st) { if (st && st.ok) render(st) })
        .catch(function () { wrap.classList.remove('on') })
    }
    setInterval(tick, 900)
    setTimeout(tick, 1200)
  } catch (e) { /* never break the host UI */ }
})()
