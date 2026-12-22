'use strict';

(() => {
  const $ = id => document.getElementById(id);
  const icons = window.mciiIcons;
  const flags = window.mciiFlags;
  const THEME_STORAGE = 'mcii-portal-theme';
  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  const state = {
    stats: null,
    sourcesPage: 1,
    sourcesCountry: '',
    sourcesQuery: '',
    modalSourceId: null,
    modalPage: 1,
    modalCountry: '',
    modalQuery: ''
  };

  for (const el of document.querySelectorAll('[data-icon]')) {
    el.append(icons.createIcon(el.dataset.icon));
  }

  // Theme menu
  const themeBtn = $('theme-toggle');
  const themeMenu = $('theme-menu');
  const themeIcons = { system: ['themeSystem', '跟随系统'], light: ['themeLight', '浅色'], dark: ['themeDark', '深色'] };
  function applyTheme(choice) {
    const key = themeIcons[choice] ? choice : 'system';
    document.documentElement.dataset.theme = key;
    localStorage.setItem(THEME_STORAGE, key);
    const [iconName, label] = themeIcons[key];
    $('theme-icon').replaceChildren(icons.createIcon(iconName));
    themeBtn.title = label;
    for (const btn of themeMenu.querySelectorAll('[data-theme-choice]')) {
      const active = btn.dataset.themeChoice === key;
      btn.setAttribute('aria-checked', String(active));
      const mIcon = btn.querySelector('.menu-icon');
      const mChk = btn.querySelector('.menu-check');
      if (mIcon && !mIcon.firstChild) mIcon.append(icons.createIcon(themeIcons[btn.dataset.themeChoice][0]));
      if (mChk) mChk.replaceChildren(active ? icons.createIcon('check') : '');
    }
  }
  applyTheme(localStorage.getItem(THEME_STORAGE) || 'system');
  themeBtn.onclick = () => {
    const open = themeMenu.hidden;
    themeMenu.hidden = !open;
    themeBtn.setAttribute('aria-expanded', String(open));
  };
  themeMenu.onclick = event => {
    const choice = event.target.closest('[data-theme-choice]');
    if (!choice) return;
    applyTheme(choice.dataset.themeChoice);
    themeMenu.hidden = true;
    themeBtn.setAttribute('aria-expanded', 'false');
  };
  document.addEventListener('pointerdown', event => {
    if (!$('theme-control').contains(event.target)) {
      themeMenu.hidden = true;
      themeBtn.setAttribute('aria-expanded', 'false');
    }
  });

  // Scroll reveal
  const revealEls = [...document.querySelectorAll('.reveal')];
  if ('IntersectionObserver' in window && !reducedMotion) {
    const io = new IntersectionObserver(entries => {
      for (const e of entries) {
        if (e.isIntersecting) {
          e.target.classList.add('is-visible');
          io.unobserve(e.target);
        }
      }
    }, { threshold: 0.08 });
    revealEls.forEach(el => io.observe(el));
    setTimeout(() => revealEls.forEach(el => el.classList.add('is-visible')), 450);
  } else {
    revealEls.forEach(el => el.classList.add('is-visible'));
  }

  function animateCount(el, target) {
    const end = Math.max(0, Number(target) || 0);
    if (reducedMotion || end === 0) {
      el.textContent = String(end);
      return;
    }
    const start = performance.now();
    const dur = 420;
    const tick = now => {
      const p = Math.min(1, (now - start) / dur);
      const eased = 1 - Math.pow(1 - p, 3);
      el.textContent = String(Math.round(end * eased));
      if (p < 1) requestAnimationFrame(tick);
      else el.textContent = String(end);
    };
    requestAnimationFrame(tick);
  }

  function fmtBytes(bytes) {
    const n = Number(bytes || 0);
    if (!Number.isFinite(n) || n <= 0) return '0 B';
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
    return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
  }

  function fmtTime(val) {
    if (!val) return '—';
    const d = new Date(val);
    if (Number.isNaN(d.getTime())) return '—';
    return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  function delayClass(ms) {
    if (ms === null || ms === undefined) return '';
    if (ms <= 250) return 'delay-good';
    if (ms <= 600) return 'delay-warn';
    return 'delay-bad';
  }

  function renderQuotaBar(quota) {
    if (!quota || !(Number(quota.totalBytes) > 0)) return null;
    const total = Number(quota.totalBytes);
    const remain = Math.max(0, Math.min(total, Number(quota.remainingBytes ?? (total - Number(quota.usedBytes || 0)))));
    const pct = Math.round((remain / total) * 100);
    const wrap = document.createElement('div');
    wrap.className = 'quota-bar-wrap';
    const top = document.createElement('div');
    top.className = 'quota-bar-top';
    const left = document.createElement('span');
    left.textContent = `剩余 ${fmtBytes(remain)} / ${fmtBytes(total)}`;
    const right = document.createElement('span');
    right.textContent = quota.expireAt ? `到期 ${String(quota.expireAt).slice(0, 10)}` : `${pct}%`;
    top.append(left, right);
    const track = document.createElement('div');
    track.className = 'quota-track';
    const fill = document.createElement('div');
    fill.className = 'quota-fill';
    fill.style.width = `${pct}%`;
    track.append(fill);
    wrap.append(top, track);
    return wrap;
  }

  const tooltip = document.createElement('div');
  tooltip.className = 'portal-tooltip';
  tooltip.setAttribute('role', 'tooltip');
  tooltip.hidden = true;
  document.body.append(tooltip);
  let activeTipTarget = null;
  function hideTip() {
    activeTipTarget = null;
    tooltip.hidden = true;
  }
  function showTip(target) {
    const text = target?.dataset?.tip;
    if (!text) { hideTip(); return; }
    activeTipTarget = target;
    tooltip.textContent = text;
    tooltip.hidden = false;
    const rect = target.getBoundingClientRect();
    const tw = tooltip.offsetWidth;
    const th = tooltip.offsetHeight;
    let left = rect.left + rect.width / 2 - tw / 2;
    left = Math.max(8, Math.min(window.innerWidth - tw - 8, left));
    let top = rect.top - th - 8;
    if (top < 8) top = Math.min(window.innerHeight - th - 8, rect.bottom + 8);
    tooltip.style.left = `${Math.round(left)}px`;
    tooltip.style.top = `${Math.round(top)}px`;
  }
  document.addEventListener('pointerover', ev => {
    const target = ev.target?.closest?.('[data-tip]');
    if (target) showTip(target);
    else if (activeTipTarget) hideTip();
  });
  document.addEventListener('pointerout', ev => {
    if (!activeTipTarget) return;
    if (ev.target?.closest?.('[data-tip]') === activeTipTarget && !activeTipTarget.contains(ev.relatedTarget)) {
      hideTip();
    }
  });
  document.addEventListener('focusin', ev => {
    const target = ev.target?.closest?.('[data-tip]');
    if (target) showTip(target);
  });
  document.addEventListener('focusout', hideTip);
  document.addEventListener('pointerdown', hideTip);
  window.addEventListener('scroll', hideTip, true);

  function renderPager(el, total, page, pageSize, onChange) {
    const pages = Math.max(1, Math.ceil(total / pageSize));
    el.replaceChildren();
    if (total === 0) return;
    const info = document.createElement('span');
    info.textContent = `共 ${total} 条 · 第 ${page} / ${pages} 页`;
    el.append(info);
    if (pages <= 1) return;
    const navHost = document.createElement('div');
    navHost.className = 'portal-pager-nav';
    if (window.mciiPagination?.renderPagination) {
      window.mciiPagination.renderPagination(navHost, {
        current: page,
        total: pages,
        onPageChange: target => {
          hideTip();
          onChange(target);
        },
        ariaLabel: '公开列表分页'
      });
    }
    el.append(navHost);
  }

  function renderFilterCountries(container, countries, selected, onPick) {
    container.replaceChildren();
    const list = Array.isArray(countries) ? countries : [];
    if (!list.length) return;
    const allBtn = document.createElement('button');
    allBtn.type = 'button';
    allBtn.className = `country-chip-btn${!selected ? ' is-active' : ''}`;
    allBtn.textContent = '全部地区';
    allBtn.onclick = () => onPick('');
    container.append(allBtn);
    for (const item of list.slice(0, 10)) {
      const code = typeof item === 'string' ? item : item.code;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `country-chip-btn${selected === code ? ' is-active' : ''}`;
      btn.append(flags.createFlagSvg(code), document.createTextNode(flags.countryLabel(code)));
      btn.onclick = () => onPick(selected === code ? '' : code);
      container.append(btn);
    }
  }

  async function loadPublicStats() {
    try {
      const res = await fetch('/api/public/stats');
      if (!res.ok) return;
      const stats = await res.json();
      state.stats = stats;
      animateCount($('stat-nodes'), stats.nodesCount ?? 0);
      animateCount($('stat-sources'), stats.sourcesCount ?? 0);
      animateCount($('stat-passed'), stats.passedNodesCount ?? 0);
      animateCount($('stat-countries'), stats.exitCountriesCount ?? 0);

      const strip = $('portal-top-countries');
      strip.replaceChildren();
      const countries = Array.isArray(stats.topCountries) ? stats.topCountries : [];
      if (!countries.length) {
        const empty = document.createElement('span');
        empty.className = 'muted-note';
        empty.textContent = '发布来源开启出口探测后自动展示地区分布';
        strip.append(empty);
      } else {
        for (const item of countries.slice(0, 10)) {
          const pill = document.createElement('button');
          pill.type = 'button';
          pill.className = 'portal-country-pill';
          pill.append(flags.createFlagSvg(item.code), document.createTextNode(`${flags.countryLabel(item.code)} ${item.count}`));
          pill.onclick = () => {
            state.sourcesCountry = item.code;
            state.sourcesPage = 1;
            renderFilterCountries($('portal-filter-countries'), countries, state.sourcesCountry, pickExploreCountry);
            void loadPublicSources();
            $('explore').scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth' });
          };
          strip.append(pill);
        }
        renderFilterCountries($('portal-filter-countries'), countries, state.sourcesCountry, pickExploreCountry);
      }

      const win = stats.downloads?.windows;
      if (win) {
        if (win.available && win.url) {
          $('download-win-btn').setAttribute('href', win.url);
          $('hero-win-download').setAttribute('href', win.url);
          if (win.version) $('win-status-pill').textContent = `v${win.version} · 可下载`;
        } else {
          $('win-status-pill').textContent = '待发布';
          $('win-status-pill').classList.remove('is-ready');
          $('download-win-btn').textContent = '暂未上传安装包';
          $('download-win-btn').removeAttribute('href');
          $('download-win-btn').className = 'cta-disabled';
          $('hero-win-download').removeAttribute('href');
          $('hero-win-download').className = 'cta-disabled';
        }
      }
      if (stats.downloads?.android?.note) $('android-note').textContent = stats.downloads.android.note;

      const promoEl = $('portal-corner-promo');
      const promoLabelEl = $('portal-corner-promo-label');
      const heroCard = document.querySelector('.hero-card');
      const promo = stats.cornerPromo;
      let safePromoUrl = '';
      if (promo?.url && promo?.label) {
        try {
          const u = new URL(promo.url);
          if ((u.protocol === 'https:' || u.protocol === 'http:') && !u.username && !u.password) {
            safePromoUrl = u.toString();
          }
        } catch {}
      }
      if (promoEl && promoLabelEl && safePromoUrl) {
        promoEl.href = '/go/promo';
        promoEl.setAttribute('rel', 'noopener noreferrer nofollow');
        if (!promoEl.dataset.promoBound) {
          promoEl.dataset.promoBound = '1';
          const markHuman = ev => {
            if (ev.isTrusted && !navigator.webdriver) promoEl.href = '/go/promo?h=1';
          };
          promoEl.addEventListener('pointerdown', markHuman);
          promoEl.addEventListener('keydown', markHuman);
        }
        promoLabelEl.textContent = promo.label;
        const tip = promo.sublabel || promo.label;
        promoEl.removeAttribute('title');
        promoEl.dataset.tip = tip;
        promoEl.setAttribute('aria-label', tip);
        promoEl.hidden = false;
        heroCard?.classList.add('has-corner-promo');
      } else if (promoEl) {
        promoEl.hidden = true;
        heroCard?.classList.remove('has-corner-promo');
      }
    } catch {}
  }

  function pickExploreCountry(code) {
    state.sourcesCountry = code;
    state.sourcesPage = 1;
    renderFilterCountries($('portal-filter-countries'), state.stats?.topCountries || [], code, pickExploreCountry);
    void loadPublicSources();
  }

  async function loadPublicSources() {
    const grid = $('portal-sources-grid');
    const params = new URLSearchParams({
      page: String(state.sourcesPage),
      pageSize: '9',
      q: state.sourcesQuery.trim(),
      country: state.sourcesCountry
    });
    try {
      const res = await fetch(`/api/public/sources?${params}`);
      if (!res.ok) throw new Error('加载公开来源失败');
      const data = await res.json();
      $('portal-sources-count').textContent = `${data.total} 个公开来源`;
      grid.replaceChildren();
      if (!data.items?.length) {
        const empty = document.createElement('div');
        empty.className = 'pub-empty';
        empty.textContent = state.sourcesQuery || state.sourcesCountry ? '当前筛选条件下暂无公开来源' : '暂时还没有公开来源';
        grid.append(empty);
      } else {
        data.items.forEach((s, idx) => {
          const card = document.createElement('button');
          card.type = 'button';
          card.className = 'pub-source-card';
          card.style.animationDelay = `${Math.min(idx * 40, 280)}ms`;

          const head = document.createElement('div');
          head.className = 'pub-source-head';
          const title = document.createElement('h3');
          title.textContent = s.title;
          const kind = document.createElement('span');
          kind.className = `mini-pill${s.kind === 'url' ? ' is-ok' : ''}`;
          kind.textContent = s.kind === 'url' ? '订阅链接' : '节点列表';
          head.append(title, kind);

          const prov = document.createElement('div');
          prov.className = 'pub-provider-row';
          const av = document.createElement('span');
          av.className = 'pub-avatar';
          if (s.providerAvatar) {
            const img = document.createElement('img');
            img.src = s.providerAvatar;
            img.alt = '';
            img.onerror = () => { av.textContent = (s.provider || 'M').slice(0, 1).toUpperCase(); };
            av.append(img);
          } else {
            av.textContent = (s.provider || 'M').slice(0, 1).toUpperCase();
          }
          const provName = document.createElement('span');
          provName.textContent = s.provider || '社区提供者';
          prov.append(av, provName);

          const metrics = document.createElement('div');
          metrics.className = 'pub-metrics';
          const nodeCount = Number(s.nodeCount || 0);
          const hasNodeAgg = s.recentTestedNodes !== undefined && s.recentTestedNodes !== null;
          const tested = hasNodeAgg ? Number(s.recentTestedNodes || 0) : 0;
          const healthy = hasNodeAgg ? Number(s.recentHealthyNodes || 0) : 0;
          const unstable = hasNodeAgg ? Number(s.recentUnstableNodes || 0) : 0;
          const reporters = hasNodeAgg ? Number(s.recentReporters || 0) : Number(s.reporters || 0);
          let repVal = '—';
          let repLbl = reporters > 0 ? `近7日 ${reporters}人` : '近7日回报';
          let repTip = '近 7 天暂无其他用户实测回报';
          let repCls = '';
          if (hasNodeAgg && tested > 0) {
            const dead = Math.max(0, tested - healthy - unstable);
            const cov = nodeCount > 0 ? tested / nodeCount : 0;
            const covPct = Math.round(cov * 100);
            const pct = Math.round((healthy / tested) * 100);
            repVal = cov >= 0.3 ? `${pct}%` : `${healthy}/${tested}`;
            repLbl = cov >= 0.3 ? (reporters > 0 ? `近7日 ${reporters}人` : '近期可用') : '局部实测';
            repCls = pct >= 50 ? 'state-pass' : (pct >= 20 ? 'state-warn' : 'state-fail');
            repTip = `近 7 天 ${reporters} 位用户实测 ${tested}/${nodeCount} 个节点（覆盖 ${covPct}%）：${healthy} 可用（≥50%）· ${unstable} 不稳定（<50%）· ${dead} 不可用`;
          } else if (!hasNodeAgg) {
            const repTotal = (s.passed || 0) + (s.failed || 0);
            if (s.reporters > 0 && repTotal > 0) {
              const pct = Math.round((s.passed / repTotal) * 100);
              repVal = `${pct}%`;
              repCls = pct >= 50 ? 'state-pass' : (pct >= 20 ? 'state-warn' : 'state-fail');
              repTip = `近 7 天 ${s.reporters} 人实测 · ${s.passed}/${repTotal} 节点次通过`;
            }
          }
          [
            [String(nodeCount), '节点总数', '', ''],
            [s.providerTotal ? `${s.providerPassed}/${s.providerTotal}` : '待测', '提供者自测', '', ''],
            [repVal, repLbl, repTip, repCls]
          ].forEach(([val, lbl, tip, cls]) => {
            const box = document.createElement('div');
            box.className = 'pub-metric';
            if (tip) {
              box.dataset.tip = tip;
              box.tabIndex = 0;
              box.setAttribute('aria-label', `${lbl}：${val}，${tip}`);
            }
            const st = document.createElement('strong');
            st.textContent = val;
            if (cls) st.className = cls;
            const sp = document.createElement('span');
            sp.textContent = lbl;
            box.append(st, sp);
            metrics.append(box);
          });

          const flagRow = document.createElement('div');
          flagRow.className = 'pub-flags';
          const codes = Array.isArray(s.exitCountries) ? s.exitCountries : [];
          if (!codes.length) {
            const unk = document.createElement('span');
            unk.className = 'muted-note';
            unk.textContent = '出口地区待探测';
            flagRow.append(unk);
          } else {
            codes.slice(0, 6).forEach(code => flagRow.append(flags.createFlagSvg(code)));
            if (codes.length > 6) {
              const more = document.createElement('span');
              more.className = 'pub-flag-more';
              more.textContent = `+${codes.length - 6}`;
              flagRow.append(more);
            }
          }

          card.append(head, prov, metrics, flagRow);
          const qBar = renderQuotaBar(s.quota);
          if (qBar) card.append(qBar);

          const foot = document.createElement('div');
          foot.className = 'pub-source-foot';
          const updated = document.createElement('span');
          updated.textContent = `更新于 ${fmtTime(s.fetchedAt || s.updatedAt)}`;
          const view = document.createElement('span');
          view.className = 'pub-view-cta';
          view.textContent = '查看节点 →';
          foot.append(updated, view);
          card.append(foot);

          card.onclick = () => void openSourceModal(s.id);
          grid.append(card);
        });
      }
      renderPager($('portal-sources-pager'), data.total, data.page, data.pageSize, p => {
        state.sourcesPage = p;
        void loadPublicSources();
      });
    } catch {
      $('portal-sources-count').textContent = '加载失败';
      grid.replaceChildren(Object.assign(document.createElement('div'), { className: 'pub-empty', textContent: '暂时无法读取公开来源，请稍后重试' }));
    }
  }

  // Read-only source node preview modal
  const modal = $('portal-source-modal');
  function closeModal() {
    modal.hidden = true;
    state.modalSourceId = null;
  }
  async function loadModalNodes() {
    if (!state.modalSourceId) return;
    const params = new URLSearchParams({
      page: String(state.modalPage),
      pageSize: '48',
      q: state.modalQuery.trim(),
      country: state.modalCountry
    });
    const grid = $('portal-nodes-grid');
    try {
      const res = await fetch(`/api/public/sources/${encodeURIComponent(state.modalSourceId)}/nodes?${params}`);
      if (!res.ok) throw new Error('来源不存在或已下架');
      const data = await res.json();
      const s = data.source;
      $('portal-modal-title').textContent = s.title;
      const kindEl = $('portal-modal-kind');
      kindEl.textContent = s.kind === 'url' ? '订阅链接' : '节点列表';
      kindEl.className = `mini-pill${s.kind === 'url' ? ' is-ok' : ''}`;
      $('portal-modal-subtitle').textContent = `提供者：${s.provider} · 更新于 ${fmtTime(s.fetchedAt)}`;

      const statsRow = $('portal-modal-stats');
      statsRow.replaceChildren();
      const mTotal = (s.reportPassed || 0) + (s.reportFailed || 0);
      const mPct = s.reporters > 0 && mTotal > 0 ? Math.round((s.reportPassed / mTotal) * 100) : null;
      const mEstUsable = mPct !== null && s.nodeCount > 0
        ? Math.min(s.nodeCount, Math.round((s.nodeCount * s.reportPassed) / mTotal))
        : null;
      const mTip = mPct !== null
        ? `近 7 天 ${s.reporters} 人实测 · 累计 ${s.reportPassed}/${mTotal} 节点次通过${mEstUsable !== null ? `（约 ${mEstUsable}/${s.nodeCount} 节点可用）` : ''}`
        : '近 7 天暂无其他用户实测回报';
      [
        ['节点总数', String(s.nodeCount ?? 0), ''],
        ['提供者自测', s.providerTotal ? `${s.providerPassed}/${s.providerTotal}` : '待测', ''],
        ['近 7 日回报', mPct !== null ? `${s.reporters} 人 · ${mPct}%` : '暂无', mTip]
      ].forEach(([k, v, tip]) => {
        const pill = document.createElement('span');
        pill.className = 'modal-stat-pill';
        if (tip) {
          pill.dataset.tip = tip;
          pill.tabIndex = 0;
          pill.setAttribute('aria-label', `${k}：${v}，${tip}`);
        }
        pill.append(document.createTextNode(`${k} `), Object.assign(document.createElement('strong'), { textContent: v }));
        statsRow.append(pill);
      });

      const qBox = $('portal-modal-quota');
      const qBar = renderQuotaBar(s.quota);
      if (qBar) {
        qBox.replaceChildren(qBar);
        qBox.hidden = false;
      } else {
        qBox.hidden = true;
      }

      renderFilterCountries($('portal-node-countries'), s.exitCountries || [], state.modalCountry, code => {
        state.modalCountry = code;
        state.modalPage = 1;
        void loadModalNodes();
      });

      grid.replaceChildren();
      if (!data.nodes?.length) {
        grid.append(Object.assign(document.createElement('div'), { className: 'pub-empty', textContent: '当前筛选下无匹配节点' }));
      } else {
        for (const n of data.nodes) {
          const card = document.createElement('div');
          card.className = 'portal-node-card';
          const head = document.createElement('div');
          head.className = 'portal-node-head';
          if (n.exitCountry) head.append(flags.createFlagSvg(n.exitCountry));
          else head.append(icons.createIcon('globeUnknown'));
          const name = document.createElement('span');
          name.className = 'portal-node-name';
          name.textContent = n.name || '未命名节点';
          name.title = n.name || '';
          head.append(name);

          const meta = document.createElement('div');
          meta.className = 'portal-node-meta';
          const proto = document.createElement('span');
          proto.textContent = String(n.type || '').toUpperCase();
          const delay = document.createElement('span');
          if (n.providerDelay !== null && n.providerDelay !== undefined) {
            delay.className = delayClass(n.providerDelay);
            delay.textContent = `${n.providerDelay} ms`;
          } else if (n.providerPassed === false) {
            delay.className = 'delay-bad';
            delay.textContent = '失败';
          } else {
            delay.textContent = '待测';
          }
          meta.append(proto, delay);
          card.append(head, meta);

          if (n.userSamples > 0) {
            const uLine = document.createElement('div');
            uLine.className = 'portal-node-meta';
            const uPassed = Number.isFinite(n.userPassed)
              ? n.userPassed
              : (n.userPassRate !== null && n.userPassRate !== undefined ? Math.round((n.userPassRate / 100) * n.userSamples) : 0);
            const isDead = uPassed === 0;
            const isUnstable = uPassed > 0 && uPassed * 2 < n.userSamples;
            const uVal = document.createElement('span');
            uVal.className = isDead ? 'delay-bad' : (isUnstable ? 'delay-warn' : 'delay-ok');
            uVal.textContent = `实测 ${n.userAvgDelay !== null ? n.userAvgDelay + ' ms' : (isDead ? '不可用' : '可用')}`;
            const uSub = document.createElement('span');
            uSub.textContent = `${uPassed}/${n.userSamples} 样本${isUnstable ? ' · 不稳定' : ''}`;
            uLine.append(uVal, uSub);
            card.append(uLine);
          }
          grid.append(card);
        }
      }
      renderPager($('portal-nodes-pager'), data.totalNodes, data.page, data.pageSize, p => {
        state.modalPage = p;
        void loadModalNodes();
      });
    } catch (err) {
      grid.replaceChildren(Object.assign(document.createElement('div'), { className: 'pub-empty', textContent: err.message || '加载失败' }));
    }
  }

  async function openSourceModal(sourceId) {
    state.modalSourceId = sourceId;
    state.modalPage = 1;
    state.modalCountry = '';
    state.modalQuery = '';
    $('portal-node-search').value = '';
    $('portal-nodes-grid').replaceChildren(Object.assign(document.createElement('div'), { className: 'pub-empty', textContent: '正在加载节点…' }));
    modal.hidden = false;
    await loadModalNodes();
  }

  $('portal-modal-close').onclick = closeModal;
  $('portal-modal-download').onclick = closeModal;
  modal.addEventListener('pointerdown', ev => { if (ev.target === modal) closeModal(); });
  document.addEventListener('keydown', ev => {
    if (ev.key === 'Escape') {
      if (!modal.hidden) closeModal();
      if (!themeMenu.hidden) {
        themeMenu.hidden = true;
        themeBtn.setAttribute('aria-expanded', 'false');
      }
    }
  });

  let srcTimer = null;
  $('portal-source-search').oninput = ev => {
    clearTimeout(srcTimer);
    state.sourcesQuery = ev.target.value;
    state.sourcesPage = 1;
    srcTimer = setTimeout(() => void loadPublicSources(), 180);
  };
  let nodeTimer = null;
  $('portal-node-search').oninput = ev => {
    clearTimeout(nodeTimer);
    state.modalQuery = ev.target.value;
    state.modalPage = 1;
    nodeTimer = setTimeout(() => void loadModalNodes(), 160);
  };

  void Promise.all([loadPublicStats(), loadPublicSources()]);
})();
