import { computed, onMounted, ref } from 'vue'

export type ThemePreference = 'system' | 'light' | 'dark'

const preference = ref<ThemePreference>(
  (localStorage.getItem('oj.theme') as ThemePreference | null) ?? 'system',
)
const systemDark = ref(false)
let mediaQuery: MediaQueryList | null = null
let initialized = false

function applyTheme() {
  const dark =
    preference.value === 'dark' ||
    (preference.value === 'system' && systemDark.value)
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light'
}

function onSystemThemeChange(event: MediaQueryListEvent) {
  systemDark.value = event.matches
  if (preference.value === 'system') applyTheme()
}

export function useTheme() {
  const isDark = computed(
    () =>
      preference.value === 'dark' ||
      (preference.value === 'system' && systemDark.value),
  )
  function setPreference(next: ThemePreference) {
    preference.value = next
    localStorage.setItem('oj.theme', next)
    applyTheme()
  }

  function cycleTheme() {
    // Start with the opposite of the active appearance so the first click
    // always produces an immediate, visible change from system mode.
    setPreference(isDark.value ? 'light' : 'dark')
  }

  onMounted(() => {
    if (initialized) return
    initialized = true
    mediaQuery = window.matchMedia('(prefers-color-scheme: dark)')
    systemDark.value = mediaQuery.matches
    mediaQuery.addEventListener('change', onSystemThemeChange)
    applyTheme()
  })

  return { preference, isDark, setPreference, cycleTheme }
}
