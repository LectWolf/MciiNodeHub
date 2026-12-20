'use strict';

(() => {
  const SVG_NS = 'http://www.w3.org/2000/svg';

  const defs = {
    minimize: '<path d="M5 12h14"/>',
    maximize: '<rect x="5" y="5" width="14" height="14" rx="2"/>',
    restore: '<path d="M8 8V5.8A1.8 1.8 0 0 1 9.8 4H18.2A1.8 1.8 0 0 1 20 5.8v8.4A1.8 1.8 0 0 1 18.2 16H16"/><rect x="4" y="8" width="12" height="12" rx="1.8"/>',
    close: '<path d="M6 6l12 12M18 6L6 18"/>',
    themeSystem: '<circle cx="12" cy="12" r="8"/><path d="M12 4a8 8 0 0 1 0 16Z" fill="currentColor" stroke="none"/>',
    themeLight: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.2M12 19.3v2.2M4.9 4.9l1.6 1.6M17.5 17.5l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.9 19.1l1.6-1.6M17.5 6.5l1.6-1.6"/>',
    themeDark: '<path d="M19.5 14.5A7.5 7.5 0 0 1 9.5 4.5a7.5 7.5 0 1 0 10 10Z"/>',
    check: '<path d="M5 12.5l4.4 4.4L19 7.3"/>',
    discover: '<circle cx="12" cy="12" r="8.5"/><polygon points="15.3,8.7 13.4,13.4 8.7,15.3 10.6,10.6" fill="currentColor" stroke="none"/>',
    compose: '<rect x="3.5" y="4" width="17" height="7" rx="2"/><rect x="3.5" y="13.5" width="17" height="6.5" rx="2"/><path d="M7.5 7.5h3M7.5 16.8h5"/>',
    publish: '<path d="M12 15.5V4.5M7.8 8.7 12 4.5l4.2 4.2"/><path d="M4.5 15.5v2.7A1.8 1.8 0 0 0 6.3 20h11.4a1.8 1.8 0 0 0 1.8-1.8v-2.7"/>',
    subscriptions: '<path d="M9.5 14.5 6.8 17.2a3.3 3.3 0 0 1-4.7-4.7l2.7-2.7a3.3 3.3 0 0 1 4.7 0"/><path d="M14.5 9.5l2.7-2.7a3.3 3.3 0 0 1 4.7 4.7l-2.7 2.7a3.3 3.3 0 0 1-4.7 0"/><path d="M8.5 15.5l7-7"/>',
    back: '<path d="M14.5 6.5 8.8 12l5.7 5.5"/>',
    bolt: '<path d="M13 3.2 5.8 13h5.4l-1.2 7.8L18.2 11h-5.4L13 3.2Z"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    added: '<circle cx="12" cy="12" r="8.5"/><path d="M8.3 12.3l2.6 2.6 4.8-5.1"/>',
    eye: '<path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z"/><circle cx="12" cy="12" r="2.7"/>',
    chevronLeft: '<path d="M14.5 6.5 9 12l5.5 5.5"/>',
    chevronRight: '<path d="M9.5 6.5 15 12l-5.5 5.5"/>',
    chevronDown: '<path d="M6.5 9.5 12 15l5.5-5.5"/>',
    chevronUp: '<path d="M6.5 14.5 12 9l5.5 5.5"/>',
    chevronsLeft: '<path d="M12.5 7 7.5 12l5 5M17.5 7l-5 5 5 5"/>',
    chevronsRight: '<path d="M6.5 7l5 5-5 5M11.5 7l5 5-5 5"/>',
    ellipsis: '<circle cx="6" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="18" cy="12" r="1.4" fill="currentColor" stroke="none"/>',
    globeUnknown: '<circle cx="12" cy="12" r="8.5"/><path d="M3.8 12h16.4M12 3.5a11.5 11.5 0 0 1 0 17M12 3.5a11.5 11.5 0 0 0 0 17"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.2 4.2"/>',
    refresh: '<path d="M19.5 12a7.5 7.5 0 1 1-2.1-5.2"/><path d="M19.5 4.8v4.1h-4.1"/>',
    copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M5.5 15.5H5A1.5 1.5 0 0 1 3.5 14V5A1.5 1.5 0 0 1 5 3.5h9A1.5 1.5 0 0 1 15.5 5v.5"/>',
    trash: '<path d="M4.5 7h15M9.5 7V4.8h5V7M7.5 7l.8 12.2a1.3 1.3 0 0 0 1.3 1.2h4.8a1.3 1.3 0 0 0 1.3-1.2L16.5 7"/>',
    spinner: '<path d="M12 3.5a8.5 8.5 0 1 1-7.4 4.3"/>',
    info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5"/><circle cx="12" cy="7.8" r="1" fill="currentColor" stroke="none"/>',
    shield: '<path d="M12 3.5 5.5 6.3v5.4c0 4.4 2.8 7.9 6.5 9.1 3.7-1.2 6.5-4.7 6.5-9.1V6.3L12 3.5Z"/><path d="M9.2 12.1 11 13.9l3.9-4"/>',
    users: '<path d="M16 19v-1.5a3.5 3.5 0 0 0-3.5-3.5h-5A3.5 3.5 0 0 0 4 17.5V19"/><circle cx="10" cy="7.5" r="3"/><path d="M20 19v-1.5a3.5 3.5 0 0 0-2.5-3.35M15.5 4.7a3 3 0 0 1 0 5.6"/>',
    sliders: '<path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="2.2" fill="var(--surface)"/><circle cx="15" cy="17" r="2.2" fill="var(--surface)"/>',
    edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
    link: '<path d="M10 13a5 5 0 0 0 7.5.5l2-2a5 5 0 0 0-7.1-7.1l-1.1 1.1"/><path d="M14 11a5 5 0 0 0-7.5-.5l-2 2a5 5 0 0 0 7.1 7.1l1.1-1.1"/>',
    star: '<polygon points="12 3.4 14.7 8.9 20.8 9.8 16.4 14.1 17.4 20.1 12 17.3 6.6 20.1 7.6 14.1 3.2 9.8 9.3 8.9 12 3.4"/>',
    starFilled: '<polygon points="12 3.4 14.7 8.9 20.8 9.8 16.4 14.1 17.4 20.1 12 17.3 6.6 20.1 7.6 14.1 3.2 9.8 9.3 8.9 12 3.4" fill="currentColor"/>',
    download: '<path d="M12 4.5v10.5M7.8 11.2 12 15.5l4.2-4.3"/><path d="M4.5 16.5v2.2A1.8 1.8 0 0 0 6.3 20.5h11.4a1.8 1.8 0 0 0 1.8-1.8v-2.2"/>',
    alert: '<path d="M12 3.8 2.8 19.6a1.1 1.1 0 0 0 .95 1.65h16.5a1.1 1.1 0 0 0 .95-1.65L12 3.8Z"/><path d="M12 9.5v4.5"/><circle cx="12" cy="17" r="0.9" fill="currentColor" stroke="none"/>',
    rules: '<path d="M6 4.5h9l4 4v11a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 19.5V6A1.5 1.5 0 0 1 6.5 4.5Z"/><path d="M14.5 4.5v4h4"/><path d="M8.5 12h7M8.5 15.5h5"/>',
    cpu: '<rect x="6" y="6" width="12" height="12" rx="2"/><rect x="9.5" y="9.5" width="5" height="5" rx="0.8"/><path d="M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3"/>',
    grid: '<rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/>',
    list: '<path d="M8.5 6.5h12M8.5 12h12M8.5 17.5h12"/><circle cx="4.5" cy="6.5" r="1" fill="currentColor" stroke="none"/><circle cx="4.5" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="4.5" cy="17.5" r="1" fill="currentColor" stroke="none"/>',
    rotateCcw: '<path d="M4.5 12a7.5 7.5 0 1 0 2.1-5.2"/><path d="M4.5 4.8v4.1h4.1"/>',
    activity: '<polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.77 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/>',
    play: '<polygon points="7 5 19 12 7 19 7 5" fill="currentColor" stroke="none"/>',
    pause: '<path d="M9 5.5v13m6-13v13" stroke-width="3"/>',
    stop: '<rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none"/>',
    arrowUp: '<path d="M12 19V5M6 11l6-6 6 6"/>',
    arrowDown: '<path d="M12 5v14M6 13l6 6 6-6"/>',
    windows: '<rect x="3.5" y="3.5" width="7.8" height="7.8" rx="1" fill="currentColor" stroke="none"/><rect x="12.7" y="3.5" width="7.8" height="7.8" rx="1" fill="currentColor" stroke="none"/><rect x="3.5" y="12.7" width="7.8" height="7.8" rx="1" fill="currentColor" stroke="none"/><rect x="12.7" y="12.7" width="7.8" height="7.8" rx="1" fill="currentColor" stroke="none"/>',
    smartphone: '<rect x="6.5" y="2.8" width="11" height="18.4" rx="2.2"/><path d="M10.5 18h3"/>',
    target: '<circle cx="12" cy="12" r="7.5"/><circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3"/>',
    layers: '<polygon points="12 3 3 8 12 13 21 8 12 3"/><polyline points="3 12.5 12 17.5 21 12.5"/><polyline points="3 17 12 22 21 17"/>',
    cloud: '<path d="M17.5 19H7a4.5 4.5 0 0 1-.4-8.98A6 6 0 0 1 18.4 11a4 4 0 0 1-.9 8Z"/>',
    ban: '<circle cx="12" cy="12" r="8.5"/><path d="M6.2 6.2 17.8 17.8"/>',
    compass: '<circle cx="12" cy="12" r="8.5"/><polygon points="15.4 8.6 13.5 13.5 8.6 15.4 10.5 10.5" fill="currentColor" stroke="none"/>',
    save: '<path d="M5 4.5h11.5L19.5 7.5V19a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 19V6A1.5 1.5 0 0 1 5 4.5Z"/><path d="M8 4.5v5h7v-5M8 20.5v-6h8v6"/>',
    moreVertical: '<circle cx="12" cy="5.5" r="1.4" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="12" cy="18.5" r="1.4" fill="currentColor" stroke="none"/>',
    sort: '<path d="M4 7h10M4 12h7M4 17h4"/><path d="M17 6v12m0 0-3-3m3 3 3-3"/>',
    columns: '<rect x="3.5" y="4.5" width="7" height="6.5" rx="1.2"/><rect x="13.5" y="4.5" width="7" height="6.5" rx="1.2"/><rect x="3.5" y="13.5" width="7" height="6.5" rx="1.2"/><rect x="13.5" y="13.5" width="7" height="6.5" rx="1.2"/>',
    typeSize: '<path d="M4 7V5h10v2M9 5v14M7 19h4M15 11V9.5h6V11M18 9.5V19M16.5 19h3"/>',
    image: '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><circle cx="8.8" cy="9.5" r="1.5" fill="currentColor" stroke="none"/><path d="m20.5 15.5-4.8-4.5-6.2 6-2.5-2.2-3.5 3.2"/>',
    eyeOff: '<path d="M17.9 17.9A10.1 10.1 0 0 1 12 20c-6 0-9.5-8-9.5-8a16.8 16.8 0 0 1 4.2-5.4M9.9 4.3A9.6 9.6 0 0 1 12 4c6 0 9.5 8 9.5 8a17 17 0 0 1-2.2 3.3"/><path d="M14.1 14.1a2.8 2.8 0 0 1-4.2-4.2"/><path d="m3 3 18 18"/>',
    gauge: '<path d="M5 17a8.5 8.5 0 1 1 14 0"/><path d="m12 13 4-4.5"/><circle cx="12" cy="13.5" r="1.2" fill="currentColor" stroke="none"/>',
    externalLink: '<path d="M14 4.5h5.5V10M19.5 4.5l-9 9"/><path d="M10.5 6.5H6a1.5 1.5 0 0 0-1.5 1.5v10A1.5 1.5 0 0 0 6 19.5h10a1.5 1.5 0 0 0 1.5-1.5v-4.5"/>',
    book: '<path d="M4.5 5.5A2.5 2.5 0 0 1 7 3h12.5v16H7a2.5 2.5 0 0 0-2.5 2.5Z"/><path d="M4.5 19V5.5M8.5 7.5h7M8.5 11.5h5"/>',
    lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
    menu: '<path d="M4 7h16M4 12h16M4 17h16"/>'
  };

  function createIcon(name, className = '') {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.9');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    svg.classList.add('ui-icon');
    if (className) {
      for (const token of className.split(/\s+/).filter(Boolean)) svg.classList.add(token);
    }
    svg.innerHTML = defs[name] || defs.info;
    return svg;
  }

  window.mciiIcons = { createIcon, defs };
})();
