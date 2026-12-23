import { create } from 'zustand'

/** "home", "dictation", "meetings", "meetings/<id>", "recorder", "editor/<id>", "settings", "settings/<section>", "setup" */
export const useRoute = create<{ route: string }>(() => ({ route: 'home' }))
export const go = (route: string): void => useRoute.setState({ route })
