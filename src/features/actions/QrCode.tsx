import QRCode from 'qrcode';
import { useEffect, useState } from 'react';

export const CONNECT_QR_CAPTION =
  'A Connect scanned from another screen cannot be completed: open this page on the phone and tap Connect there.';

// Lets a desktop browser hand a request to a phone. Large payloads exceed QR capacity.
export const QrCode = ({ value, caption }: { value: string; caption?: string }) => {
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    QRCode.toString(value, { type: 'svg', margin: 1, errorCorrectionLevel: 'L', color: { dark: '#0b0d12', light: '#ffffff' } })
      .then(result => active && (setSvg(result), setError(null)))
      .catch(() => active && (setSvg(null), setError('This request is too large for a QR code. Use "Copy link" instead.')));
    return () => {
      active = false;
    };
  }, [value]);

  if (error) {
    return <p className="inline-error">{error}</p>;
  }

  return svg ? (
    <figure className="qr">
      <div dangerouslySetInnerHTML={{ __html: svg }} />
      <figcaption>{caption ?? "Scan with the phone camera. The response returns to that phone's browser."}</figcaption>
    </figure>
  ) : null;
};
