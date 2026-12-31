// @ts-check
/** Signs messages the way payment providers do. Only Web Crypto, so it works in Node.js and in a browser. */

const text = new TextEncoder()
/** @param {Uint8Array} b */
const hex = b => Array.from(b, x => x.toString(16).padStart(2, '0')).join('')
/** @param {Uint8Array} b */
const base64 = b => btoa(String.fromCharCode(...b))
/** @param {string} s */
const fromBase64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0))

/** @param {string | Uint8Array} key @param {string} message */
export async function hmac(key, message) {
  const raw = typeof key === 'string' ? text.encode(key) : key
  const k = await crypto.subtle.importKey('raw', /** @type {BufferSource} */ (raw), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, text.encode(message)))
}

/**
 * @typedef {{ name: 'stripe' | 'standard' | 'hmac', header?: string, prefix?: string, encoding?: 'hex' | 'base64' }} Scheme
 * @typedef {{ id: string, body: string, secrets: string[], at: number }} Message `at` is in seconds. Several secrets mean several signatures, as during a key rotation.
 */

/** @param {Scheme} scheme @param {Message} m @returns {Promise<Record<string, string>>} */
export async function sign(scheme, m) {
  switch (scheme.name) {
    // https://docs.stripe.com/webhooks#verify-manually
    case 'stripe': {
      const all = await Promise.all(m.secrets.map(async s => `v1=${hex(await hmac(s, `${m.at}.${m.body}`))}`))
      return { [scheme.header ?? 'Stripe-Signature']: [`t=${m.at}`, ...all].join(',') }
    }
    // https://www.standardwebhooks.com
    case 'standard': {
      const all = await Promise.all(m.secrets.map(async s => `v1,${base64(await hmac(standardKey(s), `${m.id}.${m.at}.${m.body}`))}`))
      return { 'webhook-id': m.id, 'webhook-timestamp': String(m.at), 'webhook-signature': all.join(' ') }
    }
    // One header with an HMAC of the body, as many smaller providers do it. No timestamp, one signature.
    case 'hmac': {
      const mac = await hmac(m.secrets[0], m.body)
      return { [scheme.header ?? 'X-Signature']: (scheme.prefix ?? '') + (scheme.encoding === 'base64' ? base64(mac) : hex(mac)) }
    }
  }
}
/** @param {string} secret */
function standardKey(secret) {
  try { return fromBase64(secret.replace(/^whsec_/, '')) } catch { throw new Error('A secret for the "standard" scheme is base64, usually with "whsec_" in front') }
}
