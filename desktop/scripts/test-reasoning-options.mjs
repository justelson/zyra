import { build } from 'esbuild';
import { mkdtemp, readFile, writeFile, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, basename, resolve, join } from 'node:path';
import { spawn } from 'node:child_process';
import electron from 'electron';
import postcss from 'postcss';
import tailwind from 'tailwindcss';
import config from '../tailwind.config.js';
const desktop = resolve(import.meta.dirname, '..');
const temp = await mkdtemp(join(tmpdir(), 'zyra-reasoning-options-'));
try {
  const bundle = await build({ absWorkingDir: desktop, entryPoints: ['scripts/fixtures/reasoning-options.tsx'], bundle: true, write: false,
    metafile: true, jsx: 'automatic', format: 'iife', platform: 'browser', logLevel: 'silent',
    alias: { '@': join(desktop, 'src/renderer/src'), '@shared': join(desktop, 'src/shared') },
    define: { 'import.meta.hot': 'undefined' }, loader: { '.png': 'dataurl', '.svg': 'dataurl', '.ico': 'dataurl', '.woff2': 'dataurl' } });
  const cssSource = (await readFile(join(desktop, 'src/renderer/src/index.css'), 'utf8')).replace(/^@import[^\n]+\n/gm, '');
  const tokens = await readFile(join(desktop, 'src/renderer/src/styles/theme-tokens.css'), 'utf8');
  const content = Object.keys(bundle.metafile.inputs).filter(path => !path.includes('node_modules')).map(path => resolve(desktop, path));
  const css = await postcss([tailwind({ ...config, content })]).process(cssSource, { from: undefined });
  await writeFile(join(temp, 'index.html'), `<!doctype html><style>${tokens}${css.css}body{margin:0;background:#111;color:#eee}</style><div id="root"></div><script>${bundle.outputFiles[0].text}</script>`);
  const evidence = process.env.GITHUB_ACTIONS === 'true' ? join(temp, 'evidence') : resolve(desktop, '../docs.local/reviews/reasoning-control-research');
  await mkdir(evidence, { recursive: true });
  await writeFile(join(temp, 'main.cjs'), `const {app,BrowserWindow}=require('electron');app.disableHardwareAcceleration();app.setPath('userData',${JSON.stringify(join(temp,'profile'))});
  const timeout=setTimeout(()=>{console.error('Reasoning fixture timed out');app.exit(1)},30000);
  app.whenReady().then(async()=>{const w=new BrowserWindow({show:false,width:960,height:600,webPreferences:{offscreen:true,backgroundThrottling:false}});w.webContents.on('paint',()=>{});
    const capture = async () => {
      for(let attempt=0;;attempt++){
        try {
          const frame=await w.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
          if(!frame.isEmpty())return frame.toPNG();
          if(attempt>=4)throw Error('Empty reasoning fixture capture');
        }catch(error){if(attempt>=4||error.message!=='UnknownVizError')throw error}
        w.webContents.invalidate();await new Promise(r=>setTimeout(r,100));
      }
    };
    await w.loadFile(${JSON.stringify(join(temp,'index.html'))});const results=await w.webContents.executeJavaScript('window.verifyReasoning');
    for(const result of results)console.log('PASS: '+result);await w.webContents.executeJavaScript('window.showPersistent()');require('fs').writeFileSync(${JSON.stringify(join(evidence,'reasoning-options.png'))},await capture());
    const inspectTrigger = () => w.webContents.executeJavaScript('(()=>{const summary=document.querySelector(".assistant-composer-footer-model-summary"),button=summary.closest("button"),b=button.getBoundingClientRect();return {x:Math.round(b.left),y:Math.round(b.top+b.height/2),width:Math.floor(b.width),bg:getComputedStyle(button).backgroundColor,hover:button.matches(":hover")}})()');
    await w.webContents.executeJavaScript('document.querySelector(".assistant-composer-footer-model-summary").closest("button").click()');
    await new Promise(r=>setTimeout(r,350));const idle=await inspectTrigger();
    for(const offset of [10, Math.floor(idle.width/2),idle.width-9]){
      w.webContents.sendInputEvent({type:'mouseMove',x:idle.x+offset,y:idle.y});await new Promise(r=>setTimeout(r,220));
      const active=await inspectTrigger();if(!active.hover||idle.bg===active.bg||idle.width!==active.width)throw Error('model trigger hover mismatch '+JSON.stringify({idle,active}));
    }
    console.log('PASS: whole model trigger highlights without shifting at either end or center');
    require('fs').writeFileSync(${JSON.stringify(join(evidence,'model-hover.png'))},await capture());
    await w.webContents.executeJavaScript('document.querySelector(".assistant-composer-footer-model-summary").closest("button").click()');await new Promise(r=>setTimeout(r,350));
    w.setSize(360,600);await w.webContents.executeJavaScript('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');require('fs').writeFileSync(${JSON.stringify(join(evidence,'reasoning-options-narrow.png'))},await capture());
    await w.webContents.executeJavaScript(${JSON.stringify(`document.querySelector('[aria-label="Choose model"]').click()`) });
    for(const width of [360,960]){
      w.setSize(width,600);await new Promise(r=>setTimeout(r,400));
      require('fs').writeFileSync(require('path').join(${JSON.stringify(evidence)},'picker-'+width+'.png'),await capture());
    }
    clearTimeout(timeout);w.destroy();app.quit();}).catch(error=>{console.error(error);clearTimeout(timeout);app.exit(1)});`);
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const linuxCI = process.platform === 'linux' && Boolean(process.env.CI);
  const args = [...(linuxCI ? ['--no-sandbox'] : []), join(temp, 'main.cjs')];
  const virtual = linuxCI && !process.env.DISPLAY;
  const code = await new Promise((done, reject) => {
    const child = spawn(virtual ? 'xvfb-run' : electron, virtual ? ['--auto-servernum', electron, ...args] : args, { env, cwd: desktop, windowsHide: true, stdio: 'inherit' });
    const watchdog = setTimeout(() => child.kill(), 45000);
    child.once('error', error => { clearTimeout(watchdog); reject(error) });
    child.once('exit', code => { clearTimeout(watchdog); done(code) });
  });
  if (code !== 0) throw Error('Reasoning renderer fixture failed');
} finally {
  if (dirname(resolve(temp)) !== resolve(tmpdir()) || !basename(temp).startsWith('zyra-reasoning-options-')) throw Error('Unexpected fixture cleanup path');
  await rm(temp, { recursive: true, force: true });
}
