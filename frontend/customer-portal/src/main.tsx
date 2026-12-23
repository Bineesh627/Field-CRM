import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { applyTheme, savedTheme } from '../../design/theme.js';
import { openPortal } from './api.js';
import { App } from './App.js';
import './styles.css';

applyTheme(savedTheme());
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
