const express = require('express');
const crypto = require('crypto');
const path = require('path');
const { initDatabase, loadData, getAuditLogs, runTransaction, isPostgres } = require('./db');
const { createWechatHelpers, sha256 } = require('./wechat');

const app = express();
app.set('trust proxy', 1);
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  next();
});
app.use(express.json({
  limit: '2mb',
  verify: (req, res, buffer) => {
    if (req.originalUrl && req.originalUrl.startsWith('/api/wechat/pay/notify')) req.rawBody = Buffer.from(buffer);
  }
}));
app.use(express.static(path.join(__dirname, 'public')));

app.use('/api', async (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  try {
    await initDatabase();
    next();
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

const PORT = process.env.PORT || 3000;
const IS_PRODUCTION = process.env.NODE_ENV === 'production' || process.env.VERCEL === '1' || process.env.ZEABUR === '1' || Boolean(process.env.VERCEL_ENV);
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const TOKEN_SECRET = process.env.ADMIN_TOKEN_SECRET || (IS_PRODUCTION ? '' : (ADMIN_PASSWORD ? crypto.createHash('sha256').update(ADMIN_PASSWORD + ':yh-salt').digest('hex') : ''));
const ADMIN_AUTH_CONFIGURED = Boolean(ADMIN_PASSWORD && TOKEN_SECRET && (!IS_PRODUCTION || TOKEN_SECRET.length >= 32));
const MOCK_PAY_ENABLED = process.env.WX_REAL_PAY_ENABLED !== 'true' && (process.env.PILOT_MOCK_PAY_ENABLED === 'true' || !IS_PRODUCTION);
const MAX_LOCKED_ORDERS_PER_PHONE = 3;
const wechat = createWechatHelpers(process.env);
const ACTIVE_ORDER_STATUSES = ['locked', 'paid', 'arrived', 'completed'];
const DEFAULT_ROLLING_DAYS = 14;

function getClientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) return fwd.split(',')[0].trim();
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

function createRateLimiter({ windowMs, max, code = 'RATE_LIMITED', message = '请求过于频繁，请稍后再试' }) {
  const hits = new Map();
  return (req, res, next) => {
    const now = Date.now();
    if (hits.size > 5000) {
      for (const [key, entry] of hits.entries()) {
        if (entry.resetAt <= now) hits.delete(key);
      }
    }
    const ip = getClientIp(req);
    const entry = hits.get(ip);
    if (!entry || entry.resetAt <= now) {
      hits.set(ip, { count: 1, resetAt: now + windowMs });
      return next();
    }
    entry.count += 1;
    if (entry.count > max) {
      res.setHeader('Retry-After', String(Math.ceil((entry.resetAt - now) / 1000)));
      return jsonError(res, 429, code, message);
    }
    next();
  };
}

const adminLoginLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 10, code: 'LOGIN_RATE_LIMITED', message: '登录尝试过于频繁，请 15 分钟后再试' });
const orderCreateLimiter = createRateLimiter({ windowMs: 10 * 60 * 1000, max: 20, code: 'ORDER_RATE_LIMITED', message: '下单请求过于频繁，请稍后再试' });
const publicSubmitLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 10, code: 'SUBMIT_RATE_LIMITED', message: '提交过于频繁，请稍后再试' });

function createAdminToken() {
  const payload = Buffer.from(JSON.stringify({ role: 'admin', exp: Date.now() + 24 * 60 * 60 * 1000 })).toString('base64url');
  const sig = crypto.createHmac('sha256', TOKEN_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyAdminToken(req) {
  if (!ADMIN_AUTH_CONFIGURED) return false;
  const auth = req.headers.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!token || !token.includes('.')) return false;
  const [payload, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', TOKEN_SECRET).update(payload).digest('base64url');
  if (!safeTokenEqual(sig, expected)) return false;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return parsed.role === 'admin' && parsed.exp > Date.now();
  } catch {
    return false;
  }
}

function requireAdmin(req, res, next) {
  if (!verifyAdminToken(req)) {
    return res.status(401).json({ ok: false, error: '未授权访问：请先登录运营管理后台' });
  }
  next();
}

function maskPhone(phone) {
  if (!phone || String(phone).length < 7) return phone || '-';
  const s = String(phone);
  return s.slice(0, 3) + '****' + s.slice(-4);
}

function slotsOverlap(a, b) {
  if (a === 'fullday' || b === 'fullday') return true;
  return a === b;
}

function safeTokenEqual(a, b) {
  const left = Buffer.from(String(a || ''));
  const right = Buffer.from(String(b || ''));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function publicOrder(order) {
  if (!order) return null;
  const { ownerId, manageTokenHash, paymentTransactionId, wechatPaymentParams, ...safe } = order;
  return safe;
}

function orderLeadProgress(lead) {
  return lead ? {
    id: lead.id, clientType: lead.clientType, date: lead.date, venueName: lead.venueName,
    status: lead.status, followUpNote: lead.followUpNote || ''
  } : null;
}

function generateVerificationCode(data) {
  const inUse = new Set((data.orders || []).map(order => order.verifyCode).filter(Boolean));
  let code;
  do { code = String(crypto.randomInt(10000000, 100000000)); } while (inUse.has(code));
  return code;
}

function getOrderToken(req) {
  return String(req.get('X-Order-Token') || '').trim();
}

function canAccessOrder(req, order) {
  if (!order) return false;
  if (verifyAdminToken(req)) return true;
  const identity = wechat.getIdentity(req);
  if (identity && order.ownerId && identity.sub === order.ownerId) return true;
  const token = getOrderToken(req);
  return Boolean(token && order.manageTokenHash && safeTokenEqual(sha256(token), order.manageTokenHash));
}

function resolveLiveInstructorId(identity, data) {
  if (!identity || !identity.sub) return null;
  let openid = '';
  const rec = (data.wechatIdentities || []).find(item => item.id === identity.sub);
  if (rec && rec.openidSealed) {
    try { openid = wechat.unsealOpenid(rec.openidSealed) || ''; } catch { openid = ''; }
  }
  const boundId = wechat.instructorIdFor(openid, identity.sub);
  if (!boundId) return null;
  const inst = (data.instructors || []).find(item => item.id === boundId && item.status === 'approved');
  return inst ? inst.id : null;
}

function instructorTaskSummary(order) {
  return {
    id: order.id,
    courseId: order.courseId,
    date: order.date,
    slot: order.slot,
    status: order.status,
    studentCount: order.studentCount,
    adultCount: order.adultCount,
    instructorId: order.instructorId,
    instructorAssignType: order.instructorAssignType,
    instructorConfirmed: order.instructorConfirmed,
    instructorConfirmedAt: order.instructorConfirmedAt || null,
    instructorConfirmBy: order.instructorConfirmBy || null,
    canConfirm: order.status === 'paid' && order.instructorAssignType === 'platform' &&
      !order.instructorConfirmed && (!order.instructorConfirmBy || order.instructorConfirmBy >= Date.now())
  };
}

const VALID_SLOTS = new Set(['morning', 'afternoon', 'fullday']);
const VALID_COURSE_STATUSES = new Set(['active', 'offline', 'inactive']);

function validateCoursePayload(payload, isCreate = false) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { error: '课程数据格式无效' };
  }
  if (isCreate && (!payload.title || !String(payload.title).trim())) {
    return { error: '课程名称不能为空' };
  }
  if (Object.prototype.hasOwnProperty.call(payload, 'allowedSlots') || isCreate) {
    if (!Array.isArray(payload.allowedSlots) || payload.allowedSlots.length === 0 || !payload.allowedSlots.every(slot => VALID_SLOTS.has(slot))) {
      return { error: 'allowedSlots 必须为非空数组，且仅支持 morning、afternoon、fullday' };
    }
    payload.allowedSlots = [...new Set(payload.allowedSlots)];
  }
  if (Object.prototype.hasOwnProperty.call(payload, 'maxCapacity') || isCreate) {
    const cap = Number(payload.maxCapacity);
    if (!Number.isInteger(cap) || cap < 1 || cap > 500) {
      return { error: '单场人数上限（maxCapacity）须为 1 至 500 的整数' };
    }
    payload.maxCapacity = cap;
  }
  if (Object.prototype.hasOwnProperty.call(payload, 'minGroup') && payload.minGroup !== undefined) {
    const mg = Number(payload.minGroup);
    if (!Number.isInteger(mg) || mg < 1) return { error: '最低成团人数（minGroup）须为正整数' };
    payload.minGroup = mg;
  }
  if (payload.minGroup !== undefined && payload.maxCapacity !== undefined && payload.minGroup > payload.maxCapacity) {
    return { error: '最低成团人数不能大于单场人数上限' };
  }
  for (const field of ['studentPrice', 'adultPrice']) {
    if (Object.prototype.hasOwnProperty.call(payload, field) || isCreate) {
      const price = Number(payload[field]);
      if (!Number.isFinite(price) || price < 0 || price > 100000) {
        return { error: `${field} 须为 0 至 100000 之间的有效金额` };
      }
      payload[field] = price;
    }
  }
  if (Object.prototype.hasOwnProperty.call(payload, 'status') && payload.status !== undefined) {
    if (!VALID_COURSE_STATUSES.has(payload.status)) {
      return { error: '课程状态仅支持 active、offline 或 inactive' };
    }
  }
  if (Object.prototype.hasOwnProperty.call(payload, 'openDates')) {
    const normalized = normalizeOpenDates(payload.openDates);
    if (normalized.error) return { error: normalized.error, code: 'INVALID_OPEN_DATES' };
    payload.openDates = normalized.value;
  }
  return { ok: true };
}

function jsonError(res, status, code, error, extra = {}) {
  return res.status(status).json({ ok: false, code, error, ...extra });
}

function chinaDate() {
  return new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function sessionStartsAt(date, slot) {
  const startTime = slot === 'afternoon' ? '14:00:00' : '09:00:00';
  return new Date(`${date}T${startTime}+08:00`).getTime();
}

function isSessionStarted(date, slot) {
  const startAt = sessionStartsAt(date, slot);
  return Number.isFinite(startAt) && startAt <= Date.now();
}

function rollingOpenDates(days = DEFAULT_ROLLING_DAYS) {
  const startMs = Date.parse(chinaDate() + 'T00:00:00Z');
  const dates = [];
  for (let offset = 0; offset < days; offset++) {
    dates.push(new Date(startMs + offset * 86400000).toISOString().slice(0, 10));
  }
  return dates;
}

function sessionDatesForCourse(course) {
  if (Array.isArray(course.openDates)) {
    return course.openDates.map(value => typeof value === 'string' ? value : value && value.date).filter(Boolean);
  }
  return rollingOpenDates(DEFAULT_ROLLING_DAYS);
}

function normalizeOpenDates(value) {
  if (value === null) return { value: null };
  if (!Array.isArray(value)) return { error: '开放日期须为日期数组，留空时请传入 null' };
  const dates = value.map(item => String(item || '').trim());
  const valid = dates.every(date => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
    const timestamp = Date.parse(`${date}T00:00:00Z`);
    return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === date;
  });
  if (!valid) return { error: '开放日期须使用有效的 YYYY-MM-DD 格式' };
  return { value: [...new Set(dates)] };
}

function isInstructorResting(instructor, date, slot) {
  return (instructor.restSlots || []).some(key => {
    const separator = key.lastIndexOf('_');
    return separator > 0 && key.slice(0, separator) === date && slotsOverlap(key.slice(separator + 1), slot);
  });
}

function occupiedSeats(data, courseId, date, slot) {
  const orders = (data.orders || []).filter(order =>
    order.courseId === courseId && order.date === date && ACTIVE_ORDER_STATUSES.includes(order.status)
  );
  const occupiedForPeriod = period => orders
    .filter(order => order.slot === period || order.slot === 'fullday')
    .reduce((sum, order) => sum + Number(order.studentCount || 0) + Number(order.adultCount || 0), 0);

  if (slot === 'fullday') {
    return Math.max(occupiedForPeriod('morning'), occupiedForPeriod('afternoon'));
  }
  return occupiedForPeriod(slot);
}

function hoursUntilSession(order) {
  const hour = order.slot === 'afternoon' ? '14:00:00' : '09:00:00';
  return (new Date(`${order.date}T${hour}+08:00`).getTime() - Date.now()) / 3600000;
}

function buildMiniState(data) {
  const courses = (data.courses || []).filter(course => course.status !== 'offline');
  const sessions = courses.flatMap(course => sessionDatesForCourse(course).flatMap(date => (course.allowedSlots || [])
    .filter(slot => !isSessionStarted(date, slot))
    .map(slot => {
    const capacity = Number(course.maxCapacity) || 0;
    return { courseId: course.id, date, slot, capacity, remainingSeats: Math.max(0, capacity - occupiedSeats(data, course.id, date, slot)) };
  })));
  const venues = (data.venues || []).filter(venue => venue.status === 'approved').map(venue => ({
    id: venue.id, name: venue.name, village: venue.village, type: venue.type, tags: venue.tags, desc: venue.desc, imgKey: venue.imgKey, address: venue.address
  }));
  const instructors = (data.instructors || []).filter(instructor => instructor.status === 'approved').map(instructor => ({
    id: instructor.id, status: instructor.status, name: instructor.name, initial: instructor.initial, category: instructor.category, themes: instructor.themes,
    bio: instructor.bio, boundCourses: instructor.boundCourses, certNo: instructor.showCertNo ? instructor.certNo : undefined
  }));
  const instructorBusy = [];
  for (const instructor of (data.instructors || []).filter(item => item.status === 'approved')) {
    for (const key of instructor.restSlots || []) {
      const separator = key.lastIndexOf('_');
      if (separator > 0) instructorBusy.push({ instructorId: instructor.id, date: key.slice(0, separator), slot: key.slice(separator + 1), status: 'rest' });
    }
  }
  for (const order of data.orders || []) {
    if (order.instructorId && order.instructorId !== 'PLATFORM' && ACTIVE_ORDER_STATUSES.includes(order.status)) {
      instructorBusy.push({ instructorId: order.instructorId, date: order.date, slot: order.slot, status: order.status === 'locked' ? 'locked' : 'scheduled' });
    }
  }
  return { courses, venues, instructors, sessions, instructorBusy, orders: [] };
}

function applySuccessfulWechatPayment(data, order, transaction) {
  if (order.paymentTransactionId === transaction.transaction_id) return { order, idempotent: true };
  if (order.latePayment && order.latePayment.transactionId === transaction.transaction_id) return { order, idempotent: true, latePayment: true };
  if (order.paymentTransactionId) return { status: 409, code: 'PAYMENT_TRANSACTION_CONFLICT', error: '订单已由另一笔微信支付交易完成' };
  if (!order.prepayRequestedAt) return { status: 409, code: 'WECHAT_PREPAY_REQUIRED', error: '订单没有对应的微信预下单记录' };
  if (order.status !== 'locked') {
    order.latePayment = {
      transactionId: transaction.transaction_id,
      paidAt: transaction.success_time || new Date().toISOString(),
      amountTotal: transaction.amount ? Number(transaction.amount.total) : null,
      needsManualRefund: true,
      recordedAt: new Date().toISOString()
    };
    return { order, latePayment: true };
  }
  order.status = 'paid';
  order.lockExpiresAt = null;
  order.paidAt = transaction.success_time || new Date().toISOString();
  order.paymentProvider = 'wechat-pay';
  order.paymentTransactionId = transaction.transaction_id;
  delete order.wechatPaymentParams;
  if (!order.verifyCode) order.verifyCode = generateVerificationCode(data);
  const course = (data.courses || []).find(item => item.id === order.courseId);
  if (course) course.sales = Number(course.sales || 0) + 1;
  return { order, idempotent: false };
}

function hasExpiredLocks(data) {
  const now = Date.now();
  const prepayGraceMs = 5 * 60 * 1000;
  return (data.orders || []).some(o => {
    if (o.status !== 'locked' || !o.lockExpiresAt) return false;
    const deadline = o.prepayRequestedAt ? (Number(o.lockExpiresAt) + prepayGraceMs) : Number(o.lockExpiresAt);
    return deadline <= now;
  });
}

async function loadFreshData() {
  let data = await loadData();
  if (hasExpiredLocks(data)) {
    await runTransaction(async current => { releaseExpiredLocksInData(current); });
    data = await loadData();
  }
  return data;
}

function releaseExpiredLocksInData(data) {
  const now = Date.now();
  const prepayGraceMs = 5 * 60 * 1000;
  let changed = false;
  for (const o of data.orders) {
    if (o.status === 'locked' && o.lockExpiresAt) {
      const deadline = o.prepayRequestedAt ? (Number(o.lockExpiresAt) + prepayGraceMs) : Number(o.lockExpiresAt);
      if (deadline <= now) {
        o.status = 'expired';
        o.lockExpiresAt = null;
        changed = true;
      }
    }
  }
  return changed;
}

// Health check
app.get('/api/health', (req, res) => {
  res.json({ ok: true, database: isPostgres() ? 'postgresql' : 'memory', timestamp: new Date().toISOString() });
});

// Admin Auth
app.post('/api/admin/login', adminLoginLimiter, (req, res) => {
  if (!ADMIN_AUTH_CONFIGURED) {
    return jsonError(res, 503, 'ADMIN_AUTH_NOT_CONFIGURED', '尚未配置 ADMIN_PASSWORD（及生产环境至少 32 位的 ADMIN_TOKEN_SECRET），后台登录已关闭');
  }
  const { password } = req.body || {};
  if (typeof password !== 'string' || !safeTokenEqual(password, ADMIN_PASSWORD)) {
    return res.status(401).json({ ok: false, error: '管理员密码不正确，请重新输入' });
  }
  res.json({ ok: true, token: createAdminToken() });
});

app.get('/api/admin/me', (req, res) => {
  res.json({ ok: true, isAdmin: verifyAdminToken(req) });
});

// WeChat identity. session_key is deliberately never returned or persisted.
app.post('/api/wechat/login', async (req, res) => {
  try {
    const exchanged = await wechat.exchangeCode(req.body && req.body.code);
    const signed = wechat.signSession(exchanged.openid);
    await runTransaction(async data => {
      if (!Array.isArray(data.wechatIdentities)) data.wechatIdentities = [];
      const record = data.wechatIdentities.find(item => item.id === signed.identity.sub);
      const next = { id: signed.identity.sub, openidSealed: wechat.sealOpenid(exchanged.openid), mockMode: exchanged.mockMode, updatedAt: new Date().toISOString() };
      if (record) Object.assign(record, next);
      else data.wechatIdentities.push(next);
    }, 'WECHAT_LOGIN', `subject=${signed.identity.sub.slice(0, 12)}`);
    res.json({
      ok: true,
      token: signed.token,
      expiresAt: signed.identity.exp,
      mockMode: exchanged.mockMode,
      user: { id: signed.identity.sub, instructorId: signed.identity.instructorId || null }
    });
  } catch (err) {
    jsonError(res, err.status || 500, err.code || 'WECHAT_LOGIN_FAILED', err.message);
  }
});

app.post('/api/wechat/pay/prepay', async (req, res) => {
  try {
    const identity = wechat.getIdentity(req);
    if (!identity) return jsonError(res, 401, 'WECHAT_SESSION_REQUIRED', '真实微信支付预下单前须完成微信登录');
    if (process.env.WX_REAL_PAY_ENABLED !== 'true') {
      const config = wechat.paymentConfiguration();
      return jsonError(res, 501, 'WECHAT_REAL_PAY_DISABLED', '真实微信支付适配默认关闭；完成商户私钥、平台证书、回调验签与支付生命周期联调后方可显式启用', { missing: config.missing });
    }
    const verifierMissing = ['WX_PLATFORM_CERT_PEM', 'WX_PLATFORM_CERT_SERIAL'].filter(name => !process.env[name]);
    if (verifierMissing.length) return jsonError(res, 503, 'WECHAT_NOTIFY_VERIFIER_NOT_CONFIGURED', '支付回调验签配置不完整，已拒绝创建可能无法安全确认的真实支付订单', { missing: verifierMissing });
    const config = wechat.paymentConfiguration();
    if (!config.configured) {
      return jsonError(res, 503, 'WECHAT_PAY_NOT_CONFIGURED', '微信支付尚未完整配置', { missing: config.missing });
    }
    const data = await loadData();
    const order = (data.orders || []).find(item => item.id === req.body?.orderId);
    if (!order) return jsonError(res, 404, 'ORDER_NOT_FOUND', '未查询到该订单');
    if (!order.ownerId || order.ownerId !== identity.sub) return jsonError(res, 403, 'ORDER_ACCESS_DENIED', '当前微信账户无权为该订单发起真实支付');
    if (order.status !== 'locked' || (order.lockExpiresAt && order.lockExpiresAt <= Date.now())) return jsonError(res, 409, 'ORDER_NOT_PAYABLE', '订单已超时或当前状态不可支付');
    const identityRecord = (data.wechatIdentities || []).find(item => item.id === identity.sub);
    if (!identityRecord || identityRecord.mockMode) return jsonError(res, 409, 'REAL_WECHAT_IDENTITY_REQUIRED', '试点模拟身份不能发起真实微信支付');
    const openid = wechat.unsealOpenid(identityRecord.openidSealed);
    if (!openid) return jsonError(res, 409, 'WECHAT_IDENTITY_UNAVAILABLE', '微信身份记录已失效，请重新登录');
    const reservationMarker = new Date().toISOString();
    const reserved = await runTransaction(current => {
      const target = (current.orders || []).find(item => item.id === order.id);
      if (!target || target.status !== 'locked' || target.lockExpiresAt <= Date.now()) return { ok: false };
      if (target.prepayRequestedAt) {
        return target.wechatPaymentParams ? { ok: true, cachedPayment: target.wechatPaymentParams } : { ok: false, pending: true };
      }
      target.prepayRequestedAt = reservationMarker;
      return { ok: true };
    }, 'WECHAT_PREPAY', `order=${order.id}`);
    if (!reserved.ok) {
      return jsonError(res, 409, reserved.pending ? 'WECHAT_PREPAY_PENDING' : 'ORDER_NOT_PAYABLE', reserved.pending ? '订单已有待确认的微信预下单请求，请稍后刷新支付状态' : '订单已超时或当前状态不可支付');
    }
    if (reserved.cachedPayment) return res.json({ ok: true, payment: reserved.cachedPayment, reused: true });
    const course = (data.courses || []).find(item => item.id === order.courseId);
    let payment;
    try {
      payment = await wechat.createJsapiPrepay({ openid, order, description: course ? course.title : '永湖研学课程预约' });
    } catch (err) {
      if (err.prepayDisposition === 'rejected') {
        await runTransaction(current => {
          const target = (current.orders || []).find(item => item.id === order.id);
          if (target && target.status === 'locked' && target.prepayRequestedAt === reservationMarker) {
            target.prepayRequestedAt = null;
          }
        }, 'WECHAT_PREPAY_REJECTED', `order=${order.id}`);
      }
      throw err;
    }
    const paymentStored = await runTransaction(current => {
      const target = (current.orders || []).find(item => item.id === order.id);
      if (!target || target.status !== 'locked' || target.lockExpiresAt <= Date.now() || target.prepayRequestedAt !== reservationMarker) return false;
      target.wechatPaymentParams = payment;
      return true;
    }, 'WECHAT_PREPAY_READY', `order=${order.id}`);
    if (!paymentStored) return jsonError(res, 409, 'ORDER_NOT_PAYABLE', '订单状态已变更或锁位时间已结束，请刷新订单状态');
    res.json({ ok: true, payment });
  } catch (err) {
    jsonError(res, err.status || 500, err.code || 'WECHAT_PREPAY_FAILED', err.message, err.missing ? { missing: err.missing } : {});
  }
});

app.post('/api/wechat/pay/notify', async (req, res) => {
  const failNotify = (status, code, message) => res.status(status).json({ code: 'FAIL', errorCode: code, message });
  try {
    if (process.env.WX_REAL_PAY_ENABLED !== 'true') {
      return failNotify(503, 'WECHAT_REAL_PAY_DISABLED', '真实微信支付回调处理尚未启用，未修改任何订单状态');
    }
    const { transaction } = wechat.verifyAndDecryptNotification(req);
    if (transaction.trade_state !== 'SUCCESS' || !transaction.out_trade_no || !transaction.transaction_id) {
      return failNotify(400, 'WECHAT_NOTIFY_TRANSACTION_INVALID', '微信支付回调未包含可确认的成功交易');
    }
    if (transaction.appid !== process.env.WX_APPID || transaction.mchid !== process.env.WX_MCH_ID) {
      return failNotify(401, 'WECHAT_NOTIFY_MERCHANT_MISMATCH', '微信支付回调的应用或商户信息不匹配');
    }
    const result = await runTransaction(async data => {
      const order = (data.orders || []).find(item => item.id === transaction.out_trade_no);
      if (!order) return { status: 404, code: 'ORDER_NOT_FOUND', error: '回调对应的订单不存在' };
      const expectedTotal = Math.round(Number(order.totalPrice) * 100);
      if (!transaction.amount || Number(transaction.amount.total) !== expectedTotal || transaction.amount.currency !== 'CNY') {
        return { status: 409, code: 'PAYMENT_AMOUNT_MISMATCH', error: '微信支付回调金额与订单权威金额不一致' };
      }
      return applySuccessfulWechatPayment(data, order, transaction);
    }, 'WECHAT_PAY_NOTIFY', `order=${transaction.out_trade_no} transaction=${transaction.transaction_id}`);
    if (result.error) return failNotify(result.status, result.code, result.error);
    res.status(200).json({
      code: 'SUCCESS',
      message: result.latePayment ? '超期付款已记录待人工退款核对' : (result.idempotent ? '重复通知已幂等处理' : '成功')
    });
  } catch (err) {
    failNotify(err.status || 500, err.code || 'WECHAT_NOTIFY_FAILED', err.message);
  }
});

// Unified State (Server-side Allowlist & Phone Masking for Non-Admin Visitors!)
app.get('/api/state', async (req, res) => {
  try {
    const raw = await loadFreshData();
    const isAdmin = verifyAdminToken(req);

    if (req.query.client === 'mini') {
      return res.json({
        ok: true,
        isAdmin: false,
        database: isPostgres() ? 'postgresql' : 'memory',
        verificationMode: process.env.SMS_VERIFICATION_MODE === 'provider' ? 'provider' : 'pilot-8888',
        data: buildMiniState(raw)
      });
    }

    // Strict allowlist for unauthenticated requests to prevent leaking pending/rejected applicants or hidden certNo
    const { wechatIdentities, ...stateWithoutWechatIdentities } = raw;
    const adminSafeData = {
      ...stateWithoutWechatIdentities,
      orders: (raw.orders || []).map(publicOrder),
      customLeads: (raw.customLeads || []).map(lead => {
        const { ownerId, ...safeLead } = lead;
        return safeLead;
      })
    };
    const safeData = isAdmin ? adminSafeData : {
      courses: (raw.courses || []).filter(c => c.status !== 'offline'),
      venues: (raw.venues || []).filter(v => v.status === 'approved').map(v => ({
        id: v.id, status: v.status, name: v.name, type: v.type, village: v.village,
        address: v.address, contact: v.contact, phone: maskPhone(v.phone),
        certInfo: v.certInfo, capacity: v.capacity, grades: v.grades,
        facilities: v.facilities, intro: v.intro, tags: v.tags, desc: v.desc, imgKey: v.imgKey
      })),
      instructors: (raw.instructors || []).filter(i => i.status === 'approved').map(i => ({
        id: i.id, status: i.status, showCertNo: Boolean(i.showCertNo),
        name: i.name, initial: i.initial, color: i.color, category: i.category,
        themes: i.themes, certNo: i.showCertNo ? i.certNo : undefined,
        phone: maskPhone(i.phone), bio: i.bio, boundCourses: i.boundCourses,
        restSlots: i.restSlots || []
      })),
      orders: (raw.orders || []).map(o => ({
        courseId: o.courseId,
        date: o.date,
        slot: o.slot,
        studentCount: o.studentCount,
        adultCount: o.adultCount,
        instructorId: o.instructorId,
        instructorAssignType: o.instructorAssignType,
        instructorConfirmed: o.instructorConfirmed,
        status: o.status,
        lockExpiresAt: o.lockExpiresAt
      })),
      customLeads: []
    };

    res.json({ ok: true, isAdmin, database: isPostgres() ? 'postgresql' : 'memory', data: safeData });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Atomic Order Creation (Reads Dynamic Course Capacity from PostgreSQL!)
app.post('/api/orders', orderCreateLimiter, async (req, res) => {
  try {
    const input = req.body || {};
    const isMini = input.client === 'miniprogram' || req.get('X-Client') === 'miniprogram';
    const identity = wechat.getIdentity(req);
    if (isMini && req.headers.authorization && !identity) {
      return jsonError(res, 401, 'WECHAT_SESSION_INVALID', '微信身份凭证无效或已过期，请重新登录；也可退出登录后按访客方式预约');
    }
    if (input.idCard || input.studentIdCard || input.minorIdCard) {
      return jsonError(res, 400, 'MINOR_ID_CARD_FORBIDDEN', '预约表单不得采集未成年人身份证号');
    }
    if (process.env.SMS_VERIFICATION_MODE === 'provider') {
      return jsonError(res, 501, 'SMS_PROVIDER_ADAPTER_REQUIRED', '短信验证服务尚未接入，已拒绝在未核验验证码的情况下创建订单');
    }
    if (String(input.smsCode || '') !== String(process.env.PILOT_SMS_CODE || '8888')) {
      return jsonError(res, 400, 'SMS_CODE_INVALID', '验证码不正确，试点演练验证码为 8888');
    }
    if (!(input.acceptedRefundPolicy === true && input.acceptedMinorPrivacy === true)) {
      return jsonError(res, 400, 'AGREEMENTS_REQUIRED', '请先阅读并同意退改规则与未成年人隐私保护指引');
    }
    const manageToken = crypto.randomBytes(32).toString('base64url');
    const result = await runTransaction(async data => {
      releaseExpiredLocksInData(data);

      const course = (data.courses || []).find(c => c.id === input.courseId);
      if (!course || course.status === 'offline') {
        return { error: '该课程暂未开放预约' };
      }
      const studentCount = Number(input.studentCount);
      const adultCount = Number(input.adultCount || 0);
      if (!Number.isInteger(studentCount) || !Number.isInteger(adultCount) || studentCount < 1 || adultCount < 0 || studentCount + adultCount > 999) {
        return { error: '预约人数不符合要求：学生至少 1 人，成人不少于 0 人', code: 'INVALID_PARTICIPANT_COUNT' };
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(input.date || '')) || input.date < chinaDate()) {
        return { error: '请选择有效且尚未开始的开放日期', code: 'INVALID_BOOKING_DATE' };
      }
      if (!sessionDatesForCourse(course).includes(input.date)) {
        return { error: '该日期暂未开放预约', code: 'DATE_NOT_OPEN' };
      }
      if (!(course.allowedSlots || []).includes(input.slot)) {
        return { error: '该课程未开放所选场次', code: 'SLOT_NOT_OPEN' };
      }
      if (isSessionStarted(input.date, input.slot)) {
        return { error: '所选场次已经开课，请选择其他日期或场次', code: 'SESSION_ALREADY_STARTED' };
      }
      if (!['family', 'group'].includes(input.orderType)) {
        return { error: '请选择有效的预约类型', code: 'INVALID_ORDER_TYPE' };
      }
      if (!String(input.contactName || '').trim() || !/^1[3-9]\d{9}$/.test(String(input.contactPhone || ''))) {
        return { error: '请填写联系人姓名及有效的中国大陆手机号', code: 'INVALID_CONTACT' };
      }
      if (input.orderType === 'family' && (!String(input.studentName || '').trim() || !String(input.studentGrade || '').trim() || !/^1[3-9]\d{9}$/.test(String(input.guardianPhone || '')))) {
        return { error: '请完整填写学生姓名、学段与监护人手机号', code: 'INVALID_STUDENT_INFORMATION' };
      }
      const maxCap = Number(course.maxCapacity) || 30;
      const occupied = occupiedSeats(data, course.id, input.date, input.slot);
      const requested = studentCount + adultCount;
      if (requested > maxCap || occupied + requested > maxCap) {
        return { error: '当前场次剩余名额不足，请调整人数或更换场次' };
      }
      const activeLockedByPhone = (data.orders || []).filter(o => o.status === 'locked' && o.contactPhone === String(input.contactPhone)).length;
      if (activeLockedByPhone >= MAX_LOCKED_ORDERS_PER_PHONE) {
        return { error: `同一手机号最多同时保留 ${MAX_LOCKED_ORDERS_PER_PHONE} 笔待支付订单，请先完成支付或释放已有锁位`, code: 'TOO_MANY_LOCKED_ORDERS' };
      }

      const instructorId = input.instructorId && input.instructorId !== 'PLATFORM' ? input.instructorId : 'PLATFORM';
      if (instructorId !== 'PLATFORM') {
        const inst = data.instructors.find(i => i.id === instructorId && i.status === 'approved' && (i.boundCourses || []).includes(course.id));
        if (!inst) return { error: '所选讲师暂不可约' };
        if (isInstructorResting(inst, input.date, input.slot)) return { error: '该讲师所选时段为休息状态，请更换讲师或选择平台指派' };
        const conflict = data.orders.find(o =>
          o.instructorId === instructorId && o.date === input.date && slotsOverlap(o.slot, input.slot) && ACTIVE_ORDER_STATUSES.includes(o.status)
        );
        if (conflict) return { error: '该讲师所选时段已被占用，请更换讲师或选择平台指派' };
      }

      if (input.customLeadId) {
        const lead = (data.customLeads || []).find(item => item.id === input.customLeadId);
        if (!lead || !identity || lead.ownerId !== identity.sub) return { status: 403, error: '关联的定制需求不存在或不属于当前账户', code: 'CUSTOM_LEAD_FORBIDDEN' };
      }
      let id = `YH${Date.now()}${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
      while ((data.orders || []).some(item => item.id === id)) id = `YH${Date.now()}${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
      const order = {
        id,
        client: isMini ? 'miniprogram' : 'legacy-web',
        courseId: course.id,
        date: input.date,
        slot: input.slot,
        orderType: input.orderType,
        studentCount,
        adultCount,
        totalPrice: studentCount * Number(course.studentPrice || 0) + adultCount * Number(course.adultPrice || 0),
        instructorId,
        instructorAssignType: instructorId === 'PLATFORM' ? 'platform' : 'specified',
        instructorConfirmed: instructorId !== 'PLATFORM',
        contactName: String(input.contactName).trim().slice(0, 50),
        contactPhone: String(input.contactPhone),
        schoolClass: String(input.schoolClass || '').trim().slice(0, 100),
        studentName: input.orderType === 'group' ? '团体订单（开课前补交名单）' : String(input.studentName).trim().slice(0, 200),
        studentGrade: input.orderType === 'group' ? String(input.studentGrade || '团体混合学段').slice(0, 50) : String(input.studentGrade).trim().slice(0, 50),
        guardianPhone: input.orderType === 'group' ? String(input.guardianPhone || input.contactPhone) : String(input.guardianPhone),
        customLeadId: input.customLeadId || null,
        ownerId: identity ? identity.sub : null,
        manageTokenHash: manageToken ? sha256(manageToken) : null,
        status: 'locked',
        verifyCode: null,
        createdAt: new Date().toISOString(),
        lockExpiresAt: Date.now() + 15 * 60 * 1000
      };
      data.orders.unshift(order);
      return { order };
    }, 'CREATE_ORDER', `course=${input.courseId} client=${isMini ? 'mini' : 'legacy'}`);

    if (result.error) return jsonError(res, result.status || (result.code && result.code.startsWith('INVALID') ? 400 : 409), result.code || 'ORDER_CREATE_CONFLICT', result.error);
    res.json({ ok: true, order: publicOrder(result.order), manageToken, lockExpiresAt: result.order.lockExpiresAt });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get('/api/orders/:id', async (req, res) => {
  try {
    const data = await loadFreshData();
    const order = (data.orders || []).find(item => item.id === req.params.id);
    if (!order) return jsonError(res, 404, 'ORDER_NOT_FOUND', '未查询到该订单');
    if (!canAccessOrder(req, order)) return jsonError(res, 403, 'ORDER_ACCESS_DENIED', '订单管理凭证无效或当前微信账户无权查看该订单');
    const lead = order.customLeadId ? (data.customLeads || []).find(item => item.id === order.customLeadId) : null;
    res.json({ ok: true, order: publicOrder(order), customLead: orderLeadProgress(lead) });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get('/api/wechat/orders', async (req, res) => {
  try {
    const identity = wechat.getIdentity(req);
    if (!identity) return jsonError(res, 401, 'WECHAT_SESSION_REQUIRED', '请先完成微信登录');
    const data = await loadFreshData();
    const orders = (data.orders || []).filter(order => order.ownerId === identity.sub).map(order => {
      const lead = order.customLeadId ? (data.customLeads || []).find(item => item.id === order.customLeadId) : null;
      return { ...publicOrder(order), customLead: orderLeadProgress(lead) };
    });
    const customLeads = (data.customLeads || []).filter(lead => lead.ownerId === identity.sub).map(orderLeadProgress);
    res.json({ ok: true, orders, customLeads });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/orders/:id/pay', async (req, res) => {
  try {
    if (process.env.WX_REAL_PAY_ENABLED === 'true') {
      return jsonError(res, 403, 'MOCK_PAY_DISABLED', '当前已启用真实微信支付，禁止调用模拟支付接口');
    }
    if (!MOCK_PAY_ENABLED) {
      return jsonError(res, 403, 'MOCK_PAY_DISABLED', '生产环境默认关闭模拟支付；如需试点演练，请显式配置 PILOT_MOCK_PAY_ENABLED=true');
    }
    const result = await runTransaction(async data => {
      releaseExpiredLocksInData(data);
      const o = data.orders.find(x => x.id === req.params.id);
      if (!o) return { status: 404, code: 'ORDER_NOT_FOUND', error: '未查询到该订单' };
      if (!canAccessOrder(req, o)) return { status: 403, code: 'ORDER_ACCESS_DENIED', error: '订单管理凭证无效或当前账户无权操作该订单' };
      if (o.status === 'paid') return { order: o, idempotent: true };
      if (o.status !== 'locked') return { status: 409, code: 'ORDER_NOT_PAYABLE', error: '订单状态已变更或已超时失效' };
      if (o.prepayRequestedAt) return { status: 409, code: 'WECHAT_PAYMENT_PENDING', error: '该订单已进入微信支付流程，请刷新订单状态' };
      o.status = 'paid';
      if (!o.verifyCode) o.verifyCode = generateVerificationCode(data);
      o.lockExpiresAt = null;
      o.paidAt = new Date().toISOString();
      o.paymentProvider = 'pilot-mock';
      o.isPilotMock = true;
      const c = (data.courses || []).find(x => x.id === o.courseId);
      if (c) c.sales = Number(c.sales || 0) + 1;
      return { order: o };
    }, 'PAY_ORDER', `order=${req.params.id}`);
    if (result.error) return jsonError(res, result.status || 400, result.code || 'PAY_ORDER_FAILED', result.error);
    res.json({ ok: true, paymentMode: 'pilot-mock', idempotent: Boolean(result.idempotent), order: publicOrder(result.order) });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/orders/:id/expire', async (req, res) => {
  try {
    const result = await runTransaction(async data => {
      const o = data.orders.find(x => x.id === req.params.id);
      if (!o) return { status: 404, code: 'ORDER_NOT_FOUND', error: '未查询到该订单' };
      if (!canAccessOrder(req, o)) return { status: 403, code: 'ORDER_ACCESS_DENIED', error: '订单管理凭证无效或当前账户无权操作该订单' };
      if (o.status === 'expired') return { order: o, idempotent: true };
      if (o.status !== 'locked') return { status: 409, code: 'ORDER_NOT_EXPIRABLE', error: '该订单当前不可释放锁位' };
      if (o.prepayRequestedAt && !verifyAdminToken(req)) return { status: 409, code: 'WECHAT_PAYMENT_PENDING', error: '真实支付尚待确认，若未付款将在 5 分钟宽限期后自动释放或由运营人工释放' };
      o.status = 'expired';
      o.lockExpiresAt = null;
      return { order: o };
    }, 'EXPIRE_ORDER', `order=${req.params.id}`);
    if (result.error) return jsonError(res, result.status, result.code, result.error);
    res.json({ ok: true, idempotent: Boolean(result.idempotent), order: publicOrder(result.order) });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/orders/:id/refund', async (req, res) => {
  try {
    const result = await runTransaction(async data => {
      releaseExpiredLocksInData(data);
      const o = data.orders.find(x => x.id === req.params.id);
      if (!o) return { status: 404, code: 'ORDER_NOT_FOUND', error: '未查询到该订单' };
      if (!canAccessOrder(req, o)) return { status: 403, code: 'ORDER_ACCESS_DENIED', error: '订单管理凭证无效或当前账户无权操作该订单' };
      if (o.status === 'refunded') return { order: o, idempotent: true };
      if (!['locked', 'paid'].includes(o.status)) return { status: 409, code: 'ORDER_NOT_REFUNDABLE', error: '该订单当前状态不支持退改申请' };
      const wasPaid = o.status === 'paid';
      if (wasPaid && o.paymentProvider === 'wechat-pay') {
        return { status: 501, code: 'WECHAT_REFUND_ADAPTER_REQUIRED', error: '真实微信支付退款接口尚未接入，已保留原订单状态，请联系运营人员处理' };
      }
      if (o.prepayRequestedAt) {
        return { status: 409, code: 'WECHAT_PAYMENT_PENDING', error: '真实支付尚待确认，请联系运营人员核对订单状态' };
      }
      const isAdmin = verifyAdminToken(req);
      let refundRate = wasPaid ? 1 : 0;
      if (wasPaid && !isAdmin) {
        const hours = hoursUntilSession(o);
        if (hours < 24) return { status: 409, code: 'REFUND_WINDOW_CLOSED', error: '距开课不足 24 小时，当前不支持线上退款，请联系运营人员处理' };
        refundRate = hours <= 48 ? 0.7 : 1;
      }
      o.status = 'refunded';
      o.lockExpiresAt = null;
      o.refundRequestedAt = new Date().toISOString();
      o.refundRate = refundRate;
      o.refundAmount = wasPaid ? Math.round(Number(o.totalPrice || 0) * refundRate * 100) / 100 : 0;
      if (wasPaid) {
        const course = (data.courses || []).find(item => item.id === o.courseId);
        if (course) course.sales = Math.max(0, Number(course.sales || 0) - 1);
      }
      return { order: o, refundRate, refundAmount: o.refundAmount };
    }, 'REFUND_ORDER', `order=${req.params.id}`);
    if (result.error) return jsonError(res, result.status, result.code, result.error);
    res.json({ ok: true, idempotent: Boolean(result.idempotent), refundRate: result.refundRate, refundAmount: result.refundAmount, order: publicOrder(result.order) });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/orders/:id/confirm-instructor', async (req, res) => {
  try {
    const identity = wechat.getIdentity(req);
    const isAdmin = verifyAdminToken(req);
    if (!isAdmin && !identity) return jsonError(res, 401, 'INSTRUCTOR_AUTH_REQUIRED', '请使用已绑定讲师身份的微信账户登录');
    const result = await runTransaction(async data => {
      releaseExpiredLocksInData(data);
      const o = data.orders.find(x => x.id === req.params.id);
      if (!o) return { status: 404, code: 'ORDER_NOT_FOUND', error: '未查询到该授课任务' };
      if (!isAdmin) {
        const liveInstId = resolveLiveInstructorId(identity, data);
        if (!liveInstId || liveInstId !== o.instructorId) {
          return { status: 403, code: 'INSTRUCTOR_TASK_FORBIDDEN', error: '当前讲师身份已变更或无权确认该授课任务' };
        }
      }
      if (o.instructorAssignType !== 'platform') return { status: 409, code: 'TASK_CONFIRM_NOT_REQUIRED', error: '该订单并非平台指派任务，无须重复确认' };
      if (o.instructorConfirmed) return { order: o };
      if (!['locked', 'paid'].includes(o.status) || (o.client === 'miniprogram' && o.status !== 'paid')) {
        return { status: 409, code: 'TASK_NOT_CONFIRMABLE', error: '该授课任务当前状态不可确认' };
      }
      if (!isAdmin && o.instructorConfirmBy && o.instructorConfirmBy < Date.now()) {
        return { status: 409, code: 'INSTRUCTOR_CONFIRM_WINDOW_CLOSED', error: '确认时限已结束，请联系运营人员' };
      }
      o.instructorConfirmed = true;
      o.instructorConfirmedAt = new Date().toISOString();
      return { order: o };
    }, 'INSTRUCTOR_CONFIRM', `order=${req.params.id}`);
    if (result.error) return jsonError(res, result.status, result.code, result.error);
    res.json({ ok: true, order: isAdmin ? publicOrder(result.order) : instructorTaskSummary(result.order) });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/venues', publicSubmitLimiter, async (req, res) => {
  try {
    const input = req.body || {};
    const name = String(input.name || '').trim().slice(0, 80);
    const village = String(input.village || '').trim().slice(0, 30);
    const type = String(input.type || '乡村研学场地').trim().slice(0, 40);
    const address = String(input.address || '').trim().slice(0, 160);
    const contact = String(input.contact || '').trim().slice(0, 40);
    const phone = String(input.phone || '').trim();
    const certInfo = String(input.certInfo || '').trim().slice(0, 120);
    const intro = String(input.intro || '').trim().slice(0, 500);
    const capacity = Number(input.capacity || 30);
    if (!name || !village || !contact || !/^1[3-9]\d{9}$/.test(phone)) {
      return jsonError(res, 400, 'INVALID_VENUE_APPLICATION', '请填写完整的场地名称、所属村落、联系人与有效 11 位手机号');
    }
    if (!Number.isInteger(capacity) || capacity < 5 || capacity > 1000) {
      return jsonError(res, 400, 'INVALID_VENUE_CAPACITY', '场地单场承载量须为 5 至 1000 的整数');
    }
    const venue = await runTransaction(async data => {
      let id = 'V' + crypto.randomInt(100000, 999999);
      while ((data.venues || []).some(item => item.id === id)) id = 'V' + crypto.randomInt(100000, 999999);
      const record = {
        id,
        name, village, type, address, capacity, contact, phone, certInfo, intro,
        grades: [],
        facilities: [],
        status: 'pending',
        createdAt: new Date().toISOString()
      };
      data.venues.push(record);
      return record;
    }, 'SUBMIT_VENUE', `venue=${name}`);
    res.json({ ok: true, venue: { ...venue, phone: maskPhone(venue.phone) } });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/instructors', publicSubmitLimiter, async (req, res) => {
  try {
    const input = req.body || {};
    const name = String(input.name || '').trim().slice(0, 40);
    const category = String(input.category || '研学导师').trim().slice(0, 40);
    const certNo = String(input.certNo || '').trim().slice(0, 60);
    const phone = String(input.phone || '').trim();
    const bio = String(input.bio || '').trim().slice(0, 500);
    const themes = Array.isArray(input.themes) ? input.themes.map(t => String(t || '').trim().slice(0, 30)).filter(Boolean).slice(0, 6) : [];
    const boundCourses = Array.isArray(input.boundCourses) ? input.boundCourses.map(c => String(c || '').trim().slice(0, 20)).filter(Boolean).slice(0, 15) : [];
    if (!name || !category || !/^1[3-9]\d{9}$/.test(phone)) {
      return jsonError(res, 400, 'INVALID_INSTRUCTOR_APPLICATION', '请填写完整的讲师姓名、类别与有效 11 位手机号');
    }
    const inst = await runTransaction(async data => {
      let id = 'I' + crypto.randomInt(100000, 999999);
      while ((data.instructors || []).some(item => item.id === id)) id = 'I' + crypto.randomInt(100000, 999999);
      const record = {
        id,
        name,
        initial: name.slice(0, 1),
        color: 'bg-[#2B4C7E]',
        category, certNo, phone, bio, themes, boundCourses,
        showCertNo: false,
        restSlots: [],
        status: 'pending',
        createdAt: new Date().toISOString()
      };
      data.instructors.push(record);
      return record;
    }, 'SUBMIT_INSTRUCTOR', `inst=${name}`);
    res.json({ ok: true, instructor: { ...inst, phone: maskPhone(inst.phone) } });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get('/api/wechat/instructor/me', async (req, res) => {
  try {
    const identity = wechat.getIdentity(req);
    if (!identity) return jsonError(res, 401, 'WECHAT_SESSION_REQUIRED', '请先完成微信登录');
    const data = await loadFreshData();
    const liveInstId = resolveLiveInstructorId(identity, data);
    if (!liveInstId) return jsonError(res, 403, 'INSTRUCTOR_NOT_BOUND', '当前微信账户尚未绑定有效认证讲师身份或已停用');
    const instructor = (data.instructors || []).find(item => item.id === liveInstId && item.status === 'approved');
    if (!instructor) return jsonError(res, 403, 'INSTRUCTOR_NOT_APPROVED', '绑定的讲师身份尚未通过认证或已停用');
    const tasks = (data.orders || []).filter(order => order.instructorId === instructor.id && ACTIVE_ORDER_STATUSES.includes(order.status)).map(order => ({
      id: order.id,
      courseId: order.courseId,
      date: order.date,
      slot: order.slot,
      status: order.status,
      studentCount: order.studentCount,
      adultCount: order.adultCount,
      instructorAssignType: order.instructorAssignType,
      instructorConfirmed: order.instructorConfirmed,
      instructorConfirmBy: order.instructorConfirmBy,
      canConfirm: order.status === 'paid' && order.instructorAssignType === 'platform' &&
        !order.instructorConfirmed && (!order.instructorConfirmBy || order.instructorConfirmBy >= Date.now())
    }));
    res.json({
      ok: true,
      instructor: { id: instructor.id, name: instructor.name, status: instructor.status, category: instructor.category, themes: instructor.themes, boundCourses: instructor.boundCourses, restSlots: instructor.restSlots || [] },
      tasks
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/instructors/:id/toggle-rest', async (req, res) => {
  try {
    const identity = wechat.getIdentity(req);
    const isAdmin = verifyAdminToken(req);
    if (!isAdmin && !identity) return jsonError(res, 401, 'INSTRUCTOR_AUTH_REQUIRED', '请使用已绑定讲师身份的微信账户登录');
    const { key } = req.body || {};
    const matched = /^(\d{4}-\d{2}-\d{2})_(morning|afternoon|fullday)$/.exec(String(key || ''));
    if (!matched || matched[1] < chinaDate()) return jsonError(res, 400, 'INVALID_REST_SLOT', '请选择有效的未来日期与场次');
    const result = await runTransaction(async data => {
      releaseExpiredLocksInData(data);
      if (!isAdmin) {
        const liveInstId = resolveLiveInstructorId(identity, data);
        if (!liveInstId || liveInstId !== req.params.id) {
          return { status: 403, code: 'INSTRUCTOR_ACCESS_DENIED', error: '当前微信身份未绑定该讲师或无权修改其档期' };
        }
      }
      const i = data.instructors.find(x => x.id === req.params.id);
      if (!i || i.status !== 'approved') return { status: 404, code: 'INSTRUCTOR_NOT_FOUND', error: '未查询到已认证讲师' };
      if (!Array.isArray(i.restSlots)) i.restSlots = [];
      const conflict = (data.orders || []).find(order => order.instructorId === i.id && order.date === matched[1] && slotsOverlap(order.slot, matched[2]) && ACTIVE_ORDER_STATUSES.includes(order.status));
      if (!i.restSlots.includes(key) && conflict) return { status: 409, code: 'INSTRUCTOR_SLOT_OCCUPIED', error: '该时段已有锁定或已确认授课任务，不能标记为休息' };
      if (i.restSlots.includes(key)) i.restSlots = i.restSlots.filter(k => k !== key);
      else i.restSlots.push(key);
      return { restSlots: i.restSlots };
    }, 'TOGGLE_REST', `inst=${req.params.id} key=${key}`);
    if (result.error) return jsonError(res, result.status, result.code, result.error);
    res.json({ ok: true, restSlots: result.restSlots });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/custom-leads', publicSubmitLimiter, async (req, res) => {
  try {
    const input = req.body || {};
    const identity = wechat.getIdentity(req);
    const isMini = input.client === 'miniprogram' || req.get('X-Client') === 'miniprogram';
    if (isMini && !identity) return jsonError(res, 401, 'WECHAT_SESSION_REQUIRED', '定制需求须在微信登录后提交，以便安全同步进度');
    const studentCount = Number(input.studentCount || 0);
    const leaderCount = Number(input.leaderCount || 0);
    if (!Number.isInteger(studentCount) || studentCount < 0 || studentCount > 10000 || !Number.isInteger(leaderCount) || leaderCount < 0 || leaderCount > 10000) {
      return jsonError(res, 400, 'INVALID_PARTICIPANT_COUNT', '学生与带队人数须为有效非负整数');
    }
    const contactName = String(input.contactName || '').trim().slice(0, 50);
    const phone = String(input.phone || '').trim();
    if (!contactName || !/^1[3-9]\d{9}$/.test(phone)) return jsonError(res, 400, 'INVALID_CONTACT', '请填写联系人姓名及有效的中国大陆手机号');
    const themes = Array.isArray(input.themes)
      ? input.themes.map(t => String(t || '').trim().slice(0, 30)).filter(Boolean).slice(0, 10)
      : [];
    const lead = await runTransaction(async data => {
      let id = `DZ${Date.now()}${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
      while ((data.customLeads || []).some(item => item.id === id)) {
        id = `DZ${Date.now()}${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
      }
      const record = {
        id,
        clientType: String(input.clientType || '').trim().slice(0, 50),
        venueName: String(input.venueName || '').trim().slice(0, 100),
        themes,
        date: String(input.date || '').trim().slice(0, 20),
        days: String(input.days || '').trim().slice(0, 20),
        studentCount,
        leaderCount,
        budget: String(input.budget || '').trim().slice(0, 50),
        contactName,
        phone,
        note: String(input.note || '').trim().slice(0, 1000),
        status: '待接单',
        followUpNote: '',
        createdAt: new Date().toISOString(),
        ownerId: identity ? identity.sub : null
      };
      data.customLeads.unshift(record);
      return record;
    }, 'CREATE_LEAD', `contact=${contactName}`);
    const { ownerId, ...safeLead } = lead;
    res.json({ ok: true, lead: safeLead });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ================= PROTECTED ADMIN ENDPOINTS =================
const VALID_APPROVAL_STATUSES = new Set(['pending', 'approved', 'rejected']);
const VALID_LEAD_STATUSES = new Set(['待接单', '沟通中', '已出方案', '已报价', '已成交', '已关闭']);
const COURSE_ALLOWED_FIELDS = [
  'title', 'venueId', 'village', 'teachingSite', 'summary', 'theme', 'grades',
  'format', 'duration', 'allowedSlots', 'openDates', 'minGroup', 'maxCapacity',
  'studentPrice', 'adultPrice', 'imgKey', 'objectives', 'itinerary',
  'feeIncluded', 'feeExcluded', 'status'
];

function pickCourseFields(body) {
  const out = {};
  if (!body || typeof body !== 'object' || Array.isArray(body)) return out;
  for (const key of COURSE_ALLOWED_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(body, key)) out[key] = body[key];
  }
  return out;
}

app.post('/api/orders/verify', requireAdmin, async (req, res) => {
  try {
    const { code, orderId, targetStatus = 'arrived' } = req.body || {};
    if (!['arrived', 'completed'].includes(targetStatus)) {
      return jsonError(res, 400, 'INVALID_TARGET_STATUS', '核销目标状态仅支持 arrived（已到场）或 completed（已完成）');
    }
    const result = await runTransaction(async data => {
      releaseExpiredLocksInData(data);
      const o = orderId ? data.orders.find(x => x.id === orderId) : data.orders.find(x => x.verifyCode === String(code || '').trim());
      if (!o) return { status: 404, code: 'ORDER_NOT_FOUND', error: '未查询到对应订单或核销码' };
      if (process.env.WX_REAL_PAY_ENABLED === 'true' && (o.paymentProvider === 'pilot-mock' || o.isPilotMock)) {
        return { status: 409, code: 'MOCK_ORDER_NOT_VERIFIABLE', error: '演练模拟支付订单不可在正式支付模式下核销' };
      }
      if (o.status === targetStatus) return { order: o, idempotent: true };
      if (targetStatus === 'arrived' && o.status !== 'paid') {
        return { status: 409, code: 'ORDER_NOT_VERIFIABLE', error: '仅已支付订单可核销为已到场' };
      }
      if (targetStatus === 'completed' && !['paid', 'arrived'].includes(o.status)) {
        return { status: 409, code: 'ORDER_NOT_VERIFIABLE', error: '仅已支付或已到场订单可标记为已完成' };
      }
      o.status = targetStatus;
      o.verifiedAt = new Date().toISOString();
      return { order: o };
    }, 'VERIFY_ORDER', `code=${code || orderId} target=${targetStatus}`);
    if (result.error) return jsonError(res, result.status || 400, result.code || 'VERIFY_FAILED', result.error);
    res.json({ ok: true, idempotent: Boolean(result.idempotent), order: publicOrder(result.order) });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/orders/:id/reassign', requireAdmin, async (req, res) => {
  try {
    const { instructorId } = req.body;
    const result = await runTransaction(data => {
      releaseExpiredLocksInData(data);
      const order = data.orders.find(item => item.id === req.params.id);
      if (!order) return { status: 404, code: 'ORDER_NOT_FOUND', error: '未查询到该预约' };
      if (!['locked', 'paid'].includes(order.status)) {
        return { status: 409, code: 'ORDER_NOT_ASSIGNABLE', error: '仅待支付或已支付订单可改派讲师' };
      }
      const instructor = data.instructors.find(item => item.id === instructorId && item.status === 'approved' && (item.boundCourses || []).includes(order.courseId));
      const conflict = instructor && data.orders.some(item => item.id !== order.id && item.instructorId === instructorId &&
        item.date === order.date && slotsOverlap(item.slot, order.slot) && ACTIVE_ORDER_STATUSES.includes(item.status));
      if (!instructor || conflict || isInstructorResting(instructor, order.date, order.slot)) {
        return { status: 409, code: 'INSTRUCTOR_UNAVAILABLE', error: '所选讲师未绑定该课程、当日休息或已有时段冲突，请选择其他讲师' };
      }
      if (order.instructorAssignType === 'platform' && order.instructorId !== instructorId) {
        order.instructorConfirmed = false;
        order.instructorConfirmBy = Date.now() + 24 * 60 * 60 * 1000;
        order.instructorConfirmedAt = null;
      }
      order.instructorId = instructorId;
      return {};
    }, 'REASSIGN_INSTRUCTOR', `order=${req.params.id} to=${instructorId}`);
    if (result.error) return jsonError(res, result.status, result.code, result.error);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/admin/venues/:id/status', requireAdmin, async (req, res) => {
  try {
    const status = req.body && req.body.status;
    if (!VALID_APPROVAL_STATUSES.has(status)) {
      return jsonError(res, 400, 'INVALID_STATUS', '场地审核状态仅支持 pending、approved 或 rejected');
    }
    const result = await runTransaction(async data => {
      const v = data.venues.find(x => x.id === req.params.id);
      if (!v) return { status: 404, code: 'VENUE_NOT_FOUND', error: '未查询到该场地' };
      v.status = status;
      return {};
    }, 'APPROVE_VENUE', `venue=${req.params.id} status=${status}`);
    if (result.error) return jsonError(res, result.status, result.code, result.error);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/admin/instructors/:id/status', requireAdmin, async (req, res) => {
  try {
    const status = req.body && req.body.status;
    if (!VALID_APPROVAL_STATUSES.has(status)) {
      return jsonError(res, 400, 'INVALID_STATUS', '讲师审核状态仅支持 pending、approved 或 rejected');
    }
    const result = await runTransaction(async data => {
      const i = data.instructors.find(x => x.id === req.params.id);
      if (!i) return { status: 404, code: 'INSTRUCTOR_NOT_FOUND', error: '未查询到该讲师' };
      i.status = status;
      return {};
    }, 'APPROVE_INSTRUCTOR', `inst=${req.params.id} status=${status}`);
    if (result.error) return jsonError(res, result.status, result.code, result.error);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/instructors/:id/toggle-cert', requireAdmin, async (req, res) => {
  try {
    await runTransaction(async data => {
      const i = data.instructors.find(x => x.id === req.params.id);
      if (i) i.showCertNo = !i.showCertNo;
    }, 'TOGGLE_CERT', `inst=${req.params.id}`);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.patch('/api/custom-leads/:id', requireAdmin, async (req, res) => {
  try {
    const body = req.body || {};
    if (body.status !== undefined && (typeof body.status !== 'string' || !VALID_LEAD_STATUSES.has(body.status))) {
      return jsonError(res, 400, 'INVALID_LEAD_STATUS', '定制线索状态无效');
    }
    if (body.followUpNote !== undefined && typeof body.followUpNote !== 'string') {
      return jsonError(res, 400, 'INVALID_FOLLOW_UP_NOTE', '跟进记录须为文本');
    }
    const result = await runTransaction(async data => {
      const l = data.customLeads.find(x => x.id === req.params.id);
      if (!l) return { status: 404, code: 'LEAD_NOT_FOUND', error: '未查询到该定制线索' };
      if (body.status !== undefined) l.status = body.status;
      if (body.followUpNote !== undefined) l.followUpNote = body.followUpNote.trim().slice(0, 1000);
      return {};
    }, 'UPDATE_LEAD', `lead=${req.params.id}`);
    if (result.error) return jsonError(res, result.status, result.code, result.error);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Admin Courses & Session Inventory Management CRUD
app.post('/api/admin/courses', requireAdmin, async (req, res) => {
  try {
    const course = pickCourseFields(req.body);
    const checked = validateCoursePayload(course, true);
    if (checked.error) return jsonError(res, 400, checked.code || 'INVALID_COURSE_DATA', checked.error);
    if (!course.status) course.status = 'active';
    for (const field of ['grades', 'objectives', 'itinerary']) {
      if (!Array.isArray(course[field])) course[field] = [];
    }
    course.sales = 0;
    const saved = await runTransaction(async data => {
      if (!Array.isArray(data.courses)) data.courses = [];
      let id = 'C' + crypto.randomInt(100, 999);
      while (data.courses.some(c => c.id === id)) id = 'C' + crypto.randomInt(1000, 9999);
      course.id = id;
      data.courses.unshift(course);
      return course;
    }, 'CREATE_COURSE', `title=${course.title}`);
    res.json({ ok: true, course: saved });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.put('/api/admin/courses/:id', requireAdmin, async (req, res) => {
  try {
    const patch = pickCourseFields(req.body);
    const checked = validateCoursePayload(patch, false);
    if (checked.error) return jsonError(res, 400, checked.code || 'INVALID_COURSE_DATA', checked.error);
    const result = await runTransaction(async data => {
      const idx = (data.courses || []).findIndex(c => c.id === req.params.id);
      if (idx === -1) return { status: 404, code: 'COURSE_NOT_FOUND', error: '未查询到该课程' };
      const merged = { ...data.courses[idx], ...patch };
      if (merged.minGroup !== undefined && merged.maxCapacity !== undefined && Number(merged.minGroup) > Number(merged.maxCapacity)) {
        return { status: 400, code: 'INVALID_COURSE_DATA', error: '最低成团人数不能大于单场人数上限' };
      }
      data.courses[idx] = merged;
      return { course: merged };
    }, 'UPDATE_COURSE', `course=${req.params.id}`);
    if (result.error) return jsonError(res, result.status, result.code, result.error);
    res.json({ ok: true, course: result.course });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get('/api/admin/audit-logs', requireAdmin, async (req, res) => {
  try {
    const logs = await getAuditLogs(30);
    res.json({ ok: true, logs });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

if (require.main === module) {
  setInterval(() => {
    runTransaction(async data => { releaseExpiredLocksInData(data); }).catch(() => {});
  }, 60 * 1000);

  initDatabase()
    .then(() => {
      app.listen(PORT, () => {
        console.log(`永湖研学平台服务已启动：http://localhost:${PORT}`);
      });
    })
    .catch(err => {
      console.error('数据库初始化失败：', err);
      process.exit(1);
    });
}

module.exports = app;
