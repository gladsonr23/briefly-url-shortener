import { createRoot } from 'react-dom/client';
import HoloMosaic from './HoloMosaic.jsx';

const mount = document.getElementById('holo-mosaic-root');

if (mount) {
  createRoot(mount).render(
    <HoloMosaic
      color="#120f17"
      metalColor="#e8ebf1"
      spectrum="full"
      tileSize={1}
      gap={0.08}
      scatter={0.3}
      tilt={0.35}
      saturation={0.1}
      intensity={1.25}
      ripple={0.6}
      glitter={0.85}
      sheen={0.8}
      grain={0.08}
      speed={0.5}
      intro={true}
      mouseInteraction={true}
      flipOnClick={true}
      className="holo-mosaic-surface"
    />
  );
}
