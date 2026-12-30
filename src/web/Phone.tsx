import { QrCode } from './TwoStep.tsx';
import { Dialog } from './ui.tsx';

/** How to get Viewpoint onto someone's phone. */
export function OnPhone({ ownCertificate, onClose }: { ownCertificate: boolean; onClose: () => void }) {
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  return (
    <Dialog title="Open on a phone" onClose={onClose}>
      {local ? (
        <p>This address only works on this computer. Open Viewpoint using the server’s own address first, then come back here for a code to scan.</p>
      ) : (
        <div className="on-phone">
          <QrCode text={location.origin} label="QR code that opens Viewpoint on a phone" />
          <p className="phone-address">{location.origin}</p>
          <ol className="steps">
            <li>Join the staff Wi-Fi on the phone, then scan this code.</li>
            {ownCertificate && <li>The phone warns you about the certificate. Choose to continue and sign in. Then tap More, <b>Trust this device</b>, and follow the steps to stop the warning.</li>}
            <li>Add it to the Home Screen.<br /><b>iPhone:</b> in Safari, tap Share, then Add to Home Screen.<br /><b>Android:</b> in Chrome, open the menu, then Add to Home screen.</li>
            <li>Open Viewpoint from its new icon and sign in.</li>
          </ol>
        </div>
      )}
    </Dialog>
  );
}
