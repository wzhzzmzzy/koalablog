// Obsidian's renderer provides browser timer IDs. Undici expects Node Timeout handles.
export { clearImmediate, clearInterval, clearTimeout, setImmediate, setInterval, setTimeout } from 'node:timers'
