const crypto = require('crypto');

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function normalizePem(value) {
  return String(value || '').replace(/\\n/g, '\n').trim();
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a || ''));
  const right = Buffer.from(String(b || ''));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function createWechatHelpers(env = process.env, fetchImpl = global.fetch) {
  const sessionSecret = env.WX_SESSION_SECRET || (env.WX_APPSECRET ? sha256(`${env.WX_APPSECRET}:session`) : '');

  function instructorMap() {
    try {
      const parsed = JSON.parse(env.WX_INSTRUCTOR_OPENID_MAP || '{}');
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }

  function instructorIdFor(openid, subject) {
    const value = instructorMap()[openid] || instructorMap()[subject];
    if (typeof value === 'string') return value;
    return value && typeof value.instructorId === 'string' ? value.instructorId : null;
  }

  function signSession(openid) {
    if (!sessionSecret) throw Object.assign(new Error('未配置 WX_SESSION_SECRET，无法签发微信身份凭证'), { status: 503, code: 'WECHAT_SESSION_NOT_CONFIGURED' });
    const now = Date.now();
    const subject = sha256(`wx-openid:${openid}`);
    const identity = { kind: 'wechat', sub: subject, instructorId: instructorIdFor(openid, subject), iat: now, exp: now + 7 * 86400000 };
    const payload = Buffer.from(JSON.stringify(identity)).toString('base64url');
    const signature = crypto.createHmac('sha256', sessionSecret).update(payload).digest('base64url');
    return { token: `${payload}.${signature}`, identity };
  }

  function verifySessionToken(token) {
    if (!sessionSecret || typeof token !== 'string') return null;
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const expected = crypto.createHmac('sha256', sessionSecret).update(parts[0]).digest('base64url');
    if (!safeEqual(parts[1], expected)) return null;
    try {
      const parsed = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
      return parsed.kind === 'wechat' && parsed.sub && parsed.exp > Date.now() ? parsed : null;
    } catch {
      return null;
    }
  }

  function getIdentity(req) {
    const authorization = req.headers.authorization || '';
    return verifySessionToken(authorization.startsWith('Bearer ') ? authorization.slice(7).trim() : '');
  }

  async function exchangeCode(code) {
    if (typeof code !== 'string' || !code.trim()) throw Object.assign(new Error('缺少微信登录临时凭证 code'), { status: 400, code: 'WECHAT_CODE_REQUIRED' });
    if (env.WX_LOGIN_MOCK === 'true') {
      if (env.NODE_ENV === 'production' || env.VERCEL === '1' || env.ZEABUR === '1' || Boolean(env.VERCEL_ENV)) {
        throw Object.assign(new Error('生产环境禁止使用模拟微信登录'), { status: 403, code: 'WECHAT_MOCK_LOGIN_FORBIDDEN' });
      }
      if (!env.WX_SESSION_SECRET || env.WX_SESSION_SECRET.length < 32) throw Object.assign(new Error('模拟微信登录仅限本地，并须配置至少 32 位的 WX_SESSION_SECRET'), { status: 503, code: 'WECHAT_MOCK_SECRET_REQUIRED' });
      return { openid: `mock_${sha256(code.trim()).slice(0, 28)}`, mockMode: true };
    }
    if (!env.WX_APPID || !env.WX_APPSECRET) {
      throw Object.assign(new Error('微信登录尚未配置，请在 Vercel 设置 WX_APPID 与 WX_APPSECRET；访客仍可使用订单管理令牌完成试点演练'), { status: 503, code: 'WECHAT_LOGIN_NOT_CONFIGURED' });
    }
    const query = new URLSearchParams({ appid: env.WX_APPID, secret: env.WX_APPSECRET, js_code: code.trim(), grant_type: 'authorization_code' });
    const response = await fetchImpl(`https://api.weixin.qq.com/sns/jscode2session?${query}`, { signal: AbortSignal.timeout(8000) });
    const json = await response.json().catch(() => ({}));
    if (!response.ok || json.errcode || !json.openid) {
      throw Object.assign(new Error(json.errmsg || '微信登录凭证校验失败，请重新登录'), { status: 502, code: 'WECHAT_CODE_EXCHANGE_FAILED' });
    }
    return { openid: json.openid, mockMode: false };
  }

  function sealOpenid(openid) {
    const key = crypto.createHash('sha256').update(sessionSecret).digest();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([cipher.update(openid, 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url');
  }

  function unsealOpenid(value) {
    try {
      const packed = Buffer.from(value, 'base64url');
      const key = crypto.createHash('sha256').update(sessionSecret).digest();
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, packed.subarray(0, 12));
      decipher.setAuthTag(packed.subarray(12, 28));
      return Buffer.concat([decipher.update(packed.subarray(28)), decipher.final()]).toString('utf8');
    } catch {
      return null;
    }
  }

  function paymentConfiguration() {
    const required = ['WX_APPID', 'WX_MCH_ID', 'WX_API_V3_KEY', 'WX_MCH_SERIAL_NO', 'WX_MCH_PRIVATE_KEY', 'WX_PAY_NOTIFY_URL', 'WX_PLATFORM_CERT_SERIAL', 'WX_PLATFORM_CERT_PEM'];
    const missing = required.filter(name => !env[name]);
    return { configured: missing.length === 0, missing };
  }

  function merchantAuthorization(method, canonicalUrl, body) {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const nonce = crypto.randomBytes(16).toString('hex');
    const message = `${method}\n${canonicalUrl}\n${timestamp}\n${nonce}\n${body}\n`;
    const signature = crypto.sign('RSA-SHA256', Buffer.from(message), normalizePem(env.WX_MCH_PRIVATE_KEY)).toString('base64');
    return `WECHATPAY2-SHA256-RSA2048 mchid="${env.WX_MCH_ID}",nonce_str="${nonce}",timestamp="${timestamp}",serial_no="${env.WX_MCH_SERIAL_NO}",signature="${signature}"`;
  }

  async function createJsapiPrepay({ openid, order, description }) {
    const config = paymentConfiguration();
    if (!config.configured) {
      const err = Object.assign(new Error(`微信支付尚未完整配置，缺少：${config.missing.join('、')}`), { status: 503, code: 'WECHAT_PAY_NOT_CONFIGURED', missing: config.missing });
      throw err;
    }
    const path = '/v3/pay/transactions/jsapi';
    const body = JSON.stringify({
      appid: env.WX_APPID,
      mchid: env.WX_MCH_ID,
      description: String(description || '永湖研学课程预约').slice(0, 127),
      out_trade_no: order.id,
      notify_url: env.WX_PAY_NOTIFY_URL,
      time_expire: new Date(order.lockExpiresAt).toISOString(),
      amount: { total: Math.round(Number(order.totalPrice) * 100), currency: 'CNY' },
      payer: { openid }
    });
    const response = await fetchImpl(`https://api.mch.weixin.qq.com${path}`, {
      method: 'POST',
      headers: { Authorization: merchantAuthorization('POST', path, body), Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': 'yonghu-yanxue/1.0' },
      body,
      signal: AbortSignal.timeout(10000)
    });
    const json = await response.json().catch(() => ({}));
    if (!response.ok) {
      const rejectedCodes = new Set(['PARAM_ERROR', 'APPID_MCHID_NOT_MATCH', 'MCH_NOT_EXISTS', 'NOAUTH', 'NOT_SIGN', 'INVALID_REQUEST', 'INVALID_TRANSACTIONID']);
      const err = Object.assign(new Error(json.message || '微信支付预下单失败，请稍后重试'), {
        status: 502,
        code: json.code || 'WECHAT_PREPAY_FAILED'
      });
      if (response.status >= 400 && response.status < 500 && rejectedCodes.has(json.code)) err.prepayDisposition = 'rejected';
      throw err;
    }
    if (!json.prepay_id) throw Object.assign(new Error('微信支付预下单响应缺少支付凭证，请稍后刷新支付状态'), { status: 502, code: 'WECHAT_PREPAY_RESPONSE_INVALID' });
    const timeStamp = String(Math.floor(Date.now() / 1000));
    const nonceStr = crypto.randomBytes(16).toString('hex');
    const packageValue = `prepay_id=${json.prepay_id}`;
    const paySign = crypto.sign('RSA-SHA256', Buffer.from(`${env.WX_APPID}\n${timeStamp}\n${nonceStr}\n${packageValue}\n`), normalizePem(env.WX_MCH_PRIVATE_KEY)).toString('base64');
    return { timeStamp, nonceStr, package: packageValue, signType: 'RSA', paySign };
  }

  function verifyAndDecryptNotification(req) {
    const cert = normalizePem(env.WX_PLATFORM_CERT_PEM);
    const expectedSerial = String(env.WX_PLATFORM_CERT_SERIAL || '').toUpperCase();
    if (!cert || !expectedSerial || !env.WX_API_V3_KEY) {
      throw Object.assign(new Error('微信支付回调验签适配尚未配置，已拒绝处理'), { status: 503, code: 'WECHAT_NOTIFY_VERIFIER_NOT_CONFIGURED' });
    }
    const timestamp = req.get('Wechatpay-Timestamp');
    const nonce = req.get('Wechatpay-Nonce');
    const signature = req.get('Wechatpay-Signature');
    const serial = String(req.get('Wechatpay-Serial') || '').toUpperCase();
    const rawBody = Buffer.isBuffer(req.rawBody) ? req.rawBody.toString('utf8') : '';
    if (!/^[0-9]{10}$/.test(timestamp || '') || !nonce || !signature || !rawBody || serial !== expectedSerial || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) {
      throw Object.assign(new Error('微信支付回调签名信息无效'), { status: 401, code: 'WECHAT_NOTIFY_UNAUTHORIZED' });
    }
    if (!crypto.verify('RSA-SHA256', Buffer.from(`${timestamp}\n${nonce}\n${rawBody}\n`), cert, Buffer.from(signature, 'base64'))) {
      throw Object.assign(new Error('微信支付回调签名校验失败'), { status: 401, code: 'WECHAT_NOTIFY_SIGNATURE_INVALID' });
    }
    const notification = JSON.parse(rawBody);
    const resource = notification.resource || {};
    const packed = Buffer.from(resource.ciphertext || '', 'base64');
    if (resource.algorithm !== 'AEAD_AES_256_GCM' || packed.length < 17 || Buffer.byteLength(env.WX_API_V3_KEY) !== 32) {
      throw Object.assign(new Error('微信支付回调密文无效'), { status: 400, code: 'WECHAT_NOTIFY_DECRYPT_FAILED' });
    }
    const decipher = crypto.createDecipheriv('aes-256-gcm', Buffer.from(env.WX_API_V3_KEY), Buffer.from(resource.nonce || ''));
    decipher.setAuthTag(packed.subarray(packed.length - 16));
    decipher.setAAD(Buffer.from(resource.associated_data || ''));
    const plaintext = Buffer.concat([decipher.update(packed.subarray(0, packed.length - 16)), decipher.final()]).toString('utf8');
    return { notification, transaction: JSON.parse(plaintext) };
  }

  return { exchangeCode, signSession, verifySessionToken, getIdentity, instructorIdFor, sealOpenid, unsealOpenid, paymentConfiguration, createJsapiPrepay, verifyAndDecryptNotification };
}

module.exports = { createWechatHelpers, sha256 };
