import { App } from './ui/app.js';

const root = document.getElementById('app');
if (!window.Peer) {
  root.innerHTML = '<div class="screen"><p class="form-error">Impossible de charger PeerJS (vendor/peerjs.min.js). Vérifie le déploiement.</p></div>';
} else {
  const app = new App(root);
  window.__app = app; // pratique pour le debug et les tests
  app.start();
}
