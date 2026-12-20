'use strict';

(() => {
  const icons = () => window.mciiIcons;
  const flags = () => window.mciiFlags;

  const GROUP_KIND_LABELS = {
    Selector: '手动选择',
    select: '手动选择',
    URLTest: '自动测速',
    'url-test': '自动测速',
    Fallback: '故障转移',
    fallback: '故障转移',
    LoadBalance: '负载均衡',
    'load-balance': '负载均衡'
  };

  const SPECIAL_PROTO_LABELS = {
    DIRECT: '直连',
    REJECT: '拦截',
    PASS: '放行',
    COMPATIBLE: '兼容',
    Selector: '策略组',
    URLTest: '自动组',
    Fallback: '备用组',
    LoadBalance: '均衡组',
    Direct: '直连',
    Reject: '拦截',
    Pass: '放行',
    Compatible: '兼容'
  };

  const PLAIN_PROTO_MAP = {
    VLESS: 'Vless',
    VMESS: 'VMess',
    TROJAN: 'Trojan',
    HYSTERIA2: 'Hysteria2',
    HY2: 'Hysteria2',
    HYSTERIA: 'Hysteria',
    SS: 'Shadowsocks',
    SHADOWSOCKS: 'Shadowsocks',
    SSR: 'ShadowsocksR',
    SHADOWSOCKSR: 'ShadowsocksR',
    TUIC: 'TUIC',
    ANYTLS: 'AnyTLS',
    WIREGUARD: 'WireGuard',
    WG: 'WireGuard',
    HTTP: 'HTTP',
    SOCKS5: 'Socks5',
    SSH: 'SSH',
    SNELL: 'Snell',
    MIERU: 'Mieru'
  };

  function el(tag, text, className) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== null && text !== undefined) node.textContent = String(text);
    return node;
  }

  function formatGroupKind(kind) {
    return GROUP_KIND_LABELS[kind] || '策略组';
  }

  function normalizeProtocol(type) {
    const raw = String(type || '').trim();
    if (!raw) return 'NODE';
    if (Object.hasOwn(SPECIAL_PROTO_LABELS, raw)) return SPECIAL_PROTO_LABELS[raw];
    const upper = raw.toUpperCase();
    if (upper === 'HYSTERIA2') return 'HY2';
    if (upper === 'HYSTERIA') return 'HY';
    if (upper === 'SHADOWSOCKS') return 'SS';
    if (upper === 'SHADOWSOCKSR') return 'SSR';
    if (upper === 'WIREGUARD') return 'WG';
    return upper;
  }

  function formatProtocolText(type) {
    const raw = String(type || '').trim();
    if (!raw) return 'Node';
    if (Object.hasOwn(SPECIAL_PROTO_LABELS, raw)) return SPECIAL_PROTO_LABELS[raw];
    const upper = raw.toUpperCase();
    return PLAIN_PROTO_MAP[upper] || raw;
  }

  function protoClass(type) {
    const p = String(type || '').trim().toUpperCase();
    if (p === 'VLESS') return 'proto-vless';
    if (p === 'VMESS') return 'proto-vmess';
    if (p === 'TROJAN') return 'proto-trojan';
    if (p === 'HYSTERIA2' || p === 'HY2' || p === 'HYSTERIA') return 'proto-hy2';
    if (p === 'SS' || p === 'SHADOWSOCKS' || p === 'SSR' || p === 'SHADOWSOCKSR') return 'proto-ss';
    if (p === 'TUIC') return 'proto-tuic';
    if (p === 'ANYTLS') return 'proto-anytls';
    if (p === 'DIRECT' || p === 'Direct') return 'proto-direct';
    if (p === 'REJECT' || p === 'Reject') return 'proto-reject';
    if (Object.hasOwn(GROUP_KIND_LABELS, type)) return 'proto-group';
    return 'proto-other';
  }

  function renderProtocolBadge(type, extraClass = '') {
    const label = normalizeProtocol(type);
    const cls = `proto-tag ${protoClass(type)}${extraClass ? ' ' + extraClass : ''}`;
    return el('span', label, cls);
  }

  function stripDecorEmoji(text) {
    return String(text || '')
      .replace(/^[\u{1F1E6}-\u{1F1FF}]{2}\s*/u, '')
      .replace(/^[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]\uFE0F?\s*/u, '')
      .trim();
  }

  function renderGroupAvatar(groupName, groupKind) {
    const wrap = el('span', null, 'proxy-group-avatar');
    const parsed = flags()?.extractFlagFromText(groupName);
    if (parsed?.code) {
      wrap.classList.add('has-flag');
      wrap.append(flags().createFlagSvg(parsed.code));
      return { avatar: wrap, title: parsed.text, countryCode: parsed.code };
    }
    const cleanTitle = stripDecorEmoji(groupName) || String(groupName || '');
    const lower = cleanTitle.toLowerCase();
    let iconName = 'layers';
    let tone = 'accent';
    if (cleanTitle.includes('自动') || groupKind === 'URLTest') {
      iconName = 'bolt';
      tone = 'emerald';
    } else if (cleanTitle.includes('故障') || groupKind === 'Fallback') {
      iconName = 'shield';
      tone = 'amber';
    } else if (lower.includes('cloudflare')) {
      iconName = 'cloud';
      tone = 'sky';
    } else if (cleanTitle.includes('广告') || cleanTitle.includes('拦截')) {
      iconName = 'ban';
      tone = 'rose';
    } else if (cleanTitle.includes('漏网')) {
      iconName = 'compass';
      tone = 'indigo';
    } else if (cleanTitle.includes('MCII')) {
      iconName = 'compose';
      tone = 'emerald';
    }
    wrap.dataset.tone = tone;
    const iconSvg = icons()?.createIcon(iconName);
    if (iconSvg) wrap.append(iconSvg);
    else wrap.textContent = cleanTitle.slice(0, 1).toUpperCase() || 'G';
    return { avatar: wrap, title: cleanTitle, countryCode: null };
  }

  // FlClash delay thresholds: <600ms green, >=600ms yellow/amber, 0/timeout red
  function delayStateClass(delay) {
    if (delay === null || delay === undefined) return 'state-untested';
    if (delay <= 0) return 'state-timeout';
    if (delay >= 600) return 'state-warn';
    return 'state-pass';
  }

  function renderLatencyPill(input, { testing = false, placeholder = '未测' } = {}) {
    if (testing) {
      return el('span', '测速中…', 'latency-pill state-testing');
    }
    if (input === null || input === undefined) {
      return el('span', placeholder, 'latency-pill state-untested');
    }
    if (typeof input === 'number') {
      if (input <= 0) return el('span', '超时', 'latency-pill state-timeout');
      return el('span', `${input} ms`, `latency-pill ${delayStateClass(input)}`);
    }
    if (typeof input === 'object') {
      if (input.outcome === 'pass') {
        if (input.delay == null) return el('span', '可用', 'latency-pill state-pass');
        return el('span', `${input.delay} ms`, `latency-pill ${delayStateClass(input.delay)}`);
      }
      if (input.outcome === 'timeout') return el('span', '超时', 'latency-pill state-timeout');
      return el('span', '失败', 'latency-pill state-fail');
    }
    return el('span', placeholder, 'latency-pill state-untested');
  }

  function renderNodeCard({
    nodeId = '',
    name = '',
    protocol = '',
    exitInfo = null,
    formatTime = null,
    picked = false,
    inWorkspace = false,
    compact = false,
    onTogglePick = null,
    renderCheckBtn = null,
    metricsNode = null,
    metaPills = null,
    qualityNode = null,
    latencyNode = null,
    actions = []
  }) {
    const card = el('article', null, `node-card${compact ? ' node-card-compact' : ''}${picked ? ' is-picked' : ''}${inWorkspace ? ' is-in-workspace' : ''}`);
    card.setAttribute('role', 'listitem');
    if (nodeId) card.dataset.nodeId = nodeId;

    if (compact) {
      const top = el('div', null, 'node-card-top node-compact-top');
      if (typeof onTogglePick === 'function' && typeof renderCheckBtn === 'function') {
        top.append(renderCheckBtn(picked, `勾选节点 ${name}`, checked => {
          card.classList.toggle('is-picked', checked);
          onTogglePick(checked);
        }));
      }
      const exitBadge = flags().renderExitBadge(exitInfo, formatTime);
      const nameEl = el('span', name, 'node-name node-compact-name');
      nameEl.tabIndex = 0;
      const protoLabel = normalizeProtocol(protocol);
      nameEl.dataset.tip = `${name} · ${protoLabel}`;
      top.append(exitBadge, nameEl);
      const eyeAct = actions.find(btn => btn?.dataset?.nodeAction === 'info');
      if (eyeAct) top.append(eyeAct);
      card.append(top);

      if (Array.isArray(metaPills) && metaPills.length) {
        const metaRow = el('div', null, 'node-meta-row');
        for (const pill of metaPills) {
          if (!pill) continue;
          if (typeof pill === 'string') metaRow.append(el('span', pill, 'node-meta-chip'));
          else metaRow.append(pill);
        }
        card.append(metaRow);
      }

      const foot = el('div', null, 'node-card-foot node-compact-foot');
      const leftMeta = el('div', null, 'node-compact-meta-left');
      leftMeta.append(el('span', protoLabel, `node-compact-proto ${protoClass(protocol)}`));
      if (qualityNode) leftMeta.append(qualityNode);
      foot.append(leftMeta);

      const rightWrap = el('div', null, 'node-compact-right');
      if (latencyNode) rightWrap.append(latencyNode);
      const extraActions = actions.filter(btn => btn && btn.dataset?.nodeAction !== 'info');
      if (extraActions.length) {
        const actWrap = el('div', null, 'node-actions');
        for (const btn of extraActions) actWrap.append(btn);
        rightWrap.append(actWrap);
      }
      foot.append(rightWrap);
      card.append(foot);
      return card;
    }

    const top = el('div', null, 'node-card-top');
    if (typeof onTogglePick === 'function' && typeof renderCheckBtn === 'function') {
      top.append(renderCheckBtn(picked, `勾选节点 ${name}`, checked => {
        card.classList.toggle('is-picked', checked);
        onTogglePick(checked);
      }));
    }

    const exitBadge = flags().renderExitBadge(exitInfo, formatTime);
    const nameEl = el('span', name, 'node-name');
    nameEl.tabIndex = 0;
    const protoLabel = normalizeProtocol(protocol);
    nameEl.dataset.tip = `${name} · ${protoLabel}`;
    const protoTag = renderProtocolBadge(protocol);
    top.append(exitBadge, nameEl, protoTag);
    card.append(top);

    if (metricsNode) card.append(metricsNode);

    if (Array.isArray(metaPills) && metaPills.length) {
      const metaRow = el('div', null, 'node-meta-row');
      for (const pill of metaPills) {
        if (!pill) continue;
        if (typeof pill === 'string') metaRow.append(el('span', pill, 'node-meta-chip'));
        else metaRow.append(pill);
      }
      card.append(metaRow);
    }

    const foot = el('div', null, 'node-card-foot');
    if (qualityNode) foot.append(qualityNode);
    if (latencyNode) foot.append(latencyNode);
    if (actions.length) {
      const actWrap = el('div', null, 'node-actions');
      for (const btn of actions) if (btn) actWrap.append(btn);
      foot.append(actWrap);
    }
    if (foot.childElementCount) card.append(foot);

    return card;
  }

  /**
   * FlClash-inspired Proxy Node Tile:
   * - Clean typography without pill/badge clutter on protocol or latency
   * - Left-aligned title + inline SVG flag + selected circle-check
   * - Plain protocol text on bottom-left; clickable untested icon or colored latency on bottom-right
   *   (<600ms green, >=600ms yellow/amber, timeout/fail red)
   */
  function renderProxyNodeTile({
    name = '',
    rawName = '',
    kind = '',
    delay = undefined,
    testing = false,
    exitCountry = null,
    iconStyle = 'standard',
    selected = false,
    selectable = false,
    hideDelayAction = false,
    onSelect = null,
    onTestDelay = null
  }) {
    const tile = document.createElement('div');
    tile.className = `proxy-node-tile${selectable ? ' is-selectable' : ''}${selected ? ' is-selected' : ''}`;
    tile.dataset.proxyNode = rawName || name;
    tile.dataset.proxyKind = kind || 'node';
    if (selectable) {
      tile.setAttribute('role', 'button');
      tile.tabIndex = 0;
      tile.setAttribute('aria-pressed', String(selected));
      if (typeof onSelect === 'function') {
        tile.onclick = event => {
          if (event.target.closest('.proxy-delay-btn')) return;
          onSelect();
        };
        tile.onkeydown = event => {
          if ((event.key === 'Enter' || event.key === ' ') && event.target === tile) {
            event.preventDefault();
            onSelect();
          }
        };
      }
    }

    const parsed = flags()?.extractFlagFromText(rawName || name);
    const flagCode = exitCountry && /^[A-Z]{2}$/i.test(exitCountry)
      ? exitCountry.toUpperCase()
      : parsed?.code || null;
    const cleanName = stripDecorEmoji(name || rawName) || (rawName || name);
    tile.dataset.tip = rawName || cleanName;

    const head = el('div', null, 'proxy-tile-head');
    if (iconStyle !== 'hidden') {
      if (flagCode && flags()?.createFlagSvg) {
        const flagBox = el('span', null, 'proxy-tile-flag');
        flagBox.append(flags().createFlagSvg(flagCode));
        head.append(flagBox);
      } else if (iconStyle === 'standard' && (Object.hasOwn(GROUP_KIND_LABELS, kind) || kind === 'Direct' || kind === 'Reject')) {
        const badgeIcon = el('span', null, 'proxy-tile-icon');
        const iconName = kind === 'Direct' ? 'bolt' : kind === 'Reject' ? 'ban' : 'layers';
        const svg = icons()?.createIcon(iconName);
        if (svg) badgeIcon.append(svg);
        head.append(badgeIcon);
      }
    }
    head.append(el('span', cleanName, 'proxy-chip-name'));
    if (selected) {
      const chk = el('span', null, 'proxy-tile-check');
      const chkSvg = icons()?.createIcon('check');
      if (chkSvg) chk.append(chkSvg);
      head.append(chk);
    }

    const meta = el('div', null, 'proxy-chip-meta');
    meta.append(el('span', formatProtocolText(kind), 'proxy-tile-proto'));

    if (!hideDelayAction) {
      const delayBtn = document.createElement('button');
      delayBtn.type = 'button';
      delayBtn.className = 'proxy-delay-btn';
      delayBtn.dataset.delayBtn = '1';
      if (testing) {
        delayBtn.classList.add('is-testing', 'state-testing');
        delayBtn.disabled = true;
        delayBtn.dataset.tip = '测速中…';
        delayBtn.setAttribute('aria-label', `测速中：${cleanName}`);
        const sp = icons()?.createIcon('spinner');
        if (sp) delayBtn.append(sp);
      } else if (delay === null || delay === undefined) {
        delayBtn.classList.add('is-untested');
        delayBtn.dataset.tip = '点击测速此节点';
        delayBtn.setAttribute('aria-label', `测速节点：${cleanName}`);
        const icon = icons()?.createIcon('bolt');
        if (icon) delayBtn.append(icon);
      } else if (delay <= 0) {
        delayBtn.classList.add('state-fail');
        delayBtn.textContent = '超时';
        delayBtn.dataset.tip = '点击重测';
        delayBtn.setAttribute('aria-label', `重测节点：${cleanName}`);
      } else {
        delayBtn.classList.add(delayStateClass(delay));
        delayBtn.textContent = `${delay} ms`;
        delayBtn.dataset.tip = delay >= 600 ? '延迟较高，点击重测' : '点击重测';
        delayBtn.setAttribute('aria-label', `重测节点：${cleanName}`);
      }

      if (typeof onTestDelay === 'function') {
        delayBtn.onclick = event => {
          event.stopPropagation();
          onTestDelay();
        };
      } else {
        delayBtn.disabled = true;
      }

      meta.append(delayBtn);
    }
    tile.append(head, meta);
    return tile;
  }

  window.mciiUI = {
    GROUP_KIND_LABELS,
    formatGroupKind,
    normalizeProtocol,
    formatProtocolText,
    protoClass,
    renderProtocolBadge,
    stripDecorEmoji,
    renderGroupAvatar,
    delayStateClass,
    renderLatencyPill,
    renderNodeCard,
    renderProxyNodeTile
  };
})();
