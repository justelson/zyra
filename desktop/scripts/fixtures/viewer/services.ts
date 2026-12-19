// Only the outside world is a fixture: no personal workspace, disk writes or provider calls.
const session = {id:'fixture', workingRoot:'/sample'}
const state = { snapshot: {selectedSessionId:session.id} }
export const assistantStore = {getState:()=>state}
export const getSelectedAssistantSession = () => session
export const useAssistantStoreSelector = <T>(select:(s:typeof state)=>T) => select(state)
export const captureProductEvent = () => {}
export const useWindowChrome = () => ({runtime:{platform:'win32'}})
export const getAppearanceCodeFontStack = () => 'monospace'
const settings = {theme:'dark',appearanceResolvedMode:'dark',accentColor:{primary:'#809eff',secondary:'#aabbee'},filePreviewDefaultMode:'preview',filePreviewFullscreenShowLeftPanel:false,filePreviewFullscreenShowRightPanel:false,filePreviewOpenInFullscreen:false,fileEditorWordWrap:'on',fileEditorMinimapEnabled:false,fileEditorFontSize:14}
export const useSettings = () => ({settings,updateSettings:()=>{}})
