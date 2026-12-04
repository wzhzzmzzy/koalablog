// Use the dispatcher's request and tunnel APIs without bundling Undici's mock recorder or cache stores.
const Dispatcher = require('undici/lib/dispatcher/dispatcher')
Dispatcher.prototype.request = require('undici/lib/api/api-request')
Dispatcher.prototype.connect = require('undici/lib/api/api-connect')
exports.ProxyAgent = require('undici/lib/dispatcher/proxy-agent')
