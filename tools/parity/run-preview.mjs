/**
 * Runs the preview vs DL parity in headless Chrome: serves tools/parity/.out/preview on 127.0.0.1, opens it with
 * the query of the arguments (key=value …), waits for the result POSTed by the page, prints it and exits with 1 when
 * a checked case is over the tolerance. CHROME=<path> overrides the browser (default: Google Chrome on macOS).
 */
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const dir = fileURLToPath(new URL('.out/preview/', import.meta.url))
const chromePath = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const TIMEOUT_MS = 10 * 60 * 1000
const types = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm' }
const query = new URLSearchParams(process.argv.slice(2).map(a => a.split('=')))
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'terraining-parity-'))
let chrome

const finish = (code) => {
  server.close()
  const done = () => {
    // Chrome may still be writing to its profile for a moment after it exits
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    process.exit(code)
  }
  if (!chrome || chrome.exitCode !== null || chrome.signalCode !== null) return done()
  chrome.once('exit', done)
  chrome.kill()
}

const num = v => (v === 0 ? '0' : v.toPrecision(3)).padStart(9)
const report = (r) => {
  if (r.error) {
    console.error(r.error, r.stack)
    return 1
  }
  const g = r.grid
  console.log(`Preview vs DL parity: ${g.nx} × ${g.ny}, ${g.km} km, ${g.sampling}, ${g.angle}°, padding ${g.padding} px, tolerance ${r.tolerance} m`)
  console.log(`Renderer: ${r.renderer}`)
  for (const { name, verdict, diff: d } of r.results) {
    console.log(`${verdict.padEnd(6)} ${name.padEnd(34)} max ${num(d.max)} at ${String(d.at).padEnd(9)} mean ${num(d.mean)}  p99 ${num(d.p99)}  exact ${d.exact.toFixed(1).padStart(5)}%  nan ${d.nan}`)
  }
  const s = r.sensitivity
  console.log(`INFO   hydraulic erosion of the DEM vs the DEM ± 0.0001 m: max ${num(s.max)}  mean ${num(s.mean)}  p99 ${num(s.p99)}`)
  const failed = r.results.filter(x => x.verdict === 'FAIL').length
  console.log(failed ? `${failed} case(s) over the tolerance` : 'all checked cases within the tolerance')
  return failed ? 1 : 0
}

const server = http.createServer((req, res) => {
  if (req.method === 'POST' && req.url === '/result') {
    let body = ''
    req.on('data', (c) => {
      body += c
    })
    req.on('end', () => {
      res.end('ok')
      finish(report(JSON.parse(body)))
    })
    return
  }
  const p = (req.url ?? '/').split('?')[0]
  const file = path.join(dir, p === '/' ? 'index.html' : p)
  if (!file.startsWith(dir) || !fs.existsSync(file)) {
    res.statusCode = 404
    res.end()
    return
  }
  res.setHeader('Content-Type', types[path.extname(file)] ?? 'application/octet-stream')
  fs.createReadStream(file).pipe(res)
})

// Ctrl+C or a kill: take the browser down too
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => finish(1))

server.listen(0, '127.0.0.1', () => {
  const url = `http://127.0.0.1:${server.address().port}/?${query}`
  chrome = spawn(chromePath, ['--headless=new', `--user-data-dir=${profile}`, '--no-first-run', '--window-size=800,600', url], { stdio: 'ignore' })
  chrome.on('error', (e) => {
    console.error(`Could not start the browser (${chromePath}): ${e.message}`)
    finish(1)
  })
  setTimeout(() => {
    console.error('Timed out')
    finish(1)
  }, TIMEOUT_MS)
})
