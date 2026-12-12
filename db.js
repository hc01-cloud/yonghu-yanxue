const { Pool } = require('pg');

let pool = null;
let usingPostgres = false;
let memStore = null;
let initPromise = null;

function createShangpaiCastleCourse() {
  return {
    id: 'C012', venueId: 'V001', village: '凤咀村', status: 'active',
    title: '上排古堡·古建观察与文物保护研学课',
    teachingSite: '惠阳区永湖镇凤咀村上排古堡（开放区域）',
    summary: '以上排古堡这一始建于明代的在册古建筑为观察对象，在外围及开放区域研习石砌墙体、门楼形制与乡土防御建筑特征。',
    theme: '非遗人文', grades: ['小学中年级', '小学高年级', '初中'], format: '半日课',
    duration: '2.5 小时（半日）', allowedSlots: ['morning', 'afternoon'], openDates: null,
    minGroup: 10, maxCapacity: 25, studentPrice: 168, adultPrice: 88, sales: 0, imgKey: 'shangpai-castle',
    objectives: ['了解上排古堡的明代建造背景及其作为乡土防御建筑实物资料的价值', '从外围及开放区域观察石砌墙体、门楼与空间组织，学习基础古建记录方法', '通过建筑速写与保护议题讨论，形成尊重文物本体和文明参访的意识'],
    itinerary: [
      { time: '第一环节', desc: '凤咀村集合，开展上排古堡历史背景、文物价值与文明参访规范导入' },
      { time: '第二环节', desc: '沿外围及开放区域观察古堡石砌墙体、门楼形制与空间关系，记录材料和构造特征' },
      { time: '第三环节', desc: '完成建筑细部速写与防御空间功能推演，比较防御需求与乡土生活之间的关系' },
      { time: '第四环节', desc: '围绕古建筑活化利用与文物保护边界开展小组讨论，形成保护建议卡并分享成果' }
    ],
    feeIncluded: '古建研学导师授课费、研学记录单与速写材料、平台统一意外险',
    feeExcluded: '往返凤咀村交通费用、现场未列明的参观费用及个人额外消费'
  };
}

function createDefaultCourses() {
  return [
    createShangpaiCastleCourse(),
    {
      id: 'C011', venueId: 'V001', village: '凤咀村', status: 'active',
      title: '开元堂寻根·姓氏文化、客家民俗与传统客家建筑结构研学课',
      summary: '走进清康熙年间开元堂客家围屋，系统研习姓氏堂号文化、客家传统民俗及传统客家建筑营造结构。',
      theme: '非遗人文', grades: ['小学中年级', '小学高年级', '初中', '高中', '亲子'], format: '半日课',
      duration: '2.5 小时（半日）', allowedSlots: ['morning', 'afternoon'],
      minGroup: 10, maxCapacity: 30, studentPrice: 178, adultPrice: 88, sales: 176, imgKey: 'kaiyuantang',
      objectives: ['精要溯源永湖客家宗族迁徙脉络，解读开元堂姓氏堂号、家训与楹联文化内涵', '在互动情境中认知客家传统节庆民俗与礼仪规制', '实地测绘并解析传统客家围屋三堂两横布局、天井采光通风、夯土青砖墙体及泮池构造'],
      itinerary: [
        { time: '09:00-09:20', desc: '开元堂正门集结导入：精讲客家宗族迁徙脉络，完成姓氏堂号与家训楹联研读' },
        { time: '09:20-10:10', desc: '传统客家建筑结构实地测绘：分组探查三堂两横中轴、天井通风排水、夯土青砖与泮池防御构造' },
        { time: '10:10-11:05', desc: '客家民俗情境互动与传统围屋木构模型动手拼装实践' },
        { time: '11:05-11:30', desc: '提交《开元堂姓氏与客家建筑研学单》，小组简报与导师讲评' }
      ],
      feeIncluded: '客家文化与古建导师授课费、研学探究手册、传统建筑结构模型材料包及平台统一意外险',
      feeExcluded: '往返凤咀村交通费用及个人额外消费'
    },
    {
      id: 'C001', venueId: 'V001', village: '凤咀村', status: 'active',
      title: '麒麟舞与惠阳皆歌·岭南非遗传承体验课',
      summary: '由非遗传承人亲授麒麟彩绘、基础步法与惠阳皆歌传唱，在实践中体悟客家民俗文化底蕴。',
      theme: '非遗人文', grades: ['小学低年级', '小学中年级', '小学高年级', '亲子'], format: '半日课',
      duration: '2.5 小时（半日）', allowedSlots: ['morning', 'afternoon'],
      minGroup: 10, maxCapacity: 30, studentPrice: 168, adultPrice: 88, sales: 146, imgKey: 'fengju',
      objectives: ['了解惠阳麒麟舞与客家皆歌的历史渊源及民俗礼仪', '掌握基础麒麟步法与皆歌节拍，完成小组汇报展演', '增强对本土非物质文化遗产的认同感与保护意识'],
      itinerary: [
        { time: '09:00-09:15', desc: '凤仪广场开营导入：非遗传承人现场展演并简述麒麟文化渊源' },
        { time: '09:15-10:05', desc: '麒麟头传统构造拆解与非遗彩绘手作实践' },
        { time: '10:05-11:00', desc: '鼓点律动训练、基础步法分组演练及惠阳皆歌学唱' },
        { time: '11:00-11:30', desc: '小组汇报展演、研学记录单核验及合影留念' }
      ],
      feeIncluded: '非遗导师授课费、彩绘材料包、凤鸣驿站特色饮品一份、研学手册及平台统一意外险',
      feeExcluded: '往返凤咀村交通费用及个人额外消费'
    },
    {
      id: 'C002', venueId: 'V001', village: '凤咀村', status: 'active',
      title: '凤之翼小火车巡游与乡村大锅饭劳动课',
      summary: '乘坐观光小火车观察田园农作景观，亲历食材采摘与乡村大锅饭协作烹饪，践行劳动教育。',
      theme: '农耕实践', grades: ['小学低年级', '小学中年级', '亲子'], format: '亲子活动',
      duration: '3 小时（半日）', allowedSlots: ['morning', 'afternoon'],
      minGroup: 8, maxCapacity: 32, studentPrice: 158, adultPrice: 118, sales: 192, imgKey: 'fengju',
      objectives: ['乘观光小火车实地观察永湖田园肌理与当季农作物分布', '参与新鲜时蔬采摘、食材清洗及乡村大锅饭协作烹饪', '深化珍惜粮食与尊重劳动的价值观教育'],
      itinerary: [
        { time: '09:00-09:30', desc: '搭乘凤之翼观光小火车巡游稻田，完成沿途农作物观察记录' },
        { time: '09:30-10:10', desc: '走进种植菜园与农产品点位，按任务清单采摘当季时蔬' },
        { time: '10:10-11:20', desc: '亲子协作清洗切配，在农技导师指导下烹制乡村大锅饭' },
        { time: '11:20-12:00', desc: '共享劳动午餐并开展珍惜粮食主题交流总结' }
      ],
      feeIncluded: '观光小火车体验票、大锅饭全套食材与灶具、导师指导费及平台统一意外险',
      feeExcluded: '往返交通费用及农产品自愿采购费用'
    },
    {
      id: 'C003', venueId: 'V002', village: '大坑村', status: 'active',
      title: '大坑水库湿地生态观察与水质科考实践课',
      summary: '结合环湖湿地实地采样、水质理化检测与净水装置制作，培养学生科学探究与生态保护意识。',
      theme: '自然生态', grades: ['小学中年级', '小学高年级', '初中', '高中'], format: '一日研学',
      duration: '5.5 小时（全天，含午休）', allowedSlots: ['fullday'],
      minGroup: 12, maxCapacity: 35, studentPrice: 248, adultPrice: 128, sales: 118, imgKey: 'dakeng',
      objectives: ['学习使用便携水质检测工具测定水体酸碱度与溶解氧指标', '辨识大坑水库周边常见湿地植物与鸟类特征', '合作完成《大坑水库生态保护调研记录》'],
      itinerary: [
        { time: '09:00-09:20', desc: '生态导入与规范培训：明确水源保护区规则及采样工具使用方法' },
        { time: '09:20-11:15', desc: '环湖湿地定点科考：分组望远镜观鸟与多点位水质指标实测' },
        { time: '11:30-13:00', desc: '营地营养简餐与午间自然笔记整理' },
        { time: '13:00-14:45', desc: '水质数据比对分析与简易物理净水装置制作及过滤实测' },
        { time: '14:45-15:30', desc: '小组调研成果汇报、导师点评及结营总结' }
      ],
      feeIncluded: '水质检测实验教具借用、望远镜使用、营地午餐、导师授课费及平台统一意外险',
      feeExcluded: '往返大坑村交通费用'
    },
    {
      id: 'C004', venueId: 'V002', village: '大坑村', status: 'active',
      title: '大坑环湖绿道生态徒步与山顶营地拓展营',
      summary: '开展环湖绿道精选路段生态徒步、山顶营地帐篷搭建及无痕山林实践，锤炼团队协作与独立能力。',
      theme: '户外拓展', grades: ['小学高年级', '初中', '高中', '亲子'], format: '多日营',
      duration: '2 天 1 夜（多日营）', allowedSlots: ['fullday'],
      minGroup: 10, maxCapacity: 24, studentPrice: 528, adultPrice: 348, sales: 74, imgKey: 'dakeng',
      objectives: ['掌握户外徒步编队规范、体能分配节奏与沿途生态观察方法', '独立完成户外帐篷搭建、基础绳结应用与无痕山林环保实践', '在团队协作任务与夜间星空观测中提升抗挫力与集体意识'],
      itinerary: [
        { time: '第一日 09:00-11:45', desc: '安全热身与编队分工，完成环湖绿道 5 公里精选段生态徒步与植物打卡' },
        { time: '第一日 14:00-17:00', desc: '抵达山顶营地，学习实用户外绳结并分组协作搭建露营帐篷' },
        { time: '第一日 19:00-21:00', desc: '营地分享交流、天文望远镜星空观测与夜间自然听音' },
        { time: '第二日 08:30-11:30', desc: '晨间山脊轻徒步、无痕山林拔营整理与结营总结' }
      ],
      feeIncluded: '徒步手杖与任务物料、山顶露营帐篷及睡袋、营期餐饮、专业指导师与统一意外险',
      feeExcluded: '往返交通费用及个人洗漱用品'
    },
    {
      id: 'C005', venueId: 'V003', village: '彩一村', status: 'active',
      title: '莲合万象·白莲水生植物科学探究课',
      summary: '走进白莲种植基地，通过荷叶疏水实验与显微结构观察，系统学习水生植物生长奥秘。',
      theme: '自然生态', grades: ['小学低年级', '小学中年级', '小学高年级', '亲子'], format: '半日课',
      duration: '2.5 小时（半日）', allowedSlots: ['morning', 'afternoon'],
      minGroup: 8, maxCapacity: 30, studentPrice: 148, adultPrice: 78, sales: 134, imgKey: 'caiyi',
      objectives: ['通过科学实验与显微观察，理解荷叶自洁效应与莲藕通气组织结构', '掌握水生植物与陆生植物的主要形态差异', '独立完成一份植物叶脉标本制作与观察记录'],
      itinerary: [
        { time: '09:00-09:15', desc: '莲合万象园栈道简短导赏，提出白莲生长周期探究问题' },
        { time: '09:15-10:15', desc: '科学探究实操：荷叶疏水性测试与莲茎横截面显微观察' },
        { time: '10:15-11:05', desc: '植物叶脉标本制作与科普观察图谱填写' },
        { time: '11:05-11:30', desc: '小组探究成果展示与教师点评总结' }
      ],
      feeIncluded: '园区实践准入、显微教具与标本耗材、研学任务单、导师费及平台统一意外险',
      feeExcluded: '往返彩一村交通费用'
    },
    {
      id: 'C006', venueId: 'V003', village: '彩一村', status: 'active',
      title: '荷塘清韵·传统莲茶炒制与农事手作课',
      summary: '亲历采摘鲜叶、手工杀青、低温烘焙与礼罐封装全过程，体悟岭南传统制茶与农事美学。',
      theme: '非遗人文', grades: ['小学中年级', '小学高年级', '亲子'], format: '亲子活动',
      duration: '2.5 小时（半日）', allowedSlots: ['morning', 'afternoon'],
      minGroup: 8, maxCapacity: 28, studentPrice: 178, adultPrice: 108, sales: 162, imgKey: 'caiyi',
      objectives: ['系统了解岭南花茶与莲叶茶的传统加工工艺流程', '在导师示范下完成采摘、清洗、炒青与封装全环节实践', '通过传统茶席礼仪习练，培养专注力与中华礼仪素养'],
      itinerary: [
        { time: '14:00-14:25', desc: '白莲基地现场辨识并采摘鲜嫩荷叶' },
        { time: '14:25-15:30', desc: '传统茶亭制茶工坊：实操清洗切丝、手工杀青、揉捻与低温烘焙' },
        { time: '15:30-16:10', desc: '亲子茶席奉茶礼仪习练与手作莲茶礼罐封装' },
        { time: '16:10-16:30', desc: '品茗心得交流与合影留念' }
      ],
      feeIncluded: '莲茶手作全套耗材、成品礼罐一份、茶点品鉴、导师费及平台统一意外险',
      feeExcluded: '往返彩一村交通费用'
    },
    {
      id: 'C007', venueId: 'V004', village: '彩二村', status: 'active',
      title: '彩二乡野协作·阳光草坪户外拓展实践课',
      summary: '依托彩二村特色乡村院落与阳光草坪拓展区，开展定向寻访、体能协作与团队沟通实践课程。',
      theme: '户外拓展', grades: ['小学低年级', '小学中年级', '小学高年级', '亲子'], format: '一日研学',
      duration: '5.5 小时（全天，含午休）', allowedSlots: ['fullday'],
      minGroup: 10, maxCapacity: 26, studentPrice: 218, adultPrice: 118, sales: 142, imgKey: 'caier',
      objectives: ['通过乡村定向识图与分组协作任务锻炼体能与空间观察力', '在草坪团队挑战项目中提升分工配合与有效沟通能力', '建立户外活动安全规范意识与集体荣誉感'],
      itinerary: [
        { time: '09:00-09:25', desc: '特色院落集结破冰，简明讲解户外安全规范与定向地图识读' },
        { time: '09:25-11:30', desc: '乡村定向协作任务：分组完成村落点位打卡与团队解谜挑战' },
        { time: '11:45-13:15', desc: '特色乡村院落简餐与午间休整' },
        { time: '13:15-15:00', desc: '阳光草坪团队拓展项目（协作运送、信任接力、障碍突破）' },
        { time: '15:00-15:30', desc: '团队复盘总结与结营表彰' }
      ],
      feeIncluded: '草坪拓展教具与定向任务物料、院落午餐、指导师费及平台统一意外险',
      feeExcluded: '往返彩二村交通费用'
    },
    {
      id: 'C008', venueId: 'V004', village: '彩二村', status: 'active',
      title: '彩二院落·岭南传统手工艺与乡土美学课程',
      summary: '深入彩二特色乡村院落与传统手工艺点位，研习岭南民居营造智慧并亲手制作传统竹编或草木染作品。',
      theme: '非遗人文', grades: ['小学中年级', '小学高年级', '初中', '亲子'], format: '半日课',
      duration: '2.5 小时（半日）', allowedSlots: ['morning', 'afternoon'],
      minGroup: 8, maxCapacity: 25, studentPrice: 158, adultPrice: 88, sales: 96, imgKey: 'caier',
      objectives: ['观察岭南乡村院落的青砖灰瓦构造与通风采光营造智慧', '掌握传统竹编或天然草木染的核心手工技法', '独立完成一件兼具实用性与乡土美学的手工艺作品'],
      itinerary: [
        { time: '09:00-09:20', desc: '彩二特色乡村院落导赏：精讲岭南青砖灰瓦与通风采光构造特点' },
        { time: '09:20-11:00', desc: '传统手工艺实操：在手艺人指导下独立完成竹编或草木染制作' },
        { time: '11:00-11:30', desc: '作品陈列互评、创作分享及成品封装带回' }
      ],
      feeIncluded: '传统手工艺全套材料与工具、院落茶点、导师授课费及平台统一意外险',
      feeExcluded: '往返彩二村交通费用'
    },
    {
      id: 'C009', venueId: 'V005', village: '吊沥村', status: 'active',
      title: '吊沥水田农耕劳作与乡土农业实践课',
      summary: '走进吊沥村传统农田，亲身参与水田慈菇采挖劳作与农事科普实验，深入体悟岭南农耕智慧。',
      theme: '农耕实践', grades: ['小学低年级', '小学中年级', '小学高年级', '初中'], format: '一日研学',
      duration: '5.5 小时（全天，含午休）', allowedSlots: ['fullday'],
      minGroup: 12, maxCapacity: 36, studentPrice: 218, adultPrice: 108, sales: 184, imgKey: 'diaoli',
      objectives: ['走进传统农田现场，了解永湖特色水生作物慈菇的生长周期与栽培特点', '规范穿戴农事护具下田，亲身体验水田农耕劳作与传统农具使用', '品尝地道农家餐食，树牢粮食安全与劳动光荣意识'],
      itinerary: [
        { time: '09:00-09:20', desc: '田间导入：农技导师精讲水田耕作要点与下田安全规范' },
        { time: '09:20-11:20', desc: '穿戴水鞋与手套下田，分组开展水田慈菇采挖与农具实操' },
        { time: '11:30-13:15', desc: '清洗换装、品尝永湖农家午餐并午间休整' },
        { time: '13:15-14:45', desc: '慈菇淀粉提取科普实验与农事观察记录整理' },
        { time: '14:45-15:30', desc: '农耕实践复盘并分发亲手采挖的新鲜慈菇伴手礼' }
      ],
      feeIncluded: '水鞋与劳作手套借用、农家午餐、采挖慈菇伴手礼一份、导师费及平台统一意外险',
      feeExcluded: '往返吊沥村交通费用及自备替换衣物'
    },
    {
      id: 'C010', venueId: 'V005', village: '吊沥村', status: 'active',
      title: '永湖五村全域联动·乡土调研与农耕实践营',
      summary: '横跨永湖五村典型点位，融合农田调研、水生生态采样与乡村微改造模型共创，开展项目式学习。',
      theme: '农耕实践', grades: ['小学高年级', '初中', '高中'], format: '多日营',
      duration: '2 天 1 夜（五村联动）', allowedSlots: ['fullday'],
      minGroup: 15, maxCapacity: 30, studentPrice: 598, adultPrice: 358, sales: 89, imgKey: 'diaoli',
      objectives: ['联动走访永湖五村，全面认识新时代乡村振兴与生态文旅融合实践', '完成吊沥农田记录、彩一莲塘采样与彩二院落空间测绘任务', '通过项目式学习（PBL）提升实地调研、协作建模与公开汇报能力'],
      itinerary: [
        { time: '第一日 09:00-11:45', desc: '凤咀村开元堂开营授旗与古建简访，随后赴吊沥村开展水田农耕实地调研' },
        { time: '第一日 14:00-17:00', desc: '彩一村莲合万象园水生植物采样及彩二村特色院落空间测绘' },
        { time: '第一日 19:00-20:45', desc: '大坑村营地小组研讨，整合绘制《永湖五村乡土观察图谱》' },
        { time: '第二日 08:30-11:30', desc: '乡村微改造沙盘搭建、课题成果汇报答辩与结营总结' }
      ],
      feeIncluded: '五村间短驳接驳车、营地住宿与餐饮、调研手册及建模教具、双导师费与统一意外险',
      feeExcluded: '出发地往返永湖镇大交通费用'
    }
  ];
}

function createDefaultSeed() {
  return {
    courses: createDefaultCourses(),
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
        name: '陈师傅（非遗传承人·示例）', initial: '陈', color: 'bg-[#7A352C]',
        category: '非遗传承人', themes: ['非遗人文'],
        certNo: 'GD-FY-2021-0842', phone: '13800139001',
        bio: '从事惠阳麒麟舞与客家皆歌传承工作十八年，擅长将传统礼仪、鼓点节拍与中小学互动实践有机融合，累计授课逾百场。',
        boundCourses: ['C011', 'C001', 'C008'],
        restSlots: ['2026-12-19_afternoon']
      },
      {
        id: 'I002', status: 'approved', showCertNo: true,
        name: '林导师（教学指导师·示例）', initial: '林', color: 'bg-[#2B4C7E]',
        category: '教学指导师', themes: ['自然生态', '农耕实践'],
        certNo: 'YX-JS-2023-1105', phone: '13800139002',
        bio: '持有研学旅行指导师资格证书，具备植物学专业背景，主讲大坑水库湿地生态观察及彩一村白莲水生植物科普课程。',
        boundCourses: ['C003', 'C005', 'C010'],
        restSlots: []
      },
      {
        id: 'I003', status: 'approved', showCertNo: false,
        name: '周教练（活动指导师·示例）', initial: '周', color: 'bg-[#8C6812]',
        category: '活动指导师', themes: ['户外拓展', '自然生态'],
        certNo: 'HW-AQ-2022-0391', phone: '13800139003',
        bio: '持有红十字救护员证及户外运动指导资质，负责大坑环湖绿道徒步安全领队、山顶营地露营教学及彩二阳光草坪户外团队拓展。',
        boundCourses: ['C004', 'C007'],
        restSlots: ['2026-12-13_morning']
      },
      {
        id: 'I004', status: 'approved', showCertNo: true,
        name: '黄农技师（农技导师·示例）', initial: '黄', color: 'bg-[#334155]',
        category: '农技导师', themes: ['农耕实践'],
        certNo: 'NJ-YH-2020-0118', phone: '13800139004',
        bio: '永湖本地资深农业技术推广人员，熟悉慈菇生长周期及传统稻作农事，长期指导中小学生开展农田劳作与乡村美食实践。',
        boundCourses: ['C002', 'C009', 'C010'],
        restSlots: []
      },
      {
        id: 'I005', status: 'approved', showCertNo: true,
        name: '叶老师（教学指导师·示例）', initial: '叶', color: 'bg-[#475569]',
        category: '教学指导师', themes: ['非遗人文', '自然生态'],
        certNo: 'YX-CY-2024-0520', phone: '13800139005',
        bio: '长期从事传统茶艺与乡土手工艺课程研发，主讲彩一村传统莲茶炒制、彩二村岭南手工艺及亲子美学实践课程。',
        boundCourses: ['C011', 'C005', 'C006', 'C008'],
        restSlots: []
      },
      {
        id: 'I006', status: 'approved', showCertNo: false,
        name: '吴指导师（活动指导师·示例）', initial: '吴', color: 'bg-[#14213D]',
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

async function initDatabase() {
  if (initPromise) return initPromise;
  initPromise = _doInitDatabase().catch(err => {
    initPromise = null;
    throw err;
  });
  return initPromise;
}

async function _doInitDatabase() {
  const connStr = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  const isProduction = process.env.NODE_ENV === 'production' || process.env.VERCEL === '1';
  if (!connStr) {
    if (isProduction) {
      throw new Error('生产环境必须配置 DATABASE_URL 或 POSTGRES_URL，禁止回退至内存存储');
    }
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
    ssl: useSSL ? { rejectUnauthorized: process.env.DATABASE_SSL_REJECT_UNAUTHORIZED !== 'false' } : false,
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

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      'INSERT INTO app_state (key, payload) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING',
      ['main', JSON.stringify(createDefaultSeed())]
    );

    const res = await client.query('SELECT payload FROM app_state WHERE key = $1 FOR UPDATE', ['main']);
    const upgraded = res.rows[0].payload;
    let shouldPersistUpgrade = false;

    if (!Array.isArray(upgraded.courses)) {
      // Seamless migration for existing Neon DBs created before courses were persisted.
      upgraded.courses = createDefaultCourses();
      shouldPersistUpgrade = true;
    } else {
      const shangpai = upgraded.courses.find((course) => course && course.id === 'C012');
      if (!shangpai) {
        // Append only the missing canonical course. Existing course edits, orders and leads remain untouched.
        upgraded.courses.push(createShangpaiCastleCourse());
        shouldPersistUpgrade = true;
      } else if (Array.isArray(shangpai.openDates) && shangpai.openDates.length === 0) {
        // Open rolling dates for Shangpai Castle course if previously initialized with empty openDates.
        shangpai.openDates = null;
        shouldPersistUpgrade = true;
      }
    }

    if (shouldPersistUpgrade) {
      await client.query(
        'UPDATE app_state SET payload = $1, updated_at = NOW() WHERE key = $2',
        [JSON.stringify(upgraded), 'main']
      );
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  usingPostgres = true;
}

async function loadData() {
  if (!usingPostgres) return memStore;
  const res = await pool.query('SELECT payload FROM app_state WHERE key = $1', ['main']);
  return res.rows[0].payload;
}

async function getAuditLogs(limit = 30) {
  if (!usingPostgres) return [];
  const res = await pool.query('SELECT id, action, detail, created_at FROM audit_logs ORDER BY id DESC LIMIT $1', [limit]);
  return res.rows;
}

async function runTransaction(mutatorFn, auditAction = null, auditDetail = '') {
  if (!usingPostgres) {
    return await mutatorFn(memStore);
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const res = await client.query('SELECT payload FROM app_state WHERE key = $1 FOR UPDATE', ['main']);
    const data = res.rows[0].payload;
    const beforeJson = JSON.stringify(data);
    const result = await mutatorFn(data);
    const afterJson = JSON.stringify(data);
    if (afterJson !== beforeJson) {
      await client.query('UPDATE app_state SET payload = $1, updated_at = NOW() WHERE key = $2', [afterJson, 'main']);
    }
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
  getAuditLogs,
  runTransaction,
  isPostgres: () => usingPostgres
};
