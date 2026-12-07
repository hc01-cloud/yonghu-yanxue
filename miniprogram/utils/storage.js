const { API_BASE_URL } = require('./config');

const prefix = 'yonghu:' + API_BASE_URL.replace(/\/+$/, '') + ':';

function read(key, fallback) {
  const value = wx.getStorageSync(prefix + key);
  return value === '' || value === undefined ? fallback : value;
}

function write(key, value) {
  wx.setStorageSync(prefix + key, value);
}

function orderRefs() {
  return read('orderRefs', []);
}

function rememberOrder(id, token) {
  if (!id || !token) return;
  write('orderRefs', [{ id, token }, ...orderRefs().filter(item => item.id !== id)]);
}

module.exports = { read, write, orderRefs, rememberOrder };
