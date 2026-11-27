// Safe, minimal Markdown renderer for chat threads and canvas comments:
// fenced code blocks, inline code, links (Markdown + autolinks + bare URLs),
// bold text, and line breaks.

export function esc(t) {
  return String(t ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[c]));
}

export function safeHref(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  if (/^www\./i.test(s)) return safeHref(`https://${s}`);
  let u;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:' && u.protocol !== 'mailto:') return null;
  // Preserve original text for valid http(s)/mailto links without mangling display/query encoding,
  // while rejecting whitespace or control characters.
  if (/[\s\u0000-\u001F\u007F]/.test(s)) return null;
  return s;
}

function makeSentinel(text) {
  let open = '\uE000';
  let close = '\uE001';
  while (text.includes(open) || text.includes(close)) {
    open += '\uE000';
    close += '\uE001';
  }
  return { open, close };
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Trim trailing sentence punctuation, bold markers, and unbalanced closing brackets from a bare URL.
function trimTrailingUrlPunct(url) {
  let out = url;
  const pairs = { ')': '(', ']': '[', '}': '{' };
  while (out.length) {
    if (out.endsWith('**')) {
      out = out.slice(0, -2);
      continue;
    }
    const last = out[out.length - 1];
    if ('.,;:!?\'"”’…>'.includes(last)) {
      out = out.slice(0, -1);
      continue;
    }
    if (pairs[last]) {
      const opener = pairs[last];
      let opens = 0;
      let closes = 0;
      for (const ch of out) {
        if (ch === opener) opens++;
        else if (ch === last) closes++;
      }
      if (closes > opens) {
        out = out.slice(0, -1);
        continue;
      }
    }
    break;
  }
  return out;
}

function renderAnchor(href, labelHtml) {
  return `<a class="msg-link" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${labelHtml}</a>`;
}

// Parse Markdown links `[label](url)` supporting balanced parentheses inside URLs
// as well as angle-bracket destinations `[label](<url>)`.
function replaceMarkdownLinks(input, addToken, formatInline) {
  let out = '';
  let i = 0;
  while (i < input.length) {
    if (input[i] === '[') {
      const closeBracket = input.indexOf(']', i + 1);
      if (closeBracket > i + 1 && input[closeBracket + 1] === '(') {
        const label = input.slice(i + 1, closeBracket);
        if (!label.includes('\n')) {
          let j = closeBracket + 2;
          let rawUrl = '';
          let endParen = -1;
          if (input[j] === '<') {
            const closeAngle = input.indexOf('>', j + 1);
            if (closeAngle > j + 1 && input[closeAngle + 1] === ')') {
              rawUrl = input.slice(j + 1, closeAngle);
              endParen = closeAngle + 1;
            }
          } else {
            let depth = 1;
            while (j < input.length) {
              const ch = input[j];
              if (ch === '\n' || /\s/.test(ch)) break;
              if (ch === '(') depth++;
              else if (ch === ')') {
                depth--;
                if (depth === 0) {
                  endParen = j;
                  break;
                }
              }
              j++;
            }
            if (endParen > closeBracket + 2) {
              rawUrl = input.slice(closeBracket + 2, endParen);
            }
          }
          if (endParen !== -1) {
            const href = safeHref(rawUrl);
            if (href) {
              out += addToken(renderAnchor(href, formatInline(label)));
              i = endParen + 1;
              continue;
            }
          }
        }
      }
    }
    out += input[i++];
  }
  return out;
}

export function renderMarkdown(text) {
  const raw = String(text ?? '');
  const { open, close } = makeSentinel(raw);
  const tokens = [];
  const addToken = (html) => {
    const idx = tokens.length;
    tokens.push(html);
    return `${open}${idx}${close}`;
  };
  const tokenRe = new RegExp(`${escapeRe(open)}(\\d+)${escapeRe(close)}`, 'g');
  const restore = (s) => {
    let cur = s;
    for (let pass = 0; pass < 4 && cur.includes(open); pass++) {
      cur = cur.replace(tokenRe, (_, n) => tokens[Number(n)]);
    }
    return cur;
  };
  const formatInline = (s) => esc(s).replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');

  // 1. Protect fenced code blocks first so URLs/bold inside them stay literal.
  let s = raw.replace(/```([\s\S]*?)```/g, (_, code) => (
    addToken(`<pre>${esc(code.replace(/^[a-z0-9_+-]*\r?\n/i, ''))}</pre>`)
  ));

  // 2. Protect inline code spans before link and bold parsing.
  s = s.replace(/`([^`\n]+)`/g, (_, code) => addToken(`<code>${esc(code)}</code>`));

  // 3. Markdown links: [label](url)
  s = replaceMarkdownLinks(s, addToken, formatInline);

  // 4. Angle-bracket autolinks: <https://...> or <mailto:...>
  s = s.replace(/<((?:https?:\/\/|mailto:)[^\s<>]+)>/gi, (full, rawUrl) => {
    const href = safeHref(rawUrl);
    if (!href) return full;
    const display = /^mailto:/i.test(rawUrl) ? rawUrl.slice(7) : rawUrl;
    return addToken(renderAnchor(href, esc(display)));
  });

  // 5. Bare URLs: https://..., http://..., or www.example.com...
  s = s.replace(/(^|[\s(\[{"'“‘*])((?:https?:\/\/|www\.[a-z0-9-]+(?:\.[a-z0-9-]+)+)[^\s<>]*)/gi, (full, pre, candidate) => {
    const trimmed = trimTrailingUrlPunct(candidate);
    const trailing = candidate.slice(trimmed.length);
    const href = safeHref(trimmed);
    if (!href) return full;
    return `${pre}${addToken(renderAnchor(href, esc(trimmed)))}${trailing}`;
  });

  // 6. Escape remaining text, apply bold and line breaks, then restore tokens.
  const html = formatInline(s).replace(/\n/g, '<br>');
  return restore(html);
}
