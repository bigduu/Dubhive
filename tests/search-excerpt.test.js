import { test } from 'bun:test'
import assert from 'node:assert/strict'
import { searchExcerpt } from '../apps/server/search-excerpt.js'

test('search excerpts preserve the literal match and its Unicode context', () => {
  // 空值、非字符串、空搜索词和无匹配均返回空串
  assert.equal(searchExcerpt('', 'a'), '');
  assert.equal(searchExcerpt('abc', ''), '');
  assert.equal(searchExcerpt(null, 'a'), '');
  assert.equal(searchExcerpt('abc', null), '');
  assert.equal(searchExcerpt(undefined, 'a'), '');
  assert.equal(searchExcerpt('abc', undefined), '');
  assert.equal(searchExcerpt(123, '1'), '');
  assert.equal(searchExcerpt('abc', 1), '');
  assert.equal(searchExcerpt('abc', 'z'), '');

  // 忽略大小写定位，但保留原文大小写
  assert.equal(searchExcerpt('Hello World', 'world'), 'Hello World');
  assert.equal(searchExcerpt('xx Alpha yy', 'alpha'), 'xx Alpha yy');

  // 只取第一个匹配：右侧 24 个码点窗口内的第二个匹配应保留
  const firstMatchText = 'a'.repeat(30) + 'foo' + 'b'.repeat(10) + 'foo';
  assert.equal(
    searchExcerpt(firstMatchText, 'foo'),
    '…' + 'a'.repeat(24) + 'foo' + 'b'.repeat(10) + 'foo'
  );

  // 第二个匹配距第一个匹配超过 24 个码点时，摘要只包含第一个匹配及其右侧 24 个码点
  const farSecondMatchText = 'a'.repeat(30) + 'foo' + 'c'.repeat(30) + 'foo';
  assert.equal(
    searchExcerpt(farSecondMatchText, 'foo'),
    '…' + 'a'.repeat(24) + 'foo' + 'c'.repeat(24) + '…'
  );

  // 正则特殊字符按字面量处理
  assert.equal(searchExcerpt('prefix [needle] suffix', '['), 'prefix [needle] suffix');
  assert.equal(
    searchExcerpt('a'.repeat(30) + '. tail', '.'),
    '…' + 'a'.repeat(24) + '. tail'
  );

  // 恰好前后各 24 个码点时不加省略号
  const exactLeft = 'a'.repeat(24);
  const exactRight = 'b'.repeat(24);
  assert.equal(
    searchExcerpt(exactLeft + 'X' + exactRight, 'x'),
    exactLeft + 'X' + exactRight
  );

  // emoji、中文与截断：截断边界不得拆开 UTF-16 代理对
  const before = '中' + '😀' + '中'.repeat(23);
  const after = '中'.repeat(23) + '😀' + '中';
  const text = before + 'Needle' + after;
  const expected =
    '…' + '😀' + '中'.repeat(23) + 'Needle' + '中'.repeat(23) + '😀' + '…';

  assert.equal(searchExcerpt(text, 'needle'), expected);
})
