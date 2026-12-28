import { initPolyfills } from './polyfills';
import { AppStorage } from './store/storage';
import { AppController } from './ui/appController';

initPolyfills();

async function bootstrap(): Promise<void> {
  var mount = document.getElementById('app');
  if (!mount) return;
  var storage = new AppStorage();
  await storage.init();
  var app = new AppController(storage);
  app.start(mount);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    bootstrap();
  });
} else {
  bootstrap();
}
