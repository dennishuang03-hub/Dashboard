#!/usr/bin/env node
/**
 * Generate the two secrets the deployment needs, without either of them ever
 * leaving this machine in plaintext.
 *
 *   node scripts/hash-password.mjs
 *
 * It prints an AUTH_PASSWORD_HASH and a SESSION_SECRET to paste into Vercel's
 * environment variables. The password you type is never written to a file, never
 * sent anywhere, and never echoed to the terminal — it exists only long enough
 * to be hashed. Nobody else, including whoever set this project up, needs to
 * know it.
 *
 * The hash is not reversible. If the password is lost, run this again and
 * replace the variable; there is no recovery, by design.
 */
import { randomBytes, scrypt as scryptCb } from 'node:crypto'
import { createInterface } from 'node:readline'
import { Writable } from 'node:stream'

/* Must stay in step with SCRYPT / KEYLEN / MAXMEM in api/_lib/auth.ts. The
   parameters are written into the digest, so a mismatch here still produces a
   hash the server can verify — but at whatever cost this file chose, which is
   not what the server was tuned for. */
const SCRYPT = { N: 32768, r: 8, p: 1 }
const KEYLEN = 64
const MAXMEM = 96 * 1024 * 1024

const scrypt = (password, salt, keylen, opts) =>
  new Promise((resolve, reject) => {
    scryptCb(password, salt, keylen, opts, (err, dk) => {
      if (err) reject(err)
      else resolve(dk)
    })
  })

const MIN_LEN = 12

/**
 * Whether we can actually hide what is typed.
 *
 * Echo suppression needs a real terminal. Git Bash / MinTTY on Windows pipes
 * stdin instead of attaching a TTY, and there the mute silently does nothing —
 * the password would be typed in clear view and left sitting in the scrollback.
 * Better to say so and stop than to promise a privacy this cannot deliver.
 */
const canHide = process.stdin.isTTY === true

/** Ask for a line with the echo suppressed, so shoulder-surfing gets nothing. */
function askHidden(prompt) {
  return new Promise((resolve) => {
    let muted = false
    const out = new Writable({
      write(chunk, _enc, cb) {
        if (!muted) process.stdout.write(chunk)
        cb()
      },
    })
    const rl = createInterface({ input: process.stdin, output: out, terminal: true })
    rl.question(prompt, (answer) => {
      rl.close()
      process.stdout.write('\n')
      resolve(answer)
    })
    muted = true
  })
}

async function hashPassword(password) {
  const salt = randomBytes(16)
  const dk = await scrypt(password.normalize('NFKC'), salt, KEYLEN, { ...SCRYPT, maxmem: MAXMEM })
  return [
    'scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p,
    salt.toString('base64url'), dk.toString('base64url'),
  ].join('$')
}

/**
 * A generated suggestion, offered because a password someone invents under mild
 * pressure is usually the weakest link in an otherwise sound setup. 24 base64url
 * characters is ~144 bits — not memorable, which is the point: it belongs in the
 * team's password manager, not in anyone's head.
 */
function suggest() {
  return randomBytes(18).toString('base64url')
}

const args = process.argv.slice(2)

if (args.includes('--help') || args.includes('-h')) {
  console.log(`
  Usage: node scripts/hash-password.mjs [--generate | --agents [NAME …] [--keep NAME …]]

    (no flags)        HQ account: type your own password, hidden
    --generate        HQ account: invent a strong password, show it once
    --agents          the 10 agent accounts: a password each, shown once, and
                      the whole AUTH_AGENT_ACCOUNTS value to paste into Vercel
    --agents BEKASI   only the agents named (to reset one or two passwords);
                      prints just their entries, to replace in the list
    --agents YOGYAKARTA --keep BALI
                      a new login for YOGYAKARTA, and BALI kept on the password
                      it already has (typed in, hidden): prints the whole
                      AUTH_AGENT_ACCOUNTS value holding both
    --agents --keep BALI YOGYAKARTA
                      no invented passwords: you type each agent's password
                      (BALI's current one, YOGYAKARTA's of your choosing)
`)
  process.exit(0)
}

/* Must stay in step with AGENTS in api/_lib/agents.ts. */
const AGENTS = [
  'TANGERANG', 'BEKASI', 'BOGOR', 'DEPOK', 'BANDUNG',
  'SEMARANG', 'YOGYAKARTA', 'SURABAYA', 'BALI', 'JAKARTA',
]

if (args.includes('--agents')) {
  /* Names belong to the flag before them: `--agents A --keep B` makes a new
     password for A and keeps B's. */
  const named = [], kept = []
  let into = named
  for (const a of args) {
    if (a === '--agents') into = named
    else if (a === '--keep') into = kept
    else if (!a.startsWith('--')) into.push(a.toUpperCase())
  }
  const unknown = [...named, ...kept].filter((a) => !AGENTS.includes(a))
  if (unknown.length) {
    console.error(`
  ✗ Agen tidak dikenal: ${unknown.join(', ')}. Pilihan: ${AGENTS.join(', ')}
`)
    process.exit(1)
  }
  const twice = named.filter((a) => kept.includes(a))
  if (twice.length) {
    console.error(`
  ✗ ${twice.join(', ')} ada di --agents dan --keep sekaligus. Pilih salah satu.
`)
    process.exit(1)
  }
  if (kept.length && !canHide) {
    console.error(`
  ✗ Terminal ini tidak dapat menyembunyikan ketikan Anda.
    Gunakan PowerShell atau Command Prompt (terminal VS Code juga bisa).
`)
    process.exit(1)
  }

  /*
   * --keep: an agent whose password is typed in rather than invented — one
   * that already has a login and must keep it, or a new one whose password
   * the person running this wants to choose (and so never has to look up).
   *
   * The stored value is a Vercel Secret and cannot be read back, so the old
   * entry cannot be copied out. It does not need to be: a new hash of the same
   * password, with a new salt, is accepted by the server exactly like the old
   * one. The password is typed twice, hidden, and only its hash is printed.
   */
  const keptRows = []
  if (kept.length) {
    console.log('\n  Ketik kata sandi tiap agen (tidak ditampilkan saat diketik):')
    console.log('  · agen yang sudah punya login: kata sandinya yang sekarang')
    console.log('  · agen baru: kata sandi pilihan Anda sendiri, minimal 12 karakter\n')
  }
  for (const agent of kept) {
    const pw = await askHidden(`  Kata sandi ${agent} : `)
    const again = await askHidden(`  Ulangi ${agent}     : `)
    if (pw !== again) {
      console.error(`\n  ✗ Kata sandi ${agent} tidak cocok. Tidak ada yang dibuat.\n`)
      process.exit(1)
    }
    if (!pw) {
      console.error(`\n  ✗ Kata sandi ${agent} kosong. Tidak ada yang dibuat.\n`)
      process.exit(1)
    }
    keptRows.push({ user: agent.toLowerCase(), agent, hash: await hashPassword(pw) })
  }

  const which = named.length ? named : kept.length ? [] : AGENTS
  console.log('\n  J&T Dashboard — akun agen\n')
  process.stdout.write(`  Menghitung scrypt untuk ${which.length + keptRows.length} akun… `)
  const rows = []
  for (const agent of which) {
    /* 16 characters (~96 bits): strong, and still typeable on a phone */
    const password = randomBytes(12).toString('base64url')
    rows.push({ user: agent.toLowerCase(), agent, password, hash: await hashPassword(password) })
  }
  process.stdout.write('selesai.\n')

  if (rows.length) console.log(`
  ────────────────────────────────────────────────────────────────
  1. Kirim ke tiap agen — HANYA DITAMPILKAN SEKALI, simpan sekarang
  ────────────────────────────────────────────────────────────────
`)
  for (const r of rows) console.log(`  ${r.agent.padEnd(11)} username: ${r.user.padEnd(11)} password: ${r.password}`)

  const entries = [...keptRows, ...rows].map(({ user, hash, agent }) => JSON.stringify({ user, hash, agent }))
  if (keptRows.length) {
    console.log(`
  ${keptRows.map((r) => r.agent).join(', ')}: memakai kata sandi yang baru saja Anda ketik.

  ────────────────────────────────────────────────────────────────
  2. Vercel → AUTH_AGENT_ACCOUNTS → ⋯ → Edit: hapus isi Value, tempel
     SELURUH baris di bawah ini, Save, lalu Redeploy
  ────────────────────────────────────────────────────────────────

  [${entries.join(',')}]
`)
  } else if (named.length) {
    console.log(`
  ────────────────────────────────────────────────────────────────
  2. Di Vercel → AUTH_AGENT_ACCOUNTS → Edit: ganti entri agen ini
     (cari "user":"${rows[0].user}" …) dengan baris berikut, lalu Redeploy
  ────────────────────────────────────────────────────────────────
`)
    for (const e of entries) console.log(`  ${e}
`)
  } else {
    console.log(`
  ────────────────────────────────────────────────────────────────
  2. Vercel → Settings → Environment Variables → tambah variabel:
     AUTH_AGENT_ACCOUNTS  (Production, Preview, Development), lalu Redeploy
  ────────────────────────────────────────────────────────────────

  AUTH_AGENT_ACCOUNTS
  [${entries.join(',')}]
`)
  }
  console.log(`  · Akun agen hanya melihat data agennya sendiri.
  · Jangan commit nilai-nilai ini ke Git.
`)
  process.exit(0)
}

console.log('\n  J&T Dashboard — secret setup\n')

let password

if (args.includes('--generate')) {
  password = suggest()
  console.log('  Kata sandi baru (simpan di password manager sekarang — hanya ditampilkan sekali):\n')
  console.log(`      ${password}\n`)
} else if (!canHide) {
  console.error('  ✗ Terminal ini tidak dapat menyembunyikan ketikan Anda.')
  console.error('    (Git Bash / MinTTY tidak menyediakan TTY untuk Node.)\n')
  console.error('    Gunakan PowerShell atau Command Prompt, atau jalankan:')
  console.error('        npm run secrets -- --generate\n')
  process.exit(1)
} else {
  password = await askHidden('  Kata sandi (tidak ditampilkan): ')
  const again = await askHidden('  Ulangi kata sandi          : ')

  if (password !== again) {
    console.error('\n  ✗ Kata sandi tidak cocok. Tidak ada yang dibuat.\n')
    process.exit(1)
  }
  if (password.length < MIN_LEN) {
    console.error(`\n  ✗ Terlalu pendek — minimal ${MIN_LEN} karakter.`)
    console.error(`    Saran: ${suggest()}\n`)
    process.exit(1)
  }
}

process.stdout.write('\n  Menghitung scrypt (butuh ~1 detik)… ')
const hash = await hashPassword(password)
process.stdout.write('selesai.\n')

console.log(`
  ────────────────────────────────────────────────────────────────
  Salin ke Vercel → Project → Settings → Environment Variables
  (Production, Preview, dan Development)
  ────────────────────────────────────────────────────────────────

  AUTH_USERNAME
  team

  AUTH_PASSWORD_HASH
  ${hash}

  SESSION_SECRET
  ${randomBytes(48).toString('base64url')}

  ────────────────────────────────────────────────────────────────
  · AUTH_USERNAME boleh diganti sesuai keinginan.
  · SESSION_SECRET baru = semua sesi yang sedang berjalan berakhir.
  · Jangan commit nilai-nilai ini ke Git.
`)
