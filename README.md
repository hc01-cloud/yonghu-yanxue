# 永湖研学平台（试点版 V1.0）· Zeabur 一键部署全栈包

本工程包含前端展示站、微信小程序模拟端、运营管理后台及 Node.js + PostgreSQL 后端服务，支持在 **Zeabur** 零命令行一键上线与数据永久存储。

## 零代码部署到 Zeabur 步骤
1. 在 GitHub 新建仓库（如 `yonghu-yanxue`），将本压缩包解压后的全部文件上传至仓库根目录。
2. 登录 https://zeabur.com → 点击 **New Project** → 选择 **Add Service** → **Prebuilt** → 选择 **PostgreSQL**，等待 30 秒创建完成。
3. 在同一项目内点击 **Add Service** → **Git** → 选择你的 `yonghu-yanxue` 仓库，Zeabur 会自动安装依赖并启动 `server.js`。
4. 点击 Web 服务 → **Variables** → 确认已注入 `DATABASE_URL`（如未自动注入，从 PostgreSQL 服务的 Connection 中复制粘贴即可）。
5. 点击 Web 服务 → **Networking** → **Generate Domain**，即可获得免费 HTTPS 访问地址（后续可在此绑定已备案的正式域名）。
