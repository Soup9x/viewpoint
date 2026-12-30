import { useState } from 'react';
import { QrCode } from './TwoStep.tsx';
import { Dialog } from './ui.tsx';

/** How to get Viewpoint onto someone's phone. */
export function OnPhone({ trustedName, ownCertificate, onClose }: { trustedName: string | null; ownCertificate: boolean; onClose: () => void }) {
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  const [here, setHere] = useState(false);
  // The trusted name needs nothing installed, but the building's network may not know it yet.
  const trusted = trustedName && trustedName !== location.hostname && !here ? `https://${trustedName}${location.port ? `:${location.port}` : ''}` : null;
  const address = trusted ?? location.origin;
  return (
    <Dialog title="Open on a phone" onClose={onClose}>
      {local && !trusted ? (
        <p>This address only works on this computer. Open Viewpoint using the server’s own address first, then come back here for a code to scan.</p>
      ) : (
        <div className="on-phone">
          <QrCode text={address} label="QR code that opens Viewpoint on a phone" />
          <p className="phone-address">{address}</p>
          {trusted && !local && <button type="button" className="link" onClick={() => setHere(true)}>Doesn’t open? Use {location.host} instead</button>}
          <ol className="steps">
            <li>Join the staff Wi-Fi on the phone, then scan this code.</li>
            {ownCertificate && !trusted && <li>The phone warns you about the certificate. Choose to continue and sign in. Then tap More, <b>Trust this device</b>, and follow the steps to stop the warning.</li>}
            <li>Add it to the Home Screen.<br /><b>iPhone:</b> in Safari, tap Share, then Add to Home Screen.<br /><b>Android:</b> in Chrome, open the menu, then Add to Home screen.</li>
            <li>Open Viewpoint from its new icon and sign in.</li>
          </ol>
        </div>
      )}
    </Dialog>
  );
}
