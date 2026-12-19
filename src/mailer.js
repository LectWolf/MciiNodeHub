import nodemailer from 'nodemailer';

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[ch]));
}

export function normalizeSmtpSettings(input = {}, existing = {}) {
  const host = typeof input.host === 'string' ? input.host.trim().slice(0, 254) : (existing.host || '');
  const portNum = Number(input.port ?? existing.port ?? 465);
  const port = Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535 ? portNum : 465;
  const security = ['ssl', 'starttls', 'none'].includes(input.security) ? input.security : (existing.security || 'ssl');
  const username = typeof input.username === 'string' ? input.username.trim().slice(0, 254) : (existing.username || '');
  const password = typeof input.password === 'string' && input.password.trim()
    ? input.password.slice(0, 512)
    : (existing.password || '');
  const from = typeof input.from === 'string' ? input.from.trim().slice(0, 254) : (existing.from || '');
  const fromName = typeof input.fromName === 'string' ? input.fromName.trim().slice(0, 80) : (existing.fromName || 'MCII 节点共享');
  const enabled = input.enabled !== undefined ? Boolean(input.enabled) : Boolean(existing.enabled);
  return { enabled, host, port, security, username, password, from, fromName };
}

export function isSmtpReady(cfg) {
  return Boolean(cfg && cfg.enabled && cfg.host && cfg.port && cfg.from && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(cfg.from));
}

export function maskSmtpSettings(cfg = {}) {
  return {
    enabled: Boolean(cfg.enabled),
    host: cfg.host || '',
    port: cfg.port || 465,
    security: cfg.security || 'ssl',
    username: cfg.username || '',
    hasPassword: Boolean(cfg.password),
    from: cfg.from || '',
    fromName: cfg.fromName || 'MCII 节点共享',
    ready: isSmtpReady(cfg)
  };
}

export function renderHtmlEmail({
  badge = '安全验证',
  title = 'MCII 节点共享',
  lead = '',
  code = '',
  notice = '验证码 10 分钟内有效，请勿转发或泄露给任何人。如非本人操作，可安全忽略此邮件。',
  detailRows = [],
  siteName = 'MCII 节点共享',
  contactText = ''
} = {}) {
  const safeSite = esc(siteName || 'MCII 节点共享');
  const safeBadge = esc(badge);
  const safeTitle = esc(title);
  const safeLead = esc(lead);
  const safeNotice = esc(notice);
  const safeContact = esc(contactText);
  const nowStr = new Date().toISOString().replace('T', ' ').slice(0, 19) + ' UTC';

  const codeBlock = code
    ? `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="margin:22px 0 20px;">
        <tr>
          <td align="center" style="background:#ecfdf5;border:1px solid #a7f3d0;border-radius:14px;padding:22px 18px;">
            <div style="font-size:11px;font-weight:600;letter-spacing:1.4px;text-transform:uppercase;color:#059669;margin-bottom:8px;">一次性验证码</div>
            <div style="font-family:'SFMono-Regular',Consolas,'Liberation Mono',Menlo,monospace;font-size:36px;font-weight:800;letter-spacing:10px;line-height:1.15;color:#065f46;padding-left:10px;">${esc(code)}</div>
            <div style="font-size:12px;color:#047857;margin-top:8px;">有效期 10 分钟 · 仅限单次使用</div>
          </td>
        </tr>
      </table>`
    : '';

  const rowsHtml = Array.isArray(detailRows) && detailRows.length
    ? `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="margin:18px 0 0;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;border-collapse:separate;">
        ${detailRows.map(([k, v], i) => `
          <tr>
            <td style="padding:10px 14px;font-size:12.5px;color:#64748b;background:#f8fafc;width:36%;${i ? 'border-top:1px solid #e2e8f0;' : ''}">${esc(k)}</td>
            <td style="padding:10px 14px;font-size:12.5px;color:#0f172a;font-weight:600;background:#ffffff;${i ? 'border-top:1px solid #e2e8f0;' : ''}">${esc(v)}</td>
          </tr>`).join('')}
      </table>`
    : '';

  const footerContact = safeContact
    ? `<p style="margin:8px 0 0;font-size:12px;color:#64748b;">如需帮助，请联系：${safeContact}</p>`
    : '';

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${safeTitle}</title>
</head>
<body style="margin:0;padding:0;background:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;color:#0f172a;-webkit-font-smoothing:antialiased;">
  <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="background:#f1f5f9;padding:32px 14px;">
    <tr>
      <td align="center">
        <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="max-width:540px;background:#ffffff;border:1px solid #e2e8f0;border-radius:18px;overflow:hidden;box-shadow:0 12px 32px rgba(15,23,42,0.08);">
          <tr>
            <td style="background:linear-gradient(135deg,#064e3b 0%,#059669 60%,#10b981 100%);padding:26px 30px;">
              <table role="presentation" cellpadding="0" cellspacing="0" width="100%">
                <tr>
                  <td style="vertical-align:middle;">
                    <span style="display:inline-block;width:30px;height:30px;line-height:30px;text-align:center;border-radius:9px;background:rgba(255,255,255,0.2);border:1px solid rgba(255,255,255,0.32);color:#ffffff;font-weight:800;font-size:15px;vertical-align:middle;margin-right:10px;">M</span>
                    <span style="color:#ffffff;font-size:16px;font-weight:700;vertical-align:middle;letter-spacing:0.3px;">${safeSite}</span>
                  </td>
                  <td align="right" style="vertical-align:middle;">
                    <span style="display:inline-block;padding:4px 10px;border-radius:999px;background:rgba(255,255,255,0.18);border:1px solid rgba(255,255,255,0.28);color:#ecfdf5;font-size:11.5px;font-weight:600;">${safeBadge}</span>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:30px 30px 26px;">
              <h1 style="margin:0 0 12px;font-size:21px;line-height:1.35;color:#0f172a;font-weight:700;">${safeTitle}</h1>
              <p style="margin:0;font-size:14.5px;line-height:1.7;color:#475569;">${safeLead}</p>
              ${codeBlock}
              ${rowsHtml}
              <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="margin-top:22px;">
                <tr>
                  <td style="background:#f8fafc;border-left:3px solid #10b981;border-radius:0 10px 10px 0;padding:12px 14px;font-size:12.5px;line-height:1.65;color:#475569;">
                    ${safeNotice}
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="background:#f8fafc;border-top:1px solid #e2e8f0;padding:18px 30px;">
              <p style="margin:0;font-size:12px;color:#64748b;">此邮件由 <strong>${safeSite}</strong> 系统自动发送，请勿直接回复。 · ${nowStr}</p>
              ${footerContact}
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export function codeEmailTemplate(purpose, code, brand = {}) {
  const siteName = brand.siteName || 'MCII 节点共享';
  const map = {
    register: { badge: '注册验证', label: '注册账号', desc: `欢迎加入 ${siteName}，请使用下方验证码完成邮箱验证与账号创建。` },
    login: { badge: '登录验证', label: '登录验证', desc: `你正在使用邮箱验证码登录 ${siteName}，请输入下方验证码继续。` },
    reset: { badge: '密码重置', label: '重置密码', desc: `我们收到了你在 ${siteName} 的密码重置请求，请使用下方验证码验证身份。` },
    bind: { badge: '邮箱绑定', label: '绑定邮箱', desc: `你正在将此邮箱绑定至你的 ${siteName} 账号，请使用下方验证码完成确认。` }
  };
  const info = map[purpose] || { badge: '安全验证', label: '安全验证', desc: `${siteName} 安全验证码。` };
  const subject = `[${siteName}] ${info.label}验证码：${code}`;
  const text = `${info.desc}\n\n验证码：${code}\n有效期：10 分钟，请勿向他人泄露。\n如果不是你本人操作，请忽略此邮件。`;
  const html = renderHtmlEmail({
    badge: info.badge,
    title: `${info.label}验证码`,
    lead: info.desc,
    code,
    siteName,
    contactText: brand.contactText || ''
  });
  return { subject, text, html };
}

export function testEmailTemplate(brand = {}) {
  const siteName = brand.siteName || 'MCII 节点共享';
  const subject = `[${siteName}] SMTP 邮件服务测试成功`;
  const nowStr = new Date().toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
  const text = `这是一封来自 ${siteName} 管理后台的 SMTP 测试邮件。收到此邮件说明发信配置已正常工作。\n发送时间：${nowStr}`;
  const html = renderHtmlEmail({
    badge: '连通性测试',
    title: 'SMTP 邮件服务配置正常',
    lead: `这是一封来自 ${siteName} 运维管理后台的测试邮件。如果你能正常收到此邮件，说明 SMTP 服务器连接、认证与发件人配置均已生效。`,
    detailRows: [
      ['发件站点', siteName],
      ['发送时间', nowStr],
      ['邮件格式', '响应式 HTML + 纯文本兼容']
    ],
    notice: '你可以随时在系统设置的「注册与邮件」分类中调整 SMTP 凭据或预览验证码模板。',
    siteName,
    contactText: brand.contactText || ''
  });
  return { subject, text, html };
}

export function previewEmailTemplate(purpose, brand = {}) {
  if (purpose === 'test') {
    const { subject, html } = testEmailTemplate(brand);
    return { subject, html };
  }
  const { subject, html } = codeEmailTemplate(purpose || 'register', '482916', brand);
  return { subject, html };
}

export async function sendSmtpMail(cfg, { to, subject, text, html }) {
  if (!isSmtpReady(cfg)) {
    throw new Error('管理员尚未配置或启用邮件服务');
  }
  const transporter = nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.security === 'ssl',
    requireTLS: cfg.security === 'starttls',
    ignoreTLS: cfg.security === 'none',
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 30000,
    ...(cfg.username ? { auth: { user: cfg.username, pass: cfg.password || '' } } : {})
  });
  const fromHeader = cfg.fromName ? `"${cfg.fromName.replace(/["\r\n]/g, '')}" <${cfg.from}>` : cfg.from;
  await transporter.sendMail({ from: fromHeader, to, subject, text, html });
}
