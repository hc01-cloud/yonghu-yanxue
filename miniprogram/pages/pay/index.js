const api = require('../../utils/api');
const { MOCK_PAY } = require('../../utils/config');
const { access, getOrder, act } = require('../../utils/order-access');
const { formatOrder } = require('../../utils/catalog');

function invokeWeChatPayment(params) {
  return new Promise((resolve, reject) => {
    wx.requestPayment({
      timeStamp: String(params.timeStamp), nonceStr: params.nonceStr, package: params.package,
      signType: params.signType || 'RSA', paySign: params.paySign,
      success: resolve,
      fail(error) {
        reject(new Error(error.errMsg?.includes('cancel') ? '您已取消支付，名额将在保留期结束后释放。' : '微信支付暂时未完成，请查阅订单状态。'));
      }
    });
  });
}

Page({
  data: { order: null, loading: true, error: '', remaining: '', busy: false, mockPay: MOCK_PAY },
  onLoad(options) { this.id = options.orderId; },
  onShow() { this.refresh(); },
  onHide() { this.stopTimer(); },
  onUnload() { this.stopTimer(); },
  onPullDownRefresh() { return this.refresh().finally(() => wx.stopPullDownRefresh()); },
  stopTimer() { clearInterval(this.timer); this.timer = null; },
  async refresh() {
    this.setData({ error: '' });
    try {
      if (!this.id) throw new Error('未找到预约订单。');
      this.updateOrder(await getOrder(this.id));
    } catch (err) {
      this.setData({ error: err.message });
    } finally {
      this.setData({ loading: false });
    }
  },
  updateOrder(order) {
    this.stopTimer();
    this.setData({ order: formatOrder(order) });
    if (order.status === 'locked') {
      this.tick();
      if (!this.expiring) this.timer = setInterval(() => this.tick(), 1000);
    }
  },
  tick() {
    const seconds = Math.max(0, Math.ceil((Number(this.data.order.lockExpiresAt) - Date.now()) / 1000));
    this.setData({ remaining: String(Math.floor(seconds / 60)).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0') });
    if (!seconds && !this.data.busy && !this.expiring) {
      this.expiring = true;
      this.stopTimer();
      act(this.id, 'expire')
        .then(() => this.refresh())
        .catch(err => this.setData({ error: err.message }))
        .finally(() => { this.expiring = false; });
    }
  },
  async pay() {
    if (this.data.busy || this.data.order?.status !== 'locked' || this.data.remaining === '00:00') return;
    this.setData({ busy: true, error: '' });
    try {
      if (MOCK_PAY) {
        const result = await act(this.id, 'pay', { mock: true });
        if (result.order) this.updateOrder(result.order);
        else await this.refresh();
      } else {
        let token = api.sessionToken();
        if (!token) token = (await api.login()).token;
        const result = await api.request('/api/wechat/pay/prepay', {
          method: 'POST', ...access(this.id), sessionToken: token, data: { orderId: this.id }
        });
        const params = result.payment || result.payParams || result;
        if (!params.timeStamp || !params.nonceStr || !params.package || !params.paySign) throw new Error('微信支付参数不完整，请联系运营人员。');
        await invokeWeChatPayment(params);
        await this.refresh();
        if (this.data.order?.status === 'locked') this.setData({ error: '正在等待支付结果确认，请稍后刷新订单。' });
      }
      if (['paid', 'arrived'].includes(this.data.order?.status)) this.goOrders();
    } catch (err) {
      this.setData({ error: err.message });
    } finally {
      this.setData({ busy: false });
      if (this.data.order?.status === 'locked') this.tick();
    }
  },
  goOrders() { wx.switchTab({ url: '/pages/orders/index' }); }
});
