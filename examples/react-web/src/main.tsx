import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import './styles.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// The service worker makes the app shell available offline. Only in production builds: in `vite dev`
// it would cache modules that change on every edit.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch((error: unknown) => {
    // Without it the app still works offline once loaded; it just cannot be reopened without a network.
    console.warn('Service worker registration failed', error);
  });
}
