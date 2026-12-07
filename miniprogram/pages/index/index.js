const api = require('../../utils/api');
const { VILLAGES, courses } = require('../../utils/catalog');

const filterLabels = { village: '村落', theme: '主题', grade: '学段', format: '课程形态' };

Page({
  data: { keyword: '', filters: [], list: [], loading: true, error: '' },
  onLoad(options) {
    this.selection = {};
    if (options.courseId || options.scene) {
      let courseId = options.courseId;
      if (!courseId) {
        try { courseId = decodeURIComponent(options.scene).replace(/^courseId=/, ''); } catch { courseId = ''; }
      }
      if (/^[A-Za-z0-9_-]{1,40}$/.test(courseId || '')) {
        wx.navigateTo({ url: '/pages/course/detail?courseId=' + encodeURIComponent(courseId) });
      }
    }
  },
  onShow() { this.refresh(); },
  onPullDownRefresh() { return this.refresh().finally(() => wx.stopPullDownRefresh()); },
  async refresh() {
    this.setData({ loading: true, error: '' });
    try {
      this.catalog = courses(await api.state());
      const distinct = field => [...new Set(this.catalog.map(course => course[field]).filter(Boolean))];
      const options = {
        village: VILLAGES, theme: distinct('theme'),
        grade: [...new Set(this.catalog.flatMap(course => course.grades || []))], format: distinct('format')
      };
      this.setData({
        village: this.selection.village || '',
        filters: Object.keys(filterLabels).map(key => {
          const values = ['全部' + filterLabels[key], ...options[key]];
          const index = Math.max(0, values.indexOf(this.selection[key]));
          this.selection[key] = index ? values[index] : '';
          return { key, values, index, selected: values[index] };
        })
      });
      this.applyFilters();
    } catch (err) {
      this.setData({ error: err.message });
    } finally {
      this.setData({ loading: false });
    }
  },
  applyFilters() {
    const keyword = this.data.keyword.trim().toLowerCase();
    const { village, theme, grade, format } = this.selection;
    const list = (this.catalog || []).filter(course =>
      (!village || course.village === village) &&
      (!theme || course.theme === theme) &&
      (!grade || (course.grades || []).includes(grade)) &&
      (!format || course.format === format) &&
      (!keyword || [course.title, course.summary, course.village, course.theme].join(' ').toLowerCase().includes(keyword))
    );
    this.setData({ list });
  },
  selectVillage(event) {
    const value = event.currentTarget.dataset.value;
    const filter = this.data.filters.find(item => item.key === 'village');
    if (!filter) return;
    const selected = this.selection.village === value ? 0 : filter.values.indexOf(value);
    this.updateFilter('village', selected);
  },
  selectFilter(event) {
    this.updateFilter(event.currentTarget.dataset.key, Number(event.detail.value));
  },
  updateFilter(key, index) {
    this.setData({ filters: this.data.filters.map(filter => {
      if (filter.key !== key) return filter;
      this.selection[key] = index ? filter.values[index] : '';
      return { ...filter, index, selected: filter.values[index] };
    }), village: this.selection.village });
    this.applyFilters();
  },
  search(event) {
    this.setData({ keyword: event.detail.value });
    this.applyFilters();
  }
});
