import { useEffect, useRef, useState } from 'react';

export function QrCamera({ onRead }: { onRead: (value: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const latestRead = useRef(onRead);
  latestRead.current = onRead;
  const [failure, setFailure] = useState('');

  useEffect(() => {
    let stream: MediaStream | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let active = true;
    async function start() {
      if (!navigator.mediaDevices?.getUserMedia)
        throw new Error('Camera unavailable');
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      });
      if (!active || !video.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      const player = video.current;
      player.srcObject = stream;
      await player.play();
      const { default: decode } = await import('jsqr');
      if (!active) return;
      const canvas = document.createElement('canvas');
      const painter = canvas.getContext('2d', { willReadFrequently: true });
      if (!painter) throw new Error('QR reader unavailable');
      function detect() {
        if (!active || !painter) return;
        if (player.videoWidth > 0 && player.readyState >= 2) {
          const scale = Math.min(
            1,
            640 / Math.max(player.videoWidth, player.videoHeight),
          );
          const width = Math.round(player.videoWidth * scale);
          const height = Math.round(player.videoHeight * scale);
          if (canvas.width !== width || canvas.height !== height) {
            canvas.width = width;
            canvas.height = height;
          }
          painter.drawImage(player, 0, 0, width, height);
          const image = painter.getImageData(0, 0, width, height);
          const result = decode(image.data, width, height);
          if (result?.data && result.data.length <= 2048) {
            latestRead.current(result.data);
            return;
          }
        }
        timer = setTimeout(detect, 140);
      }
      detect();
    }
    void start().catch((error: unknown) => {
      stream?.getTracks().forEach((track) => track.stop());
      if (active) {
        setFailure(
          error instanceof DOMException && error.name === 'NotAllowedError'
            ? 'Camera access is blocked. Allow it in the browser or use a scanner or pasted token.'
            : 'Camera unavailable. Use a scanner or paste the member QR token.',
        );
      }
    });
    return () => {
      active = false;
      clearTimeout(timer);
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, []);

  return failure ? (
    <p role="status">{failure}</p>
  ) : (
    <video ref={video} muted playsInline aria-label="Member QR camera" />
  );
}
