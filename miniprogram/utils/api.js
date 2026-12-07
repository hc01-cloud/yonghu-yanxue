const { API_BASE_URL } = require('./config');
const { read, write } = require('./storage');

function request(path, { method = 'GET', data, orderToken, sessionToken } = {}) {
  return new Promise((resolve, reject) => {
    const header = { 'content-type': 'application/json', 'X-Client': 'miniprogram' };
    if (orderToken) header['X-Order-Token'] = orderToken;
    if (sessionToken) header.Authorization = 'Bearer ' + sessionToken;
    wx.request({
      url: API_BASE_URL.replace(/\/+$/, '') + path,
      method, data, header, timeout: 15000,
      success({ statusCode, data: body }) {
        if (statusCode >= 200 && statusCode < 300 && body && typeof body === 'object' && body.ok !== false) {
          resolve(body);
        } else {
          const error = new Error(typeof body?.error === 'string' ? body.error : '服务暂时不可用，请稍后重试。');
          error.status = statusCode;
          reject(error);
        }
      },
      fail() { reject(new Error('无法连接服务器，请检查网络后重试。')); }
    });
  });
}

function state() {
  return request('/api/state?client=mini').then(result => ({
    ...result.data,
    verificationMode: result.verificationMode
  }));
}

async function login() {
  const code = await new Promise((resolve, reject) => wx.login({
    success(result) { result.code ? resolve(result.code) : reject(new Error('无法获取微信登录凭证。')); },
    fail() { reject(new Error('微信登录失败，请稍后重试。')); }
  }));
  const result = await request('/api/wechat/login', { method: 'POST', data: { code } });
  write('wechatSession', { token: result.token, expiresAt: result.expiresAt });
  return result;
}

function sessionToken() {
  const session = read('wechatSession', {});
  return Number(session.expiresAt) > Date.now() ? session.token : undefined;
}

function orderPath(id, action = '') {
  return '/api/orders/' + encodeURIComponent(id) + (action ? '/' + action : '');
}

module.exports = { request, state, login, sessionToken, orderPath };
