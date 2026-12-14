import { createRoot } from 'react-dom/client';
import SpecularButton from './SpecularButton.jsx';

const commonProps = {
  size: 'lg',
  tint: '#ffffff',
  tintOpacity: 0,
  textColor: 'transparent',
  lineColor: '#7C86FF',
  baseColor: '#55555F',
  intensity: 0.75,
  idleIntensity: 0.15,
  shineSize: 10,
  shineFade: 34,
  thickness: 1.1,
  glow: 0.7,
  followMouse: true,
  proximity: 250,
  'aria-hidden': true,
  tabIndex: -1
};

document.querySelectorAll('[data-specular-glow]').forEach(mount => {
  const isHeader = mount.dataset.specularGlow === 'header';
  createRoot(mount).render(
    <SpecularButton
      {...commonProps}
      radius={isHeader ? 12 : 16}
      className={isHeader ? 'header-specular' : 'recent-specular'}
    >
      {''}
    </SpecularButton>
  );
});
