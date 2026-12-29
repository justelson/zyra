// Rerun with node scripts/maint/generate-accessory-icons.cjs from desktop/.
// Tabler outline glyphs (world, terminal-2, folder, code) at 5efeb4ef919a7c0b3a1cf99dd90cbbd7f46627e0.
// See resources/accessories/LICENSE.txt. Rasterization uses the existing Electron renderer.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const root = path.resolve(__dirname, '../..')
const sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256]
const glyphs = {
    "browser": [
        "M3 12a9 9 0 1 0 18 0a9 9 0 0 0 -18 0",
        "M3.6 9h16.8",
        "M3.6 15h16.8",
        "M11.5 3a17 17 0 0 0 0 18",
        "M12.5 3a17 17 0 0 1 0 18"
    ],
    "terminal": [
        "M8 9l3 3l-3 3",
        "M13 15l3 0",
        "M3 6a2 2 0 0 1 2 -2h14a2 2 0 0 1 2 2v12a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2l0 -12"
    ],
    "files": [
        "M5 4h4l3 3h7a2 2 0 0 1 2 2v8a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2v-11a2 2 0 0 1 2 -2"
    ],
    "devscope": [
        "M7 8l-4 4l4 4",
        "M17 8l4 4l-4 4",
        "M14 4l-4 16"
    ]
}

function encodeIco(frames) {
    const header = Buffer.alloc(6 + frames.length * 16)
    header.writeUInt16LE(1, 2)
    header.writeUInt16LE(frames.length, 4)
    let offset = header.length
    frames.forEach((png, index) => {
        const entry = 6 + index * 16
        header[entry] = header[entry + 1] = sizes[index] % 256
        header.writeUInt16LE(1, entry + 4)
        header.writeUInt16LE(32, entry + 6)
        header.writeUInt32LE(png.length, entry + 8)
        header.writeUInt32LE(offset, entry + 12)
        offset += png.length
    })
    return Buffer.concat([header, ...frames])
}

async function generate() {
    const { app, BrowserWindow } = require('electron')
    app.setPath('userData', process.env.ZYRA_ACCESSORY_ICON_PROFILE)
    app.disableHardwareAcceleration()
    await app.whenReady()
    const win = new BrowserWindow({ show: false, webPreferences: {
        sandbox: true, contextIsolation: true, nodeIntegration: false
    } })
    try {
        await win.loadURL('data:text/html,<meta charset="utf-8"><title>Zyra icon generator</title>')
        const base = fs.readFileSync(path.join(root, 'resources/branding/icons/zyra-prod.png')).toString('base64')
        const out = path.join(root, 'resources/accessories')
        for (const [name, strokes] of Object.entries(glyphs)) {
            const frames = await win.webContents.executeJavaScript('(' + draw.toString() + ')(' +
                [base, sizes, strokes, name].map(value => JSON.stringify(value)).join(',') + ')')
            const pngs = frames.map(frame => Buffer.from(frame, 'base64'))
            fs.writeFileSync(path.join(out, name + '.ico'), encodeIco(pngs))
            fs.writeFileSync(path.join(out, name + '.png'), pngs.at(-1))
        }
    } finally {
        win.destroy()
        app.quit()
    }
}

// At taskbar sizes keep a solid gap around the badge and strengthen the thinnest strokes.
async function draw(base, sizes, strokes, name) {
    const logo = new Image()
    logo.src = 'data:image/png;base64,' + base
    await logo.decode()
    return sizes.map(size => {
        const canvas = document.createElement('canvas')
        const scale = 4
        const width = canvas.width = canvas.height = size * scale
        const ctx = canvas.getContext('2d')
        ctx.imageSmoothingQuality = 'high'
        ctx.drawImage(logo, 0, 0, width, width)
        const small = size <= 24
        const radius = width * (small ? .253 : .218)
        ctx.translate(width - radius, width - radius)
        ctx.fillStyle = '#041329'
        ctx.beginPath()
        ctx.arc(0, 0, radius * 1.10, 0, 2 * Math.PI)
        ctx.fill()
        ctx.fillStyle = '#46d7ea'
        ctx.beginPath()
        ctx.arc(0, 0, radius * .985, 0, 2 * Math.PI)
        ctx.fill()
        const unit = radius / (small ? 13 : name === 'terminal' || name === 'files' ? 15 : 13.75)
        ctx.scale(unit, unit)
        ctx.translate(-12, -12)
        ctx.strokeStyle = '#041329'
        ctx.lineCap = ctx.lineJoin = 'round'
        ctx.lineWidth = small ? 2.7 : 2.15
        const paths = small && name === 'terminal' ? ['M5.5 6.5l5.5 5.5l-5.5 5.5','M12 17.5h6']
            : small && name === 'browser' ? [strokes[0], 'M3 12h18', 'M12 3Q5 12 12 21Q19 12 12 3']
            : strokes
        for (const stroke of paths) ctx.stroke(new Path2D(stroke))
        const target = document.createElement('canvas')
        target.width = target.height = size
        const dest = target.getContext('2d')
        dest.imageSmoothingQuality = 'high'
        dest.drawImage(canvas, 0, 0, size, size)
        return target.toDataURL('image/png').split(',')[1]
    })
}

if (process.versions.electron) {
    generate().catch(error => { console.error(error); require('electron').app.exit(1) })
} else {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'zyra-accessory-icons-'))
    try {
        const env = { ...process.env, ZYRA_ACCESSORY_ICON_PROFILE: profile }
        delete env.ELECTRON_RUN_AS_NODE
        const child = require('node:child_process').spawnSync(require('electron'), [__filename, '--disable-background-networking', '--mute-audio'], {
            env, stdio: 'inherit', windowsHide: true, timeout: 90_000
        })
        if (child.error) throw child.error
        process.exitCode = child.status ?? 1
    } finally {
        fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    }
}
