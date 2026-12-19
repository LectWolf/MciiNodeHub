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
    MO: '中国澳门',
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
    DK: '丹麦',
    IE: '爱尔兰',
    IT: '意大利',
    ES: '西班牙',
    PT: '葡萄牙',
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
    CN: '中国大陆',
    AT: '奥地利',
    LT: '立陶宛',
    RO: '罗马尼亚',
    EE: '爱沙尼亚',
    CZ: '捷克',
    BG: '保加利亚',
    LV: '拉脱维亚',
    AL: '阿尔巴尼亚',
    BE: '比利时',
    NG: '尼日利亚',
    GR: '希腊',
    KZ: '哈萨克斯坦',
    LU: '卢森堡',
    BA: '波黑',
    CY: '塞浦路斯',
    LK: '斯里兰卡',
    RS: '塞尔维亚',
    BY: '白俄罗斯',
    HR: '克罗地亚',
    IS: '冰岛',
    HU: '匈牙利',
    EC: '厄瓜多尔',
    GE: '格鲁吉亚',
    CL: '智利',
    KH: '柬埔寨',
    NZ: '新西兰',
    CM: '喀麦隆',
    DO: '多米尼加',
    LY: '利比亚',
    IR: '伊朗',
    CO: '哥伦比亚',
    MD: '摩尔多瓦',
    AM: '亚美尼亚',
    VE: '委内瑞拉',
    PE: '秘鲁',
    BD: '孟加拉国',
    EG: '埃及',
    SK: '斯洛伐克',
    SA: '沙特阿拉伯',
    SI: '斯洛文尼亚',
    KG: '吉尔吉斯斯坦',
    MK: '北马其顿',
    MM: '缅甸',
    OM: '阿曼',
    PK: '巴基斯坦',
    AZ: '阿塞拜疆',
    GH: '加纳',
    IQ: '伊拉克',
    TM: '土库曼斯坦',
    NP: '尼泊尔',
    PY: '巴拉圭',
    SC: '塞舌尔',
    BN: '文莱',
    CD: '刚果(金)',
    GL: '格陵兰',
    KE: '肯尼亚',
    MA: '摩洛哥',
    PS: '巴勒斯坦',
    QA: '卡塔尔',
    SY: '叙利亚',
    TJ: '塔吉克斯坦',
    TL: '东帝汶',
    UZ: '乌兹别克斯坦',
    BH: '巴林',
    BO: '玻利维亚',
    BW: '博茨瓦纳',
    CR: '哥斯达黎加',
    DZ: '阿尔及利亚',
    GQ: '赤道几内亚',
    GT: '危地马拉',
    HN: '洪都拉斯',
    IM: '马恩岛',
    JM: '牙买加',
    JO: '约旦',
    LA: '老挝',
    LI: '列支敦士登',
    ME: '黑山',
    MN: '蒙古',
    MW: '马拉维',
    NE: '尼日尔',
    PA: '巴拿马',
    PR: '波多黎各',
    XK: '科索沃',
    YE: '也门'
  };

  let zhDisplayNames = null;
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function') {
      zhDisplayNames = new Intl.DisplayNames(['zh-CN'], { type: 'region' });
    }
  } catch {}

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
    CN: '<rect width="24" height="18" fill="#de2910"/><polygon points="4.5,2.5 5.1,4.3 7,4.3 5.5,5.4 6,7.2 4.5,6.1 3,7.2 3.5,5.4 2,4.3 3.9,4.3" fill="#ffde00"/><circle cx="8.5" cy="2.6" r=".6" fill="#ffde00"/><circle cx="9.8" cy="4.1" r=".6" fill="#ffde00"/><circle cx="9.8" cy="6" r=".6" fill="#ffde00"/><circle cx="8.5" cy="7.4" r=".6" fill="#ffde00"/>',
    DK: '<rect width="24" height="18" fill="#c60c30"/><path d="M8.5 0v18M0 9h24" stroke="#fff" stroke-width="3.2"/>',
    AT: '<rect width="24" height="6" fill="#ed2939"/><rect y="6" width="24" height="6" fill="#fff"/><rect y="12" width="24" height="6" fill="#ed2939"/>',
    LT: '<rect width="24" height="6" fill="#fdb913"/><rect y="6" width="24" height="6" fill="#006a44"/><rect y="12" width="24" height="6" fill="#c1272d"/>',
    RO: '<rect width="8" height="18" fill="#002b7f"/><rect x="8" width="8" height="18" fill="#fcd116"/><rect x="16" width="8" height="18" fill="#ce1126"/>',
    EE: '<rect width="24" height="6" fill="#0072ce"/><rect y="6" width="24" height="6" fill="#111827"/><rect y="12" width="24" height="6" fill="#fff"/>',
    CZ: '<rect width="24" height="9" fill="#fff"/><rect y="9" width="24" height="9" fill="#d7141a"/><polygon points="0,0 11.5,9 0,18" fill="#11457e"/>',
    BG: '<rect width="24" height="6" fill="#fff"/><rect y="6" width="24" height="6" fill="#00966e"/><rect y="12" width="24" height="6" fill="#d62612"/>',
    LV: '<rect width="24" height="7" fill="#9e3039"/><rect y="7" width="24" height="4" fill="#fff"/><rect y="11" width="24" height="7" fill="#9e3039"/>',
    AL: '<rect width="24" height="18" fill="#e41e20"/><path d="M12 4.5l1.6 2.5 2.4-.8-1.4 2.8 1.9 2.4-2.8-.4-1.7 2.8-1.7-2.8-2.8.4 1.9-2.4-1.4-2.8 2.4.8Z" fill="#111827"/>',
    BE: '<rect width="8" height="18" fill="#111827"/><rect x="8" width="8" height="18" fill="#fdda24"/><rect x="16" width="8" height="18" fill="#ef3340"/>',
    NG: '<rect width="8" height="18" fill="#008751"/><rect x="8" width="8" height="18" fill="#fff"/><rect x="16" width="8" height="18" fill="#008751"/>',
    GR: '<rect width="24" height="18" fill="#0d5eaf"/><g fill="#fff"><rect y="2" width="24" height="2"/><rect y="6" width="24" height="2"/><rect y="10" width="24" height="2"/><rect y="14" width="24" height="2"/></g><rect width="10" height="10" fill="#0d5eaf"/><rect x="4" width="2" height="10" fill="#fff"/><rect y="4" width="10" height="2" fill="#fff"/>',
    KZ: '<rect width="24" height="18" fill="#00afca"/><circle cx="12" cy="8.2" r="2.8" fill="#fec50c"/><rect x="1.5" y="1" width="1.6" height="16" fill="#fec50c" opacity=".85"/><path d="M7.5 13c2.5 1.8 6.5 1.8 9 0" fill="none" stroke="#fec50c" stroke-width="1.2"/>',
    LU: '<rect width="24" height="6" fill="#ed2939"/><rect y="6" width="24" height="6" fill="#fff"/><rect y="12" width="24" height="6" fill="#00a1de"/>',
    BA: '<rect width="24" height="18" fill="#002395"/><polygon points="5,0 18,0 18,18" fill="#fecb00"/><g fill="#fff"><circle cx="4.8" cy="2" r=".7"/><circle cx="6.8" cy="4.4" r=".7"/><circle cx="8.8" cy="6.8" r=".7"/><circle cx="10.8" cy="9.2" r=".7"/><circle cx="12.8" cy="11.6" r=".7"/><circle cx="14.8" cy="14" r=".7"/><circle cx="16.8" cy="16.4" r=".7"/></g>',
    CY: '<rect width="24" height="18" fill="#fff"/><path d="M6.5 10.5c2.2-1.8 5.2-2.6 8.5-2.1l2.8-1.4-1.4 2.2c-1.8 1.4-4.2 2.4-7.2 2.4Z" fill="#d57800"/><path d="M7.5 14c2.5-1 6.5-1 9 0" fill="none" stroke="#4e5b31" stroke-width="1.1"/>',
    LK: '<rect width="24" height="18" fill="#ffb700"/><rect x="1.2" y="1.2" width="3.8" height="15.6" fill="#00534e"/><rect x="5" y="1.2" width="3.8" height="15.6" fill="#eb7400"/><rect x="9.8" y="1.2" width="13" height="15.6" fill="#8d153a"/><circle cx="16.3" cy="9" r="3" fill="#ffb700"/>',
    RS: '<rect width="24" height="6" fill="#c6363c"/><rect y="6" width="24" height="6" fill="#0c4076"/><rect y="12" width="24" height="6" fill="#fff"/><rect x="6.5" y="6" width="3.4" height="4.4" rx="1" fill="#c6363c" stroke="#edb92e" stroke-width=".7"/>',
    BY: '<rect width="24" height="12" fill="#c8313e"/><rect y="12" width="24" height="6" fill="#4aa657"/><rect width="3.2" height="18" fill="#fff"/><g fill="#c8313e"><rect x=".9" y="1.2" width="1.4" height="2.4"/><rect x=".9" y="5.6" width="1.4" height="2.4"/><rect x=".9" y="10" width="1.4" height="2.4"/><rect x=".9" y="14.4" width="1.4" height="2.4"/></g>',
    HR: '<rect width="24" height="6" fill="#ff0000"/><rect y="6" width="24" height="6" fill="#fff"/><rect y="12" width="24" height="6" fill="#171796"/><rect x="9.5" y="5.5" width="5" height="5.5" rx=".8" fill="#ff0000" stroke="#fff" stroke-width=".5"/><rect x="11.2" y="7.2" width="1.6" height="1.6" fill="#fff"/>',
    IS: '<rect width="24" height="18" fill="#02529c"/><path d="M8.5 0v18M0 9h24" stroke="#fff" stroke-width="4"/><path d="M8.5 0v18M0 9h24" stroke="#dc1e35" stroke-width="2"/>',
    HU: '<rect width="24" height="6" fill="#cd2a3e"/><rect y="6" width="24" height="6" fill="#fff"/><rect y="12" width="24" height="6" fill="#436f4d"/>',
    PT: '<rect width="9.5" height="18" fill="#046a38"/><rect x="9.5" width="14.5" height="18" fill="#da291c"/><circle cx="9.5" cy="9" r="3.4" fill="#ffe900"/><circle cx="9.5" cy="9" r="1.8" fill="#da291c"/>',
    EC: '<rect width="24" height="9" fill="#ffd100"/><rect y="9" width="24" height="4.5" fill="#0033a0"/><rect y="13.5" width="24" height="4.5" fill="#ef3340"/><circle cx="12" cy="9" r="2.2" fill="#9c6a24"/>',
    GE: '<rect width="24" height="18" fill="#fff"/><path d="M12 0v18M0 9h24" stroke="#ff0000" stroke-width="3.2"/><g fill="#ff0000"><rect x="4.5" y="2.2" width="1.2" height="3.6"/><rect x="3.3" y="3.4" width="3.6" height="1.2"/><rect x="18.3" y="2.2" width="1.2" height="3.6"/><rect x="17.1" y="3.4" width="3.6" height="1.2"/><rect x="4.5" y="12.2" width="1.2" height="3.6"/><rect x="3.3" y="13.4" width="3.6" height="1.2"/><rect x="18.3" y="12.2" width="1.2" height="3.6"/><rect x="17.1" y="13.4" width="3.6" height="1.2"/></g>',
    CL: '<rect width="24" height="9" fill="#fff"/><rect y="9" width="24" height="9" fill="#d52b1e"/><rect width="9" height="9" fill="#0039a6"/><polygon points="4.5,2.3 5.1,4 6.9,4 5.5,5 6,6.7 4.5,5.7 3,6.7 3.5,5 2.1,4 3.9,4" fill="#fff"/>',
    KH: '<rect width="24" height="4.5" fill="#032ea1"/><rect y="4.5" width="24" height="9" fill="#e00025"/><rect y="13.5" width="24" height="4.5" fill="#032ea1"/><path d="M7.5 11.5h9v-2h-1.8V7.8l-1 1-1.7-2.2-1.7 2.2-1-1v1.7H7.5Z" fill="#fff"/>',
    NZ: '<rect width="24" height="18" fill="#00247d"/><rect width="10.5" height="8" fill="#012169"/><path d="M5.25 0v8M0 4h10.5" stroke="#fff" stroke-width="2"/><path d="M5.25 0v8M0 4h10.5" stroke="#cc142b" stroke-width="1"/><g fill="#cc142b" stroke="#fff" stroke-width=".4"><circle cx="17.8" cy="4.2" r="1"/><circle cx="15.2" cy="8" r="1"/><circle cx="20.4" cy="7.6" r="1"/><circle cx="17.8" cy="13.2" r="1.2"/></g>',
    CM: '<rect width="8" height="18" fill="#007a5e"/><rect x="8" width="8" height="18" fill="#ce1126"/><rect x="16" width="8" height="18" fill="#fcd116"/><polygon points="12,6.5 12.6,8.2 14.4,8.2 13,9.3 13.5,11 12,10 10.5,11 11,9.3 9.6,8.2 11.4,8.2" fill="#fcd116"/>',
    DO: '<rect width="24" height="18" fill="#fff"/><rect width="10.5" height="7.5" fill="#002d62"/><rect x="13.5" y="10.5" width="10.5" height="7.5" fill="#002d62"/><rect x="13.5" width="10.5" height="7.5" fill="#ce1126"/><rect y="10.5" width="10.5" height="7.5" fill="#ce1126"/><rect x="10.8" y="7.8" width="2.4" height="2.4" fill="#006b3f"/>',
    LY: '<rect width="24" height="4.5" fill="#e70013"/><rect y="4.5" width="24" height="9" fill="#111827"/><rect y="13.5" width="24" height="4.5" fill="#239e46"/><circle cx="11.4" cy="9" r="2.6" fill="#fff"/><circle cx="12.2" cy="9" r="2.1" fill="#111827"/><circle cx="14.5" cy="9" r=".75" fill="#fff"/>',
    IR: '<rect width="24" height="6" fill="#239f40"/><rect y="6" width="24" height="6" fill="#fff"/><rect y="12" width="24" height="6" fill="#da0000"/><circle cx="12" cy="9" r="1.7" fill="none" stroke="#da0000" stroke-width=".9"/>',
    CO: '<rect width="24" height="9" fill="#fcd116"/><rect y="9" width="24" height="4.5" fill="#003893"/><rect y="13.5" width="24" height="4.5" fill="#ce1126"/>',
    MD: '<rect width="8" height="18" fill="#0046ae"/><rect x="8" width="8" height="18" fill="#ffd200"/><rect x="16" width="8" height="18" fill="#cc092f"/><rect x="10.6" y="6.8" width="2.8" height="4.2" fill="#ad7332"/>',
    AM: '<rect width="24" height="6" fill="#d90012"/><rect y="6" width="24" height="6" fill="#0033a0"/><rect y="12" width="24" height="6" fill="#f2a800"/>',
    VE: '<rect width="24" height="6" fill="#ffcc00"/><rect y="6" width="24" height="6" fill="#00247d"/><rect y="12" width="24" height="6" fill="#cf142b"/><g fill="#fff"><circle cx="8.2" cy="9.6" r=".5"/><circle cx="9.6" cy="8.5" r=".5"/><circle cx="11.2" cy="7.9" r=".5"/><circle cx="12.8" cy="7.9" r=".5"/><circle cx="14.4" cy="8.5" r=".5"/><circle cx="15.8" cy="9.6" r=".5"/></g>',
    PE: '<rect width="8" height="18" fill="#d91023"/><rect x="8" width="8" height="18" fill="#fff"/><rect x="16" width="8" height="18" fill="#d91023"/>',
    BD: '<rect width="24" height="18" fill="#006a4e"/><circle cx="10.5" cy="9" r="5" fill="#f42a41"/>',
    EG: '<rect width="24" height="6" fill="#ce1126"/><rect y="6" width="24" height="6" fill="#fff"/><rect y="12" width="24" height="6" fill="#111827"/><rect x="10.8" y="7.2" width="2.4" height="3.6" fill="#c09300"/>',
    MO: '<rect width="24" height="18" fill="#00785e"/><path d="M12 6.5c1.8 1.5 2.4 3.5 1.8 5h-3.6c-.6-1.5 0-3.5 1.8-5Z" fill="#fff"/><circle cx="12" cy="4.4" r=".7" fill="#ffd700"/><circle cx="9.5" cy="5.4" r=".5" fill="#ffd700"/><circle cx="14.5" cy="5.4" r=".5" fill="#ffd700"/>',
    SK: '<rect width="24" height="6" fill="#fff"/><rect y="6" width="24" height="6" fill="#0b4ea2"/><rect y="12" width="24" height="6" fill="#ee1c25"/><rect x="5.5" y="5.5" width="4" height="5.8" rx="1.4" fill="#ee1c25" stroke="#fff" stroke-width=".7"/>',
    SA: '<rect width="24" height="18" fill="#006c35"/><rect x="5" y="6.8" width="14" height="2.4" rx=".8" fill="#fff" opacity=".92"/><rect x="6" y="11.2" width="12" height="1.2" rx=".6" fill="#fff"/>',
    SI: '<rect width="24" height="6" fill="#fff"/><rect y="6" width="24" height="6" fill="#005da4"/><rect y="12" width="24" height="6" fill="#ed1c24"/><rect x="4.5" y="4.5" width="3.6" height="4.2" rx="1" fill="#005da4" stroke="#fff" stroke-width=".5"/>',
    KG: '<rect width="24" height="18" fill="#e8112d"/><circle cx="12" cy="9" r="4.2" fill="#ffef00"/><circle cx="12" cy="9" r="2.6" fill="#e8112d"/><path d="M10.2 7.6l3.6 2.8M13.8 7.6l-3.6 2.8" stroke="#ffef00" stroke-width=".8"/>',
    MK: '<rect width="24" height="18" fill="#d20000"/><g fill="#ffe600"><polygon points="0,0 4,0 12,9"/><polygon points="20,0 24,0 12,9"/><polygon points="0,18 4,18 12,9"/><polygon points="20,18 24,18 12,9"/><polygon points="0,7.5 0,10.5 24,10.5 24,7.5"/><polygon points="10.5,0 13.5,0 13.5,18 10.5,18"/></g><circle cx="12" cy="9" r="3" fill="#ffe600" stroke="#d20000" stroke-width=".8"/>',
    MM: '<rect width="24" height="6" fill="#fecb00"/><rect y="6" width="24" height="6" fill="#34b233"/><rect y="12" width="24" height="6" fill="#ea2839"/><polygon points="12,3.4 13.4,7.4 17.6,7.4 14.2,9.8 15.5,13.8 12,11.3 8.5,13.8 9.8,9.8 6.4,7.4 10.6,7.4" fill="#fff"/>',
    OM: '<rect width="7" height="18" fill="#db161b"/><rect x="7" width="17" height="6" fill="#fff"/><rect x="7" y="6" width="17" height="6" fill="#db161b"/><rect x="7" y="12" width="17" height="6" fill="#008000"/>',
    PK: '<rect width="6" height="18" fill="#fff"/><rect x="6" width="18" height="18" fill="#01411c"/><circle cx="15.2" cy="9" r="4" fill="#fff"/><circle cx="16.4" cy="8.2" r="3.4" fill="#01411c"/><polygon points="18,6.2 18.6,7.4 19.8,7.4 18.8,8.2 19.2,9.4 18,8.6 16.8,9.4 17.2,8.2 16.2,7.4 17.4,7.4" fill="#fff"/>',
    AZ: '<rect width="24" height="6" fill="#00b5e2"/><rect y="6" width="24" height="6" fill="#ef3340"/><rect y="12" width="24" height="6" fill="#509e2f"/><circle cx="11.5" cy="9" r="2.2" fill="#fff"/><circle cx="12.2" cy="9" r="1.8" fill="#ef3340"/><circle cx="14.2" cy="9" r=".7" fill="#fff"/>',
    GH: '<rect width="24" height="6" fill="#ce1126"/><rect y="6" width="24" height="6" fill="#fcd116"/><rect y="12" width="24" height="6" fill="#006b3f"/><polygon points="12,6.2 12.7,8.2 14.8,8.2 13.1,9.4 13.7,11.4 12,10.2 10.3,11.4 10.9,9.4 9.2,8.2 11.3,8.2" fill="#111827"/>',
    IQ: '<rect width="24" height="6" fill="#ce1126"/><rect y="6" width="24" height="6" fill="#fff"/><rect y="12" width="24" height="6" fill="#111827"/><rect x="7.5" y="8" width="9" height="1.8" rx=".5" fill="#007a3d"/>',
    TM: '<rect width="24" height="18" fill="#28ae66"/><rect x="3" width="3.8" height="18" fill="#d22630"/><circle cx="13" cy="5.5" r="2.2" fill="#fff"/><circle cx="13.8" cy="5.2" r="1.9" fill="#28ae66"/>',
    NP: '<rect width="24" height="18" fill="#f1f5f9"/><polygon points="3,1.5 14,9 6,9 15,16.5 3,16.5" fill="#dc143c" stroke="#003893" stroke-width="1.3"/><circle cx="6.5" cy="12.8" r="1.4" fill="#fff"/><circle cx="6.2" cy="6.6" r="1.1" fill="#fff"/>',
    PY: '<rect width="24" height="6" fill="#d52b1e"/><rect y="6" width="24" height="6" fill="#fff"/><rect y="12" width="24" height="6" fill="#0038a8"/><circle cx="12" cy="9" r="1.8" fill="#ffd700" stroke="#007a3d" stroke-width=".6"/>',
    SC: '<rect width="24" height="18" fill="#003f87"/><polygon points="0,18 8,0 16,0" fill="#fcd856"/><polygon points="0,18 16,0 24,0 24,6" fill="#d62828"/><polygon points="0,18 24,6 24,12" fill="#fff"/><polygon points="0,18 24,12 24,18" fill="#007a3d"/>',
    BN: '<rect width="24" height="18" fill="#f7e017"/><polygon points="0,3.5 24,11.5 24,14.5 0,6.5" fill="#fff"/><polygon points="0,6.5 24,14.5 24,17 0,9" fill="#111827"/><circle cx="12" cy="9" r="2.5" fill="#cf1126"/>',
    CD: '<rect width="24" height="18" fill="#007fff"/><path d="M0 16L24 2" stroke="#f7d618" stroke-width="4.4"/><path d="M0 16L24 2" stroke="#ce1021" stroke-width="2.6"/><polygon points="4.6,2.2 5.3,4.2 7.4,4.2 5.7,5.4 6.3,7.4 4.6,6.2 2.9,7.4 3.5,5.4 1.8,4.2 3.9,4.2" fill="#f7d618"/>',
    GL: '<rect width="24" height="9" fill="#fff"/><rect y="9" width="24" height="9" fill="#d00c33"/><path d="M4.2 9a4.5 4.5 0 0 1 9 0Z" fill="#d00c33"/><path d="M4.2 9a4.5 4.5 0 0 0 9 0Z" fill="#fff"/>',
    KE: '<rect width="24" height="5.4" fill="#111827"/><rect y="5.4" width="24" height="7.2" fill="#fff"/><rect y="6.3" width="24" height="5.4" fill="#bb0000"/><rect y="12.6" width="24" height="5.4" fill="#006600"/><ellipse cx="12" cy="9" rx="1.8" ry="3.6" fill="#bb0000" stroke="#fff" stroke-width=".6"/>',
    MA: '<rect width="24" height="18" fill="#c1272d"/><polygon points="12,4.4 13.3,8.4 17.5,8.4 14.1,10.8 15.4,14.8 12,12.3 8.6,14.8 9.9,10.8 6.5,8.4 10.7,8.4" fill="none" stroke="#006233" stroke-width="1.2"/>',
    PS: '<rect width="24" height="6" fill="#111827"/><rect y="6" width="24" height="6" fill="#fff"/><rect y="12" width="24" height="6" fill="#007a3d"/><polygon points="0,0 10.5,9 0,18" fill="#ce1126"/>',
    QA: '<rect width="24" height="18" fill="#8a1538"/><polygon points="0,0 6.5,0 8.5,1 6.5,2 8.5,3 6.5,4 8.5,5 6.5,6 8.5,7 6.5,8 8.5,9 6.5,10 8.5,11 6.5,12 8.5,13 6.5,14 8.5,15 6.5,16 8.5,17 6.5,18 0,18" fill="#fff"/>',
    SY: '<rect width="24" height="6" fill="#ce1126"/><rect y="6" width="24" height="6" fill="#fff"/><rect y="12" width="24" height="6" fill="#111827"/><polygon points="8.5,7.3 9,8.7 10.5,8.7 9.3,9.6 9.7,11 8.5,10.1 7.3,11 7.7,9.6 6.5,8.7 8,8.7" fill="#007a3d"/><polygon points="15.5,7.3 16,8.7 17.5,8.7 16.3,9.6 16.7,11 15.5,10.1 14.3,11 14.7,9.6 13.5,8.7 15,8.7" fill="#007a3d"/>',
    TJ: '<rect width="24" height="5.4" fill="#cc0000"/><rect y="5.4" width="24" height="7.2" fill="#fff"/><rect y="12.6" width="24" height="5.4" fill="#006600"/><circle cx="12" cy="9" r="1.8" fill="#f8c300"/>',
    TL: '<rect width="24" height="18" fill="#dc241f"/><polygon points="0,0 13,9 0,18" fill="#ffc726"/><polygon points="0,0 8.5,9 0,18" fill="#111827"/><polygon points="3.6,6.8 4.2,8.4 5.9,8.4 4.5,9.4 5,11 3.6,10 2.2,11 2.7,9.4 1.3,8.4 3,8.4" fill="#fff"/>',
    UZ: '<rect width="24" height="5.6" fill="#0099b5"/><rect y="5.6" width="24" height=".8" fill="#ce1126"/><rect y="6.4" width="24" height="5.2" fill="#fff"/><rect y="11.6" width="24" height=".8" fill="#ce1126"/><rect y="12.4" width="24" height="5.6" fill="#1eb53a"/><circle cx="3.8" cy="2.8" r="1.6" fill="#fff"/><circle cx="4.4" cy="2.8" r="1.35" fill="#0099b5"/>',
    BH: '<rect width="24" height="18" fill="#ce1126"/><polygon points="0,0 6.5,0 9.5,1.8 6.5,3.6 9.5,5.4 6.5,7.2 9.5,9 6.5,10.8 9.5,12.6 6.5,14.4 9.5,16.2 6.5,18 0,18" fill="#fff"/>',
    BO: '<rect width="24" height="6" fill="#d52b1e"/><rect y="6" width="24" height="6" fill="#f9e300"/><rect y="12" width="24" height="6" fill="#007934"/>',
    BW: '<rect width="24" height="18" fill="#75aadb"/><rect y="6.2" width="24" height="5.6" fill="#fff"/><rect y="7.2" width="24" height="3.6" fill="#111827"/>',
    CR: '<rect width="24" height="3" fill="#002b7f"/><rect y="3" width="24" height="3" fill="#fff"/><rect y="6" width="24" height="6" fill="#ce1126"/><rect y="12" width="24" height="3" fill="#fff"/><rect y="15" width="24" height="3" fill="#002b7f"/>',
    DZ: '<rect width="12" height="18" fill="#006233"/><rect x="12" width="12" height="18" fill="#fff"/><circle cx="12" cy="9" r="4" fill="#d21034"/><circle cx="13" cy="9" r="3.2" fill="#fff"/><circle cx="13.8" cy="9" r=".8" fill="#d21034"/>',
    GQ: '<rect width="24" height="6" fill="#3e9a00"/><rect y="6" width="24" height="6" fill="#fff"/><rect y="12" width="24" height="6" fill="#e32118"/><polygon points="0,0 7.5,9 0,18" fill="#0073ce"/>',
    GT: '<rect width="8" height="18" fill="#4997d0"/><rect x="8" width="8" height="18" fill="#fff"/><rect x="16" width="8" height="18" fill="#4997d0"/><circle cx="12" cy="9" r="1.9" fill="#6b8e23"/>',
    HN: '<rect width="24" height="6" fill="#0073cf"/><rect y="6" width="24" height="6" fill="#fff"/><rect y="12" width="24" height="6" fill="#0073cf"/><g fill="#0073cf"><circle cx="12" cy="9" r=".6"/><circle cx="9.6" cy="7.9" r=".5"/><circle cx="9.6" cy="10.1" r=".5"/><circle cx="14.4" cy="7.9" r=".5"/><circle cx="14.4" cy="10.1" r=".5"/></g>',
    IM: '<rect width="24" height="18" fill="#cf142b"/><path d="M12 9l-3.6-2.4M12 9l3.6-1.8M12 9l-1 4.2" stroke="#f7d117" stroke-width="2" stroke-linecap="round"/>',
    JM: '<rect width="24" height="18" fill="#009b3a"/><polygon points="0,0 12,9 0,18" fill="#111827"/><polygon points="24,0 12,9 24,18" fill="#111827"/><path d="M0 0l24 18M24 0L0 18" stroke="#fed100" stroke-width="3.2"/>',
    JO: '<rect width="24" height="6" fill="#111827"/><rect y="6" width="24" height="6" fill="#fff"/><rect y="12" width="24" height="6" fill="#007a3d"/><polygon points="0,0 11.5,9 0,18" fill="#ce1126"/><circle cx="3.8" cy="9" r="1.1" fill="#fff"/>',
    LA: '<rect width="24" height="4.5" fill="#ce1126"/><rect y="4.5" width="24" height="9" fill="#002868"/><rect y="13.5" width="24" height="4.5" fill="#ce1126"/><circle cx="12" cy="9" r="3.2" fill="#fff"/>',
    LI: '<rect width="24" height="9" fill="#002b7f"/><rect y="9" width="24" height="9" fill="#ce1126"/><path d="M3.2 5.4h3.6v1.6H3.2Z" fill="#ffd83d"/>',
    ME: '<rect width="24" height="18" fill="#c40308" stroke="#d4af37" stroke-width="2"/><rect x="9.5" y="6" width="5" height="6" rx="1.2" fill="#d4af37"/>',
    MN: '<rect width="8" height="18" fill="#c4272f"/><rect x="8" width="8" height="18" fill="#015197"/><rect x="16" width="8" height="18" fill="#c4272f"/><rect x="3" y="4.5" width="2" height="9" fill="#f9cf02"/>',
    MW: '<rect width="24" height="6" fill="#111827"/><rect y="6" width="24" height="6" fill="#ce1126"/><rect y="12" width="24" height="6" fill="#339e35"/><path d="M8.5 6a3.5 3.5 0 0 1 7 0Z" fill="#ce1126"/>',
    NE: '<rect width="24" height="6" fill="#e05206"/><rect y="6" width="24" height="6" fill="#fff"/><rect y="12" width="24" height="6" fill="#0db02b"/><circle cx="12" cy="9" r="2.1" fill="#e05206"/>',
    PA: '<rect width="12" height="9" fill="#fff"/><rect x="12" width="12" height="9" fill="#da121a"/><rect y="9" width="12" height="9" fill="#072357"/><rect x="12" y="9" width="12" height="9" fill="#fff"/><polygon points="6,2.2 6.6,4 8.5,4 7,5.1 7.5,6.8 6,5.8 4.5,6.8 5,5.1 3.5,4 5.4,4" fill="#072357"/><polygon points="18,11.2 18.6,13 20.5,13 19,14.1 19.5,15.8 18,14.8 16.5,15.8 17,14.1 15.5,13 17.4,13" fill="#da121a"/>',
    PR: '<rect width="24" height="18" fill="#fff"/><g fill="#ed0000"><rect width="24" height="3.6"/><rect y="7.2" width="24" height="3.6"/><rect y="14.4" width="24" height="3.6"/></g><polygon points="0,0 11.5,9 0,18" fill="#0050f0"/><polygon points="3.9,6.6 4.5,8.4 6.4,8.4 4.9,9.5 5.4,11.2 3.9,10.2 2.4,11.2 2.9,9.5 1.4,8.4 3.3,8.4" fill="#fff"/>',
    XK: '<rect width="24" height="18" fill="#244aa5"/><polygon points="12,5.6 15.4,9 12.6,13.6 9,10.2" fill="#d0a650"/><g fill="#fff"><circle cx="8" cy="3.8" r=".55"/><circle cx="9.6" cy="3.3" r=".55"/><circle cx="11.2" cy="3" r=".55"/><circle cx="12.8" cy="3" r=".55"/><circle cx="14.4" cy="3.3" r=".55"/><circle cx="16" cy="3.8" r=".55"/></g>',
    YE: '<rect width="24" height="6" fill="#ce1126"/><rect y="6" width="24" height="6" fill="#fff"/><rect y="12" width="24" height="6" fill="#111827"/>'
  };

  function countryLabel(code) {
    if (!code) return '未知地区';
    const upper = String(code).trim().toUpperCase();
    if (COUNTRY_NAMES[upper]) return COUNTRY_NAMES[upper];
    if (/^[A-Z]{2}$/.test(upper) && upper !== 'XX' && upper !== 'ZZ' && zhDisplayNames) {
      try {
        const name = zhDisplayNames.of(upper);
        if (name && name !== upper && !/未知/.test(name)) {
          return name
            .replace(/^中国香港特别行政区$/, '中国香港')
            .replace(/^香港特别行政区$/, '中国香港')
            .replace(/^中国澳门特别行政区$/, '中国澳门')
            .replace(/^澳门特别行政区$/, '中国澳门')
            .replace(/^台湾$/, '中国台湾');
        }
      } catch {}
    }
    return upper;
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
