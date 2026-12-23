/** Windows follow the theme in the settings: the main process passes it on as the preferred colour scheme. */
const dark = matchMedia('(prefers-color-scheme: dark)')
const apply = (): void => { document.documentElement.dataset.theme = dark.matches ? 'dark' : 'light' }
apply()
dark.addEventListener('change', apply)
export {}
