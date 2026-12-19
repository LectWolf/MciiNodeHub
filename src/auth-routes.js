import { createHash, randomInt } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { HttpError } from './nodes.js';
import { codeEmailTemplate } from './mailer.js';

const emailCodeTtlSeconds = 600;
const emailCodeCooldownSeconds = 60;
const emailCodeMaxAttempts = 5;
const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function hashEmailCode(purpose, email, code) {
  return createHash('sha256').update(`${purpose}\0${email}\0${code}`).digest('hex');
}

export function cleanEmail(raw, required = false) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    if (required) throw new HttpError(422, '请输入邮箱地址');
    return null;
  }
  const email = String(raw).trim().toLowerCase();
  if (email.length > 254 || !emailRegex.test(email)) {
    throw new HttpError(422, '邮箱格式无效');
  }
  return email;
}

export function checkPasswordPolicy(password, label = '密码') {
  if (typeof password !== 'string' || Buffer.byteLength(password) < 8 || Buffer.byteLength(password) > 1024) {
    throw new HttpError(422, `${label}需为 8–1024 字节`);
  }
  return password;
}

export async function issueEmailCode({ db, smtpConfig, sendMail, purpose, email, accountId = null, brand = {} }) {
  if (!smtpConfig.ready) {
    throw new HttpError(503, '管理员尚未配置邮件服务，暂不支持邮箱验证码');
  }
  const { rows: [recent] } = await db.query(
    'SELECT created_at FROM email_codes WHERE email=$1 AND purpose=$2 ORDER BY created_at DESC LIMIT 1',
    [email, purpose]
  );
  if (recent && Date.now() - new Date(recent.created_at).getTime() < emailCodeCooldownSeconds * 1000) {
    throw new HttpError(429, '发送过于频繁，请 60 秒后再试');
  }
  const code = String(randomInt(0, 1000000)).padStart(6, '0');
  const codeHash = hashEmailCode(purpose, email, code);
  const { rows: [inserted] } = await db.query(
    `INSERT INTO email_codes(purpose, email, account_id, code_hash, expires_at)
     VALUES($1, $2, $3, $4, now() + interval '${emailCodeTtlSeconds} seconds') RETURNING id`,
    [purpose, email, accountId, codeHash]
  );
  try {
    const mail = codeEmailTemplate(purpose, code, brand);
    await sendMail(smtpConfig.raw, { to: email, ...mail });
  } catch (error) {
    await db.query('DELETE FROM email_codes WHERE id=$1', [inserted.id]).catch(() => {});
    throw new HttpError(502, `邮件发送失败：${error.message || '请稍后重试'}`);
  }
}

export async function verifyEmailCode(client, purpose, email, codeRaw, accountId = null) {
  const code = String(codeRaw || '').trim();
  if (!/^\d{6}$/.test(code)) {
    throw new HttpError(422, '请输入 6 位数字验证码');
  }
  const { rows: [row] } = await client.query(
    `SELECT id, code_hash, attempts, expires_at, account_id
     FROM email_codes
     WHERE email=$1 AND purpose=$2 AND expires_at > now()
     ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
    [email, purpose]
  );
  if (!row) {
    throw new HttpError(400, '验证码已过期或不存在，请重新获取');
  }
  if (accountId !== null && row.account_id !== null && Number(row.account_id) !== Number(accountId)) {
    throw new HttpError(400, '验证码无效，请重新获取');
  }
  if (row.attempts >= emailCodeMaxAttempts) {
    throw new HttpError(429, '验证码错误次数过多，请重新获取');
  }
  const expected = hashEmailCode(purpose, email, code);
  if (expected !== row.code_hash) {
    await client.query('UPDATE email_codes SET attempts = attempts + 1 WHERE id=$1', [row.id]);
    throw new HttpError(400, '验证码不正确');
  }
  await client.query('DELETE FROM email_codes WHERE email=$1 AND purpose=$2', [email, purpose]);
  return row;
}

export function createAuthHandlers({ db, throttle, bodyOf, send, ipKey, loadSmtpConfig, loadSiteSettings, sendMail, passwordBytes, issueSession, invalidate }) {
  async function loadAccountPayload(client, id) {
    const { rows: [row] } = await client.query(
      `SELECT id, username, display_name, email, avatar, avatar_version, enabled, is_admin, email_verified_at, password_hash, auth_version,
        coalesce((SELECT array_agg(i.provider ORDER BY i.provider) FROM account_identities i WHERE i.account_id=accounts.id),'{}'::text[]) AS identities
       FROM accounts WHERE id=$1`,
      [id]
    );
    if (!row) return null;
    return {
      id: row.id,
      username: row.username,
      display_name: row.display_name,
      email: row.email ?? null,
      avatar: (row.avatar_version > 0 || row.avatar) ? `/api/avatars/${row.id}?v=${Math.max(1, Number(row.avatar_version || 1))}` : null,
      is_admin: row.is_admin,
      emailVerified: Boolean(row.email_verified_at),
      hasPassword: Boolean(row.password_hash && !row.password_hash.startsWith('!')),
      identities: row.identities || []
    };
  }

  return {
    loadAccountPayload,

    async sendPublicEmailCode(req, res) {
      const input = await bodyOf(req);
      const purpose = String(input.purpose || '').trim();
      if (!['register', 'login', 'reset'].includes(purpose)) {
        throw new HttpError(422, '验证码用途无效');
      }
      const email = cleanEmail(input.email, true);
      const clientIp = ipKey(req);
      await throttle(['email-code-ip', clientIp], 15, 600);
      await throttle(['email-code-addr', purpose, email], 5, 600);

      const site = await loadSiteSettings();
      if (purpose === 'register' && !site.registrationEnabled) {
        throw new HttpError(403, '当前已关闭新用户注册');
      }
      const smtpConfig = await loadSmtpConfig();
      if (!smtpConfig.ready) {
        throw new HttpError(503, '管理员尚未配置邮件服务');
      }
      const brand = { siteName: site.siteName, contactText: site.contactText };

      if (purpose === 'register') {
        const existing = await db.query('SELECT id FROM accounts WHERE email=$1 LIMIT 1', [email]);
        if (existing.rowCount) {
          throw new HttpError(409, '该邮箱已被注册');
        }
        await issueEmailCode({ db, smtpConfig, sendMail, purpose, email, brand });
        return send(res, 200, { sent: true, cooldown: emailCodeCooldownSeconds });
      }

      const { rows: [acc] } = await db.query('SELECT id, enabled, is_admin FROM accounts WHERE email=$1 LIMIT 1', [email]);
      if (acc && acc.enabled && !acc.is_admin) {
        await issueEmailCode({ db, smtpConfig, sendMail, purpose, email, accountId: acc.id, brand });
      } else if (acc && !acc.enabled) {
        throw new HttpError(403, '该账号已被停用');
      } else if (acc?.is_admin) {
        throw new HttpError(403, '管理员账号请使用后台密码登录');
      }
      // 防邮箱枚举：无论账号是否存在（除非已停用/管理员），返回统一提示
      return send(res, 200, { sent: true, cooldown: emailCodeCooldownSeconds });
    },

    async loginWithEmailCode(req, res) {
      const input = await bodyOf(req);
      const email = cleanEmail(input.email, true);
      const clientIp = ipKey(req);
      await throttle(['auth-ip', clientIp], 30, 600);
      await throttle(['auth-pair', clientIp, email], 10, 900);

      const client = await db.connect();
      let account;
      try {
        await client.query('BEGIN');
        await verifyEmailCode(client, 'login', email, input.code);
        const { rows: [acc] } = await client.query(
          'SELECT id, enabled, is_admin, email_verified_at FROM accounts WHERE email=$1 LIMIT 1 FOR UPDATE',
          [email]
        );
        if (!acc || !acc.enabled) throw new HttpError(401, '邮箱未注册或账号已停用');
        if (acc.is_admin) throw new HttpError(403, '管理员请使用后台密码登录');
        if (!acc.email_verified_at) {
          await client.query('UPDATE accounts SET email_verified_at=now() WHERE id=$1', [acc.id]);
        }
        account = await loadAccountPayload(client, acc.id);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
      return send(res, 200, await issueSession(account));
    },

    async resetPasswordByEmail(req, res) {
      const input = await bodyOf(req);
      const email = cleanEmail(input.email, true);
      const newPassword = checkPasswordPolicy(input.newPassword, '新密码');
      const clientIp = ipKey(req);
      await throttle(['auth-ip', clientIp], 30, 600);
      await throttle(['pwd-reset', email], 8, 900);

      const passwordHash = await bcrypt.hash(passwordBytes(newPassword), 10);
      const client = await db.connect();
      try {
        await client.query('BEGIN');
        await verifyEmailCode(client, 'reset', email, input.code);
        const { rows: [acc] } = await client.query(
          'SELECT id, enabled, is_admin FROM accounts WHERE email=$1 LIMIT 1 FOR UPDATE',
          [email]
        );
        if (!acc || !acc.enabled) throw new HttpError(404, '账号不存在或已停用');
        if (acc.is_admin) throw new HttpError(403, '管理员密码请在服务器或后台修改');
        await client.query(
          `UPDATE accounts SET password_hash=$2, auth_version=auth_version+1,
           email_verified_at=coalesce(email_verified_at, now()) WHERE id=$1`,
          [acc.id, passwordHash]
        );
        await client.query('DELETE FROM sessions WHERE account_id=$1', [acc.id]);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
      return send(res, 200, { reset: true });
    },

    async changeMyPassword(req, res, user, currentTokenHash) {
      const input = await bodyOf(req);
      const newPassword = checkPasswordPolicy(input.newPassword, '新密码');
      await throttle(['me-pwd', user.id], 10, 900);

      const passwordHash = await bcrypt.hash(passwordBytes(newPassword), 10);
      const client = await db.connect();
      let updatedAccount;
      try {
        await client.query('BEGIN');
        const { rows: [acc] } = await client.query(
          'SELECT id, password_hash, auth_version FROM accounts WHERE id=$1 FOR UPDATE',
          [user.id]
        );
        if (!acc) throw new HttpError(404, '账号不存在');
        const hasPwd = Boolean(acc.password_hash && !acc.password_hash.startsWith('!'));
        if (hasPwd) {
          const current = typeof input.currentPassword === 'string' ? input.currentPassword : '';
          if (!current) throw new HttpError(422, '请输入当前密码');
          const ok = await bcrypt.compare(passwordBytes(current), acc.password_hash).catch(() => false);
          if (!ok) throw new HttpError(401, '当前密码不正确');
        }
        const nextVersion = Number(acc.auth_version || 1) + 1;
        await client.query('UPDATE accounts SET password_hash=$2, auth_version=$3 WHERE id=$1', [acc.id, passwordHash, nextVersion]);
        if (currentTokenHash) {
          await client.query('UPDATE sessions SET auth_version=$2 WHERE token_hash=$1', [currentTokenHash, nextVersion]);
          await client.query('DELETE FROM sessions WHERE account_id=$1 AND token_hash<>$2', [acc.id, currentTokenHash]);
        }
        updatedAccount = await loadAccountPayload(client, acc.id);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
      return send(res, 200, { updated: true, user: updatedAccount });
    },

    async sendBindEmailCode(req, res, user) {
      const input = await bodyOf(req);
      const email = cleanEmail(input.email, true);
      await throttle(['me-email-code', user.id], 6, 600);
      const [smtpConfig, siteSettings] = await Promise.all([loadSmtpConfig(), loadSiteSettings()]);
      if (!smtpConfig.ready) throw new HttpError(503, '管理员尚未配置邮件服务');
      const conflict = await db.query('SELECT id FROM accounts WHERE email=$1 AND id<>$2 LIMIT 1', [email, user.id]);
      if (conflict.rowCount) throw new HttpError(409, '该邮箱已被其他账号绑定');
      await issueEmailCode({ db, smtpConfig, sendMail, purpose: 'bind', email, accountId: user.id, brand: { siteName: siteSettings.siteName, contactText: siteSettings.contactText } });
      return send(res, 200, { sent: true, cooldown: emailCodeCooldownSeconds });
    },

    async bindMyEmail(req, res, user) {
      const input = await bodyOf(req);
      const email = cleanEmail(input.email, true);
      const client = await db.connect();
      let updatedAccount;
      try {
        await client.query('BEGIN');
        await verifyEmailCode(client, 'bind', email, input.code, user.id);
        const conflict = await client.query('SELECT id FROM accounts WHERE email=$1 AND id<>$2 LIMIT 1', [email, user.id]);
        if (conflict.rowCount) throw new HttpError(409, '该邮箱已被其他账号绑定');
        await client.query('UPDATE accounts SET email=$2, email_verified_at=now() WHERE id=$1', [user.id, email]);
        updatedAccount = await loadAccountPayload(client, user.id);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
      await invalidate();
      return send(res, 200, updatedAccount);
    },

    async unbindOAuth(req, res, user, provider) {
      if (!['github', 'linuxdo'].includes(provider)) {
        throw new HttpError(404, '未知的第三方平台');
      }
      const siteSettings = await loadSiteSettings();
      const client = await db.connect();
      let updatedAccount;
      try {
        await client.query('BEGIN');
        const { rows: [acc] } = await client.query(
          'SELECT id, password_hash, email, email_verified_at FROM accounts WHERE id=$1 FOR UPDATE',
          [user.id]
        );
        if (!acc) throw new HttpError(404, '账号不存在');
        const { rows: idRows } = await client.query(
          'SELECT provider FROM account_identities WHERE account_id=$1 ORDER BY provider FOR UPDATE',
          [user.id]
        );
        const currentProviders = idRows.map(r => r.provider);
        if (!currentProviders.includes(provider)) {
          throw new HttpError(404, '当前未绑定该第三方账号');
        }
        const remainingOAuth = currentProviders.filter(p => p !== provider);
        const hasPassword = Boolean(acc.password_hash && !acc.password_hash.startsWith('!'));
        const hasVerifiedEmail = Boolean(acc.email && acc.email_verified_at);
        if (remainingOAuth.length === 0) {
          if (siteSettings.requireEmail && !hasVerifiedEmail) {
            throw new HttpError(409, '请先绑定并验证邮箱，再解绑最后一个第三方登录');
          }
          if (!hasPassword && !hasVerifiedEmail) {
            throw new HttpError(409, '请先设置登录密码或绑定并验证邮箱，再解绑最后一个第三方登录');
          }
        }
        await client.query('DELETE FROM account_identities WHERE account_id=$1 AND provider=$2', [user.id, provider]);
        updatedAccount = await loadAccountPayload(client, user.id);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
      return send(res, 200, updatedAccount);
    }
  };
}
