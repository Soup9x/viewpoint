/** How to stop the browser warning. The certificate comes from this server, so no outside company vouches for it. */
export const TrustDevice = ({ fingerprint }: { fingerprint: string }) => (
  <div className="two-step">
    <p>Viewpoint encrypts everything with its own certificate. Your browser doesn't know it yet, so it warns you. Install it once on each device to stop the warning.</p>
    <a className="button" href="/api/certificate" download="viewpoint.crt">Download the certificate</a>
    <details>
      <summary>iPhone or iPad</summary>
      <ol>
        <li>Download it in Safari and tap Allow.</li>
        <li>Open Settings, tap Profile Downloaded, then Install.</li>
        <li>Go to General, About, Certificate Trust Settings, and turn on Viewpoint.</li>
      </ol>
    </details>
    <details>
      <summary>Android</summary>
      <p>In Settings, search for "CA certificate", choose Install anyway, and pick the downloaded file.</p>
    </details>
    <details>
      <summary>Windows</summary>
      <p>Open the file, choose Install Certificate, then Place all certificates in the following store, and pick Trusted Root Certification Authorities.</p>
    </details>
    <details>
      <summary>Mac</summary>
      <p>Open the file to add it to Keychain Access. Double-click it there, open Trust, and choose Always Trust.</p>
    </details>
    <p className="muted">Before you install it, check that this matches the fingerprint shown on the server at the end of the install:</p>
    <code className="setup-key">{fingerprint}</code>
  </div>
);
