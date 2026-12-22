import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { openPortal } from './api.js';
import { App } from './App.js';
import './styles.css';

// Once, outside React, so a link is exchanged exactly once.
const start = openPortal();
// A new link pasted over an open portal changes only the fragment, which does not reload.
window.addEventListener('hashchange', () => {
  if (window.location.hash.startsWith('#token=')) window.location.reload();
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App start={start} />
  </StrictMode>,
);
