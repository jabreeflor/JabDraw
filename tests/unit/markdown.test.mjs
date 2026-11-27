import test from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown, safeHref } from '../../public/markdown.js';

test('safeHref accepts http, https, mailto, and www links while rejecting unsafe schemes', () => {
  assert.equal(safeHref('https://github.com/jabreeflor/jdraw/pull/20'), 'https://github.com/jabreeflor/jdraw/pull/20');
  assert.equal(safeHref('http://localhost:4747/?board=main'), 'http://localhost:4747/?board=main');
  assert.equal(safeHref('mailto:test@example.com'), 'mailto:test@example.com');
  assert.equal(safeHref('www.example.com/docs'), 'https://www.example.com/docs');

  assert.equal(safeHref('javascript:alert(1)'), null);
  assert.equal(safeHref('data:text/html,<script>alert(1)</script>'), null);
  assert.equal(safeHref('vbscript:msgbox(1)'), null);
  assert.equal(safeHref('file:///etc/passwd'), null);
  assert.equal(safeHref('https://'), null);
  assert.equal(safeHref('not a url'), null);
});

test('renderMarkdown linkifies bare URLs and trims trailing punctuation cleanly', () => {
  const html = renderMarkdown(
    'PR #20 is open: https://github.com/jabreeflor/jdraw/pull/20. Check (https://example.com/path?a=1&b=2) and "https://example.com/q"!'
  );
  assert.equal(
    html,
    'PR #20 is open: <a class="msg-link" href="https://github.com/jabreeflor/jdraw/pull/20" target="_blank" rel="noopener noreferrer">https://github.com/jabreeflor/jdraw/pull/20</a>. ' +
    'Check (<a class="msg-link" href="https://example.com/path?a=1&amp;b=2" target="_blank" rel="noopener noreferrer">https://example.com/path?a=1&amp;b=2</a>) ' +
    'and &quot;<a class="msg-link" href="https://example.com/q" target="_blank" rel="noopener noreferrer">https://example.com/q</a>&quot;!'
  );
});

test('renderMarkdown preserves balanced parentheses in bare and Markdown URLs', () => {
  const bare = renderMarkdown('(see https://en.wikipedia.org/wiki/Markdown_(markup)).');
  assert.equal(
    bare,
    '(see <a class="msg-link" href="https://en.wikipedia.org/wiki/Markdown_(markup)" target="_blank" rel="noopener noreferrer">https://en.wikipedia.org/wiki/Markdown_(markup)</a>).'
  );

  const mdLink = renderMarkdown('Read [Markdown docs](https://en.wikipedia.org/wiki/Markdown_(markup)) now.');
  assert.equal(
    mdLink,
    'Read <a class="msg-link" href="https://en.wikipedia.org/wiki/Markdown_(markup)" target="_blank" rel="noopener noreferrer">Markdown docs</a> now.'
  );
});

test('renderMarkdown handles Markdown links, autolinks, www links, and inline formatting in labels', () => {
  const html = renderMarkdown(
    'Open [**PR #20**](https://github.com/jabreeflor/jdraw/pull/20), [`canvas_sandbox`](https://example.com/api), <https://example.com/auto>, and **https://example.com/bold** or www.github.com/jabreeflor/jdraw.'
  );
  assert.equal(
    html,
    'Open <a class="msg-link" href="https://github.com/jabreeflor/jdraw/pull/20" target="_blank" rel="noopener noreferrer"><b>PR #20</b></a>, ' +
    '<a class="msg-link" href="https://example.com/api" target="_blank" rel="noopener noreferrer"><code>canvas_sandbox</code></a>, ' +
    '<a class="msg-link" href="https://example.com/auto" target="_blank" rel="noopener noreferrer">https://example.com/auto</a>, ' +
    'and <b><a class="msg-link" href="https://example.com/bold" target="_blank" rel="noopener noreferrer">https://example.com/bold</a></b> ' +
    'or <a class="msg-link" href="https://www.github.com/jabreeflor/jdraw" target="_blank" rel="noopener noreferrer">www.github.com/jabreeflor/jdraw</a>.'
  );
});

test('renderMarkdown does not linkify URLs inside inline code or fenced code blocks', () => {
  const html = renderMarkdown(
    'Use `https://example.com/inline` and:\n```bash\ncurl https://example.com/fenced\n```'
  );
  assert.ok(!html.includes('<a '), `expected no anchor tag, got: ${html}`);
  assert.ok(html.includes('<code>https://example.com/inline</code>'));
  assert.ok(html.includes('<pre>curl https://example.com/fenced\n</pre>'));
});

test('renderMarkdown escapes unsafe schemes and HTML injection attempts', () => {
  const html = renderMarkdown('[click](javascript:alert(1)) <script>alert(1)</script> [x](https://example.com/"onclick="x)');
  assert.ok(!html.includes('javascript:alert(1)"'), 'must not create javascript: href');
  assert.ok(!html.includes('<script>'), 'must escape script tags');
  assert.ok(!html.includes('"onclick='), 'must escape quotes inside href');
  assert.ok(html.includes('[click](javascript:alert(1))'));
});
