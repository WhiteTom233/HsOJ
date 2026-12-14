import { ref } from 'vue'

const storageKey = 'oj.panelBackdropBlur'

function readPreference() {
  try {
    return window.sessionStorage.getItem(storageKey) !== 'false'
  } catch {
    return true
  }
}

export const panelBackdropBlurEnabled = ref(readPreference())

export function setPanelBackdropBlurEnabled(enabled: boolean) {
  panelBackdropBlurEnabled.value = enabled
  try {
    window.sessionStorage.setItem(storageKey, String(enabled))
  } catch {
    // Keep the in-memory preference usable when browser storage is unavailable.
  }
}
