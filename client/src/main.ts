import Phaser from 'phaser';
import { CityScene } from './scenes/CityScene';
import { HudScene } from './scenes/HudScene';
import { sessionTokenStore } from './net';
import { takeCodeFragment } from './screens/onboarding';

// Errores no capturados al console (el loop de Phaser muere en silencio si un RAF lanza): diagnóstico.
window.addEventListener('error', (e) => console.error('[page-error]', e.message, (e.error as Error | undefined)?.stack?.split('\n').slice(0, 3).join(' | ')));
window.addEventListener('unhandledrejection', (e) => console.error('[page-rejection]', String(e.reason)));

// A `#code=` link logs in as that player: read it and drop it from the URL before anything else runs;
// a reconnection token of this tab belongs to whoever was here before, so it goes.
if (takeCodeFragment()) sessionTokenStore.clear();

const params = new URLSearchParams(location.search);
const mode = params.get('offline') === '1' ? 'offline' : 'online';
// ?threed=1 dibuja la ciudad con MapLibre debajo del canvas de Phaser, que debe ser transparente.
const threed = params.get('threed') === '1';

const game = new Phaser.Game({
  type: Phaser.AUTO,
  parent: 'game',
  backgroundColor: '#e8e4da',
  transparent: threed,
  scale: { mode: Phaser.Scale.RESIZE, width: window.innerWidth, height: window.innerHeight },
  scene: [],
});
(window as unknown as { __game: Phaser.Game }).__game = game;
game.scene.add('hud', HudScene, false);
game.scene.add('city', CityScene, true, { mode });
