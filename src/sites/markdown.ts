import MarkdownIt from 'markdown-it'
import { katex } from '@mdit/plugin-katex'
import 'katex/dist/katex.min.css'

const renderer = new MarkdownIt({
  html: false,
  linkify: true,
  breaks: false,
  typographer: true,
})
renderer.validateLink = (url) =>
  !/^\s*(?:javascript|vbscript|data):/i.test(url) &&
  /^(?:https?:|mailto:|#|\/|\.\/|\.\.\/)/i.test(url)
renderer.use(katex, {
  throwOnError: false,
  errorColor: '#cc0000',
  trust: false,
  maxSize: 10,
  maxExpand: 1000,
})
renderer.renderer.rules.link_open = (tokens, idx, options, _env, self) => {
  const token = tokens[idx]!
  token.attrSet('rel', 'nofollow noopener noreferrer')
  token.attrSet('target', '_blank')
  return self.renderToken(tokens, idx, options)
}
renderer.renderer.rules.image = (tokens, idx) => {
  const token = tokens[idx]!
  return renderer.utils.escapeHtml(
    String(token.content || token.attrGet('alt') || ''),
  )
}

export function renderMarkdown(source: string): string {
  return renderer.render(source)
}
