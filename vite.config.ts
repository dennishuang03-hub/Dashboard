import { defineConfig } from 'vite'
import type { Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { partHeader, partOf, sheetNamesOf, sheetsHeader, splitWorkbook } from './api/_lib/xlsxsplit.js'
import { scopeWorkbook } from './api/_lib/agentScope.js'
import { isAgentName } from './api/_lib/agents.js'
import type { ReportPart } from './api/_lib/xlsxsplit.js'

/**
 * The API, stood in for while developing.
 *
 * `npm run dev` serves the front end and nothing else: the routes under `api/`
 * are Vercel functions and there is no Vercel here. Without this the dashboard
 * boots, asks `/api/report` for the workbook, gets Vite's own 404, and shows an
 * error — which makes the whole thing undevelopable locally, whether or not the
 * login screen is skipped.
 *
 * So the dev server answers those paths itself, reading the same workbook
 * off disk that the real route reads.
 *
 * This cannot reach production, for two reasons that do not depend on anyone
 * remembering:
 *
 *   · `apply: 'serve'` — Vite only loads the plugin for the dev server, never
 *     for `vite build`.
 *   · vite.config.ts is build tooling. It is never bundled into the client and
 *     never deployed; Vercel runs the real functions in `api/`.
 *
 * It is deliberately not an imitation of the security. `/api/login` here accepts
 * anything, because a fake password check that ran only on your own machine
 * would test nothing and could only mislead. To exercise the real sign-in, use
 * `vercel dev`, which runs the actual functions.
 */
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const SHEET_RE = /\.(xlsx|xlsm|xls)$/i

/** Newest spreadsheet in `data/`, falling back to the old `src/Data/`. */
function newestWorkbook(): { path: string; name: string } | null {
  for (const dir of ['data', 'src/Data']) {
    try {
      const full = join(process.cwd(), dir)
      const hits = readdirSync(full)
        .filter((n) => SHEET_RE.test(n) && !n.startsWith('~$') && !n.startsWith('.'))
        .map((n) => ({ name: n, path: join(full, n), at: statSync(join(full, n)).mtimeMs }))
        .sort((a, b) => b.at - a.at)
      if (hits.length) return hits[0]
    } catch {
      /* folder not there — try the next one */
    }
  }
  return null
}

/*
 * Who the dev server says is signed in. `DEV_AGENT=TANGERANG npm run dev`
 * previews the dashboard as that agent's login: the same per-agent copy of the
 * workbook the real route sends (api/_lib/agentScope.ts). Without it, the HQ
 * account, which sees every agent.
 */
const DEV_AGENT = (process.env.DEV_AGENT ?? '').trim().toUpperCase()
const DEV_SESSION = isAgentName(DEV_AGENT)
  ? { user: DEV_AGENT.toLowerCase(), role: 'agent', agent: DEV_AGENT, expiresAt: 0 }
  : { user: 'dev', role: 'team', agent: null, expiresAt: 0 }

function devApi(): Plugin {
  return {
    name: 'jnt-dev-api',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = (req.url ?? '').split('?')[0]
        if (!path.startsWith('/api/')) return next()

        const send = (body: unknown, status = 200) => {
          res.statusCode = status
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          res.setHeader('Cache-Control', 'no-store')
          res.end(JSON.stringify(body))
        }

        if (path === '/api/session' || path === '/api/login') return send(DEV_SESSION)
        if (path === '/api/logout') return send({ ok: true })

        if (path === '/api/report') {
          const found = newestWorkbook()
          if (!found) {
            return send({
              error: 'Tidak ada workbook di folder data/ (atau src/Data/) pada mesin ini.',
            }, 404)
          }
          /* Split exactly as the real route splits it, by the same function.
             A dev server that always sent the whole workbook would hide the one
             thing worth watching locally: whether the page still has everything
             it needs when half the file does not arrive. */
          const part = partOf(new URL(req.url ?? '/', 'http://localhost').searchParams.get('part'))
          const raw = readFileSync(found.path)
          let bytes: Buffer, sent: ReportPart, sheets: string | null
          if (isAgentName(DEV_AGENT)) {
            const out = scopeWorkbook(raw, DEV_AGENT, part)
            bytes = out.body
            sent = part
            sheets = sheetsHeader(out.sheets)
          } else {
            const split = splitWorkbook(raw, part)
            bytes = split.body
            sent = split.sent
            sheets = sheetsHeader(sheetNamesOf(bytes))
          }
          res.statusCode = 200
          res.setHeader('Content-Type', XLSX_MIME)
          res.setHeader('Cache-Control', 'no-store')
          res.setHeader('X-Report-Part', partHeader(sent))
          res.setHeader('X-Report-Filename', encodeURIComponent(found.name))
          if (sheets) res.setHeader('X-Report-Sheets', sheets)
          return res.end(bytes)
        }

        return next()
      })

      const found = newestWorkbook()
      server.config.logger.info(
        found
          ? `  ➜  dev API: serving “${found.name}” at /api/report${isAgentName(DEV_AGENT) ? ` — as agent ${DEV_AGENT}` : ''}`
          : '  ➜  dev API: no workbook found in data/ or src/Data/',
      )
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), devApi()],
  build: {
    rolldownOptions: {
      output: {
        /*
         * The bundler's own small helpers, in a file of their own.
         *
         * Left alone they land in the main file, and the Excel and PDF
         * libraries, which need them, then import the main file by its hashed
         * name. Every code change renamed the main file, so it renamed those
         * two as well although nothing in them had changed, and a tab left open
         * across a deploy asked for a name the server no longer had: Ekspor
         * Excel and Ekspor PDF failed until the page was reloaded. With the
         * helpers apart, the libraries keep their names until they are
         * themselves upgraded.
         */
        codeSplitting: {
          groups: [{ name: 'runtime', test: /rolldown\/runtime|vite\/preload-helper|__vite-browser-external/ }],
        },
      },
    },
  },
})
