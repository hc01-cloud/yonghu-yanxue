const { Pool } = require('pg');

let pool = null;
let usingPostgres = false;

// In-memory fallback store if DATABASE_URL is not yet attached on Zeabur
let memStore = null;

function createDefaultSeed() {
  return {
    venues: [
      {
        id: 'V001', status: 'approved',
        name: '凤咀村·凤之翼非遗文旅研学基地',
        type: '基地', village: '凤咀村',
        address: '惠阳区永湖镇凤咀村凤仪广场旁',
        contact: '基地值班负责人（示例）', phone: '13800138001',
        certInfo: '惠阳研学示范基地备案号 YH-2026-01',
        capacity: 200,
        grades: ['小学低年级', '小学中年级', '小学高年级', '亲子'],
        facilities: ['开元堂客家围屋', '观光小火车站台', '非遗展演厅', '乡村大锅饭灶台', '凤鸣驿站休憩区', '大巴停车场'],
        intro: '永湖五村研学核心门户基地，整合清康熙年间开元堂围屋、凤之翼观光小火车、凤鸣驿站及非遗传习空间，适用于姓氏与客家建筑研学、非遗体验及乡村美食劳动课程。'
      },
      {
        id: 'V002', status: 'approved',
        name: '大坑村·环湖绿道与山顶自然营地',
        type: '营地', village: '大坑村',
        address: '惠阳区永湖镇大坑水库环湖绿道入口',
        contact: '营地安全负责人（示例）', phone: '13800138002',
        certInfo: '户外营地安全运营备案 YH-2026-02',
        capacity: 120,
        grades: ['小学中年级', '小学高年级', '初中', '高中', '亲子'],
        facilities: ['13.14 公里环湖绿道', '山顶自然露营草坪', '水质生态观察点', '徒步安全补给站', '观景木平台', '遮雨教学天幕'],
        intro: '依托大坑水库水域生态与 13.14 公里环湖绿道建设的自然生态与户外拓展营地，配备便携生态观察教具及规范化山顶露营设施。'
      },
      {
        id: 'V003', status: 'approved',
        name: '彩一村·莲合万象园白莲科普基地',
        type: '景区', village: '彩一村',
        address: '惠阳区永湖镇彩一村莲合万象园内',
        contact: '园区科普负责人（示例）', phone: '13800138003',
        certInfo: '科普教育实践基地认证 YH-2026-03',
        capacity: 150,
        grades: ['小学低年级', '小学中年级', '小学高年级', '初中', '亲子'],
        facilities: ['白莲种植示范塘', '亲水木栈道', '传统莲茶手作亭', '植物标本观察室', '遮阳休憩连廊'],
        intro: '以岭南特色白莲种植基地为核心，串联荷塘观景栈道与传统茶亭，面向中小学生开展水生植物科普、莲茶炒制与农事手作课程。'
      },
      {
        id: 'V004', status: 'approved',
        name: '彩二村·特色乡村院落与传统手作基地',
        type: '营地', village: '彩二村',
        address: '惠阳区永湖镇彩二村特色乡村院落片区',
        contact: '院落运营负责人（示例）', phone: '13800138004',
        certInfo: '户外拓展与文旅安全备案 YH-2026-04',
        capacity: 100,
        grades: ['小学低年级', '小学中年级', '小学高年级', '初中', '亲子'],
        facilities: ['阳光草坪拓展区', '特色乡村院落', '传统手工艺工坊', '家长休憩庭院', '应急救护点'],
        intro: '融汇岭南传统手工艺体验与户外团队拓展功能，配备修缮完好的特色乡村院落、传统手作工坊及开阔草坪活动区，适宜开展手作实践与集体协作课程。'
      },
      {
        id: 'V005', status: 'approved',
        name: '吊沥村·传统水田农耕实践基地',
        type: '基地', village: '吊沥村',
        address: '惠阳区永湖镇吊沥村传统农田实践片区',
        contact: '农耕基地负责人（示例）', phone: '13800138005',
        certInfo: '中小学劳动教育实践基地 YH-2026-05',
        capacity: 120,
        grades: ['小学低年级', '小学中年级', '小学高年级', '初中', '高中', '亲子'],
        facilities: ['传统水田实践区', '农事科普田间课堂', '农具清洗池与更衣室', '乡土文化讲堂', '大巴停靠点'],
        intro: '依托吊沥村连片传统农田与水田实践地块，引导学生亲历农耕劳作与农事科普实验，在真实劳动场景中体悟岭南农耕文化。'
      },
      {
        id: 'V006', status: 'pending',
        name: '凤咀村·凤鸣乡土美育工坊（待审核示例）',
        type: '机构', village: '凤咀村',
        address: '惠阳区永湖镇凤咀村老祠堂西侧 18 号',
        contact: '申请联系人（示例）', phone: '13922223333',
        certInfo: '营业执照及消防备案已提交（待平台核验）',
        capacity: 60,
        grades: ['小学低年级', '小学中年级', '亲子'],
        facilities: ['植物拓染工坊', '乡土绘本阅览区', '户外写生院落'],
        intro: '专注岭南乡土写生与植物拓染美育课程，依据平台规则，须经运营审核通过后方可在前台展示。'
      }
    ],
    instructors: [
      {
        id: 'I001', status: 'approved', showCertNo: true,
        name: '陈师傅（非遗传承人·示例）', initial: '陈', color: 'bg-[#C86442]',
        category: '非遗传承人', themes: ['非遗人文'],
        certNo: 'GD-FY-2021-0842', phone: '13800139001',
        bio: '从事惠阳麒麟舞与客家皆歌传承工作十八年，擅长将传统礼仪、鼓点节拍与中小学互动实践有机融合，累计授课逾百场。',
        boundCourses: ['C011', 'C001', 'C008'],
        restSlots: ['2026-12-19_afternoon']
      },
      {
        id: 'I002', status: 'approved', showCertNo: true,
        name: '林导师（教学指导师·示例）', initial: '林', color: 'bg-[#3D6B59]',
        category: '教学指导师', themes: ['自然生态', '农耕实践'],
        certNo: 'YX-JS-2023-1105', phone: '13800139002',
        bio: '持有研学旅行指导师资格证书，具备植物学专业背景，主讲大坑水库湿地生态观察及彩一村白莲水生植物科普课程。',
        boundCourses: ['C003', 'C005', 'C010'],
        restSlots: []
      },
      {
        id: 'I003', status: 'approved', showCertNo: false,
        name: '周教练（活动指导师·示例）', initial: '周', color: 'bg-[#B88943]',
        category: '活动指导师', themes: ['户外拓展', '自然生态'],
        certNo: 'HW-AQ-2022-0391', phone: '13800139003',
        bio: '持有红十字救护员证及户外运动指导资质，负责大坑环湖绿道徒步安全领队、山顶营地露营教学及彩二阳光草坪户外团队拓展。',
        boundCourses: ['C004', 'C007'],
        restSlots: ['2026-12-13_morning']
      },
      {
        id: 'I004', status: 'approved', showCertNo: true,
        name: '黄农技师（农技导师·示例）', initial: '黄', color: 'bg-[#4A6B49]',
        category: '农技导师', themes: ['农耕实践'],
        certNo: 'NJ-YH-2020-0118', phone: '13800139004',
        bio: '永湖本地资深农业技术推广人员，熟悉慈菇生长周期及传统稻作农事，长期指导中小学生开展农田劳作与乡村美食实践。',
        boundCourses: ['C002', 'C009', 'C010'],
        restSlots: []
      },
      {
        id: 'I005', status: 'approved', showCertNo: true,
        name: '叶老师（教学指导师·示例）', initial: '叶', color: 'bg-[#5C6F68]',
        category: '教学指导师', themes: ['非遗人文', '自然生态'],
        certNo: 'YX-CY-2024-0520', phone: '13800139005',
        bio: '长期从事传统茶艺与乡土手工艺课程研发，主讲彩一村传统莲茶炒制、彩二村岭南手工艺及亲子美学实践课程。',
        boundCourses: ['C011', 'C005', 'C006', 'C008'],
        restSlots: []
      },
      {
        id: 'I006', status: 'approved', showCertNo: false,
        name: '吴指导师（活动指导师·示例）', initial: '吴', color: 'bg-[#1E2F26]',
        category: '活动指导师', themes: ['农耕实践', '户外拓展', '非遗人文'],
        certNo: 'YX-HD-2024-0612', phone: '13800139006',
        bio: '拥有六年中小学多日研学营地统筹管理经验，擅长五村跨区域联动课程组织、安全秩序管控及结营复盘引导。',
        boundCourses: ['C001', 'C002', 'C004', 'C007', 'C009', 'C010'],
        restSlots: []
      },
      {
        id: 'I007', status: 'pending', showCertNo: false,
        name: '张老师（待审核讲师·示例）', initial: '张', color: 'bg-slate-600',
        category: '教学指导师', themes: ['自然生态'],
        certNo: 'YX-PENDING-9901', phone: '13988887777',
        bio: '中学地理学科背景，专注流域水文观察与乡村空间微改造课题研发（须经平台审核通过后在前台展示）。',
        boundCourses: ['C003', 'C009'],
        restSlots: []
      }
    ],
    orders: [
      {
        id: 'YH2026120101', courseId: 'C001', date: '2026-12-12', slot: 'morning',
        orderType: 'family', studentCount: 2, adultCount: 2, totalPrice: 512,
        instructorId: 'I001', instructorAssignType: 'specified', instructorConfirmed: true,
        contactName: '林女士', contactPhone: '13824685120', schoolClass: '惠阳实验小学三年级2班',
        studentName: '林乐乐、林悦悦', studentGrade: '小学中年级', guardianPhone: '13824685120',
        status: 'paid', verifyCode: '84920317', createdAt: '2026-12-03 10:15', lockExpiresAt: null
      },
      {
        id: 'YH2026120202', courseId: 'C003', date: '2026-12-12', slot: 'fullday',
        orderType: 'group', studentCount: 18, adultCount: 2, totalPrice: 4720,
        instructorId: 'I002', instructorAssignType: 'platform', instructorConfirmed: false,
        contactName: '陈老师（带队）', contactPhone: '13928317745', schoolClass: '惠阳一中初一(4)班',
        studentName: '团体订单（开课前补交名单）', studentGrade: '初中', guardianPhone: '13928317745',
        status: 'paid', verifyCode: '60319482', createdAt: '2026-12-03 14:20', lockExpiresAt: null
      },
      {
        id: 'YH2026120303', courseId: 'C009', date: '2026-12-13', slot: 'fullday',
        orderType: 'family', studentCount: 1, adultCount: 1, totalPrice: 326,
        instructorId: 'I004', instructorAssignType: 'specified', instructorConfirmed: true,
        contactName: '张先生', contactPhone: '13691024489', schoolClass: '',
        studentName: '张明轩', studentGrade: '小学低年级', guardianPhone: '13691024489',
        status: 'completed', verifyCode: '51728390', createdAt: '2026-12-02 09:40', lockExpiresAt: null
      }
    ],
    customLeads: [
      {
        id: 'DZ20261201', clientType: '学校/年级研学',
        venueName: '吊沥村·传统水田农耕实践基地',
        themes: ['农耕实践', '非遗人文'], date: '2026-12-18', days: '1天',
        studentCount: 120, leaderCount: 8, budget: '200-300元/人',
        contactName: '王主任', phone: '13711229988',
        note: '拟串联吊沥农耕体验与凤咀非遗麒麟舞展演，需协调大巴停放及统一投保事宜。',
        status: '沟通中',
        followUpNote: '已核实 12 月 18 日场地档期，正在核算双村接驳与课程排期方案。',
        createdAt: '2026-12-03 11:05'
      }
    ]
  };
}

let initPromise = null;

async function initDatabase() {
  if (initPromise) return initPromise;
  initPromise = _doInitDatabase();
  return initPromise;
}

async function _doInitDatabase() {
  const connStr = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!connStr) {
    console.log('[DB] 未检测到 DATABASE_URL，当前以临时内存模式运行（在 Vercel Storage 添加 Neon PostgreSQL 后自动启用永久存储）');
    memStore = createDefaultSeed();
    usingPostgres = false;
    return;
  }

  const useSSL = process.env.DATABASE_SSL === 'true' ||
                 Boolean(process.env.VERCEL) ||
                 connStr.includes('neon.tech') ||
                 connStr.includes('sslmode=require');

  pool = new Pool({
    connectionString: connStr,
    ssl: useSSL ? { rejectUnauthorized: false } : false,
    max: 5
  });

  await pool.query(`
    CREATE TABLE IF NOT EXISTS app_state (
      key TEXT PRIMARY KEY,
      payload JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS audit_logs (
      id SERIAL PRIMARY KEY,
      action TEXT NOT NULL,
      detail TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  const res = await pool.query('SELECT key FROM app_state WHERE key = $1', ['main']);
  if (res.rowCount === 0) {
    await pool.query('INSERT INTO app_state (key, payload) VALUES ($1, $2)', ['main', JSON.stringify(createDefaultSeed())]);
    console.log('[DB] PostgreSQL 初始化成功，已自动写入永湖研学首批试点数据');
  } else {
    console.log('[DB] 已成功连接 PostgreSQL 数据库');
  }
  usingPostgres = true;
}

async function loadData() {
  if (!usingPostgres) return memStore;
  const res = await pool.query('SELECT payload FROM app_state WHERE key = $1', ['main']);
  return res.rows[0].payload;
}

// Atomic transactional update using PostgreSQL SELECT ... FOR UPDATE row lock
async function runTransaction(mutatorFn, auditAction = null, auditDetail = '') {
  if (!usingPostgres) {
    const result = await mutatorFn(memStore);
    return result;
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const res = await client.query('SELECT payload FROM app_state WHERE key = $1 FOR UPDATE', ['main']);
    const data = res.rows[0].payload;
    const result = await mutatorFn(data);
    await client.query('UPDATE app_state SET payload = $1, updated_at = NOW() WHERE key = $2', [JSON.stringify(data), 'main']);
    if (auditAction) {
      await client.query('INSERT INTO audit_logs (action, detail) VALUES ($1, $2)', [auditAction, auditDetail]);
    }
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

module.exports = {
  initDatabase,
  loadData,
  runTransaction,
  isPostgres: () => usingPostgres
};
