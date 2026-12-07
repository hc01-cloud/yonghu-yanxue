const express = require('express');
const crypto = require('crypto');
const path = require('path');
const { initDatabase, loadData, getAuditLogs, runTransaction, isPostgres } = require('./db');

const app = express();
app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.use('/api', async (req, res, next) => {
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

function releaseExpiredLocksInData(data) {
  const now = Date.now();
  let changed = false;
  for (const o of data.orders) {
    if (o.status === 'locked' && o.lockExpiresAt && o.lockExpiresAt <= now) {
      o.status = 'expired';
      o.lockExpiresAt = null;
      changed = true;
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

// Unified State (Server-side Phone Masking for Non-Admin Visitors!)
app.get('/api/state', async (req, res) => {
  try {
    await runTransaction(async data => { releaseExpiredLocksInData(data); });
    const raw = await loadData();
    const isAdmin = verifyAdminToken(req);

    // Mask phone numbers for unauthenticated requests to enforce PRD Section 7 & 10
    const safeData = isAdmin ? raw : {
      ...raw,
      venues: (raw.venues || []).map(v => ({ ...v, phone: maskPhone(v.phone) })),
      instructors: (raw.instructors || []).map(i => ({ ...i, phone: maskPhone(i.phone) })),
      orders: (raw.orders || []).map(o => ({ ...o, contactPhone: maskPhone(o.contactPhone), guardianPhone: maskPhone(o.guardianPhone) })),
      customLeads: (raw.customLeads || []).map(l => ({ ...l, phone: maskPhone(l.phone) }))
    };

    res.json({ ok: true, isAdmin, database: isPostgres() ? 'postgresql' : 'memory', data: safeData });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Atomic Order Creation (Reads Dynamic Course Capacity from PostgreSQL!)
app.post('/api/orders', async (req, res) => {
  try {
    const order = req.body;
    const result = await runTransaction(async data => {
      releaseExpiredLocksInData(data);

      const course = (data.courses || []).find(c => c.id === order.courseId);
      if (!course || course.status === 'offline') {
        return { error: '该课程暂未开放预约' };
      }
      const maxCap = Number(course.maxCapacity) || 30;
      const occupied = data.orders
        .filter(o => o.courseId === order.courseId && o.date === order.date && slotsOverlap(o.slot, order.slot) && ['locked', 'paid', 'arrived', 'completed'].includes(o.status))
        .reduce((s, o) => s + Number(o.studentCount || 0) + Number(o.adultCount || 0), 0);
      const requested = Number(order.studentCount || 0) + Number(order.adultCount || 0);
      if (occupied + requested > maxCap) {
        return { error: '当前场次剩余名额不足，请调整人数或更换场次' };
      }

      if (order.instructorId && order.instructorId !== 'PLATFORM') {
        const inst = data.instructors.find(i => i.id === order.instructorId && i.status === 'approved');
        if (!inst) return { error: '所选讲师暂不可约' };
        const conflict = data.orders.find(o =>
          o.instructorId === order.instructorId &&
          o.date === order.date &&
          slotsOverlap(o.slot, order.slot) &&
          ['locked', 'paid', 'arrived', 'completed'].includes(o.status)
        );
        if (conflict) return { error: '该讲师所选时段已被占用，请更换讲师或选择平台指派' };
      }

      order.status = 'locked';
      order.lockExpiresAt = Date.now() + 15 * 60 * 1000;
      data.orders.unshift(order);
      return { order };
    }, 'CREATE_ORDER', `order=${order.id} course=${order.courseId}`);

    if (result.error) return res.status(409).json({ ok: false, error: result.error });
    res.json({ ok: true, order: result.order });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/orders/:id/pay', async (req, res) => {
  try {
    const result = await runTransaction(async data => {
      const o = data.orders.find(x => x.id === req.params.id);
      if (!o || o.status !== 'locked') return { error: '订单状态已变更或已超时失效' };
      o.status = 'paid';
      o.verifyCode = String(Math.floor(10000000 + Math.random() * 90000000));
      o.lockExpiresAt = null;
      const c = (data.courses || []).find(x => x.id === o.courseId);
      if (c) c.sales = Number(c.sales || 0) + 1;
      return { order: o };
    }, 'PAY_ORDER', `order=${req.params.id}`);
    if (result.error) return res.status(400).json({ ok: false, error: result.error });
    res.json({ ok: true, order: result.order });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/orders/:id/expire', async (req, res) => {
  try {
    await runTransaction(async data => {
      const o = data.orders.find(x => x.id === req.params.id);
      if (o && o.status === 'locked') { o.status = 'expired'; o.lockExpiresAt = null; }
    }, 'EXPIRE_ORDER', `order=${req.params.id}`);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/orders/:id/refund', async (req, res) => {
  try {
    await runTransaction(async data => {
      const o = data.orders.find(x => x.id === req.params.id);
      if (o) { o.status = 'refunded'; o.lockExpiresAt = null; }
    }, 'REFUND_ORDER', `order=${req.params.id}`);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/orders/:id/confirm-instructor', async (req, res) => {
  try {
    await runTransaction(async data => {
      const o = data.orders.find(x => x.id === req.params.id);
      if (o) o.instructorConfirmed = true;
    }, 'INSTRUCTOR_CONFIRM', `order=${req.params.id}`);
    res.json({ ok: true });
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

app.post('/api/instructors/:id/toggle-rest', async (req, res) => {
  try {
    const { key } = req.body;
    await runTransaction(async data => {
      const i = data.instructors.find(x => x.id === req.params.id);
      if (i) {
        if (i.restSlots.includes(key)) i.restSlots = i.restSlots.filter(k => k !== key);
        else i.restSlots.push(key);
      }
    }, 'TOGGLE_REST', `inst=${req.params.id} key=${key}`);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/custom-leads', async (req, res) => {
  try {
    const lead = req.body;
    await runTransaction(async data => { data.customLeads.unshift(lead); }, 'CREATE_LEAD', `lead=${lead.id}`);
    res.json({ ok: true, lead });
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
    await runTransaction(async data => {
      const o = data.orders.find(x => x.id === req.params.id);
      if (o) { o.instructorId = instructorId; o.instructorConfirmed = true; }
    }, 'REASSIGN_INSTRUCTOR', `order=${req.params.id} to=${instructorId}`);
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
    const course = req.body;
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
    const patch = req.body;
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
