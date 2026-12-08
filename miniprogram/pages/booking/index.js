const api = require('../../utils/api');
const { MOCK_PAY, MOCK_SMS } = require('../../utils/config');
const { rememberOrder } = require('../../utils/storage');
const { courses, sessions, formatDateLabel, instructorStatus, GRADES, REFUND_RULES } = require('../../utils/catalog');

const PHONE = /^1[3-9][0-9]{9}$/;
const PLATFORM = 'PLATFORM';

Page({
  data: {
    loading: true, error: '', formError: '', type: 'family', openDates: [], openDateLabels: [], dateLabel: '',
    studentCount: '1', adultCount: '1', groupTotal: '', groupAdults: '',
    contactName: '', contactPhone: '', studentName: '', guardianPhone: '', smsCode: '',
    gradeIndex: 0, gradeOptions: GRADES, instructorId: PLATFORM, agreed: false, submitting: false
  },
  onLoad(options) {
    this.courseId = options.courseId;
    this.requestedDate = options.date;
    this.requestedSlot = options.slot;
    this.customLeadId = options.customLeadId;
  },
  onShow() { this.refresh(); },
  onPullDownRefresh() { return this.refresh().finally(() => wx.stopPullDownRefresh()); },
  async refresh() {
    this.setData({ loading: true, error: '' });
    try {
      const data = await api.state();
      const course = courses(data).find(item => item.id === this.courseId);
      if (!course) throw new Error('课程暂未开放预约。');
      this.snapshot = data;
      this.openSessions = sessions(data, course.id);
      const openDates = [...new Set(this.openSessions.map(session => session.date))];
      const openDateLabels = openDates.map(formatDateLabel);
      const gradeOptions = (course.grades || []).filter(grade => GRADES.includes(grade));
      this.setData({ course, openDates, openDateLabels, gradeOptions: gradeOptions.length ? gradeOptions : GRADES });
      const date = this.data.date || this.requestedDate;
      const slot = this.data.selected?.slot || this.requestedSlot;
      this.chooseDate(openDates.includes(date) ? date : openDates[0], slot);
    } catch (err) {
      this.setData({ error: err.message });
    } finally {
      this.setData({ loading: false });
    }
  },
  chooseDate(date, slot) {
    const daySlots = this.openSessions.filter(session => session.date === date);
    const selected = daySlots.find(session => session.slot === slot)
      || daySlots.find(session => session.remaining > 0) || daySlots[0] || null;
    this.setData({ date: date || '', dateLabel: formatDateLabel(date), dateIndex: this.data.openDates.indexOf(date), daySlots });
    this.selectSession(selected);
  },
  selectSession(selected) {
    const busy = this.snapshot.instructorBusy || this.snapshot.availability?.instructorBusy || this.snapshot.orders || [];
    const instructors = selected ? (this.snapshot.instructors || [])
      .filter(item => (item.status === 'approved' || item.status === undefined) && (item.boundCourses || []).includes(this.courseId))
      .map(item => {
        const status = instructorStatus(item, selected.date, selected.slot, busy);
        return { ...item, available: status.state === 'available', availabilityLabel: status.state === 'rest' ? '不可预约（休息）' : status.state === 'available' ? '可预约' : '已约满' };
      }) : [];
    const instructorId = instructors.some(i => i.id === this.data.instructorId && i.available) ? this.data.instructorId : PLATFORM;
    this.setData({ selected, instructors, instructorId });
    this.calculate();
  },
  changeDate(event) { this.chooseDate(this.data.openDates[Number(event.detail.value)]); },
  changeSlot(event) {
    const selected = this.data.daySlots.find(session => session.slot === event.currentTarget.dataset.slot);
    if (selected) this.selectSession(selected);
  },
  changeType(event) { this.setData({ type: event.currentTarget.dataset.type, formError: '' }); this.calculate(); },
  chooseInstructor(event) { this.setData({ instructorId: event.detail.value }); },
  changeGrade(event) { this.setData({ gradeIndex: Number(event.detail.value) }); },
  changeAgreement(event) { this.setData({ agreed: event.detail.value.includes('agreed') }); },
  input(event) {
    this.setData({ [event.currentTarget.dataset.field]: event.detail.value, formError: '' });
    this.calculate();
  },
  calculate() {
    const d = this.data;
    const adultCount = Number(d.type === 'group' ? d.groupAdults : d.adultCount);
    const studentCount = d.type === 'group' ? Number(d.groupTotal) - adultCount : Number(d.studentCount);
    const validCounts = Number.isInteger(studentCount) && studentCount >= 1 && Number.isInteger(adultCount) && adultCount >= 0;
    const quantity = validCounts ? studentCount + adultCount : 0;
    const total = validCounts && d.course
      ? (studentCount * d.course.studentPrice + adultCount * d.course.adultPrice).toFixed(2).replace(/\.00$/, '') : '0';
    this.setData({ bookable: validCounts && Boolean(d.selected) && quantity <= d.selected.remaining, quantity, total });
    return { adultCount, studentCount };
  },
  requestCode() {
    const contactPhone = this.data.contactPhone.trim();
    if (!PHONE.test(contactPhone)) {
      this.setData({ formError: '请输入有效的 11 位联系人手机号。' });
      return;
    }
    if (MOCK_SMS && this.snapshot?.verificationMode !== 'provider') {
      wx.showModal({ title: '试点演练验证码', content: '请填写 8888。当前流程不会发送短信。', showCancel: false });
      return;
    }
    this.setData({ formError: '短信验证服务尚未开通，请联系运营人员。' });
  },
  showRules() {
    wx.showModal({ title: '退改规则', content: REFUND_RULES.join('\n'), showCancel: false });
  },
  showPrivacy() {
    wx.showModal({
      title: '未成年人隐私保护指引',
      content: '学生信息仅包括姓名、学段及监护人联系手机号，用于预约确认、现场服务及必要的保障安排。团体订单可在开课前补交学生名单。请由监护人阅读并确认。',
      showCancel: false
    });
  },
  async submit() {
    if (this.data.submitting) return;
    const counts = this.calculate();
    const d = this.data;
    const contactName = d.contactName.trim();
    const contactPhone = d.contactPhone.trim();
    const studentName = d.studentName.trim();
    const guardianPhone = d.guardianPhone.trim();
    const smsCode = d.smsCode.trim();
    let error = '';
    if (!d.selected) error = '请选择开放日期和场次。';
    else if (!d.quantity) error = '请填写有效的预约人数，学生人数至少为 1 人。';
    else if (!d.bookable) error = '剩余名额不足，请调整人数或更换场次。';
    else if (!contactName) error = '请填写联系人姓名。';
    else if (!PHONE.test(contactPhone)) error = '请输入有效的联系人手机号。';
    else if (!/^[0-9]{4,6}$/.test(smsCode)) error = '请输入数字验证码。';
    else if (d.type === 'family' && !studentName) error = '请填写学生姓名。';
    else if (d.type === 'family' && !PHONE.test(guardianPhone)) error = '请输入有效的监护人手机号。';
    else if (!d.agreed) error = '请阅读并同意退改规则和未成年人隐私保护指引。';
    if (error) {
      this.setData({ formError: error });
      return;
    }
    this.setData({ submitting: true, formError: '' });
    try {
      let token = api.sessionToken();
      if (!token && !MOCK_PAY) token = (await api.login()).token;
      const result = await api.request('/api/orders', {
        method: 'POST', sessionToken: token,
        data: {
          client: 'miniprogram', courseId: this.courseId, date: d.selected.date, slot: d.selected.slot,
          instructorId: d.instructorId, orderType: d.type, ...counts, contactName, contactPhone, smsCode,
          ...(d.type === 'family' ? { studentName, studentGrade: d.gradeOptions[d.gradeIndex], guardianPhone } : {}),
          acceptedRefundPolicy: true, acceptedMinorPrivacy: true, mockPay: MOCK_PAY,
          ...(this.customLeadId ? { customLeadId: this.customLeadId } : {})
        }
      });
      rememberOrder(result.order.id, result.manageToken || result.orderToken);
      wx.redirectTo({ url: '/pages/pay/index?orderId=' + encodeURIComponent(result.order.id) });
    } catch (err) {
      if (err.status === 409) await this.refresh();
      this.setData({ formError: err.message });
    } finally {
      this.setData({ submitting: false });
    }
  }
});
