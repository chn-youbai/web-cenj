/**
 * Web-Cenj AI 画室 · Google Drive 极简令牌桥（Google Apps Script）
 *
 * 使用步骤（手机或电脑浏览器均可，更新旧部署时保留原密钥并发布新版本）：
 * 1. 打开 https://script.google.com → 新建项目
 * 2. 删除默认代码，粘贴本文件全部内容，把下方 BRIDGE_SECRET 改成你自定义的至少 20 位随机字符串
 * 3. 点击右上角「部署 → 新建部署」→ 类型选「Web 应用」：
 *    - 执行身份：我（你的 Google 账号）
 *    - 谁可以访问：任何人（Anyone）
 * 4. 首次部署按提示授权访问 Google Drive（如提示未验证应用，点「高级 → 转至…」继续）
 * 5. 复制生成的 Web 应用 URL（以 /exec 结尾）和 BRIDGE_SECRET，粘贴到网站「AI 画室 → 配置算力」即可！
 */

const BRIDGE_SECRET = "在这里替换成你自定义的密钥";

function doPost(e) {
  const secret = (e && e.parameter && e.parameter.secret) || "";
  if (BRIDGE_SECRET === "在这里替换成你自定义的密钥" || !secret || secret !== BRIDGE_SECRET) {
    return ContentService.createTextOutput(JSON.stringify({ ok: false, error: "unauthorized" }))
      .setMimeType(ContentService.MimeType.JSON);
  }
  // 触发 DriveApp 完整读写授权范围（仅调用 getRootFolder 只会拿到 drive.readonly，需引用写方法触发完整 drive 权限）
  DriveApp.getRootFolder().getId();
  if (false) DriveApp.createFile("", "");
  return ContentService.createTextOutput(
    JSON.stringify({
      ok: true,
      access_token: ScriptApp.getOAuthToken(),
      expires_in: 3300,
    }),
  ).setMimeType(ContentService.MimeType.JSON);
}

function doGet(e) {
  return doPost(e);
}
