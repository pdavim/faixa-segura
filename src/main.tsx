import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import {installVitePreloadErrorRecovery} from './lib/lazyWithRetry.tsx';

installVitePreloadErrorRecovery();

createRoot(document.getElementById('root')!).render(<App />);

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {
      // Service worker registration is progressive enhancement
    });
  });
}
