# 永湖研学原生微信小程序

## 在微信开发者工具中打开

1. 从[微信开发者工具官方下载页](https://developers.weixin.qq.com/miniprogram/dev/devtools/download.html)安装稳定版，使用有项目开发权限的微信账号扫码登录。
2. 选择「小程序」→「导入项目」，目录指向本仓库的 `miniprogram/`，也就是与 `project.config.json` 同级的目录。工程使用原生 WXML、WXSS、JS 和 JSON，导入后可直接编译。
3. 界面预览可使用测试号。真机联调和提交审核时，请填写实际小程序 AppID，也可以替换 `project.config.json` 中的 `touristappid`。
4. 在[微信公众平台](https://mp.weixin.qq.com/)的小程序后台打开「开发管理」→「开发设置」→「服务器域名」，将 `https://yonghu-yanxue.vercel.app` 加入 `request 合法域名`。若改用自有 API 域名，同步更新服务器域名和 `utils/config.js` 中的 `API_BASE_URL`。
5. 联调本地服务时，在仓库根目录运行 `npm install` 和 `npm start`，将 `API_BASE_URL` 临时改为 `http://127.0.0.1:3000`。仅在开发者工具内通过「详情」→「本地设置」关闭域名校验，体验版与正式版应使用实际 AppID 和 HTTPS 合法域名。发布前请在微信公众平台配置「用户隐私保护指引」，如实说明预约表单采集的联系信息。

## 课程直达

在开发者工具的「编译模式」中选择页面 `pages/course/detail`，参数填写 `courseId=C011`。小程序码或 URL Scheme 可以使用相同页面路径和参数。发布用的小程序码或 Scheme 需由实际小程序账号生成。

## 试点演练

`utils/config.js` 默认启用 `MOCK_PAY` 和 `MOCK_SMS`。从课程详情进入预约，填入演练验证码 `8888`，提交后名额保留 15 分钟。模拟支付成功后可查看 8 位数字核销码和二维码。未登录的试点订单由随机凭证保护，可在提交预约的设备上查看。可以先用本地服务演练，避免在生产库存中留下测试订单。

## Vercel 环境变量

在 Vercel 项目设置的「Environment Variables」中配置服务端变量，按需重新部署。请保留现有 PostgreSQL 和后台变量。

| 变量 | 用途 |
| --- | --- |
| `WX_APPID` | 微信小程序 AppID，应与开发者工具及公众平台中的配置一致 |
| `WX_APPSECRET` | 小程序密钥，仅供服务端调用微信登录接口 |
| `WX_MCH_ID` | 微信支付商户号，真实支付预留 |
| `WX_API_V3_KEY` | 微信支付 API v3 密钥，真实支付回调预留 |
| `WX_SESSION_SECRET` | 推荐设置独立的高强度会话密钥，用于签发会话和保护服务端保存的微信身份 |
| `WX_INSTRUCTOR_OPENID_MAP` | 讲师绑定映射，格式示例 `{"讲师的 OpenID":"I001"}`。需使用本小程序下的真实 OpenID，修改后请讲师重新登录 |
| `WX_MCH_SERIAL_NO`、`WX_MCH_PRIVATE_KEY` | 商户 API 证书序列号和对应的 PEM 私钥 |
| `WX_PLATFORM_CERT_SERIAL`、`WX_PLATFORM_CERT_PEM` | 用于验证支付通知的微信支付平台证书序列号和 PEM 证书 |
| `WX_PAY_NOTIFY_URL` | 完整 HTTPS 回调地址，例如 `https://yonghu-yanxue.vercel.app/api/wechat/pay/notify` |
| `WX_REAL_PAY_ENABLED` | 默认关闭。完成真实支付、超时关单、退款与对账联调后，方可考虑启用 |
| `SMS_VERIFICATION_MODE` | 默认使用演练验证码。设置为 `provider` 时需先接入实际短信服务 |
| `WX_LOGIN_MOCK` | 本地自动化测试选项，请同时设置测试会话密钥。生产环境请保留关闭 |

真实支付启用前还需完成微信商户签约、AppID 绑定、回调联调和真实短信验证接入。支付回调验签、校验金额且服务端确认入账后才生成核销码。同一微信交易的重复通知不会生成新的核销码。真实付款的退款、超时关单和对账应在联调完成后再开放。正式支付和短信验收后，再关闭试点开关。 [微信支付小程序接入文档](https://pay.wechatpay.cn/doc/v3/merchant/4012791898)

## 自检

```sh
find miniprogram -name '*.js' -exec node --check {} \;
```

确认 `/api/health` 返回 `"database":"postgresql"`。使用已授权的体验版账号联调微信登录和讲师绑定，并在真机上验证真实支付、回调与二维码扫描。前端二维码编码器为 `qrcode-generator`，其 MIT 许可见 `vendor/LICENSE`。
