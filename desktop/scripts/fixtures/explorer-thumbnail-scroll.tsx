import { createRoot } from 'react-dom/client'
import { PreviewFileIconGrid } from '@/components/ui/file-preview/PreviewFileIconGrid'

const root = createRoot(document.getElementById('root')!)
const frame = () => new Promise<number>(resolve => requestAnimationFrame(resolve))
const grid = () => document.querySelector<HTMLElement>('[role=grid]')!
const cells = () => Array.from(document.querySelectorAll<HTMLButtonElement>('[role=gridcell]'))
let opened = ''
async function settled() {
    const start = performance.now()
    let first: number | undefined
    for (;;) {
        await frame()
        const items = cells().filter(item => item.getBoundingClientRect().bottom > 0 && item.getBoundingClientRect().top < innerHeight)
        const view = grid(), columns = Number(view.getAttribute('aria-colcount'))
        const row = Math.floor(view.scrollTop / 118)
        const expected = Math.ceil((view.scrollTop + view.clientHeight - 12) / 118) - row
        if (first === undefined && items.some(item => item.querySelector('img')?.naturalWidth)) first = Math.round(performance.now() - start)
        if (items.length === expected * columns && items.every((cell, i) => {
            if (!cell.dataset.explorerPath?.endsWith(`/sample-${row * columns + i}.jpg`)) return false
            const img = cell.querySelector('img')
            return img?.complete && img.naturalWidth && img.naturalWidth <= 320 && img.naturalHeight <= 320
        })) return { count: items.length, first, wait: Math.round(performance.now()-start) }
        if (performance.now()-start > 30000) throw Error(`Unsettled: ${items.length} cells at ${grid()?.scrollTop}, first ${items[0]?.innerHTML.slice(0,350)}`)
    }
}
Object.assign(window, {
    async mountGrid(folder:string) {
        const nodes = Array.from({length:1200}, (_,i)=>({path:`${folder}/sample-${i}.jpg`,name:`sample-${i}.jpg`,isHidden:false,type:'file' as const}))
        root.render(<PreviewFileIconGrid nodes={nodes} onOpenFile={file => { opened=file.path }} onOpenDirectory={()=>{}} getNodeActions={()=>[]}/>)
        await frame(); await frame()
        return settled()
    },
    async sweep(reverse:boolean) {
        const view = grid(), frames:number[]=[]
        let last = await frame()
        for(let i=1;i<=52;i++) {
            view.scrollTop = (reverse ? 52-i : i)*118
            const now=await frame();frames.push(now-last);last=now
        }
        await frame();await frame();await frame()
        const loaded = await settled()
        const visible = cells().find(item=>item.getBoundingClientRect().top>=0)!
        visible.click(); await frame()
        visible.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))
        if (visible.getAttribute('aria-selected')!=='true' || opened!==visible.dataset.explorerPath || cells().length>100 || (reverse && !opened.endsWith('/sample-0.jpg'))) throw Error('Selection, virtualization or navigation failed')
        frames.sort((a,b)=>a-b)
        return { ...loaded, mounted:cells().length, max: Math.round(frames.at(-1)!), p95:Math.round(frames[Math.floor(frames.length*.95)]), over40:frames.filter(t=>t>40).length }
    },
    async varied() {
        // Fixed wall time: slow 6px/frame movement, wheel bursts separated by
        // pauses, then an immediate direction reversal with an uncached landing.
        const view = grid(), intervals: number[] = []
        const start = await frame()
        let last = start, empty = 0, nearComplete = 0, slowLoaded = 0
        for (;;) {
            const now = await frame(), t = now - start
            intervals.push(now - last); last = now
            const first = view.querySelector('[aria-rowindex]')
            const from = Number(first?.getAttribute('aria-rowindex')) - 1
            const rows = view.querySelectorAll('[role=gridcell]').length / Number(view.getAttribute('aria-colcount'))
            const height = Math.min(view.scrollTop + view.clientHeight, 12 + (from + rows) * 118) - Math.max(view.scrollTop, 12 + from * 118)
            if (height <= 0) empty++
            if (height >= view.clientHeight * .8) nearComplete++
            if (t < 850 && view.querySelector('img[data-ready=true]')) slowLoaded++
            if (t >= 2300) break
            view.scrollTop = t < 850 ? t * .36 : t < 1550 ? 306 + Math.floor((t - 850) / 120) * 118
                : t < 2050 ? 896 + (t - 1550) * 6 : 3896 - (t - 2050) * 5
        }
        view.scrollTop = 22 * 118
        const loaded = await settled()
        intervals.sort((a, b) => a - b)
        const metrics = { ...loaded, frames: intervals.length, empty, coverage: nearComplete / intervals.length,
            slowLoaded, p95: Math.round(intervals[Math.floor(intervals.length * .95)]), max: Math.round(intervals.at(-1)!),
            missed: intervals.filter(ms => ms > 25).length }
        view.scrollTop = 0
        await settled()
        return metrics
    }, settled
})
