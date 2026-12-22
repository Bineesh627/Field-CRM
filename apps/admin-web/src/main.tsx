import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { App } from './App.js';
import './styles.css';
import { tenantSlug } from './tenant.js';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <App tenant={tenantSlug(window.location.hostname)} />
    </BrowserRouter>
  </StrictMode>,
);
