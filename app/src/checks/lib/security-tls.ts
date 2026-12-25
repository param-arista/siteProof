/**
 * TLS probes for SEC-01..03 and HTTP-09 (ALPN). Uses node:tls directly, so
 * every caller must run assertPublicTarget first (done here), and each socket
 * resolves through safeLookup so a DNS rebind between the two can't reach a
 * private address.
 */
import { checkServerIdentity, connect, type DetailedPeerCertificate, type SecureVersion } from 'node:tls';
import { isIP } from 'node:net';
import { assertPublicTarget, safeLookup } from '../../core/ssrf.js';

export interface CertInfo {
  authorized: boolean;
  authorizationError?: string;
  hostnameError?: string;
  subject: string;
  issuer: string;
  issuerOrg: string;
  rootIssuer: string;
  validFrom: string;
  validTo: string;
  daysLeft: number;
  altNames: string[];
  protocol: string | null; // negotiated TLS version
  alpn: string | false | null;
}

export interface TlsProbe { ok: boolean; cert?: CertInfo; error?: string }

const name = (o: Record<string, unknown> | undefined) => {
  if (!o) return '';
  const pick = (v: unknown) => (Array.isArray(v) ? v.join(', ') : String(v ?? ''));
  return [o.CN && `CN=${pick(o.CN)}`, o.O && `O=${pick(o.O)}`].filter(Boolean).join(', ');
};

export async function readCertificate(host: string, port: number, timeoutMs = 8000): Promise<TlsProbe> {
  try { await assertPublicTarget(`https://${host}:${port}/`); } catch (e) { return { ok: false, error: (e as Error).message }; }
  return new Promise((resolve) => {
    const socket = connect({
      host, port, servername: isIP(host) ? undefined : host, rejectUnauthorized: false, lookup: safeLookup,
      ALPNProtocols: ['h2', 'http/1.1'], timeout: timeoutMs,
    });
    const done = (r: TlsProbe) => { socket.destroy(); resolve(r); };
    socket.once('secureConnect', () => {
      const cert = socket.getPeerCertificate(true) as DetailedPeerCertificate;
      if (!cert || !cert.valid_to) return done({ ok: false, error: 'No certificate was sent' });
      let root: DetailedPeerCertificate = cert;
      for (let i = 0; i < 8 && root.issuerCertificate && root.issuerCertificate !== root; i++) root = root.issuerCertificate;
      const idErr = isIP(host) ? undefined : checkServerIdentity(host, cert);
      const validTo = new Date(cert.valid_to);
      done({
        ok: true,
        cert: {
          authorized: socket.authorized,
          authorizationError: socket.authorizationError ? String(socket.authorizationError) : undefined,
          hostnameError: idErr?.message,
          subject: name(cert.subject as unknown as Record<string, unknown>),
          issuer: name(cert.issuer as unknown as Record<string, unknown>),
          issuerOrg: String((cert.issuer as unknown as Record<string, unknown>)?.O ?? (cert.issuer as unknown as Record<string, unknown>)?.CN ?? ''),
          rootIssuer: name(root.issuer as unknown as Record<string, unknown>),
          validFrom: new Date(cert.valid_from).toISOString(),
          validTo: validTo.toISOString(),
          daysLeft: Math.floor((validTo.getTime() - Date.now()) / 86_400_000),
          altNames: (cert.subjectaltname ?? '').split(/,\s*/).map((s) => s.replace(/^DNS:/, '')).filter(Boolean).slice(0, 20),
          protocol: socket.getProtocol(),
          alpn: socket.alpnProtocol,
        },
      });
    });
    socket.once('timeout', () => done({ ok: false, error: 'timeout' }));
    socket.once('error', (e: NodeJS.ErrnoException) => done({ ok: false, error: e.code === 'EBLOCKED' ? e.message : e.code ?? e.message }));
  });
}

/** True when the server completes a handshake pinned to exactly this TLS version. */
export async function supportsTlsVersion(host: string, port: number, version: SecureVersion, timeoutMs = 6000): Promise<boolean | null> {
  try { await assertPublicTarget(`https://${host}:${port}/`); } catch { return null; }
  return new Promise((resolve) => {
    let socket;
    try {
      socket = connect({
        host, port, servername: isIP(host) ? undefined : host, rejectUnauthorized: false, lookup: safeLookup,
        minVersion: version, maxVersion: version, ciphers: 'DEFAULT@SECLEVEL=0', timeout: timeoutMs,
      });
    } catch {
      return resolve(null); // this Node / OpenSSL build can't even offer the version
    }
    const s = socket;
    const done = (v: boolean | null) => { s.destroy(); resolve(v); };
    s.once('secureConnect', () => done(true));
    s.once('timeout', () => done(null));
    s.once('error', (e: NodeJS.ErrnoException) => {
      // refused / reset = server rejected the version; other local errors = unknown
      if (/ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EBLOCKED/.test(e.code ?? '')) return done(null);
      done(false);
    });
  });
}

const PUBLIC_CA = /(let's encrypt|isrg|digicert|sectigo|comodo|globalsign|godaddy|go daddy|starfield|amazon|google trust services|gts |cloudflare|entrust|zerossl|microsoft|buypass|ssl\.com|identrust|certum|thawte|geotrust|rapidssl|actalis|harica|baltimore|apple|telia|quovadis|usertrust|e-tugra|trustwave|secom|network solutions|certigna|swisssign|atos|d-trust|izenpe|emudhra|wisekey|gandi|cybertrust|verisign|symantec|r3\b|r10\b|r11\b|e5\b|e6\b|e7\b|e8\b|wr\d|we\d)/i;
const INTERCEPTION_CA = /(zscaler|cato networks|cato-networks|fortinet|fortigate|netskope|palo alto|paloalto|sophos|cisco umbrella|umbrella|kaspersky|avast|\bavg\b|bitdefender|eset|blue ?coat|symantec web|forcepoint|websense|mitmproxy|charles proxy|fiddler|do_not_trust|checkpoint|check point|barracuda|mcafee web|smoothwall|lightspeed|securly|untangle|proxy|firewall|inspection|corporate|internal ca|enterprise)/i;

/**
 * Does the issuer look like a local network's HTTPS-inspection certificate
 * rather than a public CA? Then cert / TLS results describe the proxy, not the site.
 */
export function looksLikeInterception(issuer: string, rootIssuer = ''): boolean {
  const all = `${issuer} ${rootIssuer}`;
  if (INTERCEPTION_CA.test(all)) return true;
  return !PUBLIC_CA.test(all);
}
