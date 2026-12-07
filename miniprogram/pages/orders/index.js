const api = require('../../utils/api');
const { orderRefs } = require('../../utils/storage');
const { courses, formatOrder } = require('../../utils/catalog');
const { getOrder, act } = require('../../utils/order-access');
const qrcode = require('../../vendor/qrcode');

function drawCode(canvas, width, height, value) {
  const pixels = wx.getWindowInfo().pixelRatio || 1;
  canvas.width = Math.round(width * pixels);
  canvas.height = Math.round(height * pixels);
  const context = canvas.getContext('2d');
  const qr = qrcode(0, 'M');
  qr.addData(value, 'Numeric');
  qr.make();
  const modules = qr.getModuleCount();
  const size = Math.floor(Math.min(canvas.width, canvas.height) / (modules + 8));
  const offsetX = Math.floor((canvas.width - modules * size) / 2);
  const offsetY = Math.floor((canvas.height - modules * size) / 2);
  context.fillStyle = '#FFFFFF';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = '#14213D';
  for (let row = 0; row < modules; row++) {
    for (let column = 0; column < modules; column++) {
      if (qr.isDark(row, column)) context.fillRect(offsetX + column * size, offsetY + row * size, size, size);
    }
  }
}

Page({
  data: { loading: true, orderList: [], leads: [], error: '', signedIn: false, activeCodeId: '', acting: false },
  onShow() { this.refresh(); },
  onPullDownRefresh() { return this.refresh().finally(() => wx.stopPullDownRefresh()); },
  async refresh() {
    const version = (this.refreshVersion || 0) + 1;
    this.refreshVersion = version;
    const token = api.sessionToken();
    this.setData({ loading: true, error: '', activeCodeId: '' });
    try {
      const [publicState, account, local] = await Promise.all([
        api.state().catch(() => ({})),
        token ? api.request('/api/wechat/orders', { sessionToken: token })
          .catch(err => ({ orders: [], error: err.status === 401 ? '微信登录已失效，请重新登录。' : err.message })) : {},
        Promise.allSettled(orderRefs().map(item => getOrder(item.id)))
      ]);
      if (version !== this.refreshVersion) return;
      const catalog = new Map(courses(publicState).map(course => [course.id, course.title]));
      const orders = new Map();
      for (const entry of local) if (entry.status === 'fulfilled') orders.set(entry.value.id, entry.value);
      for (const order of account.orders || []) orders.set(order.id, order);
      const orderList = [...orders.values()]
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
        .map(order => formatOrder(order, catalog.get(order.courseId)));
      const leads = new Map();
      for (const lead of account.customLeads || account.leads || []) leads.set(lead.id, lead);
      for (const order of orders.values()) {
        if (order.customLead && !leads.has(order.customLead.id)) leads.set(order.customLead.id, order.customLead);
      }
      this.setData({
        signedIn: Boolean(token && !account.error), orderList, leads: [...leads.values()],
        error: account.error || (local.some(entry => entry.status === 'rejected') ? '部分本机订单未能读取，请下拉刷新。' : '')
      });
    } finally {
      if (version === this.refreshVersion) this.setData({ loading: false });
    }
  },
  async signIn() {
    try {
      await api.login();
      await this.refresh();
    } catch (err) { this.setData({ error: err.message }); }
  },
  showCode(event) {
    const id = event.currentTarget.dataset.id;
    const order = this.data.orderList.find(item => item.id === id && item.showCode);
    if (!order) return;
    if (this.data.activeCodeId === id) {
      this.setData({ activeCodeId: '' });
      return;
    }
    this.setData({ activeCodeId: id }, () => {
      wx.createSelectorQuery().select('#verification-qr').fields({ node: true, size: true }).exec(result => {
        const { node, width, height } = result?.[0] || {};
        if (node && this.data.activeCodeId === id) drawCode(node, width, height, order.verifyCode);
      });
    });
  },
  pay(event) {
    wx.navigateTo({ url: '/pages/pay/index?orderId=' + encodeURIComponent(event.currentTarget.dataset.id) });
  },
  refund(event) {
    const id = event.currentTarget.dataset.id;
    wx.showModal({
      title: '确认申请退改',
      content: '提交后将按退改规则处理；符合条件的预约将释放名额和讲师档期。',
      confirmText: '提交申请',
      success: async ({ confirm }) => {
        if (!confirm || this.data.acting) return;
        this.setData({ acting: true, error: '' });
        try {
          const result = await act(id, 'refund');
          await this.refresh();
          if (result.order?.paymentProvider === 'pilot-mock' && Number.isFinite(result.refundAmount)) {
            wx.showModal({ title: '试点退改已处理', content: `预约名额与讲师档期已释放。模拟退款金额为 ¥${result.refundAmount}。`, showCancel: false });
          } else {
            wx.showToast({ title: '退改已处理', icon: 'none' });
          }
        } catch (err) {
          this.setData({ error: err.message });
        } finally {
          this.setData({ acting: false });
        }
      }
    });
  }
});
