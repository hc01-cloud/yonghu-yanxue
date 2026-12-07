const api = require('./api');
const { orderRefs } = require('./storage');

function access(id) {
  return {
    orderToken: orderRefs().find(item => item.id === id)?.token,
    sessionToken: api.sessionToken()
  };
}

function getOrder(id) {
  return api.request(api.orderPath(id), access(id)).then(response => response.customLead ? { ...response.order, customLead: response.customLead } : response.order);
}

function act(id, action, data) {
  return api.request(api.orderPath(id, action), { method: 'POST', ...access(id), data });
}

module.exports = { access, getOrder, act };
