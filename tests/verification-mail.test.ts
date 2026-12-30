import assert from 'node:assert/strict';
import test from 'node:test';
import { verificationMail } from '../src/lib/server/verification-mail';

test('mail identifies the exact action before one copyable six-digit code', () => {
  for (const [target, purpose, effect] of [
    [undefined, '登录', '登录窗口'],
    ['library', '清空账号记录', '保留账号和登录状态'],
    ['account', '注销账号', '退出所有设备'],
  ] as const) {
    const { subject, text, html } = verificationMail('001234', target);
    assert.equal(subject, 'Pixiviz ' + purpose + '验证码');
    assert.match(text, /验证码为 001234/);
    assert.match(html, />001234</);
    assert.doesNotMatch(html, /<(?:img|a|script)\b/i);
    for (const body of [text, html]) {
      assert.equal(body.split('001234').length, 2);
      assert.ok(body.slice(0, body.indexOf('001234')).includes(effect));
      assert.ok(body.includes('10 分钟内有效，仅可使用一次'));
      assert.ok(body.includes('请勿向任何人透露验证码'));
      assert.equal(body.includes('无法撤销'), !!target);
      assert.equal(body.includes('永久删除'), !!target);
    }
  }
  assert.throws(() => verificationMail('123456<b>'));
});
