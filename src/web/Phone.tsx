import { encode } from 'uqr';
import { Dialog } from './ui.tsx';

/** Dark squares on a white card, because some phone cameras can't read the reverse. */
function Qr({ text }: { text: string }) {
  const { data, size } = encode(text, { ecc: 'M', border: 3 });
  const d = data.flatMap((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : ''))).join('');
  return (
    <svg className="qr" viewBox={`0 0 ${size} ${size}`} role="img" aria-label="Code to scan with a phone camera" shapeRendering="crispEdges">
      <rect width={size} height={size} fill="#fff" />
      <path d={d} fill="#16181d" />
    </svg>
  );
}

/** How to get Viewpoint onto someone's phone. */
export function OnPhone({ onClose }: { onClose: () => void }) {
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  return (
    <Dialog title="Open on a phone" onClose={onClose}>
      {local ? (
        <p>This address only works on this computer. Open Viewpoint using the server’s own address first, then come back here for a code to scan.</p>
      ) : (
        <div className="on-phone">
          <Qr text={location.origin} />
          <p className="address">{location.origin}</p>
          <ol className="steps">
            <li>Join the staff Wi-Fi on the phone, then scan this code.</li>
            <li>Add it to the Home Screen.<br /><b>iPhone:</b> in Safari, tap Share, then Add to Home Screen.<br /><b>Android:</b> in Chrome, open the menu, then Add to Home screen.</li>
            <li>Open Viewpoint from its new icon and sign in.</li>
          </ol>
        </div>
      )}
    </Dialog>
  );
}
