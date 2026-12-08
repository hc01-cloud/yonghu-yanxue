const VILLAGES = ['凤咀村', '大坑村', '彩一村', '彩二村', '吊沥村'];
const GRADES = ['小学低年级', '小学中年级', '小学高年级', '初中', '高中', '亲子'];
const TIMES = {
  morning: { label: '上午场', hours: '09:00–12:00' },
  afternoon: { label: '下午场', hours: '14:00–17:00' },
  fullday: { label: '全天场', hours: '09:00–17:00' }
};
const ORDER_STATUS = {
  locked: '待支付', paid: '已支付，待核销', arrived: '已到场',
  completed: '已完成', refunded: '已退款', expired: '预约已失效'
};
const PHOTO_KEYS = new Set(['fengju', 'dakeng', 'caiyi', 'caier', 'diaoli', 'kaiyuantang', 'shangpai-castle']);

function coursePhoto(course) {
  if (course.id === 'C007') return '/assets/caier-outdoor.jpg';
  const url = course.imageUrl || course.img || '';
  if (/^https:\/\//.test(url)) return url;
  return PHOTO_KEYS.has(course.imgKey) ? '/assets/' + course.imgKey + '.jpg' : '';
}

function courses(data) {
  return (data.courses || []).filter(course => !['offline', 'inactive'].includes(course.status))
    .map(course => ({
      ...course, photo: coursePhoto(course),
      grades: Array.isArray(course.grades) ? course.grades : [],
      objectives: Array.isArray(course.objectives) ? course.objectives : [],
      itinerary: Array.isArray(course.itinerary) ? course.itinerary : []
    }));
}

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

function chinaToday() {
  return new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
}

function formatDateLabel(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return date || '';
  const day = new Date(date + 'T00:00:00Z').getUTCDay();
  return `${date}（${WEEKDAYS[day]}）`;
}

function sessions(data, courseId) {
  return (data.sessions || data.courseSessions || [])
    .filter(session => session.courseId === courseId && session.isOpen !== false && session.date >= chinaToday() && TIMES[session.slot])
    .map(session => ({
      ...session, key: session.date + '_' + session.slot, dateLabel: formatDateLabel(session.date),
      label: TIMES[session.slot].label,
      hours: TIMES[session.slot].hours, remaining: Number(session.remainingSeats ?? session.remaining ?? 0)
    }))
    .sort((a, b) => a.date.localeCompare(b.date) || Object.keys(TIMES).indexOf(a.slot) - Object.keys(TIMES).indexOf(b.slot));
}

function overlap(left, right) {
  return left === right || left === 'fullday' || right === 'fullday';
}

function instructorStatus(instructor, date, slot, orders) {
  const rest = (instructor.restSlots || []).some(key => {
    const [restDate, restSlot] = key.split('_');
    return restDate === date && overlap(restSlot, slot);
  });
  const conflicts = orders.filter(order => order.instructorId === instructor.id && order.date === date && overlap(order.slot, slot));
  if (rest || conflicts.some(order => order.status === 'rest')) return { label: '休息', state: 'rest' };
  if (conflicts.some(order => ['scheduled', 'paid', 'arrived', 'completed'].includes(order.status))) return { label: '已排课', state: 'scheduled' };
  if (conflicts.some(order => order.status === 'locked')) return { label: '已锁定', state: 'locked' };
  return { label: '可预约', state: 'available' };
}

function formatOrder(order, title) {
  return {
    ...order, title: title || order.courseTitle || order.courseId,
    slotLabel: TIMES[order.slot]?.label || '',
    statusLabel: ORDER_STATUS[order.status] || '状态待确认',
    showCode: ['paid', 'arrived'].includes(order.status) && /^[0-9]{8}$/.test(order.verifyCode || '')
  };
}

const REFUND_RULES = [
  '开课 48 小时前，可免费取消或改期。',
  '开课前 24 至 48 小时取消，扣除订单金额的 30%。',
  '开课前 24 小时内取消，不予退款，可联系运营人员办理名额转让。',
  '未达最低成团人数，平台于开课 72 小时前通知，并办理全额退款。'
];

module.exports = { VILLAGES, GRADES, TIMES, REFUND_RULES, courses, sessions, chinaToday, formatDateLabel, instructorStatus, formatOrder };
