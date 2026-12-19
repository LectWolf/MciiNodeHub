'use strict';

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.mciiFlags = api;
})(typeof globalThis !== 'undefined' ? globalThis : null, () => {
  const SVG_NS = 'http://www.w3.org/2000/svg';

  const COUNTRY_NAMES = {
    JP: '日本',
    HK: '中国香港',
    TW: '中国台湾',
    SG: '新加坡',
    US: '美国',
    GB: '英国',
    DE: '德国',
    NL: '荷兰',
    FR: '法国',
    CA: '加拿大',
    AU: '澳大利亚',
    KR: '韩国',
    RU: '俄罗斯',
    IN: '印度',
    BR: '巴西',
    TR: '土耳其',
    CH: '瑞士',
    SE: '瑞典',
    NO: '挪威',
    FI: '芬兰',
    IE: '爱尔兰',
    IT: '意大利',
    ES: '西班牙',
    PL: '波兰',
    UA: '乌克兰',
    VN: '越南',
    TH: '泰国',
    MY: '马来西亚',
    PH: '菲律宾',
    ID: '印度尼西亚',
    AR: '阿根廷',
    MX: '墨西哥',
    ZA: '南非',
    AE: '阿联酋',
    IL: '以色列',
    CN: '中国大陆'
  };

  const FLAG_SHAPES = {
    JP: '<rect width="24" height="18" fill="#fff"/><circle cx="12" cy="9" r="4.8" fill="#bc002d"/>',
    HK: '<rect width="24" height="18" fill="#de2910"/><g fill="#fff" transform="translate(12 9)"><circle r="1.4"/><ellipse rx="1.2" ry="3.2" transform="translate(0 -3)"/><ellipse rx="1.2" ry="3.2" transform="rotate(72) translate(0 -3)"/><ellipse rx="1.2" ry="3.2" transform="rotate(144) translate(0 -3)"/><ellipse rx="1.2" ry="3.2" transform="rotate(216) translate(0 -3)"/><ellipse rx="1.2" ry="3.2" transform="rotate(288) translate(0 -3)"/></g>',
    TW: '<rect width="24" height="18" fill="#fe0000"/><rect width="12" height="9" fill="#000095"/><circle cx="6" cy="4.5" r="2.2" fill="#fff"/>',
    SG: '<rect width="24" height="9" fill="#ef3340"/><rect y="9" width="24" height="9" fill="#fff"/><circle cx="5.4" cy="4.5" r="2.6" fill="#fff"/><circle cx="6.4" cy="4.5" r="2.2" fill="#ef3340"/><circle cx="8" cy="3.6" r=".55" fill="#fff"/><circle cx="9.2" cy="4.5" r=".55" fill="#fff"/><circle cx="8" cy="5.5" r=".55" fill="#fff"/>',
    US: '<rect width="24" height="18" fill="#fff"/><g fill="#b22234"><rect width="24" height="1.5"/><rect y="3" width="24" height="1.5"/><rect y="6" width="24" height="1.5"/><rect y="9" width="24" height="1.5"/><rect y="12" width="24" height="1.5"/><rect y="15" width="24" height="1.5"/></g><rect width="11" height="9.5" fill="#3c3b6e"/><g fill="#fff"><circle cx="2.3" cy="2.2" r=".6"/><circle cx="5.3" cy="2.2" r=".6"/><circle cx="8.3" cy="2.2" r=".6"/><circle cx="3.8" cy="4.6" r=".6"/><circle cx="6.8" cy="4.6" r=".6"/><circle cx="2.3" cy="7" r=".6"/><circle cx="5.3" cy="7" r=".6"/><circle cx="8.3" cy="7" r=".6"/></g>',
    GB: '<rect width="24" height="18" fill="#012169"/><path d="M0 0l24 18M24 0L0 18" stroke="#fff" stroke-width="3.2"/><path d="M0 0l24 18M24 0L0 18" stroke="#c8102e" stroke-width="1.5"/><path d="M12 0v18M0 9h24" stroke="#fff" stroke-width="4.8"/><path d="M12 0v18M0 9h24" stroke="#c8102e" stroke-width="2.6"/>',
    DE: '<rect width="24" height="6" fill="#111827"/><rect y="6" width="24" height="6" fill="#dd0000"/><rect y="12" width="24" height="6" fill="#ffce00"/>',
    NL: '<rect width="24" height="6" fill="#ae1c28"/><rect y="6" width="24" height="6" fill="#fff"/><rect y="12" width="24" height="6" fill="#21468b"/>',
    FR: '<rect width="8" height="18" fill="#0055a4"/><rect x="8" width="8" height="18" fill="#fff"/><rect x="16" width="8" height="18" fill="#ef4135"/>',
    CA: '<rect width="6" height="18" fill="#d80621"/><rect x="6" width="12" height="18" fill="#fff"/><rect x="18" width="6" height="18" fill="#d80621"/><path d="M12 4.2l1.2 2.7 2.4-.6-.9 2.4 1.6 1.1-2 .9.3 1.4-2-.4v2.3h-1.2v-2.3l-2 .4.3-1.4-2-.9 1.6-1.1-.9-2.4 2.4.6Z" fill="#d80621"/>',
    AU: '<rect width="24" height="18" fill="#00008b"/><rect width="10.5" height="8" fill="#012169"/><path d="M5.25 0v8M0 4h10.5" stroke="#fff" stroke-width="2"/><path d="M5.25 0v8M0 4h10.5" stroke="#c8102e" stroke-width="1"/><g fill="#fff"><circle cx="5.2" cy="13" r="1.4"/><circle cx="18" cy="4.2" r="1"/><circle cx="15.2" cy="8.2" r="1"/><circle cx="20.4" cy="7.8" r="1"/><circle cx="17.8" cy="13" r="1.1"/></g>',
    KR: '<rect width="24" height="18" fill="#fff"/><circle cx="12" cy="9" r="4.1" fill="#cd2e3a"/><path d="M12 9a4.1 4.1 0 0 1-4.1 0 2.05 2.05 0 0 0 4.1 0 2.05 2.05 0 0 1 4.1 0A4.1 4.1 0 0 1 12 9Z" fill="#0047a0"/><path d="M7.9 9a4.1 4.1 0 0 0 8.2 0c-1 1.4-3.1 1.4-4.1 0-1-1.4-3.1-1.4-4.1 0Z" fill="#0047a0"/><path d="M4.2 5.4l2.2-2.2M5.2 6.4l2.2-2.2M17.6 3.2l2.2 2.2M16.6 4.2l2.2 2.2M4.2 12.6l2.2 2.2M5.2 11.6l2.2 2.2M17.6 14.8l2.2-2.2M16.6 13.8l2.2-2.2" stroke="#111827" stroke-width="1"/>',
    RU: '<rect width="24" height="6" fill="#fff"/><rect y="6" width="24" height="6" fill="#0039a6"/><rect y="12" width="24" height="6" fill="#d52b1e"/>',
    IN: '<rect width="24" height="6" fill="#ff9933"/><rect y="6" width="24" height="6" fill="#fff"/><rect y="12" width="24" height="6" fill="#138808"/><circle cx="12" cy="9" r="2.1" fill="none" stroke="#000080" stroke-width="1"/>',
    BR: '<rect width="24" height="18" fill="#009c3b"/><polygon points="12,2.2 21.5,9 12,15.8 2.5,9" fill="#ffdf00"/><circle cx="12" cy="9" r="3.4" fill="#002776"/>',
    TR: '<rect width="24" height="18" fill="#e30a17"/><circle cx="10" cy="9" r="4" fill="#fff"/><circle cx="11.2" cy="9" r="3.2" fill="#e30a17"/><polygon points="14.5,9 16.4,9.6 15.3,8 15.3,10 16.4,8.4" fill="#fff"/>',
    CH: '<rect width="24" height="18" fill="#d52b1e"/><path d="M10.2 4.2h3.6v3h3v3.6h-3v3h-3.6v-3h-3V7.2h3Z" fill="#fff"/>',
    SE: '<rect width="24" height="18" fill="#006aa7"/><path d="M8.5 0v18M0 9h24" stroke="#fecc02" stroke-width="3.4"/>',
    NO: '<rect width="24" height="18" fill="#ba0c2f"/><path d="M8.5 0v18M0 9h24" stroke="#fff" stroke-width="4.2"/><path d="M8.5 0v18M0 9h24" stroke="#00205b" stroke-width="2.2"/>',
    FI: '<rect width="24" height="18" fill="#fff"/><path d="M8.5 0v18M0 9h24" stroke="#003580" stroke-width="3.6"/>',
    IE: '<rect width="8" height="18" fill="#169b62"/><rect x="8" width="8" height="18" fill="#fff"/><rect x="16" width="8" height="18" fill="#ff883e"/>',
    IT: '<rect width="8" height="18" fill="#009246"/><rect x="8" width="8" height="18" fill="#fff"/><rect x="16" width="8" height="18" fill="#ce2b37"/>',
    ES: '<rect width="24" height="4.5" fill="#aa151b"/><rect y="4.5" width="24" height="9" fill="#f1bf00"/><rect y="13.5" width="24" height="4.5" fill="#aa151b"/><rect x="5" y="6.8" width="2.4" height="4.4" rx=".5" fill="#aa151b"/>',
    PL: '<rect width="24" height="9" fill="#fff"/><rect y="9" width="24" height="9" fill="#dc143c"/>',
    UA: '<rect width="24" height="9" fill="#005bbb"/><rect y="9" width="24" height="9" fill="#ffd500"/>',
    VN: '<rect width="24" height="18" fill="#da251d"/><polygon points="12,4.3 13.3,8.1 17.3,8.1 14.1,10.5 15.3,14.3 12,11.9 8.7,14.3 9.9,10.5 6.7,8.1 10.7,8.1" fill="#ffff00"/>',
    TH: '<rect width="24" height="3" fill="#a51931"/><rect y="3" width="24" height="3" fill="#f4f5f8"/><rect y="6" width="24" height="6" fill="#2d2a4a"/><rect y="12" width="24" height="3" fill="#f4f5f8"/><rect y="15" width="24" height="3" fill="#a51931"/>',
    MY: '<rect width="24" height="18" fill="#fff"/><g fill="#cc0001"><rect width="24" height="1.5"/><rect y="3" width="24" height="1.5"/><rect y="6" width="24" height="1.5"/><rect y="9" width="24" height="1.5"/><rect y="12" width="24" height="1.5"/><rect y="15" width="24" height="1.5"/></g><rect width="12" height="9.5" fill="#010066"/><circle cx="5.2" cy="4.7" r="2.7" fill="#fc0"/><circle cx="6.2" cy="4.7" r="2.2" fill="#010066"/><circle cx="8.2" cy="4.7" r="1.2" fill="#fc0"/>',
    PH: '<rect width="24" height="9" fill="#0038a8"/><rect y="9" width="24" height="9" fill="#ce1126"/><polygon points="0,0 10.5,9 0,18" fill="#fff"/><circle cx="3.8" cy="9" r="1.7" fill="#fcd116"/>',
    ID: '<rect width="24" height="9" fill="#ce1126"/><rect y="9" width="24" height="9" fill="#fff"/>',
    AR: '<rect width="24" height="6" fill="#74acdf"/><rect y="6" width="24" height="6" fill="#fff"/><rect y="12" width="24" height="6" fill="#74acdf"/><circle cx="12" cy="9" r="1.8" fill="#f6b40e"/>',
    MX: '<rect width="8" height="18" fill="#006847"/><rect x="8" width="8" height="18" fill="#fff"/><rect x="16" width="8" height="18" fill="#ce1126"/><circle cx="12" cy="9" r="1.8" fill="#6b4423"/>',
    ZA: '<rect width="24" height="18" fill="#002395"/><rect width="24" height="9" fill="#de3831"/><polygon points="0,0 11.5,9 0,18" fill="#ffb612"/><polygon points="0,1.6 9.5,9 0,16.4" fill="#007a4d"/><rect x="9" y="7.4" width="15" height="3.2" fill="#007a4d"/>',
    AE: '<rect width="6" height="18" fill="#ff0000"/><rect x="6" width="18" height="6" fill="#00732f"/><rect x="6" y="6" width="18" height="6" fill="#fff"/><rect x="6" y="12" width="18" height="6" fill="#000"/>',
    IL: '<rect width="24" height="18" fill="#fff"/><rect y="2" width="24" height="2.4" fill="#0038b8"/><rect y="13.6" width="24" height="2.4" fill="#0038b8"/><polygon points="12,5.6 14.8,10.5 9.2,10.5" fill="none" stroke="#0038b8" stroke-width="1"/><polygon points="12,12.4 14.8,7.5 9.2,7.5" fill="none" stroke="#0038b8" stroke-width="1"/>',
    CN: '<rect width="24" height="18" fill="#de2910"/><polygon points="4.5,2.5 5.1,4.3 7,4.3 5.5,5.4 6,7.2 4.5,6.1 3,7.2 3.5,5.4 2,4.3 3.9,4.3" fill="#ffde00"/><circle cx="8.5" cy="2.6" r=".6" fill="#ffde00"/><circle cx="9.8" cy="4.1" r=".6" fill="#ffde00"/><circle cx="9.8" cy="6" r=".6" fill="#ffde00"/><circle cx="8.5" cy="7.4" r=".6" fill="#ffde00"/>'
  };

  function countryLabel(code) {
    if (!code) return '未知地区';
    const upper = String(code).trim().toUpperCase();
    return COUNTRY_NAMES[upper] || upper;
  }

  function extractFlagFromText(text) {
    const raw = String(text || '').trim();
    const match = raw.match(/^([\u{1F1E6}-\u{1F1FF}]{2})\s*(.*)$/u);
    if (!match) return { code: null, text: raw };
    const pair = [...match[1]];
    const code = pair.map(ch => String.fromCharCode(ch.codePointAt(0) - 0x1F1E6 + 65)).join('');
    return { code, text: match[2].trim() || countryLabel(code) };
  }

  /**
   * Resolves a verified exit location object only when strict verification evidence exists.
   * Supports backend `exitRegion` (`{ country, verifiedAt, method }`) and immediate test `exitCountry`.
   * Never infers exit country from node name, provider_country, or usage report regions.
   */
  function resolveVerifiedExit(exitInfo) {
    if (!exitInfo || typeof exitInfo !== 'object') return null;
    const rawCode = typeof exitInfo.country === 'string'
      ? exitInfo.country
      : (typeof exitInfo.code === 'string' ? exitInfo.code : exitInfo.exitCountry);
    const code = typeof rawCode === 'string' ? rawCode.trim().toUpperCase() : '';
    const verifiedAt = exitInfo.verified_at || exitInfo.verifiedAt || null;
    const method = exitInfo.method || null;
    const verified = exitInfo.verified === true || Boolean(verifiedAt) || method === 'desktop-egress';
    if (!verified || !/^[A-Z]{2}$/.test(code) || code === 'XX' || code === 'ZZ') return null;
    return { code, name: countryLabel(code), verifiedAt, method };
  }

  function createFlagSvg(code) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 18');
    svg.setAttribute('aria-hidden', 'true');
    svg.classList.add('flag-svg');
    const shape = FLAG_SHAPES[code];
    if (shape) {
      svg.innerHTML = shape;
    } else {
      svg.innerHTML = `<rect width="24" height="18" fill="#1e293b"/><text x="12" y="12.2" text-anchor="middle" fill="#e2e8f0" font-size="8" font-weight="700" font-family="sans-serif">${code}</text>`;
    }
    return svg;
  }

  function renderExitBadge(exitInfo, formatTime) {
    const verified = resolveVerifiedExit(exitInfo);
    const wrap = document.createElement('span');
    wrap.className = verified ? 'exit-badge exit-verified' : 'exit-badge exit-unknown';
    wrap.tabIndex = 0;

    if (verified) {
      wrap.append(createFlagSvg(verified.code));
      const methodText = verified.method === 'desktop-egress' ? '实测出口' : '已验证出口';
      const timeText = verified.verifiedAt && formatTime ? formatTime(verified.verifiedAt) : (verified.verifiedAt || '');
      const tip = `${methodText}：${verified.name} (${verified.code})${timeText ? ' · ' + timeText : ''}`;
      wrap.dataset.tip = tip;
      wrap.setAttribute('aria-label', tip);
    } else {
      if (typeof window !== 'undefined' && window.mciiIcons) {
        wrap.append(window.mciiIcons.createIcon('globeUnknown', 'exit-unknown-icon'));
      } else {
        const span = document.createElement('span');
        span.textContent = '?';
        wrap.append(span);
      }
      const tip = '出口地区未知';
      wrap.dataset.tip = tip;
      wrap.setAttribute('aria-label', '出口地区未知');
    }
    return wrap;
  }

  function renderRegionBadge(code, labelText, className = '') {
    const clean = typeof code === 'string' ? code.trim().toUpperCase() : '';
    const chip = document.createElement('span');
    chip.className = `region-chip${className ? ' ' + className : ''}`;
    if (/^[A-Z]{2}$/.test(clean)) {
      chip.append(createFlagSvg(clean));
    }
    const label = document.createElement('span');
    label.textContent = labelText || countryLabel(clean);
    chip.append(label);
    return chip;
  }

  return { COUNTRY_NAMES, FLAG_SHAPES, countryLabel, extractFlagFromText, resolveVerifiedExit, createFlagSvg, renderExitBadge, renderRegionBadge };
});
