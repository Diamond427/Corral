// Renders the app icon into build/icon.ico (16–256 px) and build/icon.png (512 px),
// and copies them to src/renderer/public for the Chrome tab.
// Run: npx electron scripts/make-icon.cjs
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const path = require('node:path')

/** Small sizes drop the chip pins and thicken the strokes so they stay crisp. */
function svg(small) {
  const pins = small
    ? ''
    : `<g stroke="url(#g)" stroke-width="12" stroke-linecap="round">
    <path d="M100 44v16M128 44v16M156 44v16M100 196v16M128 196v16M156 196v16"/>
    <path d="M44 100h16M44 128h16M44 156h16M196 100h16M196 128h16M196 156h16"/>
  </g>`
  const chip = small ? { x: 40, size: 176, rx: 34, stroke: 20 } : { x: 62, size: 132, rx: 24, stroke: 12 }
  const line = small ? 22 : 14
  const k = small ? 1.3 : 1
  const p = (x, y) => `${128 + (x - 128) * k} ${128 + (y - 128) * k}`
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="256" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#252c38"/><stop offset="1" stop-color="#11151b"/>
    </linearGradient>
    <linearGradient id="g" x1="40" y1="40" x2="216" y2="216" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#a6eb32"/><stop offset="1" stop-color="#5f9a00"/>
    </linearGradient>
  </defs>
  <rect x="8" y="8" width="240" height="240" rx="56" fill="url(#bg)"/>
  <rect x="9" y="9" width="238" height="238" rx="55" fill="none" stroke="#fff" stroke-opacity=".1" stroke-width="2"/>
  ${pins}
  <rect x="${chip.x}" y="${chip.x}" width="${chip.size}" height="${chip.size}" rx="${chip.rx}" fill="#0c0f13" stroke="url(#g)" stroke-width="${chip.stroke}"/>
  <path d="M${p(100, 106)}L${p(122, 128)}L${p(100, 150)}" fill="none" stroke="#fff" stroke-width="${line}" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M${p(134, 152)}H${p(158, 152).split(' ')[0]}" stroke="#a6eb32" stroke-width="${line}" stroke-linecap="round"/>
</svg>`
}

async function render(win, size) {
  const html = `<html><body style="margin:0;background:transparent">
    <img src="data:image/svg+xml;base64,${Buffer.from(svg(size <= 32)).toString('base64')}" width="${size}" height="${size}" style="display:block">
  </body></html>`
  await win.loadURL(`data:text/html;base64,${Buffer.from(html).toString('base64')}`)
  await new Promise((r) => setTimeout(r, 150))
  const image = await win.capturePage({ x: 0, y: 0, width: size, height: size })
  const sized = image.getSize().width === size ? image : image.resize({ width: size, height: size, quality: 'best' })
  return sized.toPNG()
}

function ico(images) {
  const header = Buffer.alloc(6 + images.length * 16)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(images.length, 4)
  let offset = header.length
  images.forEach(({ size, png }, i) => {
    const e = 6 + i * 16
    header.writeUInt8(size >= 256 ? 0 : size, e)
    header.writeUInt8(size >= 256 ? 0 : size, e + 1)
    header.writeUInt16LE(1, e + 4)
    header.writeUInt16LE(32, e + 6)
    header.writeUInt32LE(png.length, e + 8)
    header.writeUInt32LE(offset, e + 12)
    offset += png.length
  })
  return Buffer.concat([header, ...images.map((i) => i.png)])
}

app.disableHardwareAcceleration()
app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 512,
    height: 512,
    show: false,
    transparent: true,
    frame: false,
    webPreferences: { offscreen: true, zoomFactor: 1 }
  })
  win.webContents.setZoomFactor(1)
  const out = path.join(__dirname, '..', 'build')
  fs.mkdirSync(out, { recursive: true })
  const sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256]
  const images = []
  for (const size of sizes) images.push({ size, png: await render(win, size) })
  fs.writeFileSync(path.join(out, 'icon.ico'), ico(images))
  fs.writeFileSync(path.join(out, 'icon.png'), await render(win, 512))
  fs.writeFileSync(path.join(out, 'icon.svg'), svg(false))
  const web = path.join(__dirname, '..', 'src', 'renderer', 'public')
  fs.mkdirSync(web, { recursive: true })
  fs.copyFileSync(path.join(out, 'icon.ico'), path.join(web, 'favicon.ico'))
  fs.copyFileSync(path.join(out, 'icon.png'), path.join(web, 'icon.png'))
  fs.copyFileSync(path.join(out, 'icon.svg'), path.join(web, 'icon.svg'))
  console.log(`wrote ${out}\\icon.ico, icon.png, icon.svg and the Chrome tab icons in ${web}`)
  app.quit()
})
