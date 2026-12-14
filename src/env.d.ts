/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_BASE_URL?: string
  readonly VITE_USE_MOCK?: string
  readonly VITE_ASSET_MODE?: string
  readonly VITE_HITOKOTO_API_URL?: string
  readonly VITE_HITOKOTO_ENABLED?: string
  /** reCAPTCHA v3 站点密钥（代码提交、发帖等隐式验证）。 */
  readonly VITE_RECAPTCHA_V3_SITE_KEY?: string
  /** reCAPTCHA v2 Checkbox 站点密钥（登录、注册、后台敏感操作）。 */
  readonly VITE_RECAPTCHA_V2_SITE_KEY?: string
  readonly VITE_BROWSER_CI_HOOKS?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
