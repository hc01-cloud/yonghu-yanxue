const express = require('express');
const crypto = require('crypto');
const path = require('path');
const { initDatabase, loadData, getAuditLogs, runTransaction, isPostgres } = require('./db');
const { createWechatHelpers, sha256 } = require('./wechat');

const app = express();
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
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'yonghu2026';
const TOKEN_SECRET = process.env.ADMIN_TOKEN_SECRET || crypto.createHash('sha256').update(ADMIN_PASSWORD + ':yh-salt').digest('hex');
const wechat = createWechatHelpers(process.env);
const ACTIVE_ORDER_STATUSES = ['locked', 'paid', 'arrived', 'completed'];
const PILOT_SESSION_DATES = ['2026-12-12', '2026-12-13', '2026-12-19', '2026-12-20', '2026-12-26'];

function createAdminToken() {
  const payload = Buffer.from(JSON.stringify({ role: 'admin', exp: Date.now() + 24 * 60 * 60 * 1000 })).toString('base64url');
  const sig = crypto.createHmac('sha256', TOKEN_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyAdminToken(req) {
  const auth = req.headers.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!token || !token.includes('.')) return false;
  const [payload, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', TOKEN_SECRET).update(payload).digest('base64url');
  if (sig !== expected) return false;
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

function requiresPrivateOrderAccess(order) {
  return Boolean(order && (order.ownerId || order.manageTokenHash));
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

function rollingWeekendDates(count = 6) {
  const startMs = Date.parse(chinaDate() + 'T00:00:00Z');
  const dates = [];
  for (let offset = 0; offset < 42 && dates.length < count; offset++) {
    const d = new Date(startMs + offset * 86400000);
    const day = d.getUTCDay();
    if (day === 0 || day === 6) dates.push(d.toISOString().slice(0, 10));
  }
  return dates;
}

function sessionDatesForCourse(course) {
  if (Array.isArray(course.openDates)) {
    return course.openDates.map(value => typeof value === 'string' ? value : value && value.date).filter(Boolean);
  }
  const today = chinaDate();
  const upcomingPilot = PILOT_SESSION_DATES.filter(date => date >= today);
  return upcomingPilot.length >= 3 ? upcomingPilot : rollingWeekendDates(6);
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
  for (const instructor of data.instructors || []) {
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
  if (order.paymentTransactionId) return { status: 409, code: 'PAYMENT_TRANSACTION_CONFLICT', error: '订单已由另一笔微信支付交易完成' };
  if (!order.prepayRequestedAt) return { status: 409, code: 'WECHAT_PREPAY_REQUIRED', error: '订单没有对应的微信预下单记录' };
  if (order.status !== 'locked') return { status: 409, code: 'ORDER_NOT_PAYABLE', error: '订单已失效、退款或完成，支付结果需人工核对' };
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
app.post('/api/admin/login', (req, res) => {
  const { password } = req.body || {};
  if (password !== ADMIN_PASSWORD) {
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
  try {
    if (process.env.WX_REAL_PAY_ENABLED !== 'true') {
      return jsonError(res, 503, 'WECHAT_REAL_PAY_DISABLED', '真实微信支付回调处理尚未启用，未修改任何订单状态');
    }
    const { transaction } = wechat.verifyAndDecryptNotification(req);
    if (transaction.trade_state !== 'SUCCESS' || !transaction.out_trade_no || !transaction.transaction_id) {
      return jsonError(res, 400, 'WECHAT_NOTIFY_TRANSACTION_INVALID', '微信支付回调未包含可确认的成功交易');
    }
    if (transaction.appid !== process.env.WX_APPID || transaction.mchid !== process.env.WX_MCH_ID) {
      return jsonError(res, 401, 'WECHAT_NOTIFY_MERCHANT_MISMATCH', '微信支付回调的应用或商户信息不匹配');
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
    if (result.error) return jsonError(res, result.status, result.code, result.error);
    res.status(200).json({ code: 'SUCCESS', message: result.idempotent ? '重复通知已幂等处理' : '成功' });
  } catch (err) {
    jsonError(res, err.status || 500, err.code || 'WECHAT_NOTIFY_FAILED', err.message);
  }
});

// Unified State (Server-side Phone Masking for Non-Admin Visitors!)
app.get('/api/state', async (req, res) => {
  try {
    await runTransaction(async data => { releaseExpiredLocksInData(data); });
    const raw = await loadData();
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

    // Mask phone numbers for unauthenticated requests to enforce PRD Section 7 & 10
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
      ...adminSafeData,
      venues: (raw.venues || []).map(v => ({ ...v, phone: maskPhone(v.phone) })),
      instructors: (raw.instructors || []).map(i => ({ ...i, phone: maskPhone(i.phone) })),
      orders: (raw.orders || []).map(o => o.client === 'miniprogram' ? {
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
      } : { ...publicOrder(o), contactPhone: maskPhone(o.contactPhone), guardianPhone: maskPhone(o.guardianPhone) }),
      customLeads: (raw.customLeads || []).filter(lead => !lead.ownerId).map(l => {
        const { ownerId, ...safeLead } = l;
        return { ...safeLead, phone: maskPhone(l.phone) };
      })
    };

    res.json({ ok: true, isAdmin, database: isPostgres() ? 'postgresql' : 'memory', data: safeData });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Atomic Order Creation (Reads Dynamic Course Capacity from PostgreSQL!)
app.post('/api/orders', async (req, res) => {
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
    if (isMini && process.env.SMS_VERIFICATION_MODE !== 'provider' && String(input.smsCode || '') !== String(process.env.PILOT_SMS_CODE || '8888')) {
      return jsonError(res, 400, 'SMS_CODE_INVALID', '验证码不正确，试点演练验证码为 8888');
    }
    if (isMini && process.env.SMS_VERIFICATION_MODE === 'provider') {
      return jsonError(res, 501, 'SMS_PROVIDER_ADAPTER_REQUIRED', '短信验证服务尚未接入，已拒绝在未核验验证码的情况下创建订单');
    }
    if (isMini && !(input.acceptedRefundPolicy === true && input.acceptedMinorPrivacy === true)) {
      return jsonError(res, 400, 'AGREEMENTS_REQUIRED', '请先阅读并同意退改规则与未成年人隐私保护指引');
    }
    const manageToken = isMini ? crypto.randomBytes(32).toString('base64url') : null;
    const result = await runTransaction(async data => {
      releaseExpiredLocksInData(data);

      const course = (data.courses || []).find(c => c.id === input.courseId);
      if (!course || course.status === 'offline') {
        return { error: '该课程暂未开放预约' };
      }
      const studentCount = Number(input.studentCount);
      const adultCount = Number(input.adultCount || 0);
      if (!Number.isInteger(studentCount) || !Number.isInteger(adultCount) || studentCount < 0 || adultCount < 0 || studentCount + adultCount <= 0 || studentCount + adultCount > 999) {
        return { error: '预约人数不符合要求，请填写有效的学生与成人数量', code: 'INVALID_PARTICIPANT_COUNT' };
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
      if (occupied + requested > maxCap) {
        return { error: '当前场次剩余名额不足，请调整人数或更换场次' };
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
        if (!lead || !identity || lead.ownerId !== identity.sub) return { error: '关联的定制需求不存在或不属于当前账户', code: 'CUSTOM_LEAD_FORBIDDEN' };
      }
      let id = isMini ? `YH${Date.now()}${crypto.randomBytes(3).toString('hex').toUpperCase()}` : String(input.id || `YH${Date.now()}`);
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

    if (result.error) return jsonError(res, result.code && result.code.startsWith('INVALID') ? 400 : 409, result.code || 'ORDER_CREATE_CONFLICT', result.error);
    res.json({ ok: true, order: publicOrder(result.order), manageToken, lockExpiresAt: result.order.lockExpiresAt });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get('/api/orders/:id', async (req, res) => {
  try {
    await runTransaction(async data => { releaseExpiredLocksInData(data); });
    const data = await loadData();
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
    await runTransaction(async data => { releaseExpiredLocksInData(data); });
    const data = await loadData();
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
    const result = await runTransaction(async data => {
      releaseExpiredLocksInData(data);
      const o = data.orders.find(x => x.id === req.params.id);
      if (!o) return { status: 404, code: 'ORDER_NOT_FOUND', error: '未查询到该订单' };
      if (requiresPrivateOrderAccess(o) && !canAccessOrder(req, o)) return { status: 403, code: 'ORDER_ACCESS_DENIED', error: '订单管理凭证无效或当前微信账户无权操作该订单' };
      if (o.status === 'paid') return { order: o, idempotent: true };
      if (o.status !== 'locked') return { status: 409, code: 'ORDER_NOT_PAYABLE', error: '订单状态已变更或已超时失效' };
      if (o.prepayRequestedAt) return { status: 409, code: 'WECHAT_PAYMENT_PENDING', error: '该订单已进入微信支付流程，请刷新订单状态' };
      o.status = 'paid';
      if (!o.verifyCode) o.verifyCode = generateVerificationCode(data);
      o.lockExpiresAt = null;
      o.paidAt = new Date().toISOString();
      o.paymentProvider = 'pilot-mock';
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
      if (requiresPrivateOrderAccess(o) && !canAccessOrder(req, o)) return { status: 403, code: 'ORDER_ACCESS_DENIED', error: '订单管理凭证无效或当前微信账户无权操作该订单' };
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
      const o = data.orders.find(x => x.id === req.params.id);
      if (!o) return { status: 404, code: 'ORDER_NOT_FOUND', error: '未查询到该订单' };
      if (requiresPrivateOrderAccess(o) && !canAccessOrder(req, o)) return { status: 403, code: 'ORDER_ACCESS_DENIED', error: '订单管理凭证无效或当前微信账户无权操作该订单' };
      if (o.status === 'refunded') return { order: o, idempotent: true };
      if (!['locked', 'paid'].includes(o.status)) return { status: 409, code: 'ORDER_NOT_REFUNDABLE', error: '该订单当前状态不支持退改申请' };
      const wasPaid = o.status === 'paid';
      if (wasPaid && o.paymentProvider === 'wechat-pay') {
        return { status: 501, code: 'WECHAT_REFUND_ADAPTER_REQUIRED', error: '真实微信支付退款接口尚未接入，已保留原订单状态，请联系运营人员处理' };
      }
      if (o.prepayRequestedAt) {
        return { status: 409, code: 'WECHAT_PAYMENT_PENDING', error: '真实支付尚待确认，请联系运营人员核对订单状态' };
      }
      let refundRate = 1;
      if (wasPaid && o.client === 'miniprogram') {
        const hours = hoursUntilSession(o);
        if (hours < 24) return { status: 409, code: 'REFUND_WINDOW_CLOSED', error: '距开课不足 24 小时，当前不支持线上退款，请联系运营人员处理' };
        refundRate = hours <= 48 ? 0.7 : 1;
      }
      o.status = 'refunded';
      o.lockExpiresAt = null;
      o.refundRequestedAt = new Date().toISOString();
      o.refundRate = refundRate;
      o.refundAmount = Math.round(Number(o.totalPrice || 0) * refundRate * 100) / 100;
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
      const o = data.orders.find(x => x.id === req.params.id);
      if (!o) return { status: 404, code: 'ORDER_NOT_FOUND', error: '未查询到该授课任务' };
      if (!isAdmin && (!identity.instructorId || identity.instructorId !== o.instructorId)) {
        return { status: 403, code: 'INSTRUCTOR_TASK_FORBIDDEN', error: '当前讲师身份无权确认该授课任务' };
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
    res.json({ ok: true, order: publicOrder(result.order) });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/venues', async (req, res) => {
  try {
    const venue = req.body;
    venue.status = 'pending';
    await runTransaction(async data => { data.venues.push(venue); }, 'SUBMIT_VENUE', `venue=${venue.name}`);
    res.json({ ok: true, venue });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/instructors', async (req, res) => {
  try {
    const inst = req.body;
    inst.status = 'pending';
    await runTransaction(async data => { data.instructors.push(inst); }, 'SUBMIT_INSTRUCTOR', `inst=${inst.name}`);
    res.json({ ok: true, instructor: inst });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get('/api/wechat/instructor/me', async (req, res) => {
  try {
    const identity = wechat.getIdentity(req);
    if (!identity) return jsonError(res, 401, 'WECHAT_SESSION_REQUIRED', '请先完成微信登录');
    if (!identity.instructorId) return jsonError(res, 403, 'INSTRUCTOR_NOT_BOUND', '当前微信账户尚未绑定认证讲师身份');
    const data = await loadData();
    const instructor = (data.instructors || []).find(item => item.id === identity.instructorId && item.status === 'approved');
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
    if (!isAdmin && identity.instructorId !== req.params.id) return jsonError(res, 403, 'INSTRUCTOR_ACCESS_DENIED', '当前微信身份无权修改其他讲师档期');
    const { key } = req.body || {};
    const matched = /^(\d{4}-\d{2}-\d{2})_(morning|afternoon|fullday)$/.exec(String(key || ''));
    if (!matched || matched[1] < chinaDate()) return jsonError(res, 400, 'INVALID_REST_SLOT', '请选择有效的未来日期与场次');
    const result = await runTransaction(async data => {
      releaseExpiredLocksInData(data);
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

app.post('/api/custom-leads', async (req, res) => {
  try {
    const input = req.body || {};
    const identity = wechat.getIdentity(req);
    const isMini = input.client === 'miniprogram' || req.get('X-Client') === 'miniprogram';
    if (isMini && !identity) return jsonError(res, 401, 'WECHAT_SESSION_REQUIRED', '定制需求须在微信登录后提交，以便安全同步进度');
    const lead = {
      id: isMini ? `DZ${Date.now()}${crypto.randomBytes(2).toString('hex').toUpperCase()}` : String(input.id || `DZ${Date.now()}`),
      clientType: String(input.clientType || '').slice(0, 50),
      venueName: String(input.venueName || '').slice(0, 100),
      themes: Array.isArray(input.themes) ? input.themes.slice(0, 10) : [],
      date: String(input.date || '').slice(0, 20),
      days: String(input.days || '').slice(0, 20),
      studentCount: Number(input.studentCount || 0),
      leaderCount: Number(input.leaderCount || 0),
      budget: String(input.budget || '').slice(0, 50),
      contactName: String(input.contactName || '').trim().slice(0, 50),
      phone: String(input.phone || ''),
      note: String(input.note || '').slice(0, 1000),
      status: '待接单',
      followUpNote: '',
      createdAt: new Date().toISOString(),
      ownerId: identity ? identity.sub : null
    };
    if (!lead.contactName || !/^1[3-9]\d{9}$/.test(lead.phone)) return jsonError(res, 400, 'INVALID_CONTACT', '请填写联系人姓名及有效的中国大陆手机号');
    await runTransaction(async data => { data.customLeads.unshift(lead); }, 'CREATE_LEAD', `lead=${lead.id}`);
    const { ownerId, ...safeLead } = lead;
    res.json({ ok: true, lead: safeLead });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ================= PROTECTED ADMIN ENDPOINTS =================
app.post('/api/orders/verify', requireAdmin, async (req, res) => {
  try {
    const { code, orderId, targetStatus } = req.body;
    const result = await runTransaction(async data => {
      const o = orderId ? data.orders.find(x => x.id === orderId) : data.orders.find(x => x.verifyCode === String(code || '').trim());
      if (!o) return { error: '未查询到对应订单或核销码' };
      if (o.status === 'refunded' || o.status === 'expired') return { error: '该订单已退款或已失效' };
      o.status = targetStatus || 'arrived';
      return { order: o };
    }, 'VERIFY_ORDER', `code=${code || orderId}`);
    if (result.error) return res.status(404).json({ ok: false, error: result.error });
    res.json({ ok: true, order: result.order });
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
      if (order.client === 'miniprogram') {
        const instructor = data.instructors.find(item => item.id === instructorId && item.status === 'approved' && (item.boundCourses || []).includes(order.courseId));
        const conflict = instructor && data.orders.some(item => item.id !== order.id && item.instructorId === instructorId &&
          item.date === order.date && slotsOverlap(item.slot, order.slot) && ACTIVE_ORDER_STATUSES.includes(item.status));
        if (!instructor || conflict || isInstructorResting(instructor, order.date, order.slot)) {
          return { status: 409, code: 'INSTRUCTOR_UNAVAILABLE', error: '所选讲师无法承担本场次，请选择其他讲师' };
        }
        if (!['locked', 'paid'].includes(order.status)) return { status: 409, code: 'ORDER_NOT_ASSIGNABLE', error: '订单当前不可安排讲师' };
        if (order.instructorAssignType === 'platform' && order.instructorId !== instructorId) {
          order.instructorConfirmed = false;
          order.instructorConfirmBy = Date.now() + 24 * 60 * 60 * 1000;
          order.instructorConfirmedAt = null;
        }
      } else {
        order.instructorConfirmed = true;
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
    await runTransaction(async data => {
      const v = data.venues.find(x => x.id === req.params.id);
      if (v) v.status = req.body.status;
    }, 'APPROVE_VENUE', `venue=${req.params.id} status=${req.body.status}`);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/admin/instructors/:id/status', requireAdmin, async (req, res) => {
  try {
    await runTransaction(async data => {
      const i = data.instructors.find(x => x.id === req.params.id);
      if (i) i.status = req.body.status;
    }, 'APPROVE_INSTRUCTOR', `inst=${req.params.id} status=${req.body.status}`);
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
    await runTransaction(async data => {
      const l = data.customLeads.find(x => x.id === req.params.id);
      if (l) {
        if (req.body.status !== undefined) l.status = req.body.status;
        if (req.body.followUpNote !== undefined) l.followUpNote = req.body.followUpNote;
      }
    }, 'UPDATE_LEAD', `lead=${req.params.id}`);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Admin Courses & Session Inventory Management CRUD
app.post('/api/admin/courses', requireAdmin, async (req, res) => {
  try {
    const course = { ...req.body };
    if (Object.prototype.hasOwnProperty.call(course, 'openDates')) {
      const normalized = normalizeOpenDates(course.openDates);
      if (normalized.error) return jsonError(res, 400, 'INVALID_OPEN_DATES', normalized.error);
      course.openDates = normalized.value;
    }
    await runTransaction(async data => {
      if (!Array.isArray(data.courses)) data.courses = [];
      data.courses.unshift(course);
    }, 'CREATE_COURSE', `course=${course.id} ${course.title}`);
    res.json({ ok: true, course });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.put('/api/admin/courses/:id', requireAdmin, async (req, res) => {
  try {
    const patch = { ...req.body };
    if (Object.prototype.hasOwnProperty.call(patch, 'openDates')) {
      const normalized = normalizeOpenDates(patch.openDates);
      if (normalized.error) return jsonError(res, 400, 'INVALID_OPEN_DATES', normalized.error);
      patch.openDates = normalized.value;
    }
    await runTransaction(async data => {
      const idx = (data.courses || []).findIndex(c => c.id === req.params.id);
      if (idx !== -1) {
        data.courses[idx] = { ...data.courses[idx], ...patch };
      }
    }, 'UPDATE_COURSE', `course=${req.params.id}`);
    res.json({ ok: true });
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
