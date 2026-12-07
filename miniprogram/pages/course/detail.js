const api = require('../../utils/api');
const { courses, sessions, REFUND_RULES } = require('../../utils/catalog');

Page({
  data: { loading: true, error: '', refundRules: REFUND_RULES },
  onLoad(options) {
    this.courseId = options.courseId || '';
  },
  onShow() { this.refresh(); },
  onPullDownRefresh() { return this.refresh().finally(() => wx.stopPullDownRefresh()); },
  async refresh() {
    this.setData({ loading: true, error: '' });
    try {
      if (!this.courseId) throw new Error('未指定课程，请返回课程列表选择。');
      const data = await api.state();
      const course = courses(data).find(item => item.id === this.courseId);
      if (!course) throw new Error('课程暂未开放，请返回课程列表。');
      const venue = (data.venues || []).find(item => item.id === course.venueId && item.status !== 'rejected');
      const upcoming = sessions(data, course.id);
      this.setData({ course, venue, upcoming, bookable: upcoming.some(item => item.remaining > 0), grades: (course.grades || []).join('、') });
    } catch (err) {
      this.setData({ error: err.message });
    } finally {
      this.setData({ loading: false });
    }
  },
  book(event) {
    const { date, slot } = event.currentTarget.dataset;
    const params = date && slot ? '&date=' + date + '&slot=' + slot : '';
    wx.navigateTo({ url: '/pages/booking/index?courseId=' + encodeURIComponent(this.courseId) + params });
  },
  onShareAppMessage() {
    return { title: this.data.course?.title || '永湖研学', path: '/pages/course/detail?courseId=' + encodeURIComponent(this.courseId) };
  }
});
