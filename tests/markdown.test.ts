import { describe, expect, it } from 'vitest'
import { renderMarkdown } from '../src/sites/markdown'

describe('problem Markdown renderer', () => {
  it('renders fences, tables, and math', () => {
    const html = renderMarkdown(
      '```cpp\nint main() {}\n```\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n$\\frac{1}{2}$',
    )
    expect(html).toContain('<pre><code class="language-cpp">')
    expect(html).toContain('<table>')
    expect(html).toContain('katex')
  })

  it('escapes raw HTML and rejects unsafe URLs and embedded images', () => {
    const html = renderMarkdown(
      '<script>alert(1)</script>\n\n[bad](javascript:alert(1)) ![<script>x</script>](https://example.test/x.png)',
    )
    expect(html).not.toContain('<script>')
    expect(html).not.toContain('href="javascript:')
    expect(html).not.toContain('<img')
    expect(html).not.toContain('<script>x</script>')
    expect(html).toContain('&lt;script&gt;')
  })
})
