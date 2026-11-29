import tls from "node:tls";

/*
 * Trust the Windows/macOS certificate store as well as Node's bundled roots, like `node --use-system-ca`.
 * Antivirus or a network filter that inspects HTTPS signs sites with its own root, which only the OS
 * trusts; without this every Telegram call fails with UNABLE_TO_VERIFY_LEAF_SIGNATURE.
 * Imported first in index.ts so it applies before any connection is made.
 */
try {
  const t = tls as typeof tls & {
    getCACertificates?: (type: "default" | "system") => string[];
    setDefaultCACertificates?: (certs: string[]) => void;
  };
  if (t.getCACertificates && t.setDefaultCACertificates) {
    t.setDefaultCACertificates([...new Set([...t.getCACertificates("default"), ...t.getCACertificates("system")])]);
  }
} catch (e) {
  console.warn("Could not load the system certificate store:", (e as Error).message);
}
