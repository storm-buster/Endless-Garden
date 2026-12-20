#!/usr/bin/env node
/**
 * Micro-probe (no WebGL, about:blank): how long does AudioContext.resume() take after a
 * suspend, depending on where it is called (direct evaluate, setTimeout, synthetic
 * visibilitychange handler)? Used to tell a Chromium quirk from an app bug.
 *   node scripts/p4-ctx-probe.mjs
 */
import path from 'node:path'
import process from 'node:process'

const root = path.resolve(import.meta.dirname, '..')
process.env.PLAYWRIGHT_BROWSERS_PATH = '0'
process.env.TEMP = path.join(root, '.tmp')
process.env.TMP = path.join(root, '.tmp')
const { chromium } = await import('playwright-core')
const browser = await chromium.launch({ headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] })
const page = await browser.newPage()
await page.goto('about:blank')
const out = await page.evaluate(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const ctx = new AudioContext({ latencyHint: 'playback' })
  const o = ctx.createOscillator()
  const g = ctx.createGain()
  g.gain.value = 0.01
  o.connect(g).connect(ctx.destination)
  o.start()
  const waitState = async (s, ms = 8000) => {
    const t = performance.now()
    while (ctx.state !== s && performance.now() - t < ms) await sleep(5)
    return Math.round(performance.now() - t)
  }
  await waitState('running')
  const res = {}
  const cycle = async (name, doResume) => {
    await ctx.suspend()
    await sleep(1200)
    const t = performance.now()
    doResume()
    await waitState('running')
    res[name] = Math.round(performance.now() - t)
    await sleep(300)
  }
  await cycle('direct', () => ctx.resume())
  await cycle('setTimeout', () => setTimeout(() => ctx.resume(), 0))
  let hidden = false
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
  const onVis = () => {
    if (!document.hidden) ctx.resume()
  }
  document.addEventListener('visibilitychange', onVis)
  await cycle('syntheticVisibility', () => {
    hidden = false
    document.dispatchEvent(new Event('visibilitychange'))
  })
  // the app's exact order: setTimeout(1400) suspend while "hidden", resume on "visible"
  hidden = true
  document.dispatchEvent(new Event('visibilitychange'))
  await new Promise((r) => setTimeout(r, 1400))
  await ctx.suspend()
  await sleep(1200)
  const t = performance.now()
  hidden = false
  document.dispatchEvent(new Event('visibilitychange'))
  await waitState('running')
  res.appOrder = Math.round(performance.now() - t)
  return res
})
console.log(JSON.stringify(out))
await browser.close()
