import type { EraseTarget } from '#lib/identity.ts';

export const codeLifetime = 10 * 60;

const actions = {
  login: {
    purpose: '登录',
    title: '登录 Pixiviz',
    instruction: '请在登录窗口输入下方验证码。',
  },
  library: {
    purpose: '清空账号记录',
    title: '确认清空账号记录',
    instruction: '确认后将永久删除此账号的收藏夹和浏览历史，保留账号和登录状态。',
  },
  account: {
    purpose: '注销账号',
    title: '确认注销账号',
    instruction: '确认后将永久删除邮箱账号、同步密钥、收藏夹和浏览历史，并退出所有设备。',
  },
};

export function verificationMail(code: string, target?: EraseTarget) {
  if (!/^\d{6}$/.test(code)) throw new Error('Invalid verification code');
  const { purpose, title, instruction } = actions[target ?? 'login'];
  const subject = `Pixiviz ${purpose}验证码`;
  const expiry = `${codeLifetime / 60} 分钟内有效，仅可使用一次。`;
  const warning = target ? '此操作无法撤销。' : '';
  const safety = '请勿向任何人透露验证码。如果你没有发起此操作，请忽略这封邮件。';
  const text = [title, instruction + warning, `你的 ${subject}为 ${code}。\n${expiry}`, safety].join('\n\n');

  // Keep the digits in one text node for copy/paste. The layout and wordmark
  // also work when the mail reader blocks images or strips the style block.
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <title>${subject}</title>
  <style>
    @media (prefers-color-scheme: dark) {
      .canvas { background: #151519 !important; }
      .card { background: #202026 !important; color: #f4f4f7 !important; border-color: #393942 !important; }
      .muted { color: #c5c5cf !important; }
      .pin { background: #40232e !important; }
      .accent { color: #ff9bb3 !important; }
    }
  </style>
</head>
<body class="canvas" style="margin:0;background:#f6f6f8">
  <div style="display:none;max-height:0;overflow:hidden;mso-hide:all">${subject}，${expiry}${warning}${safety}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
    <tr><td align="center" style="padding:32px 12px">
      <!--[if mso]><table role="presentation" width="500" align="center"><tr><td><![endif]-->
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="card"
        style="max-width:500px;background:#ffffff;border:1px solid #e8e8ee;border-radius:20px;color:#202126;font-family:'Avenir Next',Arial,'PingFang SC','Microsoft YaHei',sans-serif">
        <tr><td align="left" style="padding:30px 6%">
          <p class="accent" style="margin:0 0 26px;font-size:24px;line-height:30px;font-weight:700;letter-spacing:-0.5px;color:#c5375d">Pixiviz</p>
          <h1 style="margin:0 0 10px;font-size:23px;line-height:32px">${title}</h1>
          <p style="margin:0 0 22px;font-size:16px;line-height:26px">${instruction}${warning ? '<br><strong class="accent" style="color:#b32646">' + warning + '</strong>' : ''}</p>
          <div class="pin" style="background:#fff0f3;border-radius:14px;text-align:center;padding:18px 0">
            <div class="accent" dir="ltr" style="font:bold 36px/46px Menlo,Consolas,monospace;letter-spacing:6px;padding-left:6px;color:#aa2449">${code}</div>
            <p class="muted" style="margin:5px 0 0;color:#656773;font-size:14px;line-height:22px">${expiry}</p>
          </div>
          <p class="muted" style="margin:22px 0 0;color:#656773;font-size:14px;line-height:23px">${safety}</p>
        </td></tr>
      </table>
      <!--[if mso]></td></tr></table><![endif]-->
    </td></tr>
  </table>
</body>
</html>`;
  return { subject, text, html };
}
