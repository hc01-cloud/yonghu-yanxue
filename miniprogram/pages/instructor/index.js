const api = require('../../utils/api');
const { chinaToday, instructorStatus, formatOrder } = require('../../utils/catalog');

const SLOTS = [{ id: 'morning', label: '上午' }, { id: 'afternoon', label: '下午' }];

function upcomingDates() {
  const first = Date.parse(chinaToday() + 'T00:00:00Z');
  return Array.from({ length: 14 }, (_, index) => new Date(first + index * 86400000).toISOString().slice(0, 10));
}

Page({
  data: { loading: true, instructorList: [], instructorIndex: 0, days: [], tasks: [], error: '', acting: false, signedIn: false },
  onShow() { this.refresh(); },
  onPullDownRefresh() { return this.refresh().finally(() => wx.stopPullDownRefresh()); },
  async refresh() {
    this.setData({ loading: true, error: '' });
    try {
      const token = api.sessionToken();
      const [data, account] = await Promise.all([
        api.state(),
        token ? api.request('/api/wechat/instructor/me', { sessionToken: token }).catch(err => ({
          requiresLogin: err.status === 401,
          error: [403, 404].includes(err.status) ? '' : err.message
        })) : {}
      ]);
      this.availability = data.instructorBusy || data.availability?.instructorBusy || data.orders || [];
      this.own = account.instructor || null;
      this.titleMap = new Map((data.courses || []).map(course => [course.id, course.title]));
      const instructorList = (data.instructors || []).filter(instructor => (instructor.status === 'approved' || instructor.status === undefined));
      const selectedId = this.data.instructor?.id || this.own?.id;
      const instructorIndex = Math.max(0, instructorList.findIndex(item => item.id === selectedId));
      this.taskList = (account.tasks || account.orders || []).filter(order => order.date >= chinaToday());
      this.setData({ instructorList, signedIn: Boolean(token && !account.requiresLogin), bound: Boolean(this.own), error: account.error || '' });
      this.select(instructorIndex);
    } catch (err) {
      this.setData({ error: err.message });
    } finally {
      this.setData({ loading: false });
    }
  },
  select(index) {
    const publicInstructor = this.data.instructorList[index];
    if (!publicInstructor) return;
    const editable = this.own?.id === publicInstructor.id;
    const instructor = editable ? { ...publicInstructor, ...this.own } : publicInstructor;
    const busy = editable ? [...this.availability, ...this.taskList] : this.availability;
    const days = upcomingDates().map(date => ({
      date, label: date.slice(5), cells: SLOTS.map(slot => {
        const status = instructorStatus(instructor, date, slot.id, busy);
        return { ...slot, ...status, label: slot.label + ' · ' + status.label, editable: editable && ['available', 'rest'].includes(status.state) };
      })
    }));
    const tasks = editable ? this.taskList.map(order => ({
      ...formatOrder(order, this.titleMap.get(order.courseId)),
      canConfirm: order.canConfirm ?? (order.status === 'paid' && order.instructorAssignType === 'platform' && !order.instructorConfirmed)
    })) : [];
    this.setData({ instructor, instructorIndex: index, editable, days, tasks });
  },
  choose(event) { this.select(Number(event.detail.value)); },
  async signIn() {
    try {
      const result = await api.login();
      if (result.user?.instructorId) this.setData({ instructor: { id: result.user.instructorId } });
      await this.refresh();
      if (!this.own) wx.showToast({ title: '微信账号尚未关联讲师资料', icon: 'none' });
    } catch (err) { this.setData({ error: err.message }); }
  },
  async changeRest(event) {
    if (!this.data.editable || this.data.acting) return;
    const { date, slot } = event.currentTarget.dataset;
    await this.modify('/api/instructors/' + encodeURIComponent(this.own.id) + '/toggle-rest', { key: date + '_' + slot });
  },
  async confirm(event) {
    if (!this.data.editable || this.data.acting) return;
    await this.modify(api.orderPath(event.currentTarget.dataset.id, 'confirm-instructor'));
  },
  async modify(path, data) {
    this.setData({ acting: true, error: '' });
    try {
      await api.request(path, { method: 'POST', data, sessionToken: api.sessionToken() });
      await this.refresh();
    } catch (err) {
      this.setData({ error: err.message });
    } finally {
      this.setData({ acting: false });
    }
  }
});
