import { contextBridge } from 'electron'
import { createProjectsAdapter } from '../../src/preload/adapters/projects-adapter'
const { onBrowserExtensionReview, approveBrowserExtensionFromWebStore, discardBrowserExtensionFromWebStore } = createProjectsAdapter()
contextBridge.exposeInMainWorld('devscope', { onBrowserExtensionReview, approveBrowserExtensionFromWebStore, discardBrowserExtensionFromWebStore })
